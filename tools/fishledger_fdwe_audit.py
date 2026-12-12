"""P1 FDWE split, denominator, model and protocol audit."""
from __future__ import annotations
import hashlib
import json
from pathlib import Path

BASE = Path("D:/fishfish/validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset")
SITE = Path("D:/fishfish/claude-track/site")
OUT = SITE / "validation/fishledger/fdwe-audit.json"
NAMES = ["plaice", "common_sole", "brill", "grey_gurnard", "turbot", "dab", "starry_ray", "whiting", "lesser_spotted_dogfish"]


def sha(p: Path):
    h = hashlib.sha256()
    with p.open("rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def audit_split(split):
    labels = sorted((BASE / "labels" / split).glob("*.txt"))
    images = sorted((BASE / "images" / split).glob("*.png"))
    inst = 0; cls = {}; occ = {}; weight_sum = 0.0
    for f in labels:
        for line in f.read_text(encoding="utf-8").splitlines():
            p = line.split()
            if len(p) < 7:
                continue
            inst += 1; cls[p[0]] = cls.get(p[0], 0) + 1; occ[p[6]] = occ.get(p[6], 0) + 1
            weight_sum += float(p[5])
    label_hash = hashlib.sha256()
    for f in labels:
        label_hash.update(f.name.encode()); label_hash.update(sha(f).encode())
    return {"images": len(images), "labels": len(labels), "instances": inst,
            "classInstances": cls, "occlusionInstances": occ, "meanWeightKg": weight_sum / inst if inst else None,
            "labelHash": label_hash.hexdigest()}


def main():
    manifest = json.loads((SITE / "models/model-manifest.json").read_text(encoding="utf-8"))
    heads_text = (SITE / "fdwe-heads.js").read_text(encoding="utf-8")
    hi = heads_text.index("=", heads_text.index("window.FISHFISH_FDWE_HEADS")) + 1
    heads = json.JSONDecoder().raw_decode(heads_text[hi:].lstrip())[0]
    splits = {s: audit_split(s) for s in ["train", "val", "test"]}
    ckpt = BASE / "yolov5_regression_weights/Detection-Weight2.pt"
    author = {"path": str(ckpt), "exists": ckpt.exists(), "sha256": sha(ckpt) if ckpt.exists() else None,
              "size": ckpt.stat().st_size if ckpt.exists() else None}
    try:
        import torch
        torch.load(ckpt, map_location="cpu", weights_only=True)
        author["weightsOnlyLoad"] = "ok"
    except Exception as e:
        author["weightsOnlyLoad"] = "failed"
        author["errorType"] = type(e).__name__
        author["errorHead"] = str(e)[:240]
        author["compatibleWithDeployedPipeline"] = False
        author["decision"] = "Use the project end-to-end baseline; do not claim reproduction of the authors' checkpoint."
    baseline = json.loads((SITE / "validation/fdwe-e2e-live-test-conf025.json").read_text(encoding="utf-8"))["summary"]
    out = {
        "schemaVersion": "fishledger-fdwe-audit-v1",
        "dataset": {"name": "FDWE", "version": "v3 / official split",
                    "doi": "10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3",
                    "paperDoi": "10.1093/icesjms/fsad118", "license": "CC BY 4.0",
                    "root": str(BASE), "classNames": NAMES,
                    "labelFormat": "class cx cy w h weight_kg occlusion_category",
                    "persistentIndividualIds": False,
                    "denominatorCaveat": "197 is the number of annotated test instances, not 197 verified independent biological individuals."},
        "splits": splits,
        "expected": {"images": {"train": 783, "val": 204, "test": 99},
                     "instances": {"train": 1595, "val": 424, "test": 197}},
        "verification": {
            "imageCountsMatch": all(splits[s]["images"] == {"train": 783, "val": 204, "test": 99}[s] for s in splits),
            "instanceCountsMatch": all(splits[s]["instances"] == {"train": 1595, "val": 424, "test": 197}[s] for s in splits),
            "testDenominator": splits["test"]["instances"],
        },
        "heads": {"id": heads["modelVersion"], "acceptThreshold": heads.get("acceptThreshold"),
                  "interval": heads.get("interval"), "speciesHead": [len(heads["speciesHead"]["coef"]), len(heads["speciesHead"]["coef"][0])],
                  "weightHeadFeatures": heads["weightHead"].get("features")},
        "models": {k: {"id": v.get("modelId"), "sha256": v.get("sha256")}
                   for k, v in manifest["models"].items() if k in ("detector", "classifier")},
        "authorCheckpoint": author,
        "authorReference": {"maeG": 29.74, "mape": 0.2378,
                            "caveat": "Protocol differs: matching rule, label handling and averaging must be compared explicitly."},
        "projectBaseline": {"policy": "Fishial detector + Fishial classifier + FDWE linear heads; test once",
                            "metrics": baseline},
        "protocol": {"matching": "one-to-one greedy IoU>=0.5, evaluation only", "truthInInference": False,
                     "qualityPolicy": "validation-selected thresholds frozen; test only executes"},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"verification": out["verification"], "author": author.get("decision"),
                      "baseline": {k: baseline[k] for k in ["n_gt", "n_matched", "weight_mae_matched_g", "weight_mape_matched", "accepted_n", "accepted_precision_matched"]}}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
