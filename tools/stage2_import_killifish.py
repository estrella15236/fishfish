"""Stage 2 / R1: Killifish video import/pairing.

The 14.02 GB Dryad ZIP is not available without an authenticated account.
This script is ready for the team-provided file; it never asks for credentials.
"""
from __future__ import annotations
import argparse, csv, json, zipfile, hashlib
from pathlib import Path

ROOT = Path("D:/fishfish")
RAW = ROOT / "validation-data" / "killifish"
INCOMING = RAW / "incoming"
PUB = ROOT / "claude-track" / "site" / "validation" / "stage2_r1"
MINIMAL = ["AMHP2pre.MP4", "AMHP2post.MP4", "AMKO2pre.MP4", "AMKO2post.MP4",
           "APHP12pre.MP4", "APHP12post.MP4"]
ZIP_NAME = "Predator_Cue_Videos_Sample.zip"
ZIP_BYTES = 14019213456
ZIP_SHA = "e89dae6396b54438c322e1e809089a4d14883f0b6027b7923faeae98aafe9667"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check-only", action="store_true")
    ap.add_argument("--pilot", action="store_true")
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    INCOMING.mkdir(parents=True, exist_ok=True)
    z = INCOMING / ZIP_NAME
    if not z.exists() and (RAW / ZIP_NAME).exists():
        z = RAW / ZIP_NAME
    status = {"zip": str(z), "exists": z.exists(), "expectedBytes": ZIP_BYTES}
    if not z.exists():
        status.update({"status": "blocked", "reason": "missing 14.02 GB Dryad ZIP",
                       "recover": f"download {ZIP_NAME} from https://datadryad.org/dataset/doi%3A10.5061/dryad.xwdbrv1pt to {INCOMING}"})
        (PUB / "killifish-status.json").write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
        print(json.dumps(status, ensure_ascii=False, indent=1))
        return 0
    status["bytes"] = z.stat().st_size
    if z.stat().st_size != ZIP_BYTES:
        status.update({"status": "size_mismatch", "expected": ZIP_BYTES})
        (PUB / "killifish-status.json").write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
        print(json.dumps(status, ensure_ascii=False, indent=1)); return 1
    if args.check_only:
        print(json.dumps(status, ensure_ascii=False, indent=1)); return 0
    status["sha256"] = sha256(z)
    if status["sha256"] != ZIP_SHA:
        status.update({"status": "sha_mismatch", "expectedSha256": ZIP_SHA})
        (PUB / "killifish-status.json").write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
        print(json.dumps(status, ensure_ascii=False, indent=1)); return 1
    names = [n for n in zipfile.ZipFile(z).namelist() if n.upper().endswith(".MP4")]
    selected = MINIMAL if args.pilot else names
    out = RAW / "videos"; out.mkdir(exist_ok=True)
    with zipfile.ZipFile(z) as zf:
        for n in selected:
            base = Path(n).name
            if not (out / base).exists():
                with zf.open(n) as src, open(out / base, "wb") as dst:
                    dst.write(src.read())
    status.update({"status": "ok", "videos": [Path(n).name for n in selected], "n": len(selected)})
    (PUB / "killifish-status.json").write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(status, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
