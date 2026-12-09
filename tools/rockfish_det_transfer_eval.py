"""Evaluate a detector trained on FishVIS against verified Rockfish frames.

Truth boxes are human-verified at t=0 and t=10 for BY 20150630 Bucket1 (2 fish
each).  The detector never sees these labels during training (FishVIS only).
Reports matched truth, false positives and the top score per truth box at several
confidence thresholds and input sizes.
"""
import json, sys
from pathlib import Path
import cv2, numpy as np
from ultralytics import YOLO

VIDEO = Path("D:/fishfish/validation-data/rockfish/videos/20150630_AM_Bucket1.m4v")
TRUTH = {
    0: [[591, 227, 675, 345], [630, 440, 690, 560]],
    10: [[795, 180, 895, 228], [700, 535, 780, 575]],
}


def iou(a, b):
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1]); x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    i = max(0, x2 - x1) * max(0, y2 - y1)
    u = (a[2]-a[0])*(a[3]-a[1]) + (b[2]-b[0])*(b[3]-b[1]) - i
    return i / u if u else 0


def main(model_path):
    model = YOLO(model_path)
    cap = cv2.VideoCapture(str(VIDEO)); fps = cap.get(cv2.CAP_PROP_FPS)
    rows = []
    for t, truths in TRUTH.items():
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(t * fps)); ok, frame = cap.read()
        if not ok:
            continue
        for imgsz in (640, 1280):
            res = model.predict(frame, imgsz=imgsz, conf=0.01, verbose=False)[0]
            boxes = res.boxes.xyxy.cpu().numpy(); scores = res.boxes.conf.cpu().numpy()
            for thr in (0.01, 0.05, 0.1, 0.25, 0.5):
                sel = scores >= thr
                bs = boxes[sel]; ss = scores[sel]
                matched = [max([iou(g, b) for b in bs], default=0) for g in truths]
                hit = sum(1 for m in matched if m >= 0.3)
                fp = sum(1 for b in bs if all(iou(g, b) < 0.3 for g in truths))
                rows.append({"t": t, "imgsz": imgsz, "threshold": thr, "n_truth": len(truths), "matched": hit,
                             "false_positives": int(fp), "n_det": int(sel.sum()),
                             "best_iou_per_truth": [round(float(m), 3) for m in matched],
                             "max_score": round(float(ss.max()), 3) if len(ss) else 0})
    cap.release()
    out = {"model": str(model_path), "video": str(VIDEO),
           "truth": "human-verified t=0/t=10 boxes; never used for training",
           "rows": rows,
           "summary": {
               "best_matched": max((r["matched"] for r in rows), default=0),
               "best_threshold_row": max(rows, key=lambda r: (r["matched"], -r["false_positives"])) if rows else None,
           }}
    Path("D:/fishfish/claude-track/site/validation/r5/rockfish-detection-transfer.json").write_text(
        json.dumps(out, indent=1), encoding="utf-8")
    print(json.dumps(out["summary"], indent=1))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "D:/fishfish/claude-track/runs/fishvis-det/weights/best.pt")
