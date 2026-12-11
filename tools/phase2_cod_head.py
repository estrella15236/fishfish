"""Lightweight cod/Haddock refinement head on frozen 639 logits.

Train on batch_01-02 cod/haddock, select C on batch_03 val (precision>=0.95,
max cod recall), evaluate batch_04 test once.  Compare with the deployed binary
rechecker on the same rows.
"""
from __future__ import annotations
import json
import os
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
NPZ = Path(os.environ.get("FISHFISH_FISHVIS_LOGITS", ROOT / "validation-data/fishvis/fishvis-logits-full.npz"))
OUT = SITE / "validation/phase2/cod-head.json"


def load_js(fname, var):
    t = (SITE / fname).read_text(encoding="utf-8")
    i = t.index("=", t.index("window." + var)) + 1
    return json.JSONDecoder().raw_decode(t[i:].lstrip())[0]


def rows(split, z):
    logits = z[f"{split}_logits"]; metas = z[f"{split}_meta"]
    out = []
    for L, m in zip(logits, metas):
        if m["species"] in ("Atlantic cod", "Haddock"):
            out.append((L, 1 if m["species"] == "Atlantic cod" else 0))
    return out


def metrics(y, score, thr):
    pred = score >= thr
    tp = int(((y == 1) & pred).sum()); fp = int(((y == 0) & pred).sum())
    fn = int(((y == 1) & ~pred).sum()); tn = int(((y == 0) & ~pred).sum())
    return {"threshold": float(thr), "codAccepted": tp, "codRecall": tp / (tp + fn) if tp + fn else None,
            "precision": tp / (tp + fp) if tp + fp else None,
            "haddockAccepted": tn, "falseCod": fp}


def main():
    z = np.load(NPZ, allow_pickle=True)
    tr, va, te = rows("train", z), rows("val", z), rows("test", z)
    Xtr = np.stack([x for x, _ in tr]); ytr = np.array([y for _, y in tr])
    Xva = np.stack([x for x, _ in va]); yva = np.array([y for _, y in va])
    Xte = np.stack([x for x, _ in te]); yte = np.array([y for _, y in te])
    scaler = StandardScaler().fit(Xtr)
    best = None
    for C in [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1.0]:
        clf = LogisticRegression(C=C, class_weight="balanced", max_iter=2000).fit(scaler.transform(Xtr), ytr)
        pv = clf.predict_proba(scaler.transform(Xva))[:, 1]
        for thr in np.linspace(0.5, 0.999, 200):
            m = metrics(yva, pv, thr)
            if m["precision"] is not None and m["precision"] >= 0.95 and m["codAccepted"] > 0:
                if best is None or m["codAccepted"] > best["val"]["codAccepted"]:
                    best = {"C": C, "val": m, "model": (C, thr)}
    if best is None:
        best = {"C": None, "val": None, "model": (None, 1.01)}
    C, thr = best["model"]
    if C is not None:
        clf = LogisticRegression(C=C, class_weight="balanced", max_iter=2000).fit(scaler.transform(Xtr), ytr)
        pte = clf.predict_proba(scaler.transform(Xte))[:, 1]
        test = metrics(yte, pte, thr)
    else:
        test = None
    # deployed rechecker on the same test rows (single-frame logits)
    cod = load_js("fishvis-cod-rechecker.js", "FISHFISH_COD_RECHECKER")
    coef = np.asarray(cod["coef"]); mean = np.asarray(cod["mean"]); scale = np.asarray(cod["scale"])
    pdep = 1 / (1 + np.exp(-(((Xte - mean) / scale) @ coef + cod["bias"])))
    dep = metrics(yte, pdep, cod["threshold"])
    out = {"trainN": len(ytr), "valN": len(yva), "testN": len(yte),
           "selected": {"C": C, "threshold": thr, "val": best["val"]},
           "testOnce": test, "deployedRecheckerTest": dep,
           "changed": bool(test and dep["codRecall"] is not None and test["codRecall"] > dep["codRecall"] + 0.02),
           "note": "Candidates selected on val only; test reported once. This head is not deployed in phase 2A."}
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
