"""Build one auditable FDWE record from a real image.

Runs the deployed Fishial detector + classifier + FDWE linear heads.  Ground
truth is used only to attach the measured reference and to match predictions; it
never enters detection, classification, or weight estimation.  Prediction
reading and matching go through tools/fishledger_fdwe_core.py.

Output:
  validation/fishledger/records/<image>.observations.json
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fishledger_fdwe_core as core

SITE = Path(__file__).resolve().parents[1]
OUT = SITE / "validation/fishledger/records"
DET = SITE / "models/fishial-det-fp16.onnx"
CLS = SITE / "models/fishial-cls-v9.2-fp16.onnx"
MANIFEST = SITE / "models/model-manifest.json"

CLS_SESSION = None
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def js_json(path: Path, var: str):
    text = path.read_text(encoding="utf-8")
    i = text.index("=", text.index("window." + var)) + 1
    return json.JSONDecoder().raw_decode(text[i:].lstrip())[0]


HEADS = js_json(SITE / "fdwe-heads.js", "FISHFISH_FDWE_HEADS")
NAMES = HEADS["speciesNames"]
SC = np.asarray(HEADS["speciesHead"]["coef"]); SB = np.asarray(HEADS["speciesHead"]["bias"])
WC = np.asarray(HEADS["weightHead"]["coef"]); WB = float(HEADS["weightHead"]["bias"])
TH = float(HEADS.get("acceptThreshold", 0.8)); Q = float(HEADS["interval"]["q90Log"])


def letterbox(img, size=640):
    h, w = img.shape[:2]
    r = min(size / w, size / h); nw, nh = int(round(w * r)), int(round(h * r))
    dw, dh = (size - nw) // 2, (size - nh) // 2
    canvas = np.full((size, size, 3), 114, np.uint8)
    canvas[dh:dh + nh, dw:dw + nw] = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
    return canvas, r, dw, dh


def nms(boxes, scores, thr=0.45, cap=10):
    order = np.argsort(-scores); keep = []
    while order.size and len(keep) < cap:
        i = order[0]; keep.append(i)
        xx1 = np.maximum(boxes[i, 0], boxes[order[1:], 0]); yy1 = np.maximum(boxes[i, 1], boxes[order[1:], 1])
        xx2 = np.minimum(boxes[i, 2], boxes[order[1:], 2]); yy2 = np.minimum(boxes[i, 3], boxes[order[1:], 3])
        inter = np.maximum(0, xx2 - xx1) * np.maximum(0, yy2 - yy1)
        ua = (boxes[i, 2] - boxes[i, 0]) * (boxes[i, 3] - boxes[i, 1]) + \
             (boxes[order[1:], 2] - boxes[order[1:], 0]) * (boxes[order[1:], 3] - boxes[order[1:], 1]) - inter
        order = order[1:][inter / (ua + 1e-9) <= thr]
    return np.array(keep, dtype=int)


def sharpness(img):
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(g, cv2.CV_64F).var())


def classify(img, box):
    x1, y1, x2, y2 = box
    bwid, bhe = x2 - x1, y2 - y1
    mw, mh = bwid * 0.04, bhe * 0.04
    X1 = max(0, int(x1 - mw)); Y1 = max(0, int(y1 - mh))
    X2 = min(img.shape[1], int(x2 + mw)); Y2 = min(img.shape[0], int(y2 + mh))
    crop = img[Y1:Y2, X1:X2][:, :, ::-1]
    a = cv2.resize(crop, (224, 224), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
    a = (a - MEAN) / STD
    logits = CLS_SESSION.run(None, {CLS_SESSION.get_inputs()[0].name: a.transpose(2, 0, 1)[None].astype(np.float32)})[0][0].astype(np.float64)
    spz = SC @ logits + SB; p = np.exp(spz - spz.max()); p /= p.sum(); sp = int(np.argmax(p)); prob = float(p[sp])
    geo = np.array([math.log(max(1.0, bwid)), math.log(max(1.0, bhe)), math.log(max(1.0, bwid * bhe))])
    W = float(np.exp(WC @ np.r_[logits, geo] + WB)) * 1000.0
    return sp, prob, W


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", default="2021_02_25_den_helder_1000_rgb.png")
    ap.add_argument("--split", default="test", choices=["train", "val", "test"])
    ap.add_argument("--conf", type=float, default=core.DET_CONF)
    ap.add_argument("--policy", default="fdwe_baseline")
    args = ap.parse_args()
    image_path = core.FDWE_BASE / "images" / args.split / args.image
    if not image_path.exists():
        raise SystemExit(f"missing {image_path}")
    OUT.mkdir(parents=True, exist_ok=True)
    img = cv2.imread(str(image_path)); H, W = img.shape[:2]
    gts = core.read_labels(args.split, image_path.stem, HEADS)
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    global CLS_SESSION
    det = ort.InferenceSession(str(DET), providers=["CPUExecutionProvider"])
    CLS_SESSION = ort.InferenceSession(str(CLS), providers=["CPUExecutionProvider"])
    t0 = time.time()
    lb, r, dw, dh = letterbox(img)
    x = lb[:, :, ::-1].transpose(2, 0, 1).astype(np.float32)[None] / 255.0
    o = det.run(None, {det.get_inputs()[0].name: x})[0][0]
    cx, cy, bw, bh, score = o[0], o[1], o[2], o[3], o[4]
    boxes = np.stack([cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], 1)
    boxes[:, [0, 2]] = (boxes[:, [0, 2]] - dw) / r; boxes[:, [1, 3]] = (boxes[:, [1, 3]] - dh) / r
    m = score >= args.conf
    keep = nms(boxes[m], score[m], core.NMS_IOU, core.NMS_CAP)
    kb = boxes[m][keep]; ks = score[m][keep]
    sharp = sharpness(img)
    preds = []
    for di, k in enumerate(kb):
        x1, y1, x2, y2 = [float(v) for v in k]
        sp, prob, est = classify(img, [x1, y1, x2, y2])
        preds.append({"index": di, "bbox": [x1, y1, x2, y2], "score": float(ks[di]),
                      "species": NAMES[sp], "speciesProb": prob, "estW": est,
                      "accepted": prob >= TH})
    rows = core.match_predictions(preds, gts)
    by_gt = {r["gt"]["id"]: r for r in rows if r["gt"]}
    observations = []
    for g in gts:
        eid = g["id"]
        observations.append({
            "id": f"ref:{eid}", "entityId": eid, "referenceId": eid,
            "observationType": "weight", "evidenceSource": "measured",
            "value": g["weightG"], "unit": "g",
            "facts": {"referencePresent": True, "linkValid": True},
            "checks": {"referencePresent": {"value": True, "source": f"FDWE labels/{args.split}/{image_path.stem}.txt line {g['idx']}"},
                        "linkValid": {"value": True, "source": "reference_id joins label row"}},
            "source": f"FDWE labels/{args.split}/{image_path.stem}.txt instance {g['idx']}",
            "referenceSpecies": g["species"],
            "referenceProvenance": {"split": args.split, "file": f"labels/{args.split}/{image_path.stem}.txt",
                                     "line": g["idx"], "raw": g["labelLine"], "conversion": "weight kg -> g (x1000)"},
            "note": "Reference weight from the dataset; not a model output.",
        })
    for row in rows:
        pred, g = row["pred"], row["gt"]
        eid = g["id"] if g else f"pred:{image_path.stem}:{pred['index']}"
        x1, y1, x2, y2 = pred["bbox"]
        edge = float(min(x1, y1, W - x2, H - y2))
        checks = {
            "domainMatch": {"value": True, "source": "fdwe domain"},
            "speciesInDomain": {"value": pred["species"] in NAMES, "source": "species head label set"},
            "detectorScore": {"value": pred["score"], "source": "detector post-NMS score"},
            "speciesProb": {"value": pred["speciesProb"], "source": "species head softmax"},
            "speciesAccepted": {"value": pred["accepted"], "source": f"accept threshold {TH}"},
            "imageValid": {"value": True, "source": "decoded image"},
            "bboxValid": {"value": bool(x2 > x1 and y2 > y1), "source": "bbox geometry"},
            "sharpness": {"value": sharp, "source": "whole-image Laplacian variance"},
            "edgeMarginPx": {"value": edge, "source": "min bbox distance to image boundary"},
            "completeness": {"value": None, "source": "mask completeness not evaluated for FDWE"},
            "requiresScale": {"value": False, "source": "FDWE direct regression needs no physical scale"},
            "methodKnown": {"value": True, "source": "deployed FDWE heads"},
        }
        observations.append({
            "id": f"est:{eid}", "entityId": eid, "referenceId": g["id"] if g else None,
            "observationType": "weight", "evidenceSource": "regression",
            "value": pred["estW"], "unit": "g",
            "method": HEADS["modelVersion"], "methodVersion": HEADS["modelVersion"],
            "dedupeKey": f"est:{eid}",
            "facts": {k: v["value"] for k, v in checks.items()},
            "checks": checks,
            "dependsOn": [],
            "meta": {"box": [x1, y1, x2, y2], "matched": bool(g), "iou": row["iou"],
                     "species": pred["species"], "trueSpecies": g["species"] if g else None,
                     "trueW": g["weightG"] if g else None,
                     "duplicatePrediction": bool(row["duplicate"])},
            "note": "Project end-to-end baseline (Fishial detector + classifier + FDWE heads); not the authors' checkpoint.",
        })
        observations.append({
            "id": f"det:{eid}", "entityId": eid, "referenceId": g["id"] if g else None,
            "observationType": "count", "evidenceSource": "detection",
            "value": 1, "unit": "fish",
            "facts": {"detectionValid": True},
            "checks": {"detectionValid": {"value": True, "source": "post-NMS detection"}},
            "dependsOn": [],
            "note": "Detection observation retained even when the weight estimate is rejected.",
        })
    record = {
        "schemaVersion": "fishledger-fdwe-record-v2",
        "runId": f"fdwe-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}-{core.sha256(image_path)[:8]}",
        "dataset": {"name": "FDWE", "version": "FDWE v3", "doi": "10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3",
                    "license": "CC BY 4.0", "split": args.split,
                    "imageDenominator": 99, "instanceDenominator": 197,
                    "groundTruthProtocol": f"official labels/{args.split}; weight in kg converted to g"},
        "input": {"imageId": image_path.name, "path": str(image_path), "sha256": core.sha256(image_path),
                  "width": W, "height": H},
        "config": {"policy": args.policy, "detectorConfidence": args.conf, "nmsIou": core.NMS_IOU, "nmsCap": core.NMS_CAP,
                   "detector": {"id": "fishial-det-fp16", "sha256": manifest["models"]["detector"]["sha256"]},
                   "classifier": {"id": "fishial-cls-v9.2-fc", "sha256": manifest["models"]["classifier"]["sha256"]},
                   "heads": {"id": HEADS["modelVersion"], "acceptThreshold": TH, "intervalQ90Log": Q},
                   "matching": "descending score, stable ties, greedy unused GT max IoU, IoU >= 0.50, evaluation only"},
        "counts": {"groundTruthInstances": len(gts), "predictions": len(rows),
                   "matched": sum(1 for r in rows if r["gt"]),
                   "missed": sum(1 for g in gts if g["id"] not in by_gt),
                   "duplicatePredictions": sum(1 for r in rows if r["duplicate"]),
                   "unmatchedPredictions": sum(1 for r in rows if not r["gt"])},
        "observations": observations,
        "timingMs": round((time.time() - t0) * 1000, 1),
        "truthUsage": "Ground truth is used only to attach reference weights and to match predictions in this offline record.",
    }
    out = OUT / f"{image_path.stem}.observations.json"
    out.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"record": str(out), "counts": record["counts"], "observations": len(observations),
                      "imageSha": record["input"]["sha256"][:16], "runId": record["runId"]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
