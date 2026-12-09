"""Build a YOLO detection dataset from the FishVIS v1.02 annotations + local ZIP.

FishVIS is a rectified top-down imaging setup with many annotated fish; it is the
closest available domain to the Rockfish bucket footage.  We export one frame per
annotated object (the largest-polygon frame) and include *every* object visible
on that frame, so the detector learns 1-4 fish per image.

Output: D:/fishfish/validation-data/fishvis-det/{images,labels}/{train,val}
"""
import json, xml.etree.ElementTree as ET, zipfile, math, os, time
from pathlib import Path
import cv2, numpy as np

ROOT = Path("D:/fishfish/claude-track"); SITE = ROOT / "site"
FV = Path("D:/fishfish/validation-data/fishvis")
ZIP = FV / "images-2mp-rectified.zip.part"
ANN = FV / "annotations_extracted/rectified"
OUT = Path("D:/fishfish/validation-data/fishvis-det")
SIZE = 640
SPLIT_RUNS = {
    "train": ["20231212-batch_01-run_01-no_occlusion", "20231212-batch_02-run_01-no_occlusion"],
    "val": ["20231213-batch_03-run_01-no_occlusion"],
}

def parse_run(run):
    """Return {frame: [(x1,y1,x2,y2), ...]} using all non-outside polygons."""
    xml = ANN / run / "annotations.xml"
    frames = {}
    for _, el in ET.iterparse(xml, events=("end",)):
        if el.tag != "track":
            continue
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
            f = int(b.get("frame"))
            frames.setdefault(f, []).append((min(xs), min(ys), max(xs), max(ys)))
        el.clear()
    return frames

def main():
    for sub in ("train", "val"):
        (OUT / "images" / sub).mkdir(parents=True, exist_ok=True)
        (OUT / "labels" / sub).mkdir(parents=True, exist_ok=True)
    manifest = {"size": SIZE, "splits": {}, "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    zf = zipfile.ZipFile(ZIP)
    names = set(zf.namelist())
    for split, runs in SPLIT_RUNS.items():
        # one frame per object (largest box), then dedupe frames
        pick = {}; cache = {}
        for run in runs:
            frames = parse_run(run); cache[run] = frames
            for f, boxes in frames.items():
                best = max(boxes, key=lambda b: (b[2]-b[0])*(b[3]-b[1]))
                area = (best[2]-best[0])*(best[3]-best[1])
                if f not in pick or area > pick[f][0]:
                    pick[f] = (area, run)
        keys = sorted(pick)
        maxf = 2200 if split == "train" else 700
        step = max(1, len(keys) // maxf)
        keys = keys[::step][:maxf]
        written = 0; skipped = 0
        for f in keys:
            _, run = pick[f]
            member = f"rectified/{run}/{f:06d}.jpg"
            if member not in names:
                skipped += 1; continue
            data = zf.read(member)
            im = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
            if im is None:
                skipped += 1; continue
            H, W = im.shape[:2]
            # resize to SIZE with letterbox so the annotation transform stays invertible
            r = min(SIZE / W, SIZE / H); nw, nh = int(round(W*r)), int(round(H*r))
            canvas = np.full((SIZE, SIZE, 3), 114, np.uint8)
            dw, dh = (SIZE-nw)//2, (SIZE-nh)//2
            canvas[dh:dh+nh, dw:dw+nw] = cv2.resize(im, (nw, nh), interpolation=cv2.INTER_AREA)
            boxes = cache[run][f]
            lines = []
            for x1, y1, x2, y2 in boxes:
                cx = (x1+x2)/2*r+dw; cy = (y1+y2)/2*r+dh
                bw = (x2-x1)*r; bh = (y2-y1)*r
                # ignore degenerate / tiny boxes
                if bw < 6 or bh < 6 or bw > SIZE or bh > SIZE:
                    continue
                lines.append(f"0 {cx/SIZE:.6f} {cy/SIZE:.6f} {bw/SIZE:.6f} {bh/SIZE:.6f}")
            if not lines:
                continue
            stem = f"{run.split('-')[1]}_{f:06d}"
            cv2.imwrite(str(OUT / "images" / split / (stem+".jpg")), canvas, [cv2.IMWRITE_JPEG_QUALITY, 92])
            (OUT / "labels" / split / (stem+".txt")).write_text("\n".join(lines)+"\n", encoding="utf-8")
            written += 1
        manifest["splits"][split] = {"frames": written, "skipped": skipped}
        print(split, "frames", written, "skipped", skipped, flush=True)
    zf.close()
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")

if __name__ == "__main__":
    main()
