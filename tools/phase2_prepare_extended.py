"""Prepare the 41 s FishVIS batch_04 window (source frames 760-1087).

Reads the official ZIPs directly (no full extraction):
  annotations-2mp-rectified.zip : rectified/20231213-batch_04-run_01-no_occlusion/annotations.xml
  images-2mp-rectified.zip      : the 328 JPEG members for the window

Outputs (outside the public repo):
  validation-data/fishvis/phase2/annotations-760-1087.json
  validation-data/fishvis/phase2/fishvis-b04-760-1087.webm  (VP9, 8 fps, 678x542)
  validation-data/fishvis/phase2/frames/                     (cached evidence frames)

Manifest (inside the repo):
  validation/phase2/input-manifest.json
"""
from __future__ import annotations
import hashlib
import json
import os
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import cv2
import numpy as np

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
DATA = Path(os.environ.get("FISHFISH_FISHVIS_DIR", ROOT / "validation-data/fishvis"))
OUT = DATA / "phase2"
ANN_ZIP = DATA / "annotations-2mp-rectified.zip.part"
IMG_ZIP = DATA / "images-2mp-rectified.zip.part"
MEMBER_DIR = "rectified/20231213-batch_04-run_01-no_occlusion"
ANN_MEMBER = MEMBER_DIR + "/annotations.xml"
FRAME_START, FRAME_END = 760, 1087
FPS, W, H = 8.0, 678, 542
A_START, A_END = 840, 919
ORIGINAL_13 = {"21", "22", "23", "24", "25", "26", "27", "28", "29", "30", "31", "32", "35"}


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha256_file(p: Path):
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_annotations():
    out_json = OUT / "annotations-760-1087.json"
    if out_json.exists():
        return json.loads(out_json.read_text(encoding="utf-8"))
    z = zipfile.ZipFile(ANN_ZIP)
    raw = z.read(ANN_MEMBER)
    tracks = []
    for event, elem in ET.iterparse(ANN_ZIP and z.open(ANN_MEMBER), events=("end",)):
        if elem.tag != "track":
            continue
        attrs = {a.get("name"): (a.text or "") for a in elem.findall("attribute")}
        boxes = []
        for poly in elem.findall("polygon"):
            f = int(poly.get("frame"))
            if f < FRAME_START or f > FRAME_END:
                continue
            pts = [tuple(map(float, p.split(","))) for p in poly.get("points", "").split(";") if p]
            if not pts:
                continue
            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            boxes.append({"f": f, "x1": min(xs), "y1": min(ys), "x2": max(xs), "y2": max(ys),
                          "outside": int(poly.get("outside", "0")), "occluded": int(poly.get("occluded", "0"))})
        if boxes:
            full = [b["f"] for b in boxes if b["outside"] == 0 and b["x1"] >= 10 and b["y1"] >= 10 and b["x2"] <= W - 10 and b["y2"] <= H - 10]
            tracks.append({
                "objectId": attrs.get("object_id"),
                "cvatTrackId": elem.get("id"),
                "species": attrs.get("species"),
                "fao": attrs.get("fao_code"),
                "lengthMm": float(attrs["length"]) if attrs.get("length") else None,
                "firstFrame": min(b["f"] for b in boxes),
                "lastFrame": max(b["f"] for b in boxes),
                "frames": len(boxes),
                "fullFrames10px": full,
                "fullRange10px": [min(full), max(full)] if full else None,
                "boxes": boxes,
            })
        elem.clear()
    tracks.sort(key=lambda t: int(t["objectId"] or 0))
    payload = {
        "datasetVersion": "FishVIS v1.02",
        "batchId": "batch_04",
        "runId": "run_01",
        "representation": "2mp rectified",
        "frameStart": FRAME_START, "frameEnd": FRAME_END, "fps": FPS, "width": W, "height": H,
        "annotationMember": ANN_MEMBER,
        "annotationSha256": sha256_bytes(raw),
        "lengthMeaning": "Total length (mm)",
        "weightInformation": "No",
        "officialObjectsInWindow": len(tracks),
        "tracks": tracks,
    }
    OUT.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return payload


def build_video():
    video = OUT / "fishvis-b04-760-1087.webm"
    frames_dir = OUT / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)
    if video.exists() and video.stat().st_size > 1000:
        return video, sha256_file(video)
    z = zipfile.ZipFile(IMG_ZIP)
    writer = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"VP90"), FPS, (W, H))
    if not writer.isOpened():
        raise SystemExit("VP9 writer unavailable")
    missing = []
    for f in range(FRAME_START, FRAME_END + 1):
        member = f"{MEMBER_DIR}/{f:06d}.jpg"
        cache = frames_dir / f"{f:06d}.jpg"
        if cache.exists():
            data = cache.read_bytes()
        else:
            try:
                data = z.read(member)
            except KeyError:
                missing.append(f)
                continue
            cache.write_bytes(data)
        im = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if im is None:
            missing.append(f)
            continue
        if im.shape[1] != W or im.shape[0] != H:
            im = cv2.resize(im, (W, H), interpolation=cv2.INTER_AREA)
        writer.write(im)
    writer.release()
    if missing:
        (OUT / "missing-frames.json").write_text(json.dumps(missing), encoding="utf-8")
    return video, sha256_file(video)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    ann = parse_annotations()
    video, vhash = build_video()
    by_id = {t["objectId"]: t for t in ann["tracks"]}
    original = [by_id.get(o) for o in sorted(ORIGINAL_13, key=int)]
    window_objects = [t for t in ann["tracks"] if t["firstFrame"] <= FRAME_END and t["lastFrame"] >= FRAME_START]
    manifest = {
        "schemaVersion": "phase2-input-v1",
        "datasetVersion": ann["datasetVersion"],
        "batchId": ann["batchId"], "runId": ann["runId"],
        "representation": ann["representation"],
        "video": {
            "path": str(video),
            "sha256": vhash,
            "byteSize": video.stat().st_size,
            "width": W, "height": H, "fps": FPS,
            "sourceFrameStart": FRAME_START, "sourceFrameEnd": FRAME_END,
            "frames": FRAME_END - FRAME_START + 1,
            "durationSec": (FRAME_END - FRAME_START + 1) / FPS,
            "timeToSourceFrame": f"sourceFrame = {FRAME_START} + round(t * {FPS})",
        },
        "originalTenSecond": {
            "sourceFrameStart": A_START, "sourceFrameEnd": A_END, "frames": A_END - A_START + 1,
            "videoPath": "runs/stage2_r1/fishvis/upload-test.mp4",
            "officialObjects": 13,
        },
        "annotations": {
            "path": str(OUT / "annotations-760-1087.json"),
            "sha256": sha256_file(OUT / "annotations-760-1087.json"),
            "member": ANN_MEMBER,
            "memberSha256": ann["annotationSha256"],
            "lengthMeaning": ann["lengthMeaning"],
            "weightInformation": ann["weightInformation"],
        },
        "evaluationSets": {
            "A_original10s": {"frameRange": [A_START, A_END], "objects": 13},
            "B_original13_in_41s": {"frameRange": [FRAME_START, FRAME_END], "objects": len(original),
                                    "objectIds": sorted(ORIGINAL_13, key=int)},
            "C_all_individuals_in_41s": {"frameRange": [FRAME_START, FRAME_END], "objects": len(window_objects),
                                         "objectIds": [t["objectId"] for t in window_objects]},
        },
        "original13": [{
            "objectId": t["objectId"], "species": t["species"], "lengthMm": t["lengthMm"],
            "fullRange10px": t["fullRange10px"], "fullFrames10px": len(t["fullFrames10px"]),
            "firstFrame": t["firstFrame"], "lastFrame": t["lastFrame"],
        } for t in original],
        "sourceZips": {
            "annotations": {"path": str(ANN_ZIP), "member": ANN_MEMBER},
            "images": {"path": str(IMG_ZIP), "memberPattern": MEMBER_DIR + "/{frame:06d}.jpg"},
            "record": "https://zenodo.org/records/21682300",
        },
    }
    (SITE / "validation/phase2").mkdir(parents=True, exist_ok=True)
    mp = SITE / "validation/phase2/input-manifest.json"
    mp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "video": str(video), "videoSha": vhash[:16], "objectsC": len(window_objects),
        "original13": len(original), "annotationSha": ann["annotationSha256"][:16],
        "fullFrames": {t["objectId"]: len(t["fullFrames10px"]) for t in original},
    }, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
