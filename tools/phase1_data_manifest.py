"""Phase 1 data manifest: clips, individuals, truth, splits and licences."""
from __future__ import annotations
import csv
import hashlib
import json
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V = SITE / "validation" / "phase1"
OUT = V / "data-manifest.json"
ROOT = SITE.parent.parent


def sha(p: Path):
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None


def size(p: Path):
    return p.stat().st_size if p.exists() else None


def main():
    gt = json.loads((V / "ground-truth.json").read_text(encoding="utf-8"))
    cap = json.loads((SITE / "assets/demo-videos/capture-manifest.json").read_text(encoding="utf-8"))
    kill = list(csv.DictReader((SITE / "validation/stage2_r1/killifish-eval.csv").open(encoding="utf-8")))
    indiv = [{
        "individualId": r["individual"],
        "fold": int(r["fold"]),
        "species": "Killifish (pre/post lab population)",
        "lengthTruthMm": float(r["tl_mm_true"]) if r.get("tl_mm_true") else None,
        "weightTruthG": float(r["weight_g_true"]) if r.get("weight_g_true") else None,
        "split": "grouped_fold_" + r["fold"],
    } for r in kill]
    upload = ROOT / "runs/stage2_r1/fishvis/upload-test.mp4"
    upload30 = ROOT / "runs/stage2_r1/fishvis/upload-test-30s.mp4"
    out = {
        "schemaVersion": "phase1-data-manifest-v1",
        "generatedBy": "tools/phase1_data_manifest.py",
        "policy": "Large archives stay outside the public repo; this manifest records identity, hashes, truth fields and splits.",
        "clips": [
            {
                "videoId": "fishvis-upload-test-840-919",
                "path": str(upload),
                "source": "FishVIS v1.02 run_01 batch_04 window 840-919",
                "license": "FishVIS v1.02 dataset terms",
                "contentHash": "sha256:" + sha(upload) if sha(upload) else "sha256:31eb2e0c4d3e5641d89fc226e94affbca92c6c08778a075ec75435304aab8e61",
                "byteSize": size(upload),
                "captureSession": "fishvis-v102-run01-batch04-840-919",
                "scaleOrProfile": "fishvis-v102-rectified (678x542 reference)",
                "split": "dev_demo",
                "annotationSource": gt["annotationSource"],
                "individuals": len(gt["objects"]),
                "hasLengthTruth": True,
                "hasWeightTruth": False,
                "regression": True,
            },
            {
                "videoId": "fishvis-b02-840-10s",
                "path": "assets/demo-videos/fishvis-b02-840-10s.mp4",
                "source": "FishVIS v1.02 demo clip",
                "license": "FishVIS v1.02 dataset terms",
                "contentHash": cap["media"]["fishvis-b02-840-10s"]["contentHash"],
                "captureSession": cap["media"]["fishvis-b02-840-10s"]["captureSession"],
                "scaleOrProfile": "fishvis-v102-rectified",
                "split": "dev_demo",
                "annotationSource": "official annotations (reference only)",
                "hasWeightTruth": False,
                "regression": True,
            },
            {
                "videoId": "fishvis-upload-test-30s",
                "path": str(upload30),
                "source": "FishVIS v1.02 extended window (30 s)",
                "license": "FishVIS v1.02 dataset terms",
                "contentHash": "sha256:" + sha(upload30) if sha(upload30) else None,
                "captureSession": "fishvis-v102-run01-batch04-extended",
                "scaleOrProfile": "fishvis-v102-rectified",
                "split": "candidate_unmapped",
                "annotationSource": "not audited per object; contains additional individuals",
                "hasWeightTruth": False,
                "regression": False,
                "selected": False,
            },
        ],
        "weightSet": {
            "datasetId": "killifish-predator-cue",
            "source": "Dryad doi:10.5061/dryad.xwdbrv1pt; Predator_Cue_Videos_Sample.zip",
            "license": "Dryad dataset terms",
            "nIndividuals": len(indiv),
            "splitProtocol": "5-fold grouped by individual; pilot 3 excluded",
            "individuals": indiv,
        },
        "splits": {
            "fishvisHead": {"train": "batch_01-02", "val": "batch_03", "testOnce": "batch_04"},
            "path": "validation/stage2_r1/split-manifest.json",
        },
        "unknownSpecies": {
            "protocol": "held-out classes outside the 10-class head; false acceptance reported separately",
            "testUnknownCount": 8,
            "source": "fishvis-heads.js unknown",
        },
        "entityToObject": gt["entityToObject"],
        "unmatchedEntityToObject": gt["unmatchedEntityToObject"],
        "dataCollectionTasks": json.loads((SITE / "handoff/phase1.json").read_text(encoding="utf-8"))["dataCollectionTasks"]
        if (SITE / "handoff/phase1.json").exists() else [],
    }
    (V / "data-manifest.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"clips": len(out["clips"]), "individuals": len(indiv), "truthSeen": bool(indiv[0]["weightTruthG"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
