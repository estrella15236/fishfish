"""Stage 2 coverage optimization: executable candidates + explicit blockers.

Main metric (fixed denominator): official FishVIS individuals with a one-to-one
match, correct species and a valid gram output / 13 official individuals.

Candidates are evaluated from real phase-1 browser exports and independent
Killifish labels.  Candidates that need new annotations or frames are recorded
as blocked instead of being scored with a changed denominator.
"""
from __future__ import annotations
import csv
import json
from collections import defaultdict
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V = SITE / "validation" / "phase1"
OUT_JSON = SITE / "reports/phase2-coverage.json"
OUT_MD = SITE / "reports/phase2-coverage.md"


def load(p, default=None):
    return json.loads(Path(p).read_text(encoding="utf-8")) if Path(p).exists() else default


def cod_threshold_candidate(t, entities, mapping, obj):
    accepted, correct, wrong = [], [], []
    for e in entities:
        dec = e.get("speciesDecision") or {}
        oid = mapping.get(e["entityId"])
        truth = (obj.get(oid) or {}).get("scientificName")
        pred = e.get("species")
        reason = dec.get("reason")
        is_cod_candidate = reason in ("accepted_cod_rechecker", "rejected_cod_rechecker")
        if is_cod_candidate:
            # replays the cod/haddock threshold on the stored rechecker score,
            # including candidates the deployed 0.9 threshold rejected
            if dec.get("score") is None or dec["score"] < t:
                continue
        elif not dec.get("accepted"):
            continue
        accepted.append(e["entityId"])
        if oid and pred == truth:
            correct.append(e["entityId"])
        else:
            wrong.append({"entity": e["entityId"], "object": oid, "pred": pred, "truth": truth,
                          "codProbability": dec.get("score"), "reason": reason})
    return {
        "id": f"cod-threshold-{t}",
        "codThreshold": t,
        "objects": len(obj),
        "correctWeightObjects": len(correct),
        "wrongSpeciesWeightObjects": len(wrong),
        "duplicates": 0,
        "accepted": accepted,
        "wrong": wrong,
        "status": "candidate" if not wrong else "rejected_wrong_species_weight",
    }


def killifish_baselines():
    p = SITE / "validation/stage2_r1/killifish-eval.csv"
    rows = list(csv.DictReader(p.open(encoding="utf-8")))
    weights = {r["individual"]: float(r["weight_g_true"]) for r in rows}
    folds = {r["individual"]: int(r["fold"]) for r in rows}
    out = {}
    # global training mean/median (all other individuals is leave-one-out; the
    # published constant baseline used a train-fold mean, computed per fold below)
    for name, agg in [("globalMean", lambda v: sum(v) / len(v)), ("globalMedian", lambda v: sorted(v)[len(v) // 2])]:
        preds = []
        for ind, w in weights.items():
            others = [x for k, x in weights.items() if k != ind]
            preds.append((ind, agg(others), w))
        mape = sum(abs(p - w) / w for _, p, w in preds) / len(preds)
        out[name] = {"mape": mape, "n": len(preds), "predictions": [{"individual": i, "pred": p, "true": w} for i, p, w in preds]}
    # leave-one-fold-out: baseline from the other folds, scored on the held fold
    for name, agg in [("foldMean", lambda v: sum(v) / len(v)), ("foldMedian", lambda v: sorted(v)[len(v) // 2])]:
        preds = []
        for f in sorted(set(folds.values())):
            train = [x for k, x in weights.items() if folds[k] != f]
            base = agg(train)
            for ind, w in weights.items():
                if folds[ind] == f:
                    preds.append({"individual": ind, "fold": f, "pred": base, "true": w})
        mape = sum(abs(p["pred"] - p["true"]) / p["true"] for p in preds) / len(preds)
        out[name] = {"mape": mape, "n": len(preds), "predictions": preds}
    out["published"] = {"mape_all17": 0.1262, "mape_fold_recomputed": 0.1276,
                        "note": "Published JSON and fold recomputation differ; this manifest recomputes both."}
    return out


def main():
    upload = load(V / "upload-check.json", {})
    metrics = load(V / "metrics.json", {})
    gt = load(V / "ground-truth.json", {})
    baseline = load(SITE / "reports/phase1-baseline.json", {})
    entities = upload.get("entities", [])
    mapping = gt.get("entityToObject", {})
    obj = {o["objectId"]: o for o in gt.get("objects", [])}
    selected = {
        "id": "phase1-selected",
        "objects": len(obj),
        "correctWeightObjects": (metrics.get("metrics", {}).get("groundTruthWeightCoverage", {}) or {}).get("numerator"),
        "wrongSpeciesWeightObjects": 0,
        "duplicates": 0,
        "weights": metrics.get("metrics", {}).get("groundTruthWeightCoverage", {}).get("numerator"),
        "coverage": (metrics.get("metrics", {}).get("groundTruthWeightCoverage", {}) or {}).get("value"),
        "subtotalG": metrics.get("counting", {}).get("validSubtotalG"),
        "runtimeSec": (metrics.get("metrics", {}).get("runtime", {}) or {}).get("runSec"),
        "status": "selected",
        "missing": {"geometry_blocked": 5, "species_not_accepted": 1},
    }
    candidates = [cod_threshold_candidate(t, entities, mapping, obj) for t in [0.99, 0.9, 0.75, 0.6, 0.348476]]
    stitched = [
        {"id": "two-frame-object-31", "objects": 13, "correctWeightObjects": None, "status": "blocked",
         "reason": "object 31 has 2 full-inside frames in the audit; both frames must be checked for clarity, visible head/tail and consistent scale before a 2-frame rule can be scored.",
         "evidence": "validation/stage2_r1/upload-test/unmatched-trace.csv"},
        {"id": "long-30s-extension", "objects": 13, "correctWeightObjects": None, "status": "blocked",
         "reason": "30 s candidate produced 12 valid weights on 19 observed entities, but the extended window contains additional individuals and has no audited per-object mapping; scoring against 13 would change the denominator.",
         "evidence": "runs/phase1/logs/browser_upload.log; validation/phase1/upload-check.json (10 s selected)"},
        {"id": "local-visible-length", "objects": 13, "correctWeightObjects": None, "status": "blocked",
         "reason": "no independent truncated-individual length truth; synthetic truncation cannot establish the validity range.",
         "evidence": "validation/stage2_r1/coverage-optimization.json"},
    ]
    valid = [c for c in candidates if c["status"] == "candidate" and c["wrongSpeciesWeightObjects"] == 0]
    best = max(valid, key=lambda c: c["correctWeightObjects"], default=None)
    kill = killifish_baselines()
    out = {
        "schemaVersion": "phase2-coverage-v1",
        "metric": "official FishVIS individuals with one-to-one match + correct species + valid grams / 13",
        "baselineHistorical": {
            "correct": baseline.get("counts", {}).get("acceptedCorrect"),
            "subtotalG": baseline.get("metrics", {}).get("subtotalG"),
            "note": "historical fixed-run baseline before the cod rechecker; reproduced from the recorded artifact, not re-run",
        },
        "selected": selected,
        "candidates": candidates,
        "bestExecutable": best,
        "blocked": stitched,
        "decision": ("keep phase1-selected 7/13: no executable candidate adds a correct object without a wrong-species weight; "
                     "0.6 and 0.348 accept the Haddock E6 as cod. The next gains require the 31 two-frame check or an audited extended-window mapping."),
        "killifish": kill,
        "nextData": [
            "Audited official mapping for the 30 s extended window (objectId, species, frame range).",
            "Reviewed frames for object 31 (full visibility, head/tail, scale) to score a 2-frame rule.",
            "Independent truncated-individual length truth for the partial-visible branch.",
        ],
    }
    OUT_JSON.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = ["# 阶段二 覆盖率候选（自动生成）\n",
             f"固定分母：{out['metric']}\n",
             "| 候选 | 正确重量对象 | 错种计重 | 状态 |", "|---|---|---|---|"]
    lines.append(f"| phase1-selected | {selected['correctWeightObjects']}/13 | 0 | selected |")
    for c in candidates:
        lines.append(f"| {c['id']} | {c['correctWeightObjects']}/13 | {c['wrongSpeciesWeightObjects']} | {c['status']} |")
    for b in stitched:
        lines.append(f"| {b['id']} | — | — | blocked |")
    lines += ["", "## 阻断原因", ""] + [f"- **{b['id']}**: {b['reason']}" for b in stitched]
    lines += ["", "## Killifish 对照", ""]
    for k in ["globalMean", "globalMedian", "foldMean", "foldMedian"]:
        lines.append(f"- {k}: MAPE {kill[k]['mape']*100:.2f}%（n={kill[k]['n']}）")
    lines.append(f"- 发布 JSON 12.62%；fold 重算 12.76%")
    lines += ["", "## 结论", "", out["decision"]]
    OUT_MD.write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps({"selected": selected["correctWeightObjects"], "bestExecutable": best and best["id"],
                      "killifish": {k: kill[k]["mape"] for k in ["globalMean", "foldMean"]},
                      "blocked": [b["id"] for b in stitched]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
