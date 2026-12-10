"""Stage 2 / R1: prepare FishVIS v1.02 individual/length dataset.

Reads the official 2MP-rectified CVAT annotations.  The R5 manifest parser
missed the per-track <attribute name="length"> field; this script reads it
directly and records the original field, unit and length definition.

Outputs (RUN = D:/fishfish/runs/stage2_r1):
  fishvis/individuals.csv
  fishvis/observations.csv
  fishvis/split-manifest.json
  fishvis/species-length-ranges.json

Outputs (PUB = site/validation/stage2_r1):
  species-support.csv
  dataset-audit.csv
"""
from __future__ import annotations
import argparse, csv, json, math, re
from collections import Counter, defaultdict
from pathlib import Path
import xml.etree.ElementTree as ET
import cv2
import numpy as np

ROOT = Path("D:/fishfish")
SITE = ROOT / "claude-track" / "site"
FV = ROOT / "validation-data" / "fishvis"
ANN = FV / "annotations_extracted" / "rectified"
RUN = ROOT / "runs" / "stage2_r1"
PUB = SITE / "validation" / "stage2_r1"

# FishBase Bayesian LWR, W(g) = a * TL(cm)^b.  Values read 2026-12-10 from
# https://www.fishbase.se/summary/<Genus>-<species>.html
# (Bayesian length-weight line, Ref. 93245).  Only fish; squid/lobster are
# deliberately unsupported because their length definition is not TL.
FISH_LWR = {
    "European plaice": ("Pleuronectes platessa", 0.00776, 3.07),
    "Whiting": ("Merlangius merlangus", 0.00631, 3.06),
    "Atlantic cod": ("Gadus morhua", 0.00676, 3.08),
    "Common dab": ("Limanda limanda", 0.00776, 3.09),
    "Haddock": ("Melanogrammus aeglefinus", 0.00661, 3.08),
    "Atlantic herring": ("Clupea harengus", 0.00550, 3.10),
    "European flounder": ("Platichthys flesus", 0.00759, 3.07),
    "European hake": ("Merluccius merluccius", 0.00513, 3.11),
    "Lemon sole": ("Microstomus kitt", 0.00741, 3.09),
    "American plaice": ("Hippoglossoides platessoides", 0.00646, 3.06),
    "Gray gurnard": ("Eutrigla gurnardus", 0.00661, 3.06),
}
SUPPORTED_NONFISH = {"European squid": "cephalopod, mantle length; no TL LWR",
                     "Norway lobster": "crustacean, carapace length; no TL LWR"}


def parse_polygon(text: str):
    pts = []
    for xy in (text or "").split(";"):
        if "," in xy:
            x, y = xy.split(",")[:2]
            pts.append((float(x), float(y)))
    return pts


def polygon_area(pts):
    if len(pts) < 3:
        return 0.0
    return 0.5 * abs(sum(pts[i][0] * pts[(i + 1) % len(pts)][1] -
                         pts[(i + 1) % len(pts)][0] * pts[i][1]
                         for i in range(len(pts))))


def features_from_polygon(pts, W, H):
    mask = np.zeros((H, W), np.uint8)
    cv2.fillPoly(mask, [np.array(pts, np.int32)], 1)
    ys, xs = np.nonzero(mask)
    if len(xs) < 10:
        return None
    area = float(len(xs))
    x1, x2 = float(xs.min()), float(xs.max())
    y1, y2 = float(ys.min()), float(ys.max())
    bw, bh = max(1.0, x2 - x1 + 1), max(1.0, y2 - y1 + 1)
    hull = cv2.convexHull(np.column_stack([xs, ys]).astype(np.int32))
    hull = hull.reshape(-1, 2).astype(np.float64)
    feret = 0.0
    for i in range(len(hull)):
        d = np.linalg.norm(hull - hull[i], axis=1)
        feret = max(feret, float(d.max()))
    cnts, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    perim = float(sum(cv2.arcLength(c, True) for c in cnts))
    cx, cy = float(xs.mean()), float(ys.mean())
    return {
        "area_px": area,
        "bbox_w": bw, "bbox_h": bh,
        "feret_px": feret,
        "sqrt_area": math.sqrt(area),
        "perimeter_px": perim,
        "cx_norm": cx / W, "cy_norm": cy / H,
        "aspect": max(bw, bh) / max(1.0, min(bw, bh)),
        "fill": area / (bw * bh),
        "cx_feret": (cx / W) * feret,
        "cy_feret": (cy / H) * feret,
        "bbox_diag": math.hypot(bw, bh),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check-only", action="store_true")
    args = ap.parse_args()
    RUN.joinpath("fishvis").mkdir(parents=True, exist_ok=True)
    PUB.mkdir(parents=True, exist_ok=True)

    runs = sorted([p for p in ANN.iterdir() if p.is_dir()])
    all_records = []
    duplicate_report = []
    for rd in runs:
        xml = rd / "annotations.xml"
        if not xml.exists():
            continue
        root = ET.parse(xml).getroot()
        video = root.find(".//video")
        meta = {}
        if video is not None and video.text:
            for line in video.text.splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    meta[k.strip()] = v.strip()
        W = int(meta.get("resolution", "678x542").split("x")[0])
        H = int(meta.get("resolution", "678x542").split("x")[1])
        fps = float(meta.get("fps", 8))
        run_name = rd.name
        batch = re.search(r"(batch_\d+)", run_name).group(1)
        run_no = re.search(r"run_(\d+)", run_name).group(1)
        for tr in root.findall("track"):
            attrs = {a.get("name"): (a.text or "").strip() for a in tr.findall("attribute")}
            polys = []
            for b in tr.findall("polygon"):
                if b.get("outside") == "1":
                    continue
                pts = parse_polygon(b.get("points"))
                if len(pts) >= 3:
                    polys.append((polygon_area(pts), int(b.get("frame")), pts))
            if not polys:
                continue
            polys.sort(key=lambda x: x[0], reverse=True)
            area, frame, best = polys[0]
            feat = features_from_polygon(best, W, H)
            if feat is None:
                continue
            length_raw = attrs.get("length")
            try:
                length_mm = float(length_raw) if length_raw not in (None, "") else None
            except Exception:
                length_mm = None
            all_records.append({
                "run": run_name, "batch": batch, "run_no": run_no,
                "track_id": tr.get("id"), "object_id": attrs.get("object_id") or tr.get("id"),
                "species": attrs.get("species") or "", "fao": attrs.get("fao_code") or "",
                "length_raw": length_raw, "length_mm": length_mm,
                "length_type": "TL" if (attrs.get("species") not in SUPPORTED_NONFISH) else "ML",
                "length_unit_raw": "mm (XML length_mapping fish: Total length (mm))",
                "n_polygons": len(tr.findall("polygon")), "best_frame": frame,
                "img_w": W, "img_h": H, "fps": fps,
                **feat,
            })
        # duplicate physical fish across run_01/run_02, grouped by batch
        ids1 = {r["object_id"] for r in all_records if r["batch"] == batch and r["run_no"] == "01"}
        ids2 = {r["object_id"] for r in all_records if r["batch"] == batch and r["run_no"] == "02"}
        if ids1 or ids2:
            duplicate_report.append({"batch": batch, "run": run_name, "run01_objects": len(ids1),
                                     "run02_objects": len(ids2), "intersection": len(ids1 & ids2)})

    if args.check_only:
        print(json.dumps({"n_runs": len(runs), "n_records": len(all_records)}, indent=1))
        return

    # unique individuals: run_01 only; run_02 repeats physical fish
    unique = [r for r in all_records if r["run_no"] == "01"]
    for r in unique:
        r["split"] = "train" if r["batch"] in ("batch_01", "batch_02") else "val" if r["batch"] == "batch_03" else "test"
        r["individual_key"] = f'{r["batch"]}|{r["object_id"]}'

    # split intersection must be zero on individual_key; object_id alone is
    # only unique inside a batch (CVAT restarts numbering per run).
    by_split = defaultdict(set)
    for r in unique:
        by_split[r["split"]].add(r["individual_key"])
    inter = {}
    splits = sorted(by_split)
    for i, a in enumerate(splits):
        for b in splits[i + 1:]:
            inter[f"{a}&{b}"] = len(by_split[a] & by_split[b])

    # write individuals
    ind_fields = ["individual_key", "batch", "run", "object_id", "species", "fao",
                  "length_mm", "length_type", "split", "n_polygons", "best_frame",
                  "img_w", "img_h", "fps"]
    with open(RUN / "fishvis" / "individuals.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=ind_fields)
        w.writeheader()
        for r in sorted(unique, key=lambda x: (x["split"], x["batch"], int(x["object_id"]))):
            w.writerow({k: r.get(k) for k in ind_fields})

    obs_fields = ["individual_key", "batch", "run", "object_id", "species", "length_mm", "length_type",
                  "split", "best_frame", "img_w", "img_h", "area_px", "bbox_w", "bbox_h", "feret_px",
                  "sqrt_area", "perimeter_px", "cx_norm", "cy_norm", "aspect", "fill", "cx_feret",
                  "cy_feret", "bbox_diag"]
    with open(RUN / "fishvis" / "observations.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=obs_fields)
        w.writeheader()
        for r in unique:
            w.writerow({k: r.get(k) for k in obs_fields})

    # length ranges by species (train+val+test observed; for applicability only)
    ranges = {}
    for sp in sorted({r["species"] for r in unique if r["species"] in FISH_LWR}):
        vals = [r["length_mm"] for r in unique if r["species"] == sp and r["length_mm"]]
        if vals:
            ranges[sp] = {"n": len(vals), "min_mm": min(vals), "max_mm": max(vals),
                          "median_mm": float(np.median(vals))}

    split_summary = {}
    for s in ("train", "val", "test"):
        rows = [r for r in unique if r["split"] == s]
        split_summary[s] = {"n": len(rows), "classes": dict(Counter(r["species"] for r in rows)),
                            "length_mm": {"n": sum(1 for r in rows if r["length_mm"]),
                                          "min": min([r["length_mm"] for r in rows if r["length_mm"]], default=None),
                                          "max": max([r["length_mm"] for r in rows if r["length_mm"]], default=None)}}

    split_manifest = {
        "dataset": "FishVIS v1.02 2mp-rectified",
        "protocol": "unique individuals run_01 only; train batch_01-02, val batch_03, test batch_04; run_02 excluded as repeated physical fish",
        "n_individuals": len(unique), "n_records_all_runs": len(all_records),
        "splits": split_summary,
        "batch_object_id_intersections": inter,
        "run01_run02_duplicate_check": duplicate_report,
        "length_field": {"raw_name": "attribute name=length", "raw_unit": "mm",
                         "length_definition": "fish=Total length (TL); cephalopod=Mantle length",
                         "r5_loss_point": "validation/fishvis-full-manifest.json parser did not read track attributes, so length_mm was null"},
        "geometry": {"source_resolution": "678x542", "web_clip": "678x542, 8 fps, 10 s",
                     "sampling_4fps": "every 2nd source frame; source frame 24 -> 3.00 s at 8 fps"},
    }
    (RUN / "fishvis" / "split-manifest.json").write_text(json.dumps(split_manifest, ensure_ascii=False, indent=1), encoding="utf-8")
    (RUN / "fishvis" / "species-length-ranges.json").write_text(json.dumps(ranges, ensure_ascii=False, indent=1), encoding="utf-8")

    # species support
    sup_rows = []
    for sp in sorted({r["species"] for r in unique if r["species"]}):
        rows = [r for r in unique if r["species"] == sp]
        n_train = sum(1 for r in rows if r["split"] == "train")
        n_val = sum(1 for r in rows if r["split"] == "val")
        n_test = sum(1 for r in rows if r["split"] == "test")
        n_len = sum(1 for r in rows if r["length_mm"])
        if sp in FISH_LWR:
            sci, a, b = FISH_LWR[sp]
            rr = ranges.get(sp, {})
            sup_rows.append({"species": sp, "scientific_name": sci, "n_train": n_train, "n_val": n_val,
                             "n_test": n_test, "n_length": n_len, "length_type": "TL",
                             "length_unit": "mm", "a": a, "b": b,
                             "min_cm": round(rr.get("min_mm", 0) / 10, 2) if rr else "",
                             "max_cm": round(rr.get("max_mm", 0) / 10, 2) if rr else "",
                             "coefficient_source": "FishBase Bayesian LWR (Ref. 93245), read 2026-12-10",
                             "weight_eligible": "yes", "notes": ""})
        else:
            sup_rows.append({"species": sp, "scientific_name": "", "n_train": n_train, "n_val": n_val,
                             "n_test": n_test, "n_length": n_len, "length_type": "ML" if sp in SUPPORTED_NONFISH else "",
                             "length_unit": "mm", "a": "", "b": "", "min_cm": "", "max_cm": "",
                             "coefficient_source": "", "weight_eligible": "no",
                             "notes": SUPPORTED_NONFISH.get(sp, "no verified TL LWR in this round")})
    with open(PUB / "species-support.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(sup_rows[0].keys()))
        w.writeheader(); w.writerows(sup_rows)

    # dataset audit
    audit = [{
        "dataset": "FishVIS v1.02", "source": "https://zenodo.org/records/21682300",
        "license": "CC BY 4.0", "video": "8 runs; 10 s window 678x542 8 fps",
        "individuals": len(unique), "species": len({r["species"] for r in unique}),
        "length_mm": sum(1 for r in unique if r["length_mm"]),
        "weight_gt": 0, "boxes": "polygons", "masks": "polygons", "track_ids": "batch+object_id",
        "status": "used", "notes": "run_02 repeats physical fish; run_01 only for split",
    }, {
        "dataset": "Killifish", "source": "https://datadryad.org/dataset/doi%3A10.5061/dryad.xwdbrv1pt",
        "license": "CC0", "video": "14.02 GB ZIP", "individuals": 61,
        "species": 1, "length_mm": 61, "weight_gt": 61, "boxes": 0, "masks": 0,
        "track_ids": "filename pre/post", "status": "blocked (HTTP 403, no authenticated Dryad account)",
        "notes": "CSV verified; videos missing",
    }, {
        "dataset": "Rockfish", "source": "https://datadryad.org/dataset/doi%3A10.5061/dryad.ghx3ffbnk",
        "license": "CC0", "video": "3 clips", "individuals": 568,
        "species": 4, "length_mm": 568, "weight_gt": 568, "boxes": 0, "masks": 0,
        "track_ids": "manual only", "status": "development only; no independent bucket video with working detection",
        "notes": "BY 2.91 g; CQ 0.76 g unverified",
    }]
    with open(PUB / "dataset-audit.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(audit[0].keys()))
        w.writeheader(); w.writerows(audit)

    print(json.dumps({"n_unique": len(unique), "splits": split_summary,
                      "intersections": inter, "ranges": ranges}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
