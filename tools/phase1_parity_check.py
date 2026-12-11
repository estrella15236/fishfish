"""Offline vs browser arithmetic parity for the deployed species head.

Both sides read the same exported coefficients and the same 20-logit fixture:
  JS:     tools/phase1_parity_js.cjs  (raw logits, no re-standardization)
  Python: numpy implementation below
The cod rechecker is compared with its mean/scale transform, as its model
definition requires.
"""
from __future__ import annotations
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

SITE = Path(__file__).resolve().parents[1]
FIXTURE = SITE / "validation" / "phase1" / "parity-logits.json"
JS_OUT = SITE / "validation" / "phase1" / "parity-js.json"
OUT = SITE / "validation" / "phase1" / "parity.json"


def load_window_json(path: Path, var: str):
    text = path.read_text(encoding="utf-8")
    marker = "window." + var
    i = text.index(marker)
    i = text.index("=", i) + 1
    dec = json.JSONDecoder()
    obj, _ = dec.raw_decode(text[i:].lstrip())
    return obj


def main():
    if not JS_OUT.exists() or "--refresh-js" in sys.argv:
        subprocess.run(["node", str(SITE / "tools" / "phase1_parity_js.cjs"), str(FIXTURE), str(JS_OUT)], check=True)
    js = json.loads(JS_OUT.read_text(encoding="utf-8"))
    head = load_window_json(SITE / "fishvis-heads.js", "FISHFISH_FISHVIS_HEAD")
    cod = load_window_json(SITE / "fishvis-cod-rechecker.js", "FISHFISH_COD_RECHECKER")
    coef = np.array(head["coef"], dtype=np.float64)
    bias = np.array(head["bias"], dtype=np.float64)
    ccoef = np.array(cod["coef"], dtype=np.float64)
    cmean = np.array(cod["mean"], dtype=np.float64)
    cscale = np.array(cod["scale"], dtype=np.float64)
    rows = json.loads(FIXTURE.read_text(encoding="utf-8"))
    max_prob = 0.0
    max_cod = 0.0
    argmax_mismatch = 0
    for i, row in enumerate(rows):
        logits = np.array(row["logits"] if isinstance(row, dict) else row, dtype=np.float64)
        z = bias + coef @ logits
        p = np.exp(z - z.max())
        p = p / p.sum()
        pc = 1.0 / (1.0 + np.exp(-(ccoef @ ((logits - cmean) / cscale) + cod["bias"])))
        j = js["rows"][i]
        max_prob = max(max_prob, float(np.max(np.abs(p - np.array(j["probabilities"])))))
        max_cod = max(max_cod, abs(float(pc) - j["codProb"]))
        if int(np.argmax(p)) != j["argmax"]:
            argmax_mismatch += 1
    out = {
        "n": len(rows),
        "headModelVersion": head["modelVersion"],
        "codModelVersion": cod["modelVersion"],
        "featureDimension": head["featureDimension"],
        "classCount": len(head["classes"]),
        "classesMatch": head["classes"] == js.get("classes", head["classes"]),
        "maxAbsProbabilityDiff": max_prob,
        "maxAbsCodProbDiff": max_cod,
        "argmaxMismatches": argmax_mismatch,
        "formula": {
            "head": "z = bias + coef @ raw_logits; softmax; no re-standardization",
            "codRechecker": "z = bias + coef @ ((logits - mean) / scale); sigmoid",
        },
        "pass": max_prob < 1e-9 and max_cod < 1e-9 and argmax_mismatch == 0,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0 if out["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
