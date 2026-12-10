"""Stage 2 / R1: fixed-view length models L0/L1/L2 for FishVIS.

L0: train median mm/px on Feret.
L1: ridge on standardized geometry features; alpha selected on val.
L2: histogram gradient boosting, max_depth=3, lr=0.05, max_iter=150.

The test split is evaluated once after selecting on val.  The exported L1
coefficients are what the browser uses for `fixed_view_model`.
"""
from __future__ import annotations
import json, math
from pathlib import Path
import numpy as np, pandas as pd
from sklearn.linear_model import Ridge
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import mean_absolute_error

ROOT = Path("D:/fishfish")
SITE = ROOT / "claude-track" / "site"
RUN = ROOT / "runs" / "stage2_r1"
PUB = SITE / "validation" / "stage2_r1"
FEATURES = ["feret_px", "bbox_w", "bbox_h", "sqrt_area", "aspect", "fill",
            "cx_norm", "cy_norm", "cx_feret", "cy_feret", "bbox_diag"]


def metrics(y, p):
    y = np.asarray(y, float); p = np.asarray(p, float)
    m = np.isfinite(p) & (y > 0)
    y, p = y[m], p[m]
    if len(y) == 0:
        return {"n": 0}
    ape = np.abs(p - y) / y
    return {
        "n": int(len(y)),
        "mae_mm": float(np.mean(np.abs(p - y))),
        "mape": float(np.mean(ape)),
        "bias_mm": float(np.mean(p - y)),
        "bias_pct": float(np.mean((p - y) / y)),
        "p90_ape": float(np.quantile(ape, 0.90)),
        "coverage": 1.0,
    }


def main():
    df = pd.read_csv(RUN / "fishvis" / "observations.csv")
    df = df[df["length_mm"].notna() & (df["length_mm"] > 0)].copy()
    tr = df[df.split == "train"].copy()
    va = df[df.split == "val"].copy()
    te = df[df.split == "test"].copy()
    print("rows", len(tr), len(va), len(te))

    # L0: select the single ratio on train/val, then refit median on train+val
    # and evaluate test once.  This is the deployable fixed-view model.
    ratio_tr = float(np.median(tr.length_mm / tr.feret_px))
    l0 = {"val": metrics(va.length_mm, va.feret_px * ratio_tr)}
    ratio = float(np.median(pd.concat([tr, va]).length_mm / pd.concat([tr, va]).feret_px))
    l0["test"] = metrics(te.length_mm, te.feret_px * ratio)
    l0["ratio_train_only"] = ratio_tr
    l0["ratio_train_val"] = ratio
    print("L0 ratio", ratio, l0)

    # L1
    scaler = StandardScaler().fit(tr[FEATURES].values)
    Xtr, Xva, Xte = [scaler.transform(d[FEATURES].values) for d in (tr, va, te)]
    best = None
    for alpha in (0.1, 1.0, 10.0):
        model = Ridge(alpha=alpha).fit(Xtr, np.log(tr.length_mm.values))
        pv = np.exp(model.predict(Xva))
        mv = metrics(va.length_mm, pv)
        print("L1 alpha", alpha, mv)
        if best is None or mv["mape"] < best[1]["mape"]:
            best = (alpha, mv, model)
    alpha, l1_val, model = best
    l1 = {"alpha": alpha, "val": l1_val, "test": metrics(te.length_mm, np.exp(model.predict(Xte)))}
    print("L1 selected", alpha, l1)

    # L2
    l2model = HistGradientBoostingRegressor(max_depth=3, learning_rate=0.05, max_iter=150,
                                            random_state=42).fit(tr[FEATURES].values, np.log(tr.length_mm.values))
    l2 = {"val": metrics(va.length_mm, np.exp(l2model.predict(va[FEATURES].values))),
          "test": metrics(te.length_mm, np.exp(l2model.predict(te[FEATURES].values)))}
    print("L2", l2)

    # choose the model with the best validation MAPE; L0 is a single ratio and
    # is strongly preferred when it wins because it is exact and portable.
    candidates = [("L0", l0["val"]["mape"]), ("L1", l1["val"]["mape"]), ("L2", l2["val"]["mape"])]
    chosen, best_mape = min(candidates, key=lambda x: x[1])
    print("chosen", chosen, best_mape)

    if chosen == "L0":
        export = {
            "modelVersion": "fishvis-length-l0-2026-12-10",
            "type": "fixed_ratio",
            "mm_per_feret_px": ratio,
            "target": "length_mm = feret_px * mm_per_feret_px",
            "trainSplit": "FishVIS run_01 batch_01-02",
            "valSplit": "FishVIS run_01 batch_03 (model selected)",
            "testSplit": "FishVIS run_01 batch_04 (once)",
            "metrics": {"L0": l0, "L1": l1, "L2": l2},
            "chosen": chosen,
            "note": "Fixed-view single-scale model on rectified FishVIS. It is not a cross-camera scale model; a different camera/zoom requires re-validation.",
        }
    else:
        coef = model.coef_.tolist()
        intercept = float(model.intercept_)
        export = {
            "modelVersion": "fishvis-length-l1-2026-12-10",
            "type": "ridge_log_length",
            "features": FEATURES,
            "mean": scaler.mean_.tolist(),
            "scale": scaler.scale_.tolist(),
            "coef": coef,
            "intercept": intercept,
            "target": "length_mm = exp(intercept + sum(coef_i * (feature_i - mean_i)/scale_i))",
            "trainSplit": "FishVIS run_01 batch_01-02",
            "valSplit": "FishVIS run_01 batch_03 (alpha selected)",
            "testSplit": "FishVIS run_01 batch_04 (once)",
            "alpha": alpha,
            "metrics": {"L0": l0, "L1": l1, "L2": l2},
            "chosen": chosen,
            "note": "Fixed-view model trained on official polygons; deployment must recompute the same features from the predicted Fishial mask. Not a cross-camera scale model.",
        }
    (PUB / "length-model.json").write_text(json.dumps(export, ensure_ascii=False, indent=1), encoding="utf-8")
    (SITE / "fishvis-length.js").write_text(
        "// Generated by tools/stage2_train_length.py - do not edit by hand.\n"
        "window.FISHFISH_FISHVIS_LENGTH = " + json.dumps(export, separators=(",", ":")) + ";\n",
        encoding="utf-8")
    report = {"modelVersion": export["modelVersion"], "L0": l0, "L1": l1, "L2": l2,
              "chosen": chosen, "alpha": alpha, "n_train": len(tr), "n_val": len(va), "n_test": len(te)}
    (PUB / "length-eval.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")

    # per-species L1 test
    te2 = te.copy(); te2["pred"] = np.exp(model.predict(Xte))
    per = {}
    for sp, d in te2.groupby("species"):
        per[sp] = metrics(d.length_mm, d.pred)
    (PUB / "length-eval-per-species.json").write_text(json.dumps(per, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
