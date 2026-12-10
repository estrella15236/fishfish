"""Stage 2 / R1: Killifish individual-grouped blind plan / import check.

The CSV pairing is available; the 14.02 GB video ZIP is not.  This script
creates the pre/post same-individual groups and a deterministic 5-fold split
before any video is seen.  When videos are supplied it prints the exact
inputs for the measurement stage; it never reads the CSV at inference time.
"""
from __future__ import annotations
import argparse, json, hashlib
from pathlib import Path

ROOT = Path("D:/fishfish")
RAW = ROOT / "validation-data" / "killifish"
PUB = ROOT / "claude-track" / "site" / "validation" / "stage2_r1"
PAIR = ROOT / "runs" / "stage2_r1" / "fishvis" / "killifish-pairing.json"
if not PAIR.exists():
    PAIR = ROOT / "claude-track" / "site" / "validation" / "r5" / "killifish-pairing.json"


def fold_of(name: str, k: int = 5) -> int:
    return int(hashlib.sha256(name.lower().encode()).hexdigest(), 16) % k


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check-only", action="store_true")
    ap.add_argument("--pilot", action="store_true")
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    pair = json.load(open(PAIR, encoding="utf-8"))
    lab = pair.get("lab_table", {})
    wild = pair.get("wild_table", {})
    individuals = []
    for table, kind in ((lab, "lab"), (wild, "wild")):
        for name, v in table.items():
            individuals.append({
                "name": name, "kind": kind, "fold": fold_of(name),
                "trials": v.get("trials", []), "tl_mm": v.get("tl_mm", []),
                "weight_g": v.get("weight_g", []),
                "pre": f"{name.upper()}pre.MP4", "post": f"{name.upper()}post.MP4",
            })
    folds = {str(k): [x["name"] for x in individuals if x["fold"] == k] for k in range(5)}
    videos = sorted((RAW / "videos").glob("*.MP4")) + sorted((RAW / "videos").glob("*.mp4"))
    status = {
        "dataset": "Killifish predator-cue mirror assay",
        "pairingFile": str(PAIR),
        "individuals": len(individuals),
        "lab": len(lab), "wild": len(wild),
        "folds": folds,
        "videosPresent": len(videos),
        "videos": [v.name for v in videos[:12]],
        "status": "ready" if len(videos) >= 6 else "blocked_missing_video",
        "required": {
            "file": "Predator_Cue_Videos_Sample.zip",
            "bytes": 14019213456,
            "sha256": "e89dae6396b54438c322e1e809089a4d14883f0b6027b7923faeae98aafe9667",
            "target": str(RAW / "incoming"),
            "command": "python site/tools/stage2_r1.py prepare --dataset killifish --pilot",
        },
        "protocol": "pre/post of the same Name are always in the same fold; every fold refits the camera-specific length mapping and LWR; the test fold is never used for fitting. First pass is 6 videos / 3 individuals if only the pilot subset is available.",
    }
    PUB.mkdir(parents=True, exist_ok=True)
    (PUB / "killifish-blind-plan.json").write_text(json.dumps(status, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(status, ensure_ascii=False, indent=1))
    return 0 if status["status"] == "ready" else 0


if __name__ == "__main__":
    raise SystemExit(main())
