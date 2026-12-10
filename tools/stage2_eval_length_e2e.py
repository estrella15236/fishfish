"""Stage 2 / R1: evaluate fixed-view length with predicted boxes + masks.

Runs the actual browser models offline:
  fishvis-det-r5.onnx (YOLO11n, 1 class, 640)
  fishial-seg-fp16.onnx (416 semantic fish segmentation)

For each FishVIS val/test individual, takes the official best frame, runs the
detector, selects the detection with best IoU to the GT box (evaluation match
only), segments the crop, computes Feret in original pixels and applies the
L0 ratio from training.  Reports coverage and length error.

Also reports a seg-only variant using the official GT box, to separate
detector loss from segmentation loss.
"""
from __future__ import annotations
import json, math, zipfile, time
from pathlib import Path
import numpy as np, cv2, pandas as pd, onnxruntime as ort

ROOT = Path("D:/fishfish"); SITE = ROOT / "claude-track" / "site"
FV = ROOT / "validation-data" / "fishvis"
RUN = ROOT / "runs" / "stage2_r1"
PUB = SITE / "validation" / "stage2_r1"
ZIP = FV / "images-2mp-rectified.zip.part"
DET = SITE / "models" / "fishvis-det-r5.onnx"
SEG = SITE / "models" / "fishial-seg-fp16.onnx"
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def letterbox(im, size=640):
    h, w = im.shape[:2]
    r = min(size / w, size / h)
    nw, nh = int(round(w * r)), int(round(h * r))
    dw, dh = (size - nw) // 2, (size - nh) // 2
    out = np.full((size, size, 3), 0, np.uint8)
    out[dh:dh + nh, dw:dw + nw] = cv2.resize(im, (nw, nh))
    x = out[:, :, ::-1].astype(np.float32) / 255.0
    return np.transpose(x, (2, 0, 1))[None], r, dw, dh


def nms(boxes, iou=0.45):
    boxes = sorted(boxes, key=lambda x: -x[4])
    keep = []
    while boxes:
        b = boxes.pop(0); keep.append(b)
        boxes = [x for x in boxes if iou_xyxy(b, x) < iou]
    return keep


def iou_xyxy(a, b):
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1]); x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / ua if ua > 0 else 0


def detect(sess, im):
    x, r, dw, dh = letterbox(im, 640)
    out = sess.run(None, {sess.get_inputs()[0].name: x})[0]
    N = out.shape[2]; d = out[0]
    boxes = []
    for i in range(N):
        s = float(d[4, i])
        if s < 0.25: continue
        cx, cy, bw, bh = map(float, (d[0, i], d[1, i], d[2, i], d[3, i]))
        x1 = (cx - bw / 2 - dw) / r; y1 = (cy - bh / 2 - dh) / r
        x2 = (cx + bw / 2 - dw) / r; y2 = (cy + bh / 2 - dh) / r
        if x2 - x1 < 8 or y2 - y1 < 8: continue
        boxes.append([x1, y1, x2, y2, s])
    return nms(boxes)


def largest_component(mask):
    n, lab, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), 8)
    if n <= 1: return None
    i = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    return (lab == i).astype(np.uint8)


def segment(sess, im, box):
    h, w = im.shape[:2]
    x1, y1, x2, y2 = box[:4]
    pad = 0.12 * max(x2 - x1, y2 - y1)
    cx1 = max(0, int(x1 - pad)); cy1 = max(0, int(y1 - pad))
    cx2 = min(w, int(x2 + pad)); cy2 = min(h, int(y2 + pad))
    if cx2 - cx1 < 8 or cy2 - cy1 < 8: return None
    crop = im[cy1:cy2, cx1:cx2]
    a = cv2.resize(crop, (416, 416)).astype(np.float32) / 255.0
    a = (a - MEAN) / STD
    out = sess.run(None, {sess.get_inputs()[0].name: np.transpose(a, (2, 0, 1))[None]})[0]
    logits = out[0, 0]
    m = cv2.resize((logits > 0).astype(np.uint8), (cx2 - cx1, cy2 - cy1), interpolation=cv2.INTER_NEAREST)
    m = largest_component(m)
    if m is None or m.sum() < 40: return None
    return m, cx1, cy1


def feret_px(mask):
    ys, xs = np.nonzero(mask)
    if len(xs) < 10: return 0.0
    hull = cv2.convexHull(np.column_stack([xs, ys]).astype(np.int32)).reshape(-1, 2).astype(float)
    best = 0.0
    for i in range(len(hull)):
        best = max(best, float(np.linalg.norm(hull - hull[i], axis=1).max()))
    return best


def main():
    ratio = json.load(open(PUB / "length-model.json"))["mm_per_feret_px"]
    df = pd.read_csv(RUN / "fishvis" / "observations.csv")
    df = df[df.split.isin(["val", "test"]) & df.length_mm.notna()].copy()
    print("objects", len(df), "ratio", ratio)
    so = ort.SessionOptions(); so.intra_op_num_threads = 8
    det = ort.InferenceSession(str(DET), so, providers=["CPUExecutionProvider"])
    seg = ort.InferenceSession(str(SEG), so, providers=["CPUExecutionProvider"])
    rows = []
    t0 = time.time()
    with zipfile.ZipFile(ZIP) as zf:
        for k, r in df.reset_index(drop=True).iterrows():
            member = f'rectified/{r["run"]}/{int(r["best_frame"]):06d}.jpg'
            try:
                im = cv2.imdecode(np.frombuffer(zf.read(member), np.uint8), cv2.IMREAD_COLOR)
            except Exception:
                rows.append({"individual_key": r.individual_key, "split": r.split, "status": "image_missing"}); continue
            gt = [float(r.bbox_w), float(r.bbox_h)]
            # detector + seg
            dets = detect(det, im)
            gtb = None
            if "bbox_x1" in r:
                gtb = [r.bbox_x1, r.bbox_y1, r.bbox_x2, r.bbox_y2]
            else:
                # reconstruct from observations: center + w/h not stored; use polygon bbox
                gtb = [0, 0, 0, 0]
            # observations.csv has no bbox x/y, only w/h/center; reconstruct
            cx = float(r.cx_norm) * float(r.img_w); cy = float(r.cy_norm) * float(r.img_h)
            gtb = [cx - r.bbox_w / 2, cy - r.bbox_h / 2, cx + r.bbox_w / 2, cy + r.bbox_h / 2]
            best = max(dets, key=lambda b: iou_xyxy(b, gtb)) if dets else None
            iou = iou_xyxy(best, gtb) if best else 0.0
            out = {"individual_key": r.individual_key, "split": r.split, "species": r.species,
                   "length_mm": float(r.length_mm), "det_iou": float(iou), "n_det": len(dets)}
            # seg with GT box (upper bound for seg)
            sg = segment(seg, im, gtb)
            if sg:
                m, ox, oy = sg; f = feret_px(m)
                out.update({"seg_feret_px": f, "seg_len_mm": f * ratio})
            else:
                out.update({"seg_feret_px": None, "seg_len_mm": None})
            # e2e detector box
            if best and iou >= 0.30:
                se = segment(seg, im, best)
                if se:
                    m, ox, oy = se; f = feret_px(m)
                    out.update({"e2e_feret_px": f, "e2e_len_mm": f * ratio, "e2e_status": "ok"})
                else:
                    out.update({"e2e_len_mm": None, "e2e_status": "mask_fail"})
            else:
                out.update({"e2e_len_mm": None, "e2e_status": "det_fail"})
            rows.append(out)
            if (k + 1) % 50 == 0:
                print(k + 1, "/", len(df), f"{time.time()-t0:.0f}s", flush=True)
    out = pd.DataFrame(rows)
    out.to_csv(PUB / "length-e2e.csv", index=False)
    def summ(col, mask):
        d = out[mask & out[col].notna()]
        if len(d) == 0: return {"n": 0, "coverage": 0.0}
        ape = np.abs(d[col] - d.length_mm) / d.length_mm
        return {"n": int(len(d)), "coverage": float(len(d) / mask.sum()),
                "mape": float(ape.mean()), "mae_mm": float(np.abs(d[col] - d.length_mm).mean()),
                "bias_mm": float((d[col] - d.length_mm).mean()), "p90_ape": float(np.quantile(ape, .9))}
    report = {"ratio_mm_per_feret_px": ratio, "n": len(out),
              "seg_gtbox": {"val": summ("seg_len_mm", out.split == "val"), "test": summ("seg_len_mm", out.split == "test")},
              "e2e": {"val": summ("e2e_len_mm", out.split == "val"), "test": summ("e2e_len_mm", out.split == "test")},
              "e2e_status": out.e2e_status.value_counts().to_dict(),
              "elapsed_s": round(time.time() - t0, 1)}
    (PUB / "length-e2e.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
