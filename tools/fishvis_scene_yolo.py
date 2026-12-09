"""Regenerate the FishVIS 80-frame scene with the R5 target-domain YOLO detector
and the R5 FishVIS species head.  Writes the same scene schema as the homepage
expects, plus an evaluation file.

Detector: runs/fishvis-det/weights/best.pt (trained on FishVIS batch_01-02)
Species:  validation/r5/fishvis-head-weights.json on Fishial 639 logits
"""
import json, math
from pathlib import Path
import numpy as np, cv2, onnxruntime as ort
from ultralytics import YOLO

ROOT = Path("D:/fishfish/claude-track"); SITE = ROOT / "site"
BASE = Path("D:/fishfish/validation-data/public-evidence/fishfish-public-data-evidence/fishvis")
ann = json.load(open(BASE / "window_original_annotations.json"))
labels = json.load(open(SITE / "models/fishial-cls-v9.2-labels.json"))
HW = json.load(open(SITE / "validation/r5/fishvis-head-weights.json"))
HMEAN = np.array(HW["mean"], np.float32); HSCALE = np.array(HW["scale"], np.float32)
HCOEF = np.array(HW["coef"], np.float32); HBIAS = np.array(HW["bias"], np.float32)
HCLS = HW["classes"]; HSCI = HW["sci"]; HTHR = HW["acceptThreshold"]
DET = YOLO("D:/fishfish/claude-track/runs/fishvis-det/weights/best.pt")
CLS = ort.InferenceSession(str(SITE / "models/fishial-cls-v9.2-fp16.onnx"), providers=["CPUExecutionProvider"])
CIN = CLS.get_inputs()[0].name
MEAN = np.array([0.485, 0.456, 0.406], np.float32); STD = np.array([0.229, 0.224, 0.225], np.float32)
CONF = 0.25


def detect(img):
    r = DET.predict(img, imgsz=640, conf=CONF, iou=0.45, verbose=False)[0]
    b = r.boxes.xyxy.cpu().numpy(); s = r.boxes.conf.cpu().numpy()
    order = np.argsort(-s)[:30]
    return [([float(v) for v in b[i]], float(s[i])) for i in order]


def classify(img, box):
    H, W = img.shape[:2]
    pad = round(0.04 * max(box[2] - box[0], box[3] - box[1]))
    x1 = max(0, int(box[0] - pad)); y1 = max(0, int(box[1] - pad)); x2 = min(W, int(box[2] + pad)); y2 = min(H, int(box[3] + pad))
    crop = img[y1:y2, x1:x2][:, :, ::-1]
    if crop.size == 0:
        return None, None
    a = cv2.resize(crop, (224, 224)).astype(np.float32) / 255.0
    a = (a - MEAN) / STD
    logits = CLS.run(None, {CIN: a.transpose(2, 0, 1)[None].astype(np.float32)})[0][0]
    e = np.exp(logits - logits.max()); p = e / e.sum(); idx = np.argsort(-p)[:5]
    top5 = [{"name": labels.get(str(int(i)), str(i)), "prob": float(p[i])} for i in idx]
    z = (logits - HMEAN) / HSCALE; s = HCOEF @ z + HBIAS
    e = np.exp(s - s.max()); ph = e / e.sum(); k = int(ph.argmax())
    head = {"name": HCLS[k], "sci": HSCI.get(HCLS[k], HCLS[k]), "prob": float(ph[k]),
            "accepted": bool(ph[k] >= HTHR), "modelVersion": HW["modelVersion"]}
    return top5, head


def iou(a, b):
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1]); x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / (ua + 1e-9)


def near(a, b):
    if iou(a, b) >= 0.2:
        return True
    ca = [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2]; cb = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]
    d = math.hypot(ca[0] - cb[0], ca[1] - cb[1]); diag = math.hypot(a[2] - a[0], a[3] - a[1])
    return d < 0.55 * diag


frames = []
for fk in sorted(ann["original_frame_annotations"], key=int):
    img = cv2.imread(str(BASE / "frames" / f"{int(fk):06d}.jpg"))
    if img is None:
        continue
    obs = [{"box": b, "score": s} for b, s in detect(img)]
    ref = []
    for o in ann["original_frame_annotations"][fk]:
        pts = np.array(o["polygon_points"]); x1, y1 = pts.min(0); x2, y2 = pts.max(0)
        ref.append({"objectId": o["object_id"], "species": o["species"], "fao": o["fao_code"], "lengthMm": o["length_mm"],
                    "label": o["label"], "bbox": [float(x1), float(y1), float(x2), float(y2)]})
    frames.append({"frame": int(fk), "t": (int(fk) - 2532) / 8.0, "img": img, "obs": obs, "ref": ref})

tracks = []; nid = 1
for fi, fr in enumerate(frames):
    used = set()
    for o in sorted(fr["obs"], key=lambda z: -z["score"]):
        tr = next((t for t in tracks if fi - t["last"] <= 3 and t["id"] not in used and near(t["box"], o["box"])), None)
        if tr is None:
            tr = {"id": nid, "last": fi, "box": o["box"], "first": fi, "obs": []}; tracks.append(tr); nid += 1
        used.add(tr["id"]); tr["last"] = fi; tr["box"] = o["box"]; tr["obs"].append((fi, o))

res = []; frame_out = []
for tr in tracks:
    if len(tr["obs"]) < 2:
        continue
    fi, o = max(tr["obs"], key=lambda z: z[1]["score"]); fr = frames[fi]
    top5, head = classify(fr["img"], o["box"])
    ref = None; best = 0
    for r in fr["ref"]:
        v = iou(o["box"], r["bbox"])
        if v > best:
            best = v; ref = r
    res.append({"trackId": tr["id"], "frames": len(tr["obs"]), "firstT": frames[tr["first"]]["t"],
                "lastT": frames[tr["last"]]["t"], "bestT": fr["t"], "box": o["box"], "score": o["score"],
                "speciesTop5": top5, "fishvisHead": head,
                "refSpecies": ref["species"] if ref and best >= .5 else None,
                "refLengthMm": ref["lengthMm"] if ref and best >= .5 else None,
                "refIou": float(best) if ref and best >= .5 else None})
for fr in frames:
    fishes = []
    for tr in tracks:
        for fi, o in tr["obs"]:
            if fi == frames.index(fr):
                fishes.append({"trackId": tr["id"], "bbox": o["box"], "score": o["score"]}); break
    frame_out.append({"t": fr["t"], "fishes": fishes, "reference": fr["ref"]})

scene = {"fps": 8, "duration": 10, "name": "fishvis",
         "generatedBy": "R5 target-domain YOLO detector (batch_01-02) + tracker + FishVIS head; 80 original frames",
         "classifier": "FishVIS head r5 on Fishial v9.2 logits", "headModelVersion": HW["modelVersion"],
         "detector": "fishvis-det-r5 (YOLO11n, 1 class)", "frames": frame_out, "tracks": res,
         "referenceSummary": {"uniqueObjects": 14, "species": 8, "note": "Official FishVIS window labels; reference-only, not model input."}}
(SITE / "assets" / "demo-videos" / "fishvis-scene.json").write_text(json.dumps(scene, ensure_ascii=False), encoding="utf-8")
matched = [t for t in res if t["refSpecies"]]
correct = sum(1 for t in matched if t["fishvisHead"]["name"] == t["refSpecies"])
(SITE / "validation" / "fishvis-scene-eval.json").write_text(json.dumps({
    "tracks": res, "n_frames": len(frames), "n_official_objects": 14,
    "matched_tracks": len(matched), "head_top1_correct": correct,
    "detector": "fishvis-det-r5", "conf": CONF,
    "note": "YOLO detector trained on FishVIS batch_01-02; official labels used only for reference matching. No weight/scale truth."
}, ensure_ascii=False, indent=1), encoding="utf-8")
print(json.dumps({"frames": len(frames), "tracks": len(res), "matched": len(matched), "correct": correct}, indent=1))
