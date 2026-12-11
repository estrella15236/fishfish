"""Two-way cod/haddock rechecker threshold evaluation.

Input: per-object aggregated cod probabilities (median over frames) with true
labels, exported by the stage-2 R1 rechecker work.
  val  batch_03 -> threshold selection
  test batch_04 -> evaluated once

Cod direction:   accept cod when p >= t_cod
Haddock direction: accept haddock when p <= t_had
Middle region:   t_had < p < t_cod -> keep for review (not auto-accepted)
"""
from __future__ import annotations
import json
import os
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
VAL = Path(os.environ.get("FISHFISH_COD_VAL_MULTIFRAME", ROOT / "runs/stage2_r1/cod-val-multiframe.json"))
TEST = Path(os.environ.get("FISHFISH_COD_TEST_MULTIFRAME", ROOT / "runs/stage2_r1/cod-test-multiframe.json"))
OUT = SITE / "validation" / "phase1" / "cod-twoway.json"
MIN_PREC = 0.95


def load(p):
    return json.loads(p.read_text(encoding="utf-8"))


def direction_stats(rows, field, t_cod, t_had):
    cod = [r for r in rows if r["y"] == 1]
    had = [r for r in rows if r["y"] == 0]
    cod_acc = [r for r in cod if r[field] >= t_cod]
    cod_ok = len(cod_acc)
    had_acc = [r for r in had if r[field] <= t_had]
    had_ok = len(had_acc)
    mid = [r for r in rows if t_had < r[field] < t_cod]
    return {
        "nCod": len(cod), "nHaddock": len(had),
        "codAccepted": cod_ok, "codPrecision": cod_ok / len(cod_acc) if cod_acc else None,
        "codRecall": cod_ok / len(cod) if cod else None,
        "haddockAccepted": had_ok, "haddockPrecision": had_ok / len(had_acc) if had_acc else None,
        "haddockRecall": had_ok / len(had) if had else None,
        "middle": len(mid),
        "acceptedTotal": cod_ok + had_ok,
        "acceptedPrecision": (cod_ok + had_ok) / (len(cod_acc) + len(had_acc)) if (cod_acc or had_acc) else None,
    }


def select(rows, field):
    # Candidate thresholds: observed probabilities + rail values.
    ps = sorted({round(r[field], 6) for r in rows} | {0.0, 1.0})
    best_cod = None
    for t in ps:
        cod = [r for r in rows if r["y"] == 1]
        acc = [r for r in cod if r[field] >= t]
        if not acc:
            continue
        prec = len(acc) / len(acc)  # all accepted cod are cod -> precision 1 for this candidate set
        # Precision counts only accepted cod; false accepts would be haddock with p>=t.
        fp = sum(1 for r in rows if r["y"] == 0 and r[field] >= t)
        prec = len(acc) / (len(acc) + fp)
        if prec >= MIN_PREC:
            if best_cod is None or len(acc) > best_cod["accepted"]:
                best_cod = {"threshold": t, "accepted": len(acc), "precision": prec,
                            "recall": len(acc) / len(cod)}
    best_had = None
    for t in ps:
        had = [r for r in rows if r["y"] == 0]
        acc = [r for r in had if r[field] <= t]
        if not acc:
            continue
        fn = sum(1 for r in rows if r["y"] == 1 and r[field] <= t)
        prec = len(acc) / (len(acc) + fn)
        if prec >= MIN_PREC:
            if best_had is None or len(acc) > best_had["accepted"]:
                best_had = {"threshold": t, "accepted": len(acc), "precision": prec,
                            "recall": len(acc) / len(had)}
    if best_cod is None:
        best_cod = {"threshold": 1.01, "accepted": 0, "precision": None, "recall": 0.0, "note": "no threshold reaches 0.95"}
    if best_had is None:
        best_had = {"threshold": -0.01, "accepted": 0, "precision": None, "recall": 0.0, "note": "no threshold reaches 0.95"}
    return best_cod, best_had


def regression_probe():
    """The 13-object clip has a Haddock whose rechecker median is high; a lower
    cod threshold would accept it as cod and create a wrong-species weight."""
    p = SITE / "validation" / "phase1" / "upload-export.json"
    if not p.exists():
        return None
    data = json.loads(p.read_text(encoding="utf-8"))
    rows = []
    for e in data.get("entities", []):
        dec = e.get("speciesDecision") or {}
        cand = dec.get("fishvisCandidate") or {}
        if dec.get("reason") == "rejected_cod_rechecker":
            rows.append({"entity": e.get("entityId"), "codProbability": dec.get("score"),
                         "predicted": dec.get("scientificName")})
    return rows


def main():
    val = load(VAL); test = load(TEST)
    field = "median"
    vc, vh = select(val, field)
    t_cod = vc["threshold"]; t_had = vh["threshold"]
    if t_had >= t_cod:
        t_had = max(0.0, t_cod - 0.05)
    probe = regression_probe()
    low_threshold_would_accept = [r for r in (probe or []) if r["codProbability"] is not None and r["codProbability"] >= t_cod]
    out = {
        "dataset": "FishVIS cod/haddock per-object median probabilities",
        "splitProtocol": "val batch_03 selects both thresholds; test batch_04 once",
        "aggregation": "median of per-frame cod probabilities (deployment aggregation)",
        "minPrecision": MIN_PREC,
        "selected": {"codThreshold": t_cod, "haddockThreshold": t_had,
                     "middleRule": "keep for review when haddockThreshold < p < codThreshold"},
        "valSelection": {"cod": vc, "haddock": vh, "statsAtSelected": direction_stats(val, field, t_cod, t_had)},
        "testOnce": direction_stats(test, field, t_cod, t_had),
        "deployedSingleThreshold": 0.9,
        "deployedTestAt09": direction_stats(test, field, 0.9, 0.9),
        "regressionProbe": probe,
        "candidateRegressionFailures": low_threshold_would_accept,
        "selectedForDeployment": False,
        "rejectionReason": ("Lowering the cod threshold to the val-selected value would accept a Haddock on the 13-object regression clip "
                            "and create a wrong-species weight; the deployed 0.9 threshold is kept. The two-way thresholds remain a candidate "
                            "pending frame-matched validation." if low_threshold_would_accept else
                            "Two-way thresholds remain a candidate pending frame-matched validation."),
        "note": "Selection uses val only; test is reported once. Small cod counts (6 val cod) make the cod threshold coarse. This evaluates the rechecker sub-pipeline, not the full deployment.",
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2)[:4000])


if __name__ == "__main__":
    main()
