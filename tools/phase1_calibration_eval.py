"""Global temperature calibration on the frozen FishVIS head.

Fit T on val (batch_03), evaluate test (batch_04) once.  The cached logits have
one frame per individual, so this is calibration of the single-crop head, not of
a multi-frame track-level aggregate; that is recorded as a limitation.
"""
from __future__ import annotations
import json
import math
import os
from pathlib import Path

import numpy as np

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
NPZ = Path(os.environ.get("FISHFISH_FISHVIS_LOGITS", ROOT / "validation-data/fishvis/fishvis-logits-full.npz"))
OUT = SITE / "validation" / "phase1" / "calibration-eval.json"


def load_head():
    text = (SITE / "fishvis-heads.js").read_text(encoding="utf-8")
    i = text.index("=", text.index("window.FISHFISH_FISHVIS_HEAD")) + 1
    return json.JSONDecoder().raw_decode(text[i:].lstrip())[0]


def nll(probs, y):
    p = np.clip(probs[np.arange(len(y)), y], 1e-12, 1)
    return float(-np.mean(np.log(p)))


def ece(probs, y, bins=10):
    conf = probs.max(axis=1)
    pred = probs.argmax(axis=1)
    acc = (pred == y).astype(float)
    out = 0.0
    for b in range(bins):
        lo, hi = b / bins, (b + 1) / bins
        m = (conf > lo) & (conf <= hi) if b > 0 else (conf >= lo) & (conf <= hi)
        if m.sum() == 0:
            continue
        out += (m.sum() / len(y)) * abs(acc[m].mean() - conf[m].mean())
    return float(out)


def evaluate(z, y, T, head):
    logits = z / T
    e = np.exp(logits - logits.max(axis=1, keepdims=True))
    p = e / e.sum(axis=1, keepdims=True)
    best = p.argmax(axis=1)
    th = np.asarray(head["classThresholds"])[best]
    accepted = p.max(axis=1) >= th
    correct = (best == y) & accepted
    return {
        "T": T, "nll": nll(p, y), "ece": ece(p, y), "top1": float((best == y).mean()),
        "accepted": int(accepted.sum()),
        "precision": float(correct.sum() / accepted.sum()) if accepted.sum() else None,
        "coverage": float(accepted.mean()),
    }


def main():
    if not NPZ.exists():
        raise SystemExit(f"logits not found: {NPZ}; set FISHFISH_FISHVIS_LOGITS")
    head = load_head()
    z = np.load(NPZ, allow_pickle=True)
    classes = head["classes"]
    sci = head["sci"]
    val_meta = list(z["val_meta"]); test_meta = list(z["test_meta"])
    yv = np.asarray([classes.index(m["species"]) if m["species"] in classes else -1 for m in val_meta])
    yt = np.asarray([classes.index(m["species"]) if m["species"] in classes else -1 for m in test_meta])
    # Exclude unknown-species rows from the head's NLL/ECE (the head has no such class).
    mv = yv >= 0; mt = yt >= 0
    lv = np.asarray(z["val_logits"])[mv]; yv2 = yv[mv]
    lt = np.asarray(z["test_logits"])[mt]; yt2 = yt[mt]
    coef = np.asarray(head["coef"]); bias = np.asarray(head["bias"])
    zv = bias + lv @ coef.T
    zt = bias + lt @ coef.T
    grid = np.arange(0.25, 4.01, 0.01)
    scores = []
    for T in grid:
        e = np.exp(zv / T - (zv / T).max(axis=1, keepdims=True))
        p = e / e.sum(axis=1, keepdims=True)
        scores.append(nll(p, yv2))
    T = float(grid[int(np.argmin(scores))])
    before_val = evaluate(zv, yv2, 1.0, head)
    after_val = evaluate(zv, yv2, T, head)
    before_test = evaluate(zt, yt2, 1.0, head)
    after_test = evaluate(zt, yt2, T, head)
    out = {
        "dataset": "FishVIS v1.02 cached 639 logits (one frame per individual)",
        "splitProtocol": "fit T on val batch_03; test batch_04 once",
        "nVal": int(mv.sum()), "nTest": int(mt.sum()),
        "unknownExcludedFromHeadMetrics": int((~mt).sum()),
        "selectedT": T,
        "val": {"before": before_val, "after": after_val},
        "test": {"before": before_test, "after": after_test},
        "acceptanceNote": "Per-class thresholds were selected on uncalibrated probabilities; temperature changes the accepted set, so precision/coverage are reported both ways.",
        "limitation": "Track-level aggregation temperature is not fit because the independent cache has one frame per individual.",
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"T": T, "val": out["val"], "test": out["test"]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
