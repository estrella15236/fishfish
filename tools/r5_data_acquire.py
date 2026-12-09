"""R5 unified data acquisition.

Supports resumable whole-file downloads and ZIP-member ranged reads.

  py -3 tools/r5_data_acquire.py --data-root D:/fishfish/validation-data --dataset killifish --subset r5-smoke --resume
  py -3 tools/r5_data_acquire.py --data-root D:/fishfish/validation-data --dataset fishvis --subset r5-split --resume
  py -3 tools/r5_data_acquire.py --data-root D:/fishfish/validation-data --dataset rockfish-photos --subset r5-roster --resume

Behaviour
  * reuse an existing verified file before touching the network;
  * keep `<file>.part` plus a state JSON (source length, ETag, completed bytes);
  * resume only when a 206 answers the exact requested offset; a 200 restarts;
    a 416 first checks whether the file is already complete;
  * honour Retry-After on 429; keep the checkpoint on network errors;
  * write atomically (temp + os.replace) and verify SHA-256 when published;
  * for ZIP members, read the 30-byte local header, then the exact compressed
    range, check uncompressed size + CRC32, and record the member SHA-256;
  * Dryad uses DRYAD_ACCESS_TOKEN as a Bearer token; the header is dropped on
    cross-host redirects.  Token values are never written to the state file.

Exit status is non-zero if any planned item failed.
"""
import argparse, hashlib, json, os, re, struct, sys, time, zlib
from pathlib import Path
import urllib.request, urllib.error, urllib.parse

UA = {"User-Agent": "fishfish-r5-acquire/1.0"}
STATE_NAME = "download-state.json"


def log(msg):
    print(msg, flush=True)


def sha256_file(path, chunk=1 << 20):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def request(url, headers=None, method="GET", data=None, timeout=90):
    h = dict(UA)
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, headers=h, method=method, data=data)
    token_host = None
    if headers and "Authorization" in headers:
        from urllib.parse import urlsplit
        token_host = urlsplit(url).netloc
    return urllib.request.urlopen(req, timeout=timeout), token_host


def open_with_auth(url, headers, timeout=90):
    """Issue a request; never forward Authorization to a different host.

    urllib follows redirects automatically and keeps custom headers, so we
    resolve redirects manually when a token is present.
    """
    from urllib.parse import urlsplit
    auth = (headers or {}).get("Authorization")
    if not auth:
        return urllib.request.urlopen(urllib.request.Request(url, headers={**UA, **(headers or {})}), timeout=timeout)
    host = urlsplit(url).netloc
    for _ in range(8):
        req = urllib.request.Request(url, headers={**UA, **(headers or {})})
        try:
            r = urllib.request.urlopen(req, timeout=timeout)
            return r
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                nxt = e.headers.get("Location")
                if not nxt:
                    raise
                url = urllib.parse.urljoin(url, nxt)
                nh = urlsplit(url).netloc
                headers = dict(headers)
                if nh != host:
                    headers.pop("Authorization", None)
                host = nh
                continue
            raise
    raise RuntimeError("too many redirects")


class Store:
    def __init__(self, root, dataset):
        self.dir = Path(root) / dataset
        self.dir.mkdir(parents=True, exist_ok=True)
        self.state_path = self.dir / STATE_NAME
        self.state = {"dataset": dataset, "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "files": {}, "members": {}}
        if self.state_path.exists():
            try:
                self.state = json.loads(self.state_path.read_text(encoding="utf-8"))
            except Exception:
                pass

    def save(self):
        tmp = self.state_path.with_name(self.state_path.name + ".tmp")
        tmp.write_text(json.dumps(self.state, indent=1, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, self.state_path)


def download_file(url, dest, expected=None, token=None, resumes=0, retries=3):
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    meta_path = dest.with_name(dest.name + ".part.json")
    meta = {}
    if meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            meta = {}
    expected = expected or {}
    if dest.exists():
        size_ok = not expected.get("byteSize") or dest.stat().st_size == expected["byteSize"]
        if size_ok:
            if expected.get("sha256"):
                got = sha256_file(dest)
                if got != expected["sha256"]:
                    log(f"[reuse] {dest.name} SHA mismatch, refetching")
                else:
                    log(f"[reuse] {dest.name} verified ({dest.stat().st_size} B)")
                    return {"status": "verified-reuse", "path": str(dest), "bytes": dest.stat().st_size}
            else:
                log(f"[reuse] {dest.name} size ok ({dest.stat().st_size} B)")
                return {"status": "size-reuse", "path": str(dest), "bytes": dest.stat().st_size}
    headers = {}
    if token:
        headers["Authorization"] = "Bearer " + token
    have = part.stat().st_size if part.exists() and meta.get("url") == url else 0
    attempt = 0
    while True:
        attempt += 1
        try:
            if have:
                headers["Range"] = f"bytes={have}-"
            r = open_with_auth(url, headers)
            status = getattr(r, "status", 200)
            if status == 200:
                if have:
                    log("[restart] server ignored Range; restarting full download")
                    have = 0
                total = int(r.headers.get("Content-Length") or 0)
                mode = "wb"
            elif status == 206:
                cr = r.headers.get("Content-Range") or ""
                m = re.match(r"bytes (\d+)-(\d+)/(\d+|\*)", cr)
                if not m or int(m.group(1)) != have:
                    raise RuntimeError(f"bad Content-Range {cr} for offset {have}")
                total = int(m.group(3)) if m.group(3) != "*" else 0
                mode = "ab"
            elif status == 416:
                size = int((r.headers.get("Content-Range") or "bytes */0").split("/")[-1] or 0)
                if size and part.exists() and part.stat().st_size == size:
                    os.replace(part, dest)
                    log(f"[complete] {dest.name} already complete via 416")
                    return {"status": "complete-416", "path": str(dest), "bytes": size}
                have = 0
                continue
            else:
                raise RuntimeError(f"HTTP {status}")
            meta.update({"url": url, "expected": expected.get("byteSize"), "etag": r.headers.get("ETag"),
                         "lastModified": r.headers.get("Last-Modified")})
            meta_path.write_text(json.dumps(meta, indent=1), encoding="utf-8")
            with open(part, mode) as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
                    have += len(chunk)
                    if total and have % (32 << 20) < (1 << 20):
                        log(f"[dl] {dest.name} {have}/{total} ({have*100//total}%)")
            r.close()
            if total and part.stat().st_size != total:
                raise RuntimeError(f"incomplete {part.stat().st_size}/{total}")
            if expected.get("sha256"):
                got = sha256_file(part)
                if got != expected["sha256"]:
                    part.unlink(missing_ok=True)
                    raise RuntimeError(f"SHA mismatch {got}")
            os.replace(part, dest)
            meta_path.unlink(missing_ok=True)
            log(f"[done] {dest.name} {dest.stat().st_size} B")
            return {"status": "downloaded", "path": str(dest), "bytes": dest.stat().st_size}
        except urllib.error.HTTPError as e:
            if e.code == 429:
                wait = float(e.headers.get("Retry-After") or 5)
                log(f"[429] waiting {wait}s"); time.sleep(wait); continue
            if e.code in (401, 403):
                return {"status": "failed-auth", "url": url.split("?")[0], "error": f"HTTP {e.code} (token required)"}
            if attempt > retries:
                return {"status": "failed", "url": url.split("?")[0], "error": str(e)}
            log(f"[retry {attempt}] {e}"); time.sleep(2 * attempt)
        except Exception as e:
            if attempt > retries:
                return {"status": "failed", "url": url.split("?")[0], "error": str(e)}
            log(f"[retry {attempt}] {e}"); time.sleep(2 * attempt)


def zip_member(url, entry, dest, token=None, retries=3):
    """Read one ZIP member by its central-directory entry via Range."""
    dest = Path(dest); dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size == entry.get("size"):
        return {"status": "reuse", "path": str(dest), "bytes": dest.stat().st_size, "sha256": sha256_file(dest)}
    start = entry["offset"]
    end = start + 30 + len(entry["name"].encode()) + entry.get("compressed_size", 0) + 512
    headers = {"Range": f"bytes={start}-{end}", "Accept-Encoding": "identity"}
    if token:
        headers["Authorization"] = "Bearer " + token
    for attempt in range(1, retries + 1):
        try:
            r = open_with_auth(url, headers)
            if getattr(r, "status", 200) != 206:
                raise RuntimeError("no 206")
            cr = r.headers.get("Content-Range") or ""
            m = re.match(r"bytes (\d+)-(\d+)/(\d+|\*)", cr)
            if not m or int(m.group(1)) != start:
                raise RuntimeError(f"bad Content-Range {cr}")
            p = r.read()
            fields = struct.unpack_from("<IHHHHHIIIHH", p, 0)
            if fields[0] != 0x04034B50:
                raise RuntimeError("bad local header")
            name_len, extra_len = fields[-2:]
            body = 30 + name_len + extra_len
            comp = p[body:body + entry["compressed_size"]]
            data = zlib.decompress(comp, -15) if entry.get("compression") == 8 else comp
            if len(data) != entry["size"] or (zlib.crc32(data) & 0xffffffff) != entry["crc32"]:
                raise RuntimeError("crc/size mismatch")
            tmp = dest.with_name(dest.name + ".tmp")
            tmp.write_bytes(data)
            os.replace(tmp, dest)
            return {"status": "extracted", "path": str(dest), "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        except urllib.error.HTTPError as e:
            if e.code == 429:
                time.sleep(float(e.headers.get("Retry-After") or 5)); continue
            last = f"HTTP {e.code}"
        except Exception as e:
            last = str(e)
        time.sleep(2 * attempt)
    return {"status": "failed", "member": entry.get("name"), "error": last}


def dryad_file(ident):
    return f"https://datadryad.org/api/v2/files/{ident}/download"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-root", default="D:/fishfish/validation-data")
    ap.add_argument("--dataset", required=True, choices=["killifish", "fishvis", "rockfish-photos", "zenodo"])
    ap.add_argument("--subset", default=None)
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--members", nargs="*", default=None, help="explicit ZIP member names")
    ap.add_argument("--status-file", default=None)
    args = ap.parse_args()
    token = os.environ.get("DRYAD_ACCESS_TOKEN") or None
    store = Store(args.data_root, args.dataset)
    planned, results = [], []

    if args.dataset == "killifish":
        csvs = {
            "PredatorCueTrials2ndGenFish.csv": (3967942, 6695, "34c17f0fd13778d1f71a8b57fd51dcf95dc3b77427462c4f8cd78e0558e2df0b"),
            "PredatorCueTrialsWildFish.csv": (3967943, 33926, "2482aaf100bf1ae4ad91e1d5bb390cf1a4f07f8b70a3c59b8ffcf28c30f37f6a"),
            "README.md": (3967944, 4194, "05cfdb45378255bf89005bd76653ee86369b7b61dc31c0b988e926ef7aad07c6"),
        }
        for name, (fid, size, sha) in csvs.items():
            planned.append({"kind": "file", "name": name, "url": dryad_file(fid), "dest": store.dir / name, "byteSize": size, "sha256": sha})
        if args.subset == "r5-smoke":
            six = ["AMHP2pre.MP4", "AMHP2post.MP4", "AMKO2pre.MP4", "AMKO2post.MP4", "APHP12pre.MP4", "APHP12post.MP4"]
            planned.append({"kind": "zip-plan", "name": "Predator_Cue_Videos_Sample.zip", "url": dryad_file(3967941),
                            "members": six, "note": "14 GB ZIP; member ranges require a local central-directory index built once from the ZIP tail"})
    elif args.dataset == "fishvis":
        idx_path = store.dir / "image-zip-index.json"
        base = "https://zenodo-rdm.web.cern.ch/api/records/21682300/files/images-2mp-rectified.zip/content"
        if idx_path.exists():
            idx = json.loads(idx_path.read_text(encoding="utf-8"))
            by = {e["name"]: e for e in idx.get("entries", [])}
            names = args.members or [n for n in by if n.startswith("rectified/")][:5]
            for n in names:
                if n in by:
                    planned.append({"kind": "member", "name": n, "url": base, "entry": by[n], "dest": store.dir / "members" / n})
    elif args.dataset == "zenodo":
        base = "https://zenodo.org/api/records/21682300/files/"
        for name in (args.members or ["README.txt", "CHANGELOG.txt"]):
            planned.append({"kind": "file", "name": name, "url": base + name + "/content", "dest": store.dir / name})
    else:  # rockfish-photos
        roster = {
            "20150630_BY_Bucket1_DSC_0341.jpg": "DSC_0341 (2)",
            "20150630_BY_Bucket1_DSC_0343.jpg": "DSC_0343 (2)",
            "20150710_CQ_Bucket1_DSC_0010.jpg": "DSC_0010",
            "20150710_CQ_Bucket1_DSC_0014.jpg": "DSC_0014 (2)",
            "20150710_CQ_Bucket1_DSC_0019.jpg": "DSC_0019 (2)",
            "20150710_CQ_Bucket1_DSC_0021.jpg": "DSC_0021 (2)",
        }
        planned.append({"kind": "zip-plan", "name": "Rockfish_Photos.zip", "url": dryad_file(645291), "members": roster,
                        "note": "8.44 GB ZIP; needs the central directory index before ranged member reads"})

    log(f"planned {len(planned)} item(s) for {args.dataset}")
    if args.dry_run:
        for p in planned:
            log("  " + json.dumps({k: (str(v) if isinstance(v, Path) else v) for k, v in p.items() if k != "entry"}, ensure_ascii=False))
        return 0

    for p in planned:
        if p["kind"] == "file":
            res = download_file(p["url"], p["dest"], {"byteSize": p.get("byteSize"), "sha256": p.get("sha256")}, token)
        elif p["kind"] == "member":
            res = zip_member(p["url"], p["entry"], p["dest"], token)
        else:
            res = {"status": "blocked", "note": p.get("note"), "url": p["url"]}
        res["name"] = p["name"]; res["url"] = p["url"]
        results.append(res)
        store.state["files" if p["kind"] == "file" else "members"][p["name"]] = {k: v for k, v in res.items() if k != "path"}
        store.save()
        log(f"  {p['name']}: {res['status']}" + (" — " + str(res.get("error", "")) if res.get("error") else ""))

    counts = {}
    for r in results:
        counts[r["status"]] = counts.get(r["status"], 0) + 1
    summary = {"dataset": args.dataset, "subset": args.subset, "planned": len(planned),
               "downloaded": counts.get("downloaded", 0), "verified": counts.get("verified-reuse", 0) + counts.get("size-reuse", 0) + counts.get("reuse", 0) + counts.get("extracted", 0),
               "failed": counts.get("failed", 0) + counts.get("failed-auth", 0), "blocked": counts.get("blocked", 0),
               "statuses": counts, "nextCommand": sys.argv[0] + " " + " ".join(sys.argv[1:])}
    store.state["lastRun"] = summary; store.save()
    if args.status_file:
        Path(args.status_file).write_text(json.dumps(summary, indent=1, ensure_ascii=False), encoding="utf-8")
    log(json.dumps(summary, ensure_ascii=False))
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
