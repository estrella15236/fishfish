"""Build cached FDWE observations for offline policy evaluation.

Inputs are the actual e2e predictions from tools/fdwe_e2e_live.py.  The builder
adds automatic image-quality facts (sharpness, bbox edge margin) and attaches
ground-truth metadata only for evaluation.  No truth field enters the contract
facts used by the policy.
"""
from __future__ import annotations
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np

SITE = Path("D:/fishfish/claude-track/site")
BASE = Path("D:/fishfish/validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset")
OUT = SITE / "validation/fishledger"
NAMES = ["plaice", "common_sole", "brill", "grey_gurnard", "turbot", "dab", "starry_ray", "whiting", "lesser_spotted_dogfish"]
HEADS = json.loads((SITE / "fdwe-heads.js").read_text(encoding="utf-8").split("=", 1)[1].strip().rstrip(";"))


def iou(a, b):
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1]); x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / (ua + 1e-9)


def gt_rows(img_stem):
    lf = BASE / "labels/test" / (img_stem + ".txt")
    # caller changes split by passing the path; kept generic below
    out = []
    for idx, line in enumerate(lf.read_text().splitlines()):
        p = line.split()
        if len(p) < 7:
            continue
        c = int(p[0]); cx, cy, w, h, wt = map(float, p[1:6])
        out.append({"idx": idx, "classId": c, "species": NAMES[c], "weightG": wt * 1000.0,
                    "occlusion": p[6],
                    "box": [(cx - w / 2) * 1280, (cy - h / 2) * 1280, (cx + w / 2) * 1280, (cy + h / 2) * 1280]})
    return out


def load_split(split):
    path = SITE / f"validation/fdwe-e2e-live-{split}-conf025.json"
    if not path.exists():
        raise SystemExit(f"missing {path}; run tools/fdwe_e2e_live.py for {split}")
    return json.loads(path.read_text(encoding="utf-8"))


def build(split):
    data = load_split(split)
    out = []
    sharp_cache = {}
    for batch in data["batches"]:
        img = batch["img"]
        if img not in sharp_cache:
            im = cv2.imread(str(BASE / "images" / split / img))
            sharp_cache[img] = float(cv2.Laplacian(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())
        gts = []
        lf = BASE / "labels" / split / (Path(img).stem + ".txt")
        if lf.exists():
            for idx, line in enumerate(lf.read_text().splitlines()):
                p = line.split()
                if len(p) < 7:
                    continue
                c = int(p[0]); cx, cy, w, h, wt = map(float, p[1:6])
                gts.append({"idx": idx, "classId": c, "species": NAMES[c], "weightG": wt * 1000.0,
                            "occlusion": p[6],
                            "box": [(cx - w / 2) * 1280, (cy - h / 2) * 1280, (cx + w / 2) * 1280, (cy + h / 2) * 1280]})
        for idx, f in enumerate(batch["fishes"]):
            x1, y1, x2, y2 = f["bbox"]
            best, bi = -1, -1
            for j, g in enumerate(gts):
                v = iou(f["bbox"], g["box"])
                if v > best:
                    best, bi = v, j
            matched = best >= 0.5
            g = gts[bi] if matched else None
            eid = f"gt:{Path(img).stem}:{g['idx']}" if matched else f"pred:{Path(img).stem}:{idx}"
            out.append({
                "id": f"pred:{Path(img).stem}:{idx}",
                "entityId": eid,
                "observationType": "weight",
                "evidenceSource": "regression",
                "value": f["estW"],
                "unit": "g",
                "method": HEADS["modelVersion"],
                "facts": {
                    "domainMatch": True,
                    "speciesInDomain": True,
                    "detectorScore": float(f["score"]),
                    "speciesProb": float(f["speciesProb"]),
                    "speciesAccepted": bool(f.get("accepted")),
                    "imageValid": True,
                    "bboxValid": x2 > x1 and y2 > y1,
                    "sharpness": sharp_cache[img],
                    "edgeMarginPx": float(min(x1, y1, 1280 - x2, 1280 - y2)),
                    "requiresScale": False
                },
                "meta": {
                    "img": img,
                    "predIndex": idx,
                    "species": f["species"],
                    "matched": matched,
                    "iou": best if matched else None,
                    "trueSpecies": g["species"] if g else None,
                    "trueW": g["weightG"] if g else None,
                    "occlusion": g["occlusion"] if g else None
                }
            })
    return {"schemaVersion": "fishledger-fdwe-observations-v1", "split": split,
            "dataset": "FDWE", "datasetDoi": "10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3",
            "denominator": sum(b["n_gt"] for b in data["batches"]),
            "images": len(data["batches"]), "observations": out,
            "provenance": {"source": f"validation/fdwe-e2e-live-{split}-conf025.json",
                           "note": "Predictions are actual detector+classifier+head outputs; truth metadata is evaluation-only."}}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for split in ["val", "test"]:
        obj = build(split)
        path = OUT / f"fdwe-observations-{split}.json"
        path.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
        print(split, obj["images"], obj["denominator"], len(obj["observations"]), path, path.stat().st_size)


if __name__ == "__main__":
    main()
