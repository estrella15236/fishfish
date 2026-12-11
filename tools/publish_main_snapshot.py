"""Publish the local HEAD tree to GitHub main via the Git Data API.

Remote main is an independent deployment snapshot; local history is preserved
locally.  Blob content is read from the Git object database (`HEAD:path`), so
remote text blobs match the local commit exactly (not the CRLF working tree).
Only paths whose blob SHA differs are uploaded.  The token is never printed.
"""
from __future__ import annotations
import base64
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx

REPO = "estrella15236/fishfish"
SITE = Path(__file__).resolve().parents[1]
API = "https://api.github.com"

TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
if not TOKEN:
    for p in [Path("D:/fishfish/github_token/github_token.txt"), Path("D:/fishfish/.github_token")]:
        if p.exists():
            TOKEN = p.read_text(encoding="utf-8").strip()
            break
if not TOKEN:
    print("no token"); sys.exit(2)
H = {"Authorization": f"Bearer {TOKEN}", "Accept": "application/vnd.github+json",
     "X-GitHub-Api-Version": "2022-11-28"}


def request(method, path, **kw):
    last = None
    for attempt in range(6):
        try:
            r = httpx.request(method, API + path, headers=H, timeout=180, **kw)
            if r.status_code >= 500:
                last = r
                print(method, path, r.status_code, "retry", attempt + 1, flush=True)
                time.sleep(1 + attempt)
                continue
            return r
        except Exception as e:
            last = e
            print(method, path, type(e).__name__, "retry", attempt + 1, flush=True)
            time.sleep(1 + attempt)
    if isinstance(last, Exception):
        raise last
    return last


def gh(method, path, **kw):
    r = request(method, path, **kw)
    if r.status_code >= 400:
        print(method, path, r.status_code, r.text[:400], flush=True)
        raise SystemExit(1)
    return r.json()


def git(*args) -> bytes:
    return subprocess.check_output(["git", *args], cwd=SITE)


def local_tree():
    out = git("ls-tree", "-r", "-z", "HEAD")
    tree = {}
    for rec in out.split(b"\0"):
        if not rec:
            continue
        meta, path = rec.split(b"\t", 1)
        mode, typ, sha = meta.decode().split()
        if typ == "blob":
            tree[path.decode("utf-8")] = {"mode": mode, "sha": sha}
    return tree


def main():
    me = request("GET", "/user")
    if me.status_code != 200:
        print("token invalid", me.status_code)
        return 2
    print("authenticated as", me.json().get("login"), flush=True)
    base = gh("GET", f"/repos/{REPO}/git/ref/heads/main")["object"]["sha"]
    base_commit = gh("GET", f"/repos/{REPO}/git/commits/{base}")
    base_tree = base_commit["tree"]["sha"]
    print("remote base", base, flush=True)
    remote = {}
    rt = gh("GET", f"/repos/{REPO}/git/trees/{base_tree}?recursive=1")
    for e in rt.get("tree", []):
        if e.get("type") == "blob":
            remote[e["path"]] = e["sha"]
    local = local_tree()
    head = git("rev-parse", "HEAD").decode().strip()
    branch = git("rev-parse", "--abbrev-ref", "HEAD").decode().strip()
    changed = [p for p, v in local.items() if remote.get(p) != v["sha"]]
    deleted = [p for p in remote if p not in local]
    print("local files", len(local), "remote files", len(remote), "changed", len(changed), "deleted", len(deleted), flush=True)
    entries = []
    total = 0
    for path in changed:
        data = git("cat-file", "blob", f"HEAD:{path}")
        total += len(data)
        b = gh("POST", f"/repos/{REPO}/git/blobs",
               json={"content": base64.b64encode(data).decode(), "encoding": "base64"})
        entries.append({"path": path, "mode": local[path]["mode"], "type": "blob", "sha": b["sha"]})
        print("blob", path, len(data), b["sha"][:10], flush=True)
    for path in deleted:
        entries.append({"path": path, "mode": "100644", "type": "blob", "sha": None})
        print("delete", path, flush=True)
    print("uploaded", len(changed), "bytes", total, "deleted", len(deleted), flush=True)
    tree = gh("POST", f"/repos/{REPO}/git/trees", json={"base_tree": base_tree, "tree": entries})
    msg = (
        "Phase 2A: 41 s coverage, interactive demo and evidence\n\n"
        "Published from local branch phase2a/coverage. Original 13 FishVIS individuals reach 11/13 (84.6%) "
        "with zero wrong-species weights and zero duplicate identities. Adds the interactive demo, "
        "official 41 s window, per-fish evidence, dual comparisons, parameter experiments, charts and handoff.\n\n"
        f"Local commit: {head}\n"
        f"Co-Authored-By: Claude Code <noreply@anthropic.com>"
    )
    commit = gh("POST", f"/repos/{REPO}/git/commits", json={"message": msg, "tree": tree["sha"], "parents": [base]})
    gh("PATCH", f"/repos/{REPO}/git/refs/heads/main", json={"sha": commit["sha"], "force": True})
    print("DEPLOYED", commit["sha"], flush=True)
    print("LOCAL", head, branch, flush=True)
    print("https://estrella15236.github.io/fishfish/phase2-demo.html", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
