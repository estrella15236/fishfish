"""Compare frame-selection and logit/probability aggregation strategies.

Independent data: FishVIS v1.02 per-frame 639-logit exports.
  val  (batch_03): strategy selection only
  test (batch_04): evaluated once after selection

This is the classifier/aggregation sub-pipeline, not the full detector+tracker
deployment.  Frame quality uses the available evidence: target area, distance
to the image border (completeness/occlusion proxy) and bbox aspect.  Sharpness
is not available in the cached logits and is therefore not used.
"""
from __future__ import annotations
import json
import math
import os
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
NPZ = Path(os.environ.get("FISHFISH_FISHVIS_LOGITS", ROOT / "validation-data/fishvis/fishvis-logits-full.npz"))
OUT = SITE / "validation" / "phase1" / "frame-selection-eval.json"
IMG_W, IMG_H = 678, 542
FPS = 8.0


def load_head():
    text = (SITE / "fishvis-heads.js").read_text(encoding="utf-8")
    i = text.index("=", text.index("window.FISHFISH_FISHVIS_HEAD")) + 1
    return json.JSONDecoder().raw_decode(text[i:].lstrip())[0]


def load_cod():
    text = (SITE / "fishvis-cod-rechecker.js").read_text(encoding="utf-8")
    i = text.index("=", text.index("window.FISHFISH_COD_RECHECKER")) + 1
    return json.JSONDecoder().raw_decode(text[i:].lstrip())[0]


def softmax(z):
    z = np.asarray(z, dtype=np.float64)
    e = np.exp(z - z.max())
    return e / e.sum()


def quality(meta):
    x1, y1, x2, y2 = meta["bbox"]
    w, h = max(1e-6, x2 - x1), max(1e-6, y2 - y1)
    area = (w * h) / (IMG_W * IMG_H)
    border = min(x1, y1, IMG_W - x2, IMG_H - y2)
    diag = math.hypot(w, h)
    border_score = max(0.0, min(1.0, border / (0.25 * diag + 1e-6)))
    aspect = max(w, h) / max(1e-6, min(w, h))
    aspect_score = max(0.2, min(1.0, 3.0 / aspect))
    completeness = 1.0 if border > 0 else 0.0
    q = (area ** 0.5) * (0.45 + 0.55 * border_score) * aspect_score * (0.5 + 0.5 * completeness)
    return {"q": float(q), "area": float(area), "border": float(border), "aspect": float(aspect)}


def choose(group, strategy):
    rows = sorted(group, key=lambda r: r["frame"])
    if strategy == "first5":
        picks, last = [], -1e9
        for r in rows:
            t = r["frame"] / FPS
            if t - last >= 0.5:
                picks.append(r); last = t
            if len(picks) >= 5:
                break
        return picks
    k = 3 if strategy == "quality3" else 5
    ranked = sorted(rows, key=lambda r: -r["quality"]["q"])
    picks, times = [], []
    for r in ranked:
        t = r["frame"] / FPS
        if all(abs(t - x) >= 0.5 for x in times):
            picks.append(r); times.append(t)
        if len(picks) >= k:
            break
    if not picks:
        picks = ranked[:k]
    return sorted(picks, key=lambda r: r["frame"])


def aggregate(picks, head, method):
    coef = np.asarray(head["coef"]); bias = np.asarray(head["bias"])
    logits = np.asarray([p["logits"] for p in picks])
    mean_logits = logits.mean(axis=0)
    z = bias + coef @ mean_logits
    p_logit = softmax(z)
    if method == "logit_mean":
        p = p_logit
    else:
        probs = np.asarray([softmax(bias + coef @ l) for l in logits])
        if method == "prob_mean":
            p = probs.mean(axis=0)
        elif method == "quality_prob":
            w = np.asarray([p["quality"]["q"] for p in picks])
            w = w / w.sum() if w.sum() > 0 else np.ones(len(w)) / len(w)
            p = (probs * w[:, None]).sum(axis=0)
        elif method == "majority":
            votes = Counter(int(np.argmax(x)) for x in probs)
            p = np.zeros(len(head["classes"]))
            for k, v in votes.items():
                p[k] = v / len(probs)
        else:
            p = p_logit
    return p, mean_logits


def decide(p, mean_logits, head, cod):
    k = int(np.argmax(p))
    common = head["classes"][k]
    sci = head["sci"][common]
    th = head["classThresholds"][k]
    if common in ("Atlantic cod", "Haddock"):
        zc = cod["bias"] + np.dot(np.asarray(cod["coef"]), (mean_logits - np.asarray(cod["mean"])) / np.asarray(cod["scale"]))
        pc = 1.0 / (1.0 + math.exp(-float(zc)))
        if pc >= cod["threshold"]:
            return {"sci": "Gadus morhua", "common": "Atlantic cod", "p": pc, "accepted": True, "rule": "cod_rechecker"}
        if common == "Atlantic cod":
            return {"sci": sci, "common": common, "p": pc, "accepted": False, "rule": "cod_rejected"}
    return {"sci": sci, "common": common, "p": float(p[k]), "accepted": bool(p[k] >= th), "rule": "head_threshold"}


def evaluate(groups, head, cod, strategy, method):
    tp = fp = acc = n = top1 = 0
    frames = 0
    for g in groups:
        picks = choose(g["rows"], strategy)
        p, mean_logits = aggregate(picks, head, method)
        d = decide(p, mean_logits, head, cod)
        frames += len(picks)
        n += 1
        if d["accepted"]:
            acc += 1
            if d["sci"] == g["sci"]:
                tp += 1
            else:
                fp += 1
        if d["sci"] == g["sci"]:
            top1 += 1
    return {"n": n, "framesPerIndividual": frames / n if n else None, "accepted": acc,
            "precision": tp / acc if acc else None, "coverage": acc / n if n else None,
            "top1": top1 / n if n else None, "correctAccepted": tp, "falseAccepted": fp}


def build_groups(logits, metas):
    groups = defaultdict(list)
    for l, m in zip(logits, metas):
        key = (m["run"], str(m["object_id"]))
        q = quality(m)
        groups[key].append({"frame": int(m["frame"]), "logits": l, "quality": q, "species": m["species"]})
    out = []
    head_sci = None
    for key, rows in groups.items():
        truth = rows[0]["species"]
        out.append({"run": key[0], "objectId": key[1], "species": truth, "rows": rows})
    return out


def main():
    head = load_head(); cod = load_cod()
    sci = head["sci"]
    z = np.load(NPZ, allow_pickle=True)
    val = build_groups(z["val_logits"], z["val_meta"])
    test = build_groups(z["test_logits"], z["test_meta"])
    for g in val + test:
        g["sci"] = sci.get(g["species"], "__unknown__")
    strategies = ["first5", "quality3", "quality5"]
    methods = ["logit_mean", "prob_mean", "quality_prob", "majority"]
    val_rows = []
    for s in strategies:
        for m in methods:
            r = evaluate(val, head, cod, s, m)
            r.update({"strategy": s, "aggregation": m})
            val_rows.append(r)
        # baseline row uses logit_mean only but keep all for completeness
    eligible = [r for r in val_rows if (r["precision"] or 0) >= 0.95]
    eligible.sort(key=lambda r: (-(r["coverage"] or 0), -(r["top1"] or 0)))
    chosen = eligible[0] if eligible else max(val_rows, key=lambda r: (r["precision"] or 0, r["coverage"] or 0))
    test_chosen = evaluate(test, head, cod, chosen["strategy"], chosen["aggregation"])
    test_baseline = evaluate(test, head, cod, "first5", "logit_mean")
    max_frames = max(len(g["rows"]) for g in val + test) if (val or test) else 0
    out = {
        "status": "blocked_single_frame_per_individual" if max_frames < 2 else "compared",
        "maxFramesPerIndividual": max_frames,
        "dataset": "FishVIS v1.02 per-frame logits (639), official boxes",
        "units": "individual (grouped by run + object_id)",
        "splitProtocol": "val batch_03 selects; test batch_04 evaluated once",
        "qualityFeatures": ["bbox area", "border distance / completeness", "bbox aspect"],
        "missingQualityFeatures": ["sharpness", "occlusion mask", "pose"],
        "val": val_rows,
        "selectionRule": "max coverage with val accepted precision >= 0.95; tie by top1",
        "chosen": chosen,
        "testOnce": test_chosen,
        "testBaselineFirst5LogitMean": test_baseline,
        "deltaTest": {
            "precision": (test_chosen["precision"] - test_baseline["precision"]) if test_chosen["precision"] is not None and test_baseline["precision"] is not None else None,
            "coverage": (test_chosen["coverage"] - test_baseline["coverage"]) if test_chosen["coverage"] is not None else None,
            "top1": (test_chosen["top1"] - test_baseline["top1"]) if test_chosen["top1"] is not None else None,
            "framesPerIndividual": test_chosen["framesPerIndividual"] - test_baseline["framesPerIndividual"],
        },
        "note": ("The cached logits contain exactly one frame per individual, so first-3/first-5 quality strategies cannot be compared on independent data. "
                 "The exported table is therefore a single-frame baseline only; multi-frame aggregation stays a deployment choice pending per-frame crops/logits. "
                 "It does not include detector/tracker losses and cannot replace the full deployment report." if max_frames < 2 else
                 "Classifier-only comparison on cached official-box logits. It does not include detector/tracker losses and cannot replace the full deployment report."),
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"chosen": chosen, "test": test_chosen, "baselineTest": test_baseline,
                      "valTop": sorted(val_rows, key=lambda r: -(r["precision"] or 0))[:6]}, ensure_ascii=False, indent=1)[:4000])


if __name__ == "__main__":
    main()
