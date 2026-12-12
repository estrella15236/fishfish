"""Shared FDWE prediction reading, label reading and one-to-one matching.

Single source of truth for the FDWE pipeline.  `tools/fdwe_e2e_live.py` defines
how predictions are produced; this module defines how a saved prediction file is
read and how predictions are matched to ground truth.  Both
`fishledger_fdwe_observations.py` and `fishledger_fdwe_record.py` import it.

Protocol (frozen, see DS-执行单 step 2):
  * per image, predictions are taken after NMS, in descending detector score;
    ties keep the original order;
  * greedy, in that order: pick the not-yet-used ground-truth annotation with
    the largest IoU; match only when that IoU is >= 0.50;
  * prediction ids and GT ids are separate; GT is linked through reference_id;
  * a prediction whose best unused GT is below 0.50 while an already-used GT
    has IoU >= 0.50 is recorded as a duplicate prediction.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
DATA_ROOT = Path(os.environ.get("FISHFISH_DATA_ROOT", "D:/fishfish/validation-data"))
FDWE_BASE = DATA_ROOT / "fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset"
SPLITS = ("train", "val", "test")
MATCH_IOU = 0.50
DET_CONF = 0.25
NMS_IOU = 0.45
NMS_CAP = 10
IMAGE_SIZE = 1280


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def json_sha256(value) -> str:
    raw = json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def read_heads(site: Path = SITE) -> dict:
    text = (site / "fdwe-heads.js").read_text(encoding="utf-8")
    body = text.split("=", 1)[1].strip().rstrip(";")
    return json.loads(body)


def read_labels(split: str, stem: str, heads: dict | None = None) -> list[dict]:
    """Read official FDWE labels; weight is kg in the file and g downstream."""
    heads = heads or read_heads()
    names = heads["speciesNames"]
    label_file = FDWE_BASE / "labels" / split / (stem + ".txt")
    rows: list[dict] = []
    if not label_file.exists():
        return rows
    for idx, line in enumerate(label_file.read_text(encoding="utf-8").splitlines()):
        p = line.split()
        if len(p) < 6:
            continue
        cls = int(p[0])
        cx, cy, w, h, wt = (float(v) for v in p[1:6])
        occlusion = p[6] if len(p) > 6 else None
        rows.append({
            "idx": idx,
            "id": f"gt:{stem}:{idx}",
            "classId": cls,
            "species": names[cls],
            "weightG": wt * 1000.0,
            "occlusion": occlusion,
            "labelLine": line.strip(),
            "box": [(cx - w / 2) * IMAGE_SIZE, (cy - h / 2) * IMAGE_SIZE,
                    (cx + w / 2) * IMAGE_SIZE, (cy + h / 2) * IMAGE_SIZE],
        })
    return rows


def load_predictions(split: str, conf: float = DET_CONF, site: Path = SITE) -> dict:
    name = f"fdwe-e2e-live-{split}-conf{str(conf).replace('.', '')}.json"
    path = site / "validation" / name
    if not path.exists():
        raise SystemExit(f"missing {path}; run tools/fdwe_e2e_live.py for {split} at conf {conf}")
    data = json.loads(path.read_text(encoding="utf-8"))
    data["_path"] = str(path.relative_to(site)).replace("\\", "/")
    data["_sha256"] = sha256(path)
    return data


def iou(a, b) -> float:
    x1 = max(a[0], b[0]); y1 = max(a[1], b[1])
    x2 = min(a[2], b[2]); y2 = min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    ua = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / (ua + 1e-9)


def match_predictions(predictions: list[dict], gt: list[dict]) -> list[dict]:
    """One-to-one greedy matching in descending score order.

    `predictions` carry at least `bbox` and `score`.  Returned rows keep the
    input order and add `gt`, `iou`, `matched`, `duplicate`.
    """
    order = sorted(range(len(predictions)), key=lambda i: (-float(predictions[i]["score"]), i))
    used: set[int] = set()
    by_index: dict[int, dict] = {}
    for i in order:
        pred = predictions[i]
        best, best_j = -1.0, -1
        for j, g in enumerate(gt):
            if j in used:
                continue
            v = iou(pred["bbox"], g["box"])
            if v > best:
                best, best_j = v, j
        matched = best >= MATCH_IOU
        duplicate = False
        if matched:
            used.add(best_j)
            chosen = gt[best_j]
        else:
            chosen = None
            # A second prediction on an already-matched GT is a duplicate.
            duplicate = any(iou(pred["bbox"], gt[j]["box"]) >= MATCH_IOU for j in used)
        by_index[i] = {"pred": pred, "gt": chosen, "iou": float(best) if matched else None,
                       "matched": matched, "duplicate": duplicate}
    return [by_index[i] for i in range(len(predictions))]
