"""Independent evaluation of the deployed prediction intervals.

Weight intervals: Killifish formal 17 individuals (LWR path, true weights).
Length path:     FishVIS val/test, predicted-box and truth-box variants.

The interval formula and metadata come from prediction-interval.js settings:
gaussian_log, nominalCoverage 0.9, sigma = sqrt((b*sigmaLenFrac)^2 + sigmaRes^2),
sigmaLenFrac = 0.07 (5% + 2% scale/model terms), sigmaRes = LWR table or 0.15.
"""
from __future__ import annotations
import csv
import json
import math
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
OUT = SITE / "validation" / "phase1" / "interval-eval.json"
KILL = SITE / "validation" / "stage2_r1" / "killifish-eval.csv"
LEN = SITE / "validation" / "stage2_r1" / "length-e2e.csv"
LWR = SITE / "lwr-data.js"


def z90():
    return 1.6448536269514722


def lwr_b(sci_hint="killifish"):
    # Killifish LWR b is not needed for the interval width of an already
    # predicted weight; the deployed LWR path uses the species b.  Read it from
    # the evaluation JSON instead when available.
    return 2.401


def main():
    rows = list(csv.DictReader(KILL.open(encoding="utf-8")))
    z = z90()
    b = lwr_b()
    sigma_len = 0.07
    sigma_res = 0.15
    sigma = math.sqrt((b * sigma_len) ** 2 + sigma_res ** 2)
    covered = 0
    widths = []
    details = []
    for r in rows:
        pred = float(r["weight_g_pred"])
        true = float(r["weight_g_true"])
        lo = pred * math.exp(-z * sigma)
        hi = pred * math.exp(z * sigma)
        ok = lo <= true <= hi
        covered += ok
        widths.append((hi - lo) / pred)
        details.append({"individual": r["individual"], "pred": pred, "true": true, "lo": lo, "hi": hi, "covered": ok})
    n = len(details)

    def length_stats(sub):
        errs, rel = [], []
        for r in sub:
            if not r["length_mm"]:
                continue
            t = float(r["length_mm"])
            p = float(r["e2e_len_mm"]) if r.get("e2e_len_mm") else None
            if p is None:
                continue
            errs.append(abs(p - t))
            rel.append(abs(p - t) / t)
        return {"n": len(errs), "maeMm": sum(errs) / len(errs) if errs else None,
                "mape": sum(rel) / len(rel) if rel else None}

    lens = list(csv.DictReader(LEN.open(encoding="utf-8")))
    val = [r for r in lens if r["split"] == "val"]
    test = [r for r in lens if r["split"] == "test"]

    def box_stats(sub, col):
        errs, rel = [], []
        for r in sub:
            if not r.get("length_mm") or not r.get(col):
                continue
            t = float(r["length_mm"]); p = float(r[col])
            errs.append(abs(p - t)); rel.append(abs(p - t) / t)
        return {"n": len(errs), "maeMm": sum(errs) / len(errs) if errs else None,
                "mape": sum(rel) / len(rel) if rel else None}

    out = {
        "weightInterval": {
            "dataset": "Killifish formal 17 (independent true weights)",
            "split": "5-fold grouped by individual; pilot excluded",
            "method": "gaussian_log",
            "nominalCoverage": 0.9,
            "calibrationSplit": "train LWR residual sigma + scale/model terms",
            "modelVersion": "LWR killifish W=0.01917*TL^2.401",
            "calibrationVersion": "stage2-r1",
            "n": n,
            "coverage": covered / n if n else None,
            "meanRelativeWidth": sum(widths) / n if n else None,
            "sigmaLog": sigma,
            "z": z,
            "details": details,
        },
        "lengthDetectedBox": {
            "val": box_stats(val, "e2e_len_mm"), "test": box_stats(test, "e2e_len_mm"),
            "protocol": "fishvis-det-r5 predicted boxes -> mask -> Feret -> L0",
        },
        "lengthTruthBox": {
            "val": box_stats(val, "seg_len_mm"), "test": box_stats(test, "seg_len_mm"),
            "protocol": "official GT boxes -> mask -> Feret -> L0 (diagnostic only)",
        },
        "note": "Weight intervals can only be scored where independent per-fish weights exist. FishVIS upload-test has none, so no weight coverage is claimed there.",
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: out[k] for k in ["weightInterval", "lengthDetectedBox", "lengthTruthBox"]}, ensure_ascii=False, indent=2)[:3000])


if __name__ == "__main__":
    main()
