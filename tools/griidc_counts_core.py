"""Side-effect-free GRIIDC detection and association functions.

Extracted from `tools/griidc_analysis_fast.py` so the count replay can be
rebuilt without importing the legacy length / weight / species pipeline.

Parameters match the audit script (check-pool.py):
4x4 tiles, 0.20 overlap, detector confidence 0.15, NMS IoU 0.45, cap 80,
original ROI (317,80,1505,1034), width 30-300 px, height 12-300 px.
Association keeps the original `near` rule and at most two sampled frames.
"""
from __future__ import annotations

import math

import cv2
import numpy as np

ROI = (317, 80, 1505, 1034)
CONF = 0.15
NMS_IOU = 0.45
NMS_CAP = 80
TILES = 4
OVERLAP = 0.2


def letterbox(img, size=640):
    h, w = img.shape[:2]
    r = min(size / w, size / h)
    nw, nh = int(round(w * r)), int(round(h * r))
    dw, dh = (size - nw) // 2, (size - nh) // 2
    canvas = np.full((size, size, 3), 114, np.uint8)
    canvas[dh:dh + nh, dw:dw + nw] = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LINEAR)
    return canvas, (r, dw, dh)


def nms(boxes, scores, thr=0.45, cap=80):
    order = np.argsort(-scores)
    keep = []
    while order.size and len(keep) < cap:
        i = order[0]
        keep.append(i)
        xx1 = np.maximum(boxes[i, 0], boxes[order[1:], 0])
        yy1 = np.maximum(boxes[i, 1], boxes[order[1:], 1])
        xx2 = np.minimum(boxes[i, 2], boxes[order[1:], 2])
        yy2 = np.minimum(boxes[i, 3], boxes[order[1:], 3])
        inter = np.maximum(0, xx2 - xx1) * np.maximum(0, yy2 - yy1)
        ua = ((boxes[i, 2] - boxes[i, 0]) * (boxes[i, 3] - boxes[i, 1]) +
              (boxes[order[1:], 2] - boxes[order[1:], 0]) * (boxes[order[1:], 3] - boxes[order[1:], 1]) - inter)
        order = order[1:][inter / (ua + 1e-9) <= thr]
    return np.array(keep, dtype=int)


def detect(session, img, conf=CONF):
    name = session.get_inputs()[0].name
    lb, (r, dw, dh) = letterbox(img)
    x = lb[:, :, ::-1].transpose(2, 0, 1).astype(np.float32)[None] / 255.0
    o = session.run(None, {name: x})[0][0]
    cx, cy, bw, bh, sc = o[0], o[1], o[2], o[3], o[4]
    b = np.stack([cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], 1)
    b[:, [0, 2]] = (b[:, [0, 2]] - dw) / r
    b[:, [1, 3]] = (b[:, [1, 3]] - dh) / r
    m = sc >= conf
    return b[m], sc[m]


def tiled(session, img, tiles=TILES, conf=CONF):
    H, W = img.shape[:2]
    bb, ss = [], []
    for iy in range(tiles):
        for ix in range(tiles):
            x0 = int(ix * W / tiles); y0 = int(iy * H / tiles)
            x1 = int((ix + 1) * W / tiles); y1 = int((iy + 1) * H / tiles)
            x0 = max(0, int(x0 - OVERLAP * W / tiles)); y0 = max(0, int(y0 - OVERLAP * H / tiles))
            x1 = min(W, int(x1 + OVERLAP * W / tiles)); y1 = min(H, int(y1 + OVERLAP * H / tiles))
            b, s = detect(session, img[y0:y1, x0:x1], conf)
            b[:, [0, 2]] += x0; b[:, [1, 3]] += y0
            bb.append(b); ss.append(s)
    b = np.vstack(bb); s = np.concatenate(ss)
    k = nms(b, s, NMS_IOU, NMS_CAP)
    b = b[k]; s = s[k]
    keep = []
    for i, kk in enumerate(b):
        cx = (kk[0] + kk[2]) / 2; cy = (kk[1] + kk[3]) / 2
        w = kk[2] - kk[0]; h = kk[3] - kk[1]
        if ROI[0] <= cx <= ROI[2] and ROI[1] <= cy <= ROI[3] and 30 <= w <= 300 and 12 <= h <= 300:
            keep.append(i)
    return b[keep], s[keep]


def iou(a, b):
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1]); x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / (ua + 1e-9)


def near(a, b):
    if iou(a, b) >= .2:
        return True
    ca = [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2]
    cb = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]
    d = math.hypot(ca[0] - cb[0], ca[1] - cb[1])
    diag = math.hypot(a[2] - a[0], a[3] - a[1])
    ar = ((a[2] - a[0]) * (a[3] - a[1])) / max(1e-9, (b[2] - b[0]) * (b[3] - b[1]))
    return d < .55 * diag and .4 < ar < 2.5


def associate(frames, max_gap=2):
    """Link per-frame detections into tracklets; a track may skip at most
    `max_gap` frames.  `frames` is a list of {observations:[{box,score}]} in
    analysis order.  Returns (frames_with_ids, tracks).  The audited 1 fps count
    uses max_gap=2; the 23.976 fps visualization cache uses max_gap=5."""
    tracks = []
    nid = 1
    for fi, fr in enumerate(frames):
        used = set()
        for o in sorted(fr["observations"], key=lambda z: -z["score"]):
            tr = next((t for t in tracks
                       if fi - t["last"] <= max_gap and t["id"] not in used and near(t["box"], o["box"])), None)
            if tr is None:
                tr = {"id": nid, "last": fi, "box": o["box"], "first": fi, "times": []}
                tracks.append(tr); nid += 1
            used.add(tr["id"])
            tr["last"] = fi; tr["box"] = o["box"]; tr["times"].append(fi)
            o["trackId"] = tr["id"]
        fr["observations"] = [o for o in fr["observations"]]
    return frames, tracks
