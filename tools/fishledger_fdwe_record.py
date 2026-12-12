"""Build one auditable FDWE record from a real test image.

Runs the deployed Fishial detector + classifier + FDWE linear heads.  Ground
truth is used only to attach the measured reference and to match predictions;
it never enters detection, classification, or weight estimation.

Output:
  validation/fishledger/records/<image>.observations.json
"""
from __future__ import annotations
import argparse
import hashlib
import json
import math
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

SITE = Path(__file__).resolve().parents[1]
ROOT = Path("D:/fishfish")
GT = ROOT / "validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset"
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


def sha256(p: Path):
    h = hashlib.sha256()
    with p.open("rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def letterbox(img, size=640):
    h, w = img.shape[:2]
    r = min(size / w, size / h); nw, nh = int(round(w * r)), int(round(h * r))
    dw, dh = (size - nw) // 2, (size - nh) // 2
    canvas = np.full((size, size, 3), 114, np.uint8)
    canvas[dh:dh + nh, dw:dw + nw] = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
    return canvas, r, dw, dh


def nms(boxes, scores, thr=0.45, cap=20):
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


def iou(a, b):
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1]); x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / (ua + 1e-9)


def load_gt(image: Path):
    lf = GT / "labels/test" / (image.stem + ".txt")
    out = []
    if not lf.exists():
        return out
    for idx, line in enumerate(lf.read_text().splitlines()):
        p = line.split()
        if len(p) < 7:
            continue
        c = int(p[0]); cx, cy, w, h, wt = map(float, p[1:6]); occ = p[6]
        out.append({"index": idx, "classId": c, "species": NAMES[c], "weightG": wt * 1000.0,
                    "box": [(cx - w / 2) * 1280, (cy - h / 2) * 1280, (cx + w / 2) * 1280, (cy + h / 2) * 1280],
                    "occlusionLabel": occ})
    return out


def sharpness(img):
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(g, cv2.CV_64F).var())


def classify(img, box):
    x1, y1, x2, y2 = box
    pad = .04 * max(x2 - x1, y2 - y1)
    x1 = max(0, int(x1 - pad)); y1 = max(0, int(y1 - pad)); x2 = min(img.shape[1], int(x2 + pad)); y2 = min(img.shape[0], int(y2 + pad))
    crop = img[y1:y2, x1:x2]
    a = cv2.resize(crop, (224, 224), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
    a = (a - MEAN) / STD
    logits = CLS_SESSION.run(None, {CLS_SESSION.get_inputs()[0].name: a.transpose(2, 0, 1)[None].astype(np.float32)})[0][0].astype(np.float64)
    spz = SC @ logits + SB; p = np.exp(spz - spz.max()); p /= p.sum(); sp = int(np.argmax(p)); prob = float(p[sp])
    geo = np.array([math.log(max(1.0, x2 - x1)), math.log(max(1.0, y2 - y1)), math.log(max(1.0, (x2 - x1) * (y2 - y1)))])
    W = float(np.exp(WC @ np.r_[logits, geo] + WB)) * 1000.0
    return sp, prob, W, logits


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", default="2021_02_25_den_helder_1000_rgb.png")
    ap.add_argument("--conf", type=float, default=0.25)
    ap.add_argument("--policy", default="fdwe_baseline")
    args = ap.parse_args()
    image_path = GT / "images/test" / args.image
    if not image_path.exists():
        raise SystemExit(f"missing {image_path}")
    OUT.mkdir(parents=True, exist_ok=True)
    img = cv2.imread(str(image_path)); H, W = img.shape[:2]
    gts = load_gt(image_path)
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
    keep = nms(boxes[m], score[m], 0.45, 20)
    kb = boxes[m][keep]; ks = score[m][keep]
    preds = []
    for di, k in enumerate(kb):
        x1, y1, x2, y2 = [float(v) for v in k]
        sp, prob, est, logits = classify(img, [x1, y1, x2, y2])
        preds.append({"index": di, "box": [x1, y1, x2, y2], "score": float(ks[di]),
                      "species": NAMES[sp], "speciesProb": prob, "estWeightG": est,
                      "speciesAccepted": prob >= TH})
    # one-to-one matching (evaluation only)
    used_gt = set(); rows = []
    for pred in preds:
        best, bi = -1, -1
        for i, g in enumerate(gts):
            if i in used_gt:
                continue
            v = iou(pred["box"], g["box"])
            if v > best:
                best, bi = v, i
        if best >= 0.5:
            used_gt.add(bi)
            g = gts[bi]
            rows.append({"entityId": f"gt:{image_path.stem}:{g['index']}", "gt": g, "pred": pred, "iou": best})
        else:
            rows.append({"entityId": f"pred:{image_path.stem}:{pred['index']}", "gt": None, "pred": pred, "iou": None})
    for i, g in enumerate(gts):
        if i not in used_gt:
            rows.append({"entityId": f"gt:{image_path.stem}:{g['index']}", "gt": g, "pred": None, "iou": None})
    observations = []
    for row in rows:
        eid = row["entityId"]; pred = row["pred"]; g = row["gt"]
        if g:
            observations.append({
                "id": f"ref:{eid}", "entityId": eid, "observationType": "weight", "evidenceSource": "measured",
                "value": g["weightG"], "unit": "g",
                "facts": {"referencePresent": True, "linkValid": True},
                "source": f"FDWE labels/test/{image_path.stem}.txt instance {g['index']}",
                "referenceSpecies": g["species"],
                "note": "Reference weight from the dataset; not a model output."
            })
        if pred:
            edge = min(pred["box"][0], pred["box"][1], W - pred["box"][2], H - pred["box"][3])
            observations.append({
                "id": f"est:{eid}", "entityId": eid, "observationType": "weight", "evidenceSource": "regression",
                "value": pred["estWeightG"], "unit": "g",
                "method": HEADS["modelVersion"],
                "facts": {
                    "domainMatch": True, "speciesInDomain": pred["species"] in NAMES,
                    "detectorScore": pred["score"], "speciesProb": pred["speciesProb"],
                    "speciesAccepted": pred["speciesAccepted"], "imageValid": True,
                    "bboxValid": pred["box"][2] > pred["box"][0] and pred["box"][3] > pred["box"][1],
                    "sharpness": sharpness(img), "edgeMarginPx": float(edge),
                    "requiresScale": False
                },
                "dependsOn": [],
                "note": "Project end-to-end baseline (Fishial detector + classifier + FDWE heads); not the authors' checkpoint."
            })
            observations.append({
                "id": f"det:{eid}", "entityId": eid, "observationType": "count", "evidenceSource": "detection",
                "value": 1, "unit": "fish", "facts": {"detectionValid": True},
                "note": "Detection observation retained even when the weight estimate is rejected."
            })
    if not any(o["evidenceSource"] == "measured" for o in observations):
        # still keep a record so the demo can show a missed reference
        pass
    record = {
        "schemaVersion": "fishledger-fdwe-record-v1",
        "runId": f"fdwe-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}-{sha256(image_path)[:8]}",
        "dataset": {"name": "FDWE", "version": "FDWE v3", "doi": "10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3",
                    "license": "CC BY 4.0", "split": "test", "imageDenominator": 99, "instanceDenominator": 197,
                    "groundTruthProtocol": "official labels/test; weight in kg converted to g"},
        "input": {"imageId": image_path.name, "path": str(image_path), "sha256": sha256(image_path),
                  "width": W, "height": H},
        "config": {"policy": args.policy, "detectorConfidence": args.conf,
                   "detector": {"id": "fishial-det-fp16", "sha256": manifest["models"]["detector"]["sha256"]},
                   "classifier": {"id": "fishial-cls-v9.2-fc", "sha256": manifest["models"]["classifier"]["sha256"]},
                   "heads": {"id": HEADS["modelVersion"], "acceptThreshold": TH, "intervalQ90Log": Q},
                   "matching": "one-to-one greedy, IoU >= 0.5, evaluation only"},
        "counts": {"groundTruthInstances": len(gts), "predictions": len(preds), "matched": sum(1 for x in rows if x["gt"] and x["pred"]),
                   "missed": sum(1 for x in rows if x["gt"] and not x["pred"]), "unmatchedPredictions": sum(1 for x in rows if x["pred"] and not x["gt"])},
        "observations": observations,
        "timingMs": round((time.time() - t0) * 1000, 1),
        "truthUsage": "Ground truth is used only to attach reference weights and to match predictions in this offline record."
    }
    out = OUT / f"{image_path.stem}.observations.json"
    out.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"record": str(out), "counts": record["counts"], "observations": len(observations),
                      "imageSha": record["input"]["sha256"][:16], "runId": record["runId"]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
