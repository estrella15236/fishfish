"""Per-video-frame GRIIDC boxes for smooth visualization (23.976 fps).

Runs the same audited detector/tiling/ROI/size filters as the 1 fps count cache,
but on every frame of the display video.  The result is a **visualization-only**
track overlay: counts, tracklet evidence and the audit ledger remain the 15-frame
1 fps `griidc-counts-v2.json`.  Do not mix this cache into the count metrics.

Run: ../.venv/Scripts/python.exe -B tools/fishledger_griidc_tracks.py
"""
from __future__ import annotations

import hashlib
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

sys.path.insert(0, str(Path(__file__).resolve().parent))
import griidc_counts_core as core

SITE = Path(__file__).resolve().parents[1]
VIDEO = SITE / "assets/demo-videos/griidc-mahi-15s.mp4"
ORIGINAL = Path("D:/fishfish/validation-data/griidc/GOPR0080.MP4")
MODEL = SITE / "models/fishial-det-fp16.onnx"
OUT = SITE / "validation/fishledger/v2/griidc-tracks-24fps.json"
MAX_GAP = 5


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    t0 = time.perf_counter()
    session = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
    cap = cv2.VideoCapture(str(VIDEO))
    fps = float(cap.get(cv2.CAP_PROP_FPS))
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    n_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    frames = []
    idx = 0
    while True:
        ok, img = cap.read()
        if not ok:
            break
        boxes, scores = core.tiled(session, img)
        frames.append({
            "i": idx,
            "t": idx / fps,
            "observations": [{"box": [float(v) for v in b], "score": float(s)}
                             for b, s in zip(boxes, scores)],
        })
        idx += 1
        if idx % 30 == 0 or idx == n_frames:
            print(f"{idx}/{n_frames} frames · {time.perf_counter() - t0:.1f}s", flush=True)
    cap.release()
    frames, tracks = core.associate(frames, max_gap=MAX_GAP)
    out_frames = []
    total_boxes = 0
    for fr in frames:
        out_boxes = []
        for o in fr["observations"]:
            b = o["box"]
            out_boxes.append({
                "trackId": o["trackId"],
                "bbox": [round(b[0] / width, 6), round(b[1] / height, 6),
                         round(b[2] / width, 6), round(b[3] / height, 6)],
                "score": round(o["score"], 6),
            })
        total_boxes += len(out_boxes)
        out_frames.append({"i": fr["i"], "t": round(fr["t"], 6), "boxes": out_boxes})
    # At the 15 audited sampled seconds, use the count-cache boxes so the
    # visualization agrees with the table/median at those instants.
    counts_path = SITE / "validation/fishledger/v2/griidc-counts-v2.json"
    aligned = 0
    if counts_path.exists():
        counts = json.loads(counts_path.read_text(encoding="utf-8"))
        for cf in counts.get("frames", []):
            idx = int(round(float(cf["demoTimeS"]) * fps))
            if 0 <= idx < len(out_frames):
                out_frames[idx]["boxes"] = [
                    {"trackId": b["trackId"], "bbox": b["bbox"], "score": b.get("score", 0.0)}
                    for b in cf.get("boxes", [])
                ]
                aligned += 1
        total_boxes = sum(len(fr["boxes"]) for fr in out_frames)
    stable = sum(1 for t in tracks if len(t["times"]) >= 2)
    out = {
        "schemaVersion": "fishledger-griidc-tracks-v1",
        "sourceVideo": str(VIDEO.relative_to(SITE)).replace("\\", "/"),
        "sourceSha256": sha256(VIDEO),
        "original": str(ORIGINAL).replace("\\", "/"),
        "model": str(MODEL.relative_to(SITE)).replace("\\", "/"),
        "modelSha256": sha256(MODEL),
        "fps": round(fps, 6),
        "width": width, "height": height, "frames": len(out_frames),
        "parameters": {"tiles": core.TILES, "overlap": core.OVERLAP, "confidence": core.CONF,
                       "nmsIou": core.NMS_IOU, "nmsCap": core.NMS_CAP, "roi": list(core.ROI),
                       "maxGap": MAX_GAP},
        "stats": {"boxes": total_boxes, "tracks": len(tracks), "tracksAtLeastTwo": stable,
                  "frames": len(out_frames), "fps": round(fps, 6), "alignedCountFrames": aligned},
        "note": ("Per-video-frame visualization tracking, not the count evidence. "
                 "Counts and tracklets remain validation/fishledger/v2/griidc-counts-v2.json "
                 "(15 frames at 1 fps). At those 15 sampled seconds the boxes are replaced "
                 "by the audited count boxes."),
        "framesData": out_frames,
        "elapsedSec": round(time.perf_counter() - t0, 1),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"out": str(OUT.relative_to(SITE)), "bytes": OUT.stat().st_size,
                      "frames": len(out_frames), "boxes": total_boxes,
                      "tracks": len(tracks), "stable": stable,
                      "elapsedSec": out["elapsedSec"]}, indent=1), flush=True)


if __name__ == "__main__":
    main()
