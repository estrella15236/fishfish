"""Extract Fishial 639-d logits for every planned FishVIS object from the
local (verified-size) image ZIP.  This replaces the network Range path when
the full ZIP is already on disk.

Reads:  validation/fishvis-split.json  (planned 759/356/392)
        annotations_extracted/rectified/*run_01*/annotations.xml
        images-2mp-rectified.zip.part (complete 9,134,813,243 B)
Writes: fishvis-logits-npz with train/val/test logits + metadata.
"""
import json, time
from pathlib import Path
import xml.etree.ElementTree as ET
import zipfile
import numpy as np, cv2, onnxruntime as ort

ROOT = Path("D:/fishfish/claude-track"); SITE = ROOT / "site"
FV = Path("D:/fishfish/validation-data/fishvis")
ZIP = FV / "images-2mp-rectified.zip.part"
ANN = FV / "annotations_extracted/rectified"
OUT = FV / "fishvis-logits-full.npz"
MODEL = SITE / "models/fishial-cls-v9.2-fp16.onnx"
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)

split = json.load(open(SITE / "validation/fishvis-split.json", encoding="utf-8"))
planned = {(o["run"], str(o["object_id"])): o for o in split["objects"]}

objects = {}
for run in sorted(ANN.iterdir()):
    if "-run_01-" not in run.name:
        continue
    xml = run / "annotations.xml"
    if not xml.exists():
        continue
    for _, el in ET.iterparse(xml, events=("end",)):
        if el.tag != "track":
            continue
        tid = str(el.get("id")); key = (run.name, tid)
        if key not in planned:
            el.clear(); continue
        best = None
        for b in el.findall("polygon"):
            if b.get("outside") == "1":
                continue
            pts = []
            for xy in (b.get("points") or "").split(";"):
                if "," in xy:
                    x, y = xy.split(",")[:2]; pts.append((float(x), float(y)))
            if len(pts) < 3:
                continue
            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            area = 0.5 * abs(sum(xs[i] * ys[(i + 1) % len(xs)] - xs[(i + 1) % len(xs)] * ys[i] for i in range(len(xs))))
            if best is None or area > best[0]:
                best = (area, int(b.get("frame")), min(xs), min(ys), max(xs), max(ys))
        if best:
            o = planned[key]
            objects[key] = {"run": run.name, "object_id": tid, "label": o.get("label"), "species": o.get("species"),
                            "fao": o.get("fao"), "length_mm": o.get("length_mm"), "frame": best[1],
                            "bbox": [best[2], best[3], best[4], best[5]], "split": o["split"], "batch": o.get("batch")}
        el.clear()
print("planned", len(planned), "objects found", len(objects), flush=True)

sess = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"]); cin = sess.get_inputs()[0].name
out = {s: {"logits": [], "meta": []} for s in ("train", "val", "test")}
failed = []
t0 = time.time(); done = 0
with zipfile.ZipFile(ZIP) as zf:
    for key, o in sorted(objects.items()):
        name = f'rectified/{o["run"]}/{o["frame"]:06d}.jpg'
        try:
            data = zf.read(name)
        except KeyError:
            failed.append((name, "missing")); continue
        im = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if im is None:
            failed.append((name, "decode")); continue
        H, W = im.shape[:2]; x1, y1, x2, y2 = o["bbox"]; pad = 0.04
        mw = (x2 - x1) * pad; mh = (y2 - y1) * pad
        x1 = max(0, int(x1 - mw)); y1 = max(0, int(y1 - mh)); x2 = min(W, int(x2 + mw)); y2 = min(H, int(y2 + mh))
        crop = im[y1:y2, x1:x2][:, :, ::-1]
        if crop.size == 0:
            failed.append((name, "empty")); continue
        a = cv2.resize(crop, (224, 224)).astype(np.float32) / 255.0
        a = (a - MEAN) / STD
        logits = sess.run(None, {cin: a.transpose(2, 0, 1)[None].astype(np.float32)})[0][0].astype(np.float32)
        out[o["split"]]["logits"].append(logits)
        out[o["split"]]["meta"].append({**o, "member": name})
        done += 1
        if done % 100 == 0:
            print(f"done {done}/{len(objects)} elapsed {time.time()-t0:.0f}s", flush=True)

payload = {}
for s, v in out.items():
    if v["logits"]:
        payload[f"{s}_logits"] = np.stack(v["logits"]); payload[f"{s}_meta"] = v["meta"]
tmp = OUT.with_name(OUT.name + ".tmp")
with open(tmp, "wb") as fh:
    np.savez_compressed(fh, **payload)
tmp.replace(OUT)
print("saved", OUT, {s: len(v["logits"]) for s, v in out.items()}, "failed", len(failed), flush=True)
json.dump({"failed": failed}, open(FV / "fishvis-extract-failed.json", "w"), indent=1)
