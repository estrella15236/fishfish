"""Build the FishVIS v2 contract config and per-entity audit cache.

* v2 length-weight ranges come only from the FishVIS development batches
  (`run_01`, `batch_01..03`, train/val, TL, valid lengths) in
  `D:/fishfish/runs/stage2_r1/fishvis/observations.csv`.
* Coefficients are FishBase values; the ranges are project application
  conditions, not FishBase's published valid interval.
* Length is the fixed-view regression `TL_mm = feret_px * ratio`; weight is
  `W_g = a * (TL_mm / 10) ** b`.
* The B cohort is the original 13 objects (21-32, 35); species, reference TL and
  truth mapping are evaluation metadata only.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
import re
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
OBS = Path("D:/fishfish/runs/stage2_r1/fishvis/observations.csv")
OUT_CONFIG = SITE / "configs/fishledger-fishvis-v2.json"
OUT_CACHE = SITE / "validation/fishledger/v2/fishvis-entities.json"
DEMO = SITE / "validation/phase2/demo-data.json"
RUN41 = SITE / "validation/phase2/run-41s.json"
EVAL = SITE / "validation/phase2/evaluation.json"
MANIFEST = SITE / "validation/phase2/input-manifest.json"

SPECIES = {
    "Atlantic cod": {"scientificName": "Gadus morhua", "commonName": "Atlantic cod",
                     "a": 0.00676, "b": 3.08},
    "Haddock": {"scientificName": "Melanogrammus aeglefinus", "commonName": "Haddock",
                "a": 0.00661, "b": 3.08},
}
B_IDS = [str(i) for i in [21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 35]]


def sha256(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read_length_model() -> dict:
    text = (SITE / "fishvis-length.js").read_text(encoding="utf-8")
    body = text.split("=", 1)[1].strip().rstrip(";")
    return json.loads(body)


def development_ranges() -> tuple[dict, dict]:
    rows = list(csv.DictReader(OBS.open(encoding="utf-8")))
    selected = [r for r in rows
                if "run_01" in r["run"] and r["batch"] in {"batch_01", "batch_02", "batch_03"}
                and r["split"] in {"train", "val"} and r["length_type"] == "TL"
                and r["length_mm"] not in ("", None)]
    out = {}
    for name in SPECIES:
        vals = [float(r["length_mm"]) for r in selected if r["species"] == name]
        out[name] = {"n": len(vals), "minMm": min(vals), "maxMm": max(vals)}
    meta = {"rows": len(rows), "selected": len(selected),
            "batches": ["batch_01", "batch_02", "batch_03"], "run": "run_01",
            "splits": ["train", "val"], "lengthType": "TL"}
    return out, meta


def main():
    dev, sel_meta = development_ranges()
    assert dev["Atlantic cod"]["n"] == 113 and dev["Atlantic cod"]["minMm"] == 190.0 and dev["Atlantic cod"]["maxMm"] == 658.0, dev
    assert dev["Haddock"]["n"] == 108 and dev["Haddock"]["minMm"] == 222.0 and dev["Haddock"]["maxMm"] == 325.0, dev
    model = read_length_model()
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    demo = json.loads(DEMO.read_text(encoding="utf-8"))
    run41 = json.loads(RUN41.read_text(encoding="utf-8"))
    evaluation = json.loads(EVAL.read_text(encoding="utf-8"))
    rows_b = {r["objectId"]: r for r in evaluation["rowsB"]}
    entities = {e["entityId"]: e for e in run41["entities"]}
    ratio = float(model["mm_per_feret_px"])

    species_cfg = {}
    for name, info in SPECIES.items():
        rng = dev[name]
        species_cfg[info["scientificName"]] = {
            "commonName": info["commonName"],
            "a": info["a"], "b": info["b"], "lengthType": "TL", "lengthUnit": "mm",
            "minMm": rng["minMm"], "maxMm": rng["maxMm"], "minInclusive": True, "maxInclusive": True,
            "n": rng["n"],
            "coefficientSource": "FishBase Bayesian length-weight, Ref 93245",
            "rangeSource": "FishVIS run_01 batch_01-03 train/val TL observed range (project application condition)",
        }
    config = {
        "schemaVersion": "fishledger-fishvis-v2",
        "dataset": "FishVIS v1.02",
        "generatedAt": "2026-12-12",
        "source": {"observationsCsv": str(OBS).replace("\\", "/"), "sha256": sha256(OBS),
                   "selection": sel_meta},
        "lengthModel": {"id": model["modelVersion"], "type": model["type"], "mmPerFeretPx": ratio,
                        "definition": "TL_mm = feret_px * mm_per_feret_px",
                        "calibrationId": "fishvis-fixed-view-v102-rectified-2026-12-10",
                        "calibrationKind": "fixed-view",
                        "note": model.get("note")},
        "weightFormula": "W_g = a * (TL_mm / 10) ** b",
        "species": species_cfg,
        "evaluationOnly": {
            "note": "Reference TL and truth species come from the FishVIS XML and are used only for retrieval/evaluation.",
            "video": manifest["video"],
            "annotations": manifest["annotations"],
        },
        "oldV1": {"keptAt": "lwr-data.js", "note": "v1 historical values remain for Stage 2A reproduction."},
    }
    OUT_CONFIG.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")

    records = []
    for oid in B_IDS:
        row = rows_b[oid]
        entity = entities[row["entity"]]
        meas = [o for o in entity["observations"] if o.get("lenPx") is not None]
        assert len(meas) == 1, (oid, len(meas))
        m = meas[0]
        frame = 760 + round(float(m["t"]) * 8)
        px = float(m["lenPx"])
        tl = px * ratio
        species = row["predictedSpecies"]
        cfg = species_cfg[species]
        in_range = cfg["minMm"] <= tl <= cfg["maxMm"]
        accepted_species = bool(row["speciesAccepted"])
        weight = cfg["a"] * (tl / 10.0) ** cfg["b"] if accepted_species and in_range else None
        reasons = []
        if not accepted_species:
            reasons.append("species_not_accepted")
        if not in_range:
            reasons.append("length_out_of_range")
        if weight is not None and row.get("weightG") is not None:
            assert abs(weight - row["weightG"]) < 1e-6, (oid, weight, row["weightG"])
        ev = demo.get("evidence", {}).get(oid, {})
        records.append({
            "objectId": oid,
            "entityId": row["entity"],
            "trackIds": entity["trackletIds"],
            "detection": {"frameIndex": frame, "timeS": float(m["t"]),
                          "bbox": [float(m["x1"]), float(m["y1"]), float(m["x2"]), float(m["y2"])],
                          "measureValid": bool(m["measureValid"]), "detValid": bool(m["detValid"])},
            "pxLength": px,
            "lengthMm": tl,
            "species": species,
            "speciesAccepted": accepted_species,
            "speciesReason": row["speciesReason"],
            "speciesSource": row["speciesSource"],
            "codProb": row.get("codProb"),
            "inRange": in_range,
            "range": {"minMm": cfg["minMm"], "maxMm": cfg["maxMm"]},
            "formula": {"a": cfg["a"], "b": cfg["b"]},
            "weightG": weight,
            "reasons": reasons,
            "evidence": {"crop": ev.get("crop"), "full": ev.get("full"), "sourceFrame": ev.get("sourceFrame")},
            "evaluationOnly": {
                "truthSpecies": row["truthScientificName"], "truthLengthMm": row["lengthMm"],
                "objectId": oid,
                "lengthApePct": abs(tl / float(row["lengthMm"]) - 1.0) * 100.0,
            },
        })

    accepted = [r for r in records if r["weightG"] is not None]
    v1_accepted = [r for r in records if rows_b[r["objectId"]].get("weightG") is not None]
    summary = {
        "schemaVersion": "fishledger-fishvis-v2-cache",
        "source": {"path": str(OUT_CONFIG.relative_to(SITE)), "sha256": sha256(OUT_CONFIG)},
        "B": B_IDS,
        "counts": {"detections": len(records), "pxLength": len(records), "lengthMm": len(records),
                   "lwrAccepted": len(accepted),
                   "speciesRejected": [r["objectId"] for r in records if not r["speciesAccepted"]],
                   "rangeRejected": [r["objectId"] for r in records if not r["inRange"] and r["speciesAccepted"]]},
        "lengthMapeAllBPct": sum(r["evaluationOnly"]["lengthApePct"] for r in records) / len(records),
        "lengthMapeV1AcceptedPct": sum(r["evaluationOnly"]["lengthApePct"] for r in v1_accepted) / len(v1_accepted),
        "v1AcceptedN": len(v1_accepted),
        "entities": records,
    }
    assert summary["counts"]["lwrAccepted"] == 8
    assert summary["counts"]["speciesRejected"] == ["26", "35"]
    assert summary["counts"]["rangeRejected"] == ["25", "28", "31"]
    OUT_CACHE.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in summary.items() if k != "entities"}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
