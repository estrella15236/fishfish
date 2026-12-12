"""Build cached FDWE observations for offline policy evaluation.

Inputs are the actual e2e predictions from tools/fdwe_e2e_live.py.  Reading and
matching go through tools/fishledger_fdwe_core.py so this builder, the single
record builder and the live pipeline share one protocol.

The builder adds automatic image-quality facts (whole-image Laplacian variance,
bbox edge margin) and attaches ground-truth metadata only for evaluation.  No
truth field enters the contract facts used by the policy.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fishledger_fdwe_core as core

SITE = Path(__file__).resolve().parents[1]
OUT = SITE / "validation/fishledger"


def sharpness(path: Path) -> float:
    im = cv2.imread(str(path))
    if im is None:
        raise SystemExit(f"cannot read image {path}")
    return float(cv2.Laplacian(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())


def build(split: str) -> dict:
    heads = core.read_heads()
    data = core.load_predictions(split)
    observations: list[dict] = []
    ground_truth: list[dict] = []
    sharp_cache: dict[str, float] = {}
    stats = {"images": 0, "instances": 0, "predictions": 0, "matched": 0,
             "duplicatePredictions": 0, "predictionsMissingBox": 0}
    instance_by_img: dict[str, int] = {}

    for batch in data["batches"]:
        img = batch["img"]
        stem = Path(img).stem
        stats["images"] += 1
        gt = core.read_labels(split, stem, heads)
        stats["instances"] += len(gt)
        instance_by_img[img] = len(gt)
        for g in gt:
            ground_truth.append({"img": img, "id": g["id"], "species": g["species"],
                                 "occlusion": g["occlusion"], "weightG": g["weightG"],
                                 "box": g["box"], "labelLine": g["labelLine"]})
        if img not in sharp_cache:
            sharp_cache[img] = sharpness(core.FDWE_BASE / "images" / split / img)
        sharp = sharp_cache[img]

        preds = []
        for idx, f in enumerate(batch["fishes"]):
            preds.append({"index": idx, "bbox": f["bbox"], "score": float(f["score"]),
                          "species": f["species"], "speciesProb": float(f["speciesProb"]),
                          "estW": float(f["estW"]), "accepted": bool(f.get("accepted")),
                          "estWLo": f.get("lo"), "estWHi": f.get("hi")})
        if batch.get("n_gt") is not None:
            if len(gt) != batch["n_gt"]:
                raise SystemExit(f"{img}: label count {len(gt)} != saved n_gt {batch['n_gt']}")
        rows = core.match_predictions(preds, gt)
        stats["predictions"] += len(rows)

        for row in rows:
            pred, g = row["pred"], row["gt"]
            x1, y1, x2, y2 = pred["bbox"]
            box = [float(x1), float(y1), float(x2), float(y2)]
            if len(box) != 4:
                stats["predictionsMissingBox"] += 1
            edge = float(min(x1, y1, core.IMAGE_SIZE - x2, core.IMAGE_SIZE - y2))
            pid = f"pred:{stem}:{pred['index']}"
            eid = g["id"] if g else pid
            if g:
                stats["matched"] += 1
            if row["duplicate"]:
                stats["duplicatePredictions"] += 1
            checks = {
                "domainMatch": {"value": True, "source": "fdwe domain"},
                "speciesInDomain": {"value": pred["species"] in heads["speciesNames"], "source": "species head label set"},
                "detectorScore": {"value": pred["score"], "source": "detector post-NMS score"},
                "speciesProb": {"value": pred["speciesProb"], "source": "species head softmax"},
                "speciesAccepted": {"value": pred["accepted"], "source": f"accept threshold {heads.get('acceptThreshold', 0.8)}"},
                "imageValid": {"value": True, "source": "decoded 1280x1280 image"},
                "bboxValid": {"value": bool(x2 > x1 and y2 > y1), "source": "bbox geometry"},
                "sharpness": {"value": sharp, "source": "whole-image Laplacian variance (grayscale, CV_64F)"},
                "edgeMarginPx": {"value": edge, "source": "min distance from bbox to image boundary, px"},
                "completeness": {"value": None, "source": "mask completeness not evaluated for FDWE"},
                "requiresScale": {"value": False, "source": "FDWE direct regression needs no physical scale"},
                "methodKnown": {"value": True, "source": "deployed FDWE heads"},
            }
            observations.append({
                "id": pid,
                "entityId": eid,
                "referenceId": g["id"] if g else None,
                "observationType": "weight",
                "evidenceSource": "regression",
                "value": pred["estW"],
                "unit": "g",
                "method": heads["modelVersion"],
                "methodVersion": heads["modelVersion"],
                "dedupeKey": pid,
                "facts": {k: v["value"] for k, v in checks.items()},
                "checks": checks,
                "dependsOn": [],
                "meta": {
                    "img": img,
                    "predIndex": pred["index"],
                    "species": pred["species"],
                    "matched": bool(g),
                    "iou": row["iou"],
                    "trueSpecies": g["species"] if g else None,
                    "trueW": g["weightG"] if g else None,
                    "occlusion": g["occlusion"] if g else None,
                    "box": box,
                    "duplicatePrediction": bool(row["duplicate"]),
                    "intervalG": [pred["estWLo"], pred["estWHi"]] if pred["estWLo"] is not None else None,
                },
                "evidenceRef": f"{data['_path']}#{img}/pred/{pred['index']}",
            })

    return {
        "schemaVersion": "fishledger-fdwe-observations-v2",
        "split": split,
        "dataset": "FDWE",
        "datasetVersion": "FDWE v3",
        "datasetDoi": "10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3",
        "denominator": stats["instances"],
        "images": stats["images"],
        "observations": observations,
        "groundTruth": ground_truth,
        "stats": stats,
        "provenance": {
            "source": data["_path"],
            "sourceSha256": data["_sha256"],
            "labels": "official FDWE labels/<split>/*.txt; weight kg -> g",
            "matching": "descending score, stable ties, greedy unused GT max IoU, IoU >= 0.50",
            "thresholds": {"detectorConfidence": core.DET_CONF, "nmsIou": core.NMS_IOU, "nmsCap": core.NMS_CAP},
            "truthUsage": "Ground-truth fields are evaluation metadata only and never enter contract facts.",
        },
    }


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for split in ["val", "test"]:
        obj = build(split)
        path = OUT / f"fdwe-observations-{split}.json"
        path.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
        print(split, obj["images"], obj["denominator"], len(obj["observations"]),
              obj["stats"], path, path.stat().st_size)


if __name__ == "__main__":
    main()
