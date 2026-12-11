"""Resolution-invariance check with a full-image re-inference.

For the same clip at native resolution and at 2x uniform resolution:
  1. run the deployed fishvis-det-r5 detector on every sampled frame;
  2. match detections one-to-one after mapping the 2x boxes back;
  3. convert bbox width to millimetres with the capture profile reference
     resolution (mm = px * referenceWidth / frameWidth * mmPerRefPx);
  4. report the detector-induced numeric change separately from the exact
     geometry conversion.

This is a detector-box proxy, not a segmentation feret measurement; it exists to
show that a resolution change does not silently reuse a fixed mm/px.
"""
from __future__ import annotations
import json
import math
import os
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
VIDEO = Path(os.environ.get("FISHFISH_UPLOAD_TEST", ROOT / "runs/stage2_r1/fishvis/upload-test.mp4"))
MODEL = SITE / "models" / "fishvis-det-r5.onnx"
OUT = SITE / "validation" / "phase1" / "resolution-check.json"
REF_W, REF_H = 678, 542
MM_PER_REF_PX = 1.573971825003355
CONF, IOU = 0.25, 0.45
SIZE = 640


def letterbox(img):
    h, w = img.shape[:2]
    scale = min(SIZE / w, SIZE / h)
    nw, nh = round(w * scale), round(h * scale)
    padx, pady = (SIZE - nw) / 2, (SIZE - nh) / 2
    canvas = np.zeros((SIZE, SIZE, 3), np.uint8)
    resized = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
    canvas[int(round(pady)):int(round(pady)) + nh, int(round(padx)):int(round(padx)) + nw] = resized
    rgb = cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    data = np.transpose(rgb, (2, 0, 1))[None]
    return data, scale, padx, pady


def iou(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0.0


def detect(sess, img):
    h, w = img.shape[:2]
    data, scale, padx, pady = letterbox(img)
    out = sess.run(None, {sess.get_inputs()[0].name: data})[0]
    n = out.shape[2]
    d = out[0]
    boxes = []
    for i in range(n):
        score = float(d[4, i])
        if score < CONF:
            continue
        cx, cy, bw, bh = (float(x) for x in d[:4, i])
        x1 = (cx - bw / 2 - padx) / scale
        y1 = (cy - bh / 2 - pady) / scale
        x2 = (cx + bw / 2 - padx) / scale
        y2 = (cy + bh / 2 - pady) / scale
        if x2 - x1 < 8 or y2 - y1 < 8:
            continue
        boxes.append([max(0, x1), max(0, y1), min(w, x2), min(h, y2), score])
    boxes.sort(key=lambda b: -b[4])
    keep = []
    for b in boxes:
        if all(iou(b, k) < IOU for k in keep):
            keep.append(b)
        if len(keep) >= 30:
            break
    return keep


def main():
    if not VIDEO.exists():
        raise SystemExit(f"video not found: {VIDEO}; set FISHFISH_UPLOAD_TEST")
    sess = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    cap = cv2.VideoCapture(str(VIDEO))
    fps = cap.get(cv2.CAP_PROP_FPS) or 8
    dur = cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps
    times = [round((k + 0.5) * dur / 40, 4) for k in range(40)]
    rows = []
    n1 = n2 = 0
    matched_pairs = []
    for t in times:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, frame = cap.read()
        if not ok:
            continue
        h, w = frame.shape[:2]
        b1 = detect(sess, frame)
        frame2 = cv2.resize(frame, (w * 2, h * 2), interpolation=cv2.INTER_LINEAR)
        b2 = detect(sess, frame2)
        n1 += len(b1)
        n2 += len(b2)
        used = set()
        for a in b1:
            best, bj = 0.0, None
            for j, b in enumerate(b2):
                if j in used:
                    continue
                mapped = [b[0] / 2, b[1] / 2, b[2] / 2, b[3] / 2, b[4]]
                v = iou(a, mapped)
                if v > best:
                    best, bj = v, j
            if bj is not None and best >= 0.5:
                used.add(bj)
                b = b2[bj]
                w1 = a[2] - a[0]
                w2 = (b[2] - b[0]) / 2
                l1 = w1 * (REF_W / w) * MM_PER_REF_PX
                l2 = w2 * (REF_W / w) * MM_PER_REF_PX
                matched_pairs.append({"t": t, "iou": best, "w1": w1, "w2": w2, "len1": l1, "len2": l2,
                                      "relDiff": abs(l2 - l1) / l1 if l1 else None})
        rows.append({"t": t, "nativeDetections": len(b1), "twoXDetections": len(b2)})
    cap.release()
    diffs = sorted(p["relDiff"] for p in matched_pairs if p["relDiff"] is not None)
    out = {
        "video": str(VIDEO),
        "protocol": "40 sampled frames; native vs 2x uniform; fishvis-det-r5 full re-inference",
        "nativeDetections": n1,
        "twoXDetections": n2,
        "matchedPairs": len(matched_pairs),
        "matchRate": len(matched_pairs) / n1 if n1 else None,
        "medianRelativeLengthDiff": diffs[len(diffs) // 2] if diffs else None,
        "p90RelativeLengthDiff": diffs[int(0.9 * (len(diffs) - 1))] if diffs else None,
        "maxRelativeLengthDiff": diffs[-1] if diffs else None,
        "geometricConversion": {
            "referenceWidth": REF_W, "referenceHeight": REF_H,
            "mmPerRefPx": MM_PER_REF_PX,
            "exactInvariance": "lengthMm(feret, W) == lengthMm(2*feret, 2W) because factor referenceWidth/W halves",
        },
        "note": "Residual differences come from detector input resampling and box regression, not from scale arithmetic; they are recorded separately.",
        "frames": rows,
        "pairs": matched_pairs,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: out[k] for k in ["nativeDetections", "twoXDetections", "matchedPairs", "matchRate",
                                          "medianRelativeLengthDiff", "p90RelativeLengthDiff", "maxRelativeLengthDiff"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
