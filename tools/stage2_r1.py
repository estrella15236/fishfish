"""Stage 2 / R1 unified entry point.

Examples (from D:/fishfish):
  .venv-stage2/Scripts/python.exe site/tools/stage2_r1.py audit --check-only
  .venv-stage2/Scripts/python.exe site/tools/stage2_r1.py prepare --dataset fishvis
  .venv-stage2/Scripts/python.exe site/tools/stage2_r1.py prepare --dataset killifish --pilot
  .venv-stage2/Scripts/python.exe site/tools/stage2_r1.py train --task length --seed 42
  .venv-stage2/Scripts/python.exe site/tools/stage2_r1.py train --task species --seed 42
  .venv-stage2/Scripts/python.exe site/tools/stage2_r1.py evaluate --frozen
"""
from __future__ import annotations
import argparse, json, subprocess, sys, time
from pathlib import Path

ROOT = Path("D:/fishfish")
SITE = ROOT / "claude-track" / "site"
RUN = ROOT / "runs" / "stage2_r1"
PUB = SITE / "validation" / "stage2_r1"
PY = ROOT / ".venv-stage2" / "Scripts" / "python.exe"


def run(cmd):
    t0 = time.time()
    print("+", " ".join(str(x) for x in cmd), flush=True)
    r = subprocess.run([str(x) for x in cmd], cwd=str(ROOT))
    print("exit", r.returncode, "sec", round(time.time() - t0, 1), flush=True)
    return r.returncode


def audit(check_only=False):
    items = {
        "fishvis_images": ROOT / "validation-data/fishvis/images-2mp-rectified.zip.part",
        "fishvis_annotations": ROOT / "validation-data/fishvis/annotations-2mp-rectified.zip.part",
        "fishvis_logits": ROOT / "validation-data/fishvis/fishvis-logits-full.npz",
        "killifish_csv": ROOT / "validation-data/killifish/PredatorCueTrials2ndGenFish.csv",
        "killifish_video": ROOT / "validation-data/killifish/incoming/Predator_Cue_Videos_Sample.zip",
        "rockfish_measurements": ROOT / "validation-data/rockfish/Fish_Measurement_Data_Final.csv",
        "fdwe_dataset": ROOT / "validation-data/fdwe",
    }
    out = {k: {"path": str(v), "exists": v.exists(), "bytes": v.stat().st_size if v.exists() else None} for k, v in items.items()}
    (RUN / "audit.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(out, indent=1))
    if check_only:
        print("CHECK ONLY: no training, no downloads")
    return 0 if out["fishvis_images"]["exists"] else 1


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("audit"); a.add_argument("--check-only", action="store_true")
    p = sub.add_parser("prepare"); p.add_argument("--dataset", required=True); p.add_argument("--pilot", action="store_true"); p.add_argument("--all", action="store_true")
    t = sub.add_parser("train"); t.add_argument("--task", choices=["length", "species", "weight"], required=True); t.add_argument("--seed", type=int, default=42)
    e = sub.add_parser("export"); e.add_argument("--selected", action="store_true")
    ev = sub.add_parser("evaluate"); ev.add_argument("--frozen", action="store_true")
    oc = sub.add_parser("optimize-coverage")
    args = ap.parse_args()
    RUN.mkdir(parents=True, exist_ok=True); PUB.mkdir(parents=True, exist_ok=True)

    if args.cmd == "audit":
        return audit(args.check_only)
    if args.cmd == "prepare":
        if args.dataset == "fishvis":
            return run([PY, SITE / "tools/stage2_prepare_fishvis.py"])
        if args.dataset == "killifish":
            if not (ROOT / "validation-data/killifish/incoming/Predator_Cue_Videos_Sample.zip").exists() and not (ROOT / "validation-data/killifish/Predator_Cue_Videos_Sample.zip").exists():
                print("KILLIFISH BLOCKED: missing Predator_Cue_Videos_Sample.zip (14,019,213,456 B)")
                print("Place it at D:/fishfish/validation-data/killifish/incoming/ and rerun.")
                (PUB / "killifish-status.json").write_text(json.dumps({
                    "status": "blocked", "requiredFile": "Predator_Cue_Videos_Sample.zip",
                    "bytes": 14019213456, "url": "https://datadryad.org/dataset/doi%3A10.5061/dryad.xwdbrv1pt",
                    "command": "python site/tools/stage2_r1.py prepare --dataset killifish --pilot"
                }, ensure_ascii=False, indent=1), encoding="utf-8")
                return 0
            return run([PY, SITE / "tools/stage2_import_killifish.py", "--pilot" if args.pilot else "--all"])
        print("unknown dataset", args.dataset); return 2
    if args.cmd == "train":
        if args.task == "length":
            return run([PY, SITE / "tools/stage2_train_length.py"])
        if args.task == "species":
            return run([PY, SITE / "tools/stage2_train_species_logits.py"])
        if args.task == "weight":
            return run([PY, SITE / "tools/stage2_eval_weight.py"])
    if args.cmd == "export":
        print("selected heads already exported to site/fishvis-heads.js and site/fishvis-length.js")
        return 0
    if args.cmd == "optimize-coverage":
        return run([PY, SITE / "tools/stage2_optimize_coverage.py"])
    if args.cmd == "evaluate":
        rc1 = run([PY, SITE / "tools/stage2_eval_length_e2e.py"])
        rc2 = run([PY, SITE / "tools/stage2_eval_weight.py"])
        return rc1 or rc2
    return 2


if __name__ == "__main__":
    sys.exit(main())
