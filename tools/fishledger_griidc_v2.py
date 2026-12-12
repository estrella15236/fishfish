"""Build the GRIIDC pure-count replay cache (griidc-counts-v2.json).

Runs only the audited detector and association functions from
`tools/griidc_counts_core.py`.  No length, weight, species or group-weight
estimate is produced.  The scene written for the browser contains detection
boxes, tracklet ids and the inventory reference only.
"""
from __future__ import annotations

import csv
import hashlib
import json
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

import griidc_counts_core as core

SITE = Path(__file__).resolve().parents[1]
DATA = Path("D:/fishfish/validation-data/griidc")
ORIGINAL = DATA / "GOPR0080.MP4"
CLIP = DATA / "griidc-15-30s-5fps.mp4"
DISPLAY = SITE / "assets/demo-videos/griidc-mahi-15s.mp4"
TABLE = DATA / "table_199483"
MODEL = SITE / "models/fishial-det-fp16.onnx"
SOURCE = SITE / "tools/griidc_analysis_fast.py"
OUT = SITE / "validation/fishledger/v2/griidc-counts-v2.json"
SCENE = SITE / "assets/demo-videos/griidc-scene.json"

EXPECTED_COUNTS = [11, 13, 11, 13, 17, 14, 13, 16, 12, 12, 12, 12, 11, 11, 11]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def inventory():
    rows = list(csv.reader(TABLE.open(encoding="utf-8-sig"), delimiter="\t"))
    row = next(r for r in rows if r[0] == "Go Pro 80")
    tagged = [int(x) for x in row[2].split(",") if x]
    untagged = [int(x) for x in row[3].split(",") if x]
    ids = sorted(tagged + untagged)
    assert ids == list(range(1, 17)), ids
    return {"count": len(ids), "ids": ids, "tagged": len(tagged), "untagged": len(untagged),
            "table": "table_199483", "videoRow": "Go Pro 80", "group": row[1],
            "kind": "closed-tank inventory; not per-frame ground truth"}


def main():
    session = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    cap = cv2.VideoCapture(str(CLIP))
    fps = cap.get(cv2.CAP_PROP_FPS)
    assert abs(fps - 5.0) < 1e-6, fps
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    orig = cv2.VideoCapture(str(ORIGINAL))
    orig_fps = orig.get(cv2.CAP_PROP_FPS)
    frames = []
    n = 0
    t0 = time.perf_counter()
    while True:
        ok, img = cap.read()
        if not ok:
            break
        if n % 5 == 0:
            boxes, scores = core.tiled(session, img)
            frames.append({
                "analysisFrame": n,
                "analysisTimeS": n / fps,
                "demoTimeS": len(frames) / 1.0,
                "originalTimeS": 15.0 + n / fps,
                "observations": [{"box": [float(v) for v in b], "score": float(s)}
                                 for b, s in zip(boxes, scores)],
            })
        n += 1
    cap.release()
    assert len(frames) == 15, len(frames)

    frames, tracks = core.associate(frames)
    for fr in frames:
        orig.set(cv2.CAP_PROP_POS_MSEC, fr["originalTimeS"] * 1000.0)
        ok, _ = orig.read()
        if ok:
            fr["originalFrameIndex"] = int(orig.get(cv2.CAP_PROP_POS_FRAMES)) - 1
        else:
            fr["originalFrameIndex"] = int(round(fr["originalTimeS"] * orig_fps))
        fr["count"] = len(fr["observations"])
        fr["trackIds"] = [o["trackId"] for o in fr["observations"]]
        fr["boxes"] = [{"trackId": o["trackId"],
                        "bbox": [round(o["box"][0] / width, 6), round(o["box"][1] / height, 6),
                                 round(o["box"][2] / width, 6), round(o["box"][3] / height, 6)],
                        "score": round(o["score"], 6)} for o in fr["observations"]]
    orig.release()

    counts = [f["count"] for f in frames]
    assert counts == EXPECTED_COUNTS, counts
    median = float(np.median(counts))
    stable = {t["id"]: t["times"] for t in tracks if len(t["times"]) >= 2}
    assert len(stable) == 30, len(stable)
    gap = stable.get(6)
    assert gap == [0, 2, 3], gap

    out = {
        "schemaVersion": "fishledger-griidc-counts-v2",
        "runId": "griidc-15-30s-5fps-count-v2",
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "clip": {"path": str(CLIP).replace("\\", "/"), "sourceTimeRangeS": [15, 30],
                 "fps": fps, "frames": n, "analysisFrames": len(frames),
                 "sampling": "every 5th frame", "width": width, "height": height,
                 "original": str(ORIGINAL).replace("\\", "/"), "originalFps": orig_fps},
        "parameters": {"tiles": core.TILES, "overlap": core.OVERLAP, "confidence": core.CONF,
                       "nmsIou": core.NMS_IOU, "nmsCap": core.NMS_CAP, "roi": list(core.ROI),
                       "association": "near rule, at most two sampled frames gap",
                       "source": str(SOURCE.relative_to(SITE)).replace("\\", "/")},
        "inventory": inventory(),
        "frames": frames,
        "stats": {
            "counts": counts, "median": median,
            "tracks": len(tracks), "tracksAtLeastTwo": len(stable),
            "uniqueCount": {"value": None, "status": "rejected", "reason": "identity_unresolved",
                            "note": "Fragments and per-frame detections cannot resolve unique identity; no median is substituted."},
            "frame4Example": {"demoTimeS": frames[4]["demoTimeS"], "count": frames[4]["count"],
                              "note": "The 4 s frame detects 17 fish; this is why per-frame detections are not the inventory count."},
            "samplingGapExample": {"trackId": 6, "analysisFrames": gap, "demoTimeS": gap,
                                   "note": "Track 6 is absent from frame 1 and reappears at frames 2 and 3."},
        },
        "tracks": [{"trackId": t["id"], "times": t["times"], "first": t["first"], "last": t["last"]}
                   for t in tracks if len(t["times"]) >= 2],
        "hashes": {"original": sha256(ORIGINAL), "analysisClip": sha256(CLIP),
                   "displayVideo": sha256(DISPLAY), "table": sha256(TABLE),
                   "model": sha256(MODEL), "source": sha256(SOURCE)},
        "versions": {"python": __import__("sys").version.split()[0], "cv2": cv2.__version__,
                     "onnxruntime": ort.__version__, "numpy": np.__version__},
        "elapsedSec": round(time.perf_counter() - t0, 2),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")

    scene = {
        "schemaVersion": "griidc-count-scene-v2",
        "name": "griidc",
        "fps": 1,
        "duration": 15,
        "classifier": "none (count only)",
        "generatedBy": "tools/fishledger_griidc_v2.py from audited detector + association",
        "countingMode": "closed_tank_inventory",
        "reference": {"count": 16, "kind": "inventory",
                      "source": "table_199483 Go Pro 80",
                      "note": "Inventory of tagged + untagged ids; not per-frame ground truth."},
        "countsSource": "validation/fishledger/v2/griidc-counts-v2.json",
        "frames": [{"t": f["demoTimeS"], "analysisFrame": f["analysisFrame"],
                    "originalFrameIndex": f["originalFrameIndex"], "count": f["count"],
                    "fishes": [{"trackId": b["trackId"], "bbox": b["bbox"], "score": b["score"]}
                               for b in f["boxes"]]} for f in frames],
        "tracks": [{"trackId": t["id"], "frames": len(t["times"]), "first": t["times"][0],
                    "last": t["times"][-1]} for t in tracks],
    }
    SCENE.write_text(json.dumps(scene, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"counts": counts, "median": median, "tracks": len(tracks),
                      "tracksGe2": len(stable), "elapsedSec": out["elapsedSec"]}, indent=1))


if __name__ == "__main__":
    main()
