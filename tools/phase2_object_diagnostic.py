"""Per-object evidence for stage 2A: official-box diagnostic vs automatic result.

Objects: 31 (recovered), 26 (old E6 Haddock/cod confusion), 27 (cod control).
For each requested source frame: full image, model-style crop, segmentation
mask, head/cod outputs, length intermediate, and truth comparison.
"""
from __future__ import annotations
import json
import os
import math
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
DATA = Path(os.environ.get("FISHFISH_FISHVIS_DIR", ROOT / "validation-data/fishvis")) / "phase2"
ANN = DATA / "annotations-760-1087.json"
RUN = SITE / "validation/phase2/run-41s.json"
EVAL = SITE / "validation/phase2/evaluation.json"
OUT = SITE / "validation/phase2/diagnostic"
IMG_DIR = DATA / "frames"
DET_W, DET_H = 678, 542
MM_PER_PX = 1.573971825003355
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
FRAMES = {
    "31": [918, 919, 923, 927, 931, 935, 939, 1034, 1062, 1082],
    "26": [870, 880, 890, 900, 910],
    "27": [820, 828, 834, 842, 850],
}
TARGET = {"31": None, "26": None, "27": None}


def load_js(fname, var):
    t = (SITE / fname).read_text(encoding="utf-8")
    i = t.index("=", t.index("window." + var)) + 1
    return json.JSONDecoder().raw_decode(t[i:].lstrip())[0]


HEAD = load_js("fishvis-heads.js", "FISHFISH_FISHVIS_HEAD")
COD = load_js("fishvis-cod-rechecker.js", "FISHFISH_COD_RECHECKER")
LEN = load_js("fishvis-length.js", "FISHFISH_FISHVIS_LENGTH")

cls = ort.InferenceSession(str(SITE / "models/fishial-cls-v9.2-fp16.onnx"), providers=["CPUExecutionProvider"])
seg = ort.InferenceSession(str(SITE / "models/fishial-seg-fp16.onnx"), providers=["CPUExecutionProvider"])


def softmax(z):
    z = np.asarray(z, np.float64); e = np.exp(z - z.max()); return e / e.sum()


def classify(img, box, margin=0.0):
    x1, y1, x2, y2 = box
    pad = margin * max(x2 - x1, y2 - y1)
    x1 = max(0, int(x1 - pad)); y1 = max(0, int(y1 - pad))
    x2 = min(img.shape[1], int(x2 + pad)); y2 = min(img.shape[0], int(y2 + pad))
    crop = img[y1:y2, x1:x2]
    if crop.size == 0:
        return None, None
    r = cv2.resize(crop, (224, 224), interpolation=cv2.INTER_LINEAR)
    x = cv2.cvtColor(r, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    x = (x - MEAN) / STD
    out = cls.run(None, {cls.get_inputs()[0].name: np.transpose(x, (2, 0, 1))[None]})[0][0]
    return out, crop


def head_decision(logits):
    z = np.asarray(HEAD["coef"]) @ logits + np.asarray(HEAD["bias"])
    p = softmax(z); k = int(p.argmax()); common = HEAD["classes"][k]
    sci = HEAD["sci"][common]; th = HEAD["classThresholds"][k]
    cp = None; accepted = False; reason = "accepted_fishvis_head" if p[k] >= th else "fishvis_below_threshold"
    if common in ("Atlantic cod", "Haddock"):
        zc = COD["bias"] + np.dot(np.asarray(COD["coef"]), (logits - np.asarray(COD["mean"])) / np.asarray(COD["scale"]))
        cp = float(1 / (1 + math.exp(-zc)))
        if cp >= COD["threshold"]:
            return {"commonName": "Atlantic cod", "scientificName": "Gadus morhua", "headProb": float(p[k]),
                    "codProb": cp, "accepted": True, "reason": "accepted_cod_rechecker"}
        if common == "Atlantic cod":
            return {"commonName": common, "scientificName": sci, "headProb": float(p[k]),
                    "codProb": cp, "accepted": False, "reason": "rejected_cod_rechecker"}
        thad = COD.get("haddockThreshold")
        override = COD.get("haddockOverrideHeadProb", 1.01)
        if thad is not None and cp > thad and p[k] < override:
            return {"commonName": common, "scientificName": sci, "headProb": float(p[k]),
                    "codProb": cp, "accepted": False, "reason": "rechecker_middle_region"}
        accepted = bool(p[k] >= th)
        reason = "accepted_fishvis_head" if accepted else "fishvis_below_threshold"
    return {"commonName": common, "scientificName": sci, "headProb": float(p[k]),
            "codProb": cp, "accepted": accepted, "reason": reason}


def segment_and_length(img, box):
    x1, y1, x2, y2 = box
    pad = int(round(0.12 * max(x2 - x1, y2 - y1)))
    cx1 = max(0, int(x1) - pad); cy1 = max(0, int(y1) - pad)
    cx2 = min(img.shape[1], int(x2) + pad); cy2 = min(img.shape[0], int(y2) + pad)
    crop = img[cy1:cy2, cx1:cx2]
    r = cv2.resize(crop, (416, 416), interpolation=cv2.INTER_LINEAR)
    x = cv2.cvtColor(r, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    x = (x - MEAN) / STD
    logits = seg.run(None, {seg.get_inputs()[0].name: np.transpose(x, (2, 0, 1))[None]})[0][0]
    m416 = (logits[0] > 0).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(m416, 8)
    if n <= 1:
        return None, None, None
    i = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    mask416 = (lab == i).astype(np.uint8)
    mask = cv2.resize(mask416, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_NEAREST)
    pts = np.column_stack(np.where(mask > 0))[:, ::-1]  # x,y
    if len(pts) < 10:
        return None, None, mask
    hull = cv2.convexHull(pts.astype(np.float32))
    if len(hull) < 3:
        return None, None, mask
    # rotating-calipers-ish: pairwise on the hull (small point count)
    h = hull[:, 0, :]
    best = 0.0; pair = None
    for a in range(len(h)):
        d = np.linalg.norm(h - h[a], axis=1)
        j = int(d.argmax())
        if d[j] > best:
            best = float(d[j]); pair = (h[a].tolist(), h[j].tolist())
    return best, pair, mask


def save_evidence(frame, box, crop, mask, tag):
    OUT.mkdir(parents=True, exist_ok=True)
    img = cv2.imread(str(IMG_DIR / f"{frame:06d}.jpg"))
    vis = img.copy()
    x1, y1, x2, y2 = [int(round(v)) for v in box]
    cv2.rectangle(vis, (x1, y1), (x2, y2), (0, 200, 0), 2)
    cv2.putText(vis, f"{tag} f={frame}", (max(2, x1), max(14, y1 - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 200, 0), 1)
    base = OUT / f"{tag}_{frame}"
    cv2.imwrite(str(base) + "_full.jpg", vis)
    if crop is not None:
        cv2.imwrite(str(base) + "_crop.jpg", crop)
    if mask is not None:
        overlay = cv2.resize(crop, (mask.shape[1], mask.shape[0]))
        overlay[mask > 0] = (0.5 * overlay[mask > 0] + 0.5 * np.array([0, 0, 255])).astype(np.uint8)
        cv2.imwrite(str(base) + "_mask.jpg", overlay)


def main():
    ann = json.loads(ANN.read_text(encoding="utf-8"))
    byid = {t["objectId"]: t for t in ann["tracks"]}
    run = json.loads(RUN.read_text(encoding="utf-8"))
    ev = json.loads(EVAL.read_text(encoding="utf-8"))
    rows = []
    for oid, frames in FRAMES.items():
        t = byid[oid]
        auto = next(r for r in ev["rowsB"] if r["objectId"] == oid)
        auto_entity = next((e for e in run["entities"] if e["entityId"] == auto.get("entity")), None)
        for f in frames:
            b = next((x for x in t["boxes"] if x["f"] == f), None)
            if not b:
                continue
            img = cv2.imread(str(IMG_DIR / f"{f:06d}.jpg"))
            if img is None:
                continue
            box = [b["x1"], b["y1"], b["x2"], b["y2"]]
            logits, crop = classify(img, box, 0.0)
            logits4, _ = classify(img, box, 0.04)
            d0 = head_decision(logits) if logits is not None else None
            d4 = head_decision(logits4) if logits4 is not None else None
            feret, pair, mask = segment_and_length(img, box)
            length = feret * MM_PER_PX if feret else None
            save_evidence(f, box, crop, mask, f"obj{oid}")
            full = b["outside"] == 0 and b["x1"] >= 10 and b["y1"] >= 10 and b["x2"] <= DET_W - 10 and b["y2"] <= DET_H - 10
            rows.append({
                "objectId": oid, "truthSpecies": t["species"], "truthLengthMm": t["lengthMm"],
                "sourceFrame": f, "box": box, "full10px": full,
                "officialIoU": 1.0,
                "diagnosticMargin0": d0, "diagnosticMargin4": d4,
                "classificationLogits639": logits.tolist() if logits is not None else None,
                "segFeretPx": feret, "segFeretPairPx": pair,
                "segLengthMm": length, "scaleMmPerPx": MM_PER_PX,
                "edgeMarginPx": {"left": b["x1"], "top": b["y1"],
                                 "right": DET_W - b["x2"], "bottom": DET_H - b["y2"]},
                "lengthErrorMm": (length - t["lengthMm"]) if length and t["lengthMm"] else None,
                "automatic": {
                    "entity": auto.get("entity"), "predicted": auto.get("predictedSpecies"),
                    "accepted": auto.get("speciesAccepted"), "weightG": auto.get("weightG"),
                    "weightStatus": auto.get("weightStatus"), "bestSourceFrame": auto.get("bestSourceFrame"),
                    "reasons": auto.get("reasons"),
                    "autoLengthMm": auto_entity.get("lengthMm") if auto_entity else None,
                },
            })
    summary = {}
    for oid, rs in __import__("itertools").groupby(sorted(rows, key=lambda r: r["objectId"]), key=lambda r: r["objectId"]):
        rs = list(rs)
        summary[oid] = {
            "truthSpecies": rs[0]["truthSpecies"], "truthLengthMm": rs[0]["truthLengthMm"],
            "frames": len(rs),
            "headTop1": [r["diagnosticMargin0"]["commonName"] for r in rs if r["diagnosticMargin0"]],
            "codProb": [round(r["diagnosticMargin0"]["codProb"], 3) if r["diagnosticMargin0"]["codProb"] is not None else None for r in rs],
            "acceptedFrames": sum(1 for r in rs if r["diagnosticMargin0"] and r["diagnosticMargin0"]["accepted"]),
            "auto": rs[0]["automatic"],
            "lengthsMm": [round(r["segLengthMm"], 1) if r["segLengthMm"] else None for r in rs],
            "lengthErrorsMm": [round(r["lengthErrorMm"], 1) if r["lengthErrorMm"] is not None else None for r in rs],
        }
    out = {"method": "official-box diagnostic at 0% and 4% crop margin; deployed segmentation and length ratio",
           "rows": rows, "summary": summary,
           "note": "Diagnostic uses official labels/boxes for offline evaluation only; automatic rows come from the model's own detection/tracking/frame selection."}
    (OUT / "diagnostic.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=1)[:5000])


if __name__ == "__main__":
    main()
