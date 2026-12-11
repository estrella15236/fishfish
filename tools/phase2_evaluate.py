"""Stage 2A evaluation: old 10 s, new 10 s, new 41 s (B/C).

A_old is the committed phase-1 run (audited mapping).  A_new is the new code on
the same 10 s input.  B/C are the new code on the 41 s window.  Each set has a
fixed denominator; they are never merged.
"""
from __future__ import annotations
import json
import os
from collections import defaultdict
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V2 = SITE / "validation/phase2"
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
DATA = Path(os.environ.get("FISHFISH_FISHVIS_DIR", ROOT / "validation-data/fishvis")) / "phase2"
ANN = DATA / "annotations-760-1087.json"
A_OLD = V2 / "historical/phase1-upload-check.json"
A_NEW = V2 / "run-10s-new.json"
B_RUN = V2 / "run-41s.json"
GT = SITE / "validation/phase1/ground-truth.json"
OUT = V2 / "evaluation.json"


def iou(a, b):
    x1 = max(a["x1"], b["x1"]); y1 = max(a["y1"], b["y1"])
    x2 = min(a["x2"], b["x2"]); y2 = min(a["y2"], b["y2"])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    ua = (a["x2"] - a["x1"]) * (a["y2"] - a["y1"]) + (b["x2"] - b["x1"]) * (b["y2"] - b["y1"]) - inter
    return inter / ua if ua > 0 else 0.0


def map_run(run, start, fps, by_frame):
    entity_rows = []
    for e in run["entities"]:
        if e.get("superseded"):
            continue
        votes = defaultdict(int); ious = defaultdict(list)
        for o in e.get("observations", []):
            if not o.get("detValid"):
                continue
            f = start + int(round(o["t"] * fps))
            for df in (0, -1, 1):
                for oid, b in by_frame.get(f + df, []):
                    v = iou(o, b)
                    if v >= 0.3:
                        votes[oid] += 1; ious[oid].append(v)
                if votes:
                    break
        ranked = sorted(votes.items(), key=lambda kv: (-kv[1], -sum(ious[kv[0]]) / len(ious[kv[0]])))
        best = None
        if ranked:
            oid, n = ranked[0]
            mean_iou = sum(ious[oid]) / len(ious[oid])
            second = ranked[1][1] if len(ranked) > 1 else 0
            if n >= 3 and mean_iou >= 0.35:
                best = {"objectId": oid, "matchedFrames": n, "meanIoU": mean_iou,
                        "secondObjectVotes": second, "identityConflict": second >= max(3, 0.3 * n)}
        entity_rows.append({"entity": e, "map": best})
    by_object = defaultdict(list)
    for row in entity_rows:
        if row["map"]:
            by_object[row["map"]["objectId"]].append(row)
    object_map, duplicates = {}, []
    for oid, rows in by_object.items():
        rows.sort(key=lambda r: (-r["map"]["matchedFrames"], -r["map"]["meanIoU"]))
        object_map[oid] = rows[0]
        for extra in rows[1:]:
            duplicates.append({"objectId": oid, "primary": rows[0]["entity"]["entityId"],
                               "duplicate": extra["entity"]["entityId"]})
    conflicts = [{"entity": r["entity"]["entityId"], "map": r["map"]} for r in entity_rows
                 if r["map"] and r["map"]["identityConflict"]]
    return {"rows": entity_rows, "objectMap": object_map, "duplicates": duplicates, "conflicts": conflicts}


def judge(oid, track, row, start, fps, sci_by_common):
    if not row:
        return {"objectId": oid, "truthSpecies": track["species"], "lengthMm": track["lengthMm"],
                "entity": None, "weightG": None, "reasons": ["no_matched_entity"],
                "correctSpecies": None, "validWeight": False, "acceptedCorrect": False,
                "identityConflict": False}
    e = row["entity"]
    dec = e.get("speciesDecision") or {}
    truth_sci = sci_by_common.get(track["species"], track["species"])
    correct_species = dec.get("scientificName") == truth_sci
    valid = e.get("weightStatus") == "valid" and e.get("weightG") is not None
    return {
        "objectId": oid, "truthSpecies": track["species"], "truthScientificName": truth_sci,
        "lengthMm": track["lengthMm"], "entity": e["entityId"],
        "predictedSpecies": dec.get("scientificName"), "speciesAccepted": bool(dec.get("accepted")),
        "speciesSource": dec.get("source"), "speciesReason": dec.get("reason"),
        "codProb": dec.get("codProb"), "correctSpecies": correct_species,
        "weightG": e.get("weightG"), "weightStatus": e.get("weightStatus"), "validWeight": valid,
        "acceptedCorrect": bool(dec.get("accepted") and correct_species and valid),
        "reasons": e.get("reasons") or [],
        "bestFrameTime": e.get("bestFrameTime"),
        "bestSourceFrame": start + int(round(e["bestFrameTime"] * fps)) if e.get("bestFrameTime") is not None else None,
        "measurementFrameTimes": e.get("measurementFrameTimes"),
        "matchedFrames": row["map"]["matchedFrames"], "meanIoU": row["map"]["meanIoU"],
        "identityConflict": row["map"]["identityConflict"],
    }


def summarize(rows, label, dup_count, conflict_count):
    correct = [r for r in rows if r["acceptedCorrect"]]
    wrong = [r for r in rows if r["validWeight"] and r.get("correctSpecies") is False]
    return {"set": label, "objects": len(rows), "matchedObjects": sum(1 for r in rows if r["entity"]),
            "correctAccepted": len(correct), "coverage": len(correct) / len(rows) if rows else None,
            "wrongSpeciesWeights": len(wrong), "duplicates": dup_count, "identityConflicts": conflict_count,
            "validWeights": sum(1 for r in rows if r["validWeight"]),
            "subtotalG": sum(r["weightG"] for r in correct) if correct else None,
            "missing": len(rows) - len(correct)}


def main():
    ht = (SITE / "fishvis-heads.js").read_text(encoding="utf-8")
    i = ht.index("=", ht.index("window.FISHFISH_FISHVIS_HEAD")) + 1
    head = json.JSONDecoder().raw_decode(ht[i:].lstrip())[0]
    sci_by_common = head["sci"]
    ann = json.loads(ANN.read_text(encoding="utf-8"))
    by_id = {t["objectId"]: t for t in ann["tracks"]}
    by_frame = defaultdict(list)
    for t in ann["tracks"]:
        for b in t["boxes"]:
            if b["outside"] == 0:
                by_frame[b["f"]].append((t["objectId"], b))
    possible = {str(x) for x in range(21, 36)} - {"33", "34"}
    original_ids = sorted([o for o in by_id if o in possible], key=int)
    all_ids = sorted(by_id, key=int)
    gt = json.loads(GT.read_text(encoding="utf-8"))
    a_old_run = json.loads(A_OLD.read_text(encoding="utf-8"))
    a_new_run = json.loads(A_NEW.read_text(encoding="utf-8"))
    b_run = json.loads(B_RUN.read_text(encoding="utf-8"))

    # A_old: audited mapping from the committed phase-1 run
    a_old_entities = {e["entityId"]: e for e in a_old_run["entities"]}
    old_map = {oid: eid for eid, oid in gt["entityToObject"].items()}
    old_map.update({oid: eid for eid, oid in gt["unmatchedEntityToObject"].items()})
    a_old_rows = []
    for oid in original_ids:
        eid = old_map.get(oid); e = a_old_entities.get(eid); t = by_id[oid]
        truth_sci = sci_by_common.get(t["species"], t["species"])
        if e:
            dec = e.get("speciesDecision") or {}
            correct_sp = e.get("species") == truth_sci
            valid = e.get("weightStatus") == "valid" and e.get("weightG") is not None
            a_old_rows.append({"objectId": oid, "entity": eid, "predictedSpecies": e.get("species"),
                               "speciesAccepted": bool(dec.get("accepted")), "weightG": e.get("weightG"),
                               "weightStatus": e.get("weightStatus"), "correctSpecies": correct_sp,
                               "validWeight": valid, "acceptedCorrect": bool(dec.get("accepted") and correct_sp and valid),
                               "reasons": e.get("reasons") or [], "truthSpecies": t["species"]})
        else:
            a_old_rows.append({"objectId": oid, "entity": None, "predictedSpecies": None, "speciesAccepted": False,
                               "weightG": None, "weightStatus": "missed", "correctSpecies": None,
                               "validWeight": False, "acceptedCorrect": False, "reasons": ["no_matched_entity"],
                               "truthSpecies": t["species"]})
    A_old = summarize(a_old_rows, "A_old_10s_committed", 0, 0)

    a_frame = defaultdict(list)
    for f, rows in by_frame.items():
        if 840 <= f <= 919:
            a_frame[f] = rows
    a_new_map = map_run(a_new_run, 840, 8, a_frame)
    rows_A_new = [judge(o, by_id[o], a_new_map["objectMap"].get(o), 840, 8, sci_by_common) for o in original_ids]
    A_new = summarize(rows_A_new, "A_new_10s", len(a_new_map["duplicates"]), len(a_new_map["conflicts"]))

    b_map = map_run(b_run, 760, 8, by_frame)
    rows_B = [judge(o, by_id[o], b_map["objectMap"].get(o), 760, 8, sci_by_common) for o in original_ids]
    rows_C = [judge(o, by_id[o], b_map["objectMap"].get(o), 760, 8, sci_by_common) for o in all_ids]
    B = summarize(rows_B, "B_original13_in_41s", len(b_map["duplicates"]), len(b_map["conflicts"]))
    C = summarize(rows_C, "C_all_individuals_in_41s", len(b_map["duplicates"]), len(b_map["conflicts"]))

    before_after = []
    for oid in original_ids:
        old = next(r for r in a_old_rows if r["objectId"] == oid)
        new10 = next(r for r in rows_A_new if r["objectId"] == oid)
        new41 = next(r for r in rows_B if r["objectId"] == oid)
        before_after.append({
            "objectId": oid, "truthSpecies": by_id[oid]["species"], "lengthMm": by_id[oid]["lengthMm"],
            "old10s": {"entity": old.get("entity"), "correct": old["acceptedCorrect"], "status": old.get("weightStatus"),
                       "weightG": old.get("weightG"), "reasons": old.get("reasons")},
            "new10s": {"entity": new10.get("entity"), "correct": new10["acceptedCorrect"], "status": new10.get("weightStatus"),
                       "weightG": new10.get("weightG"), "reasons": new10.get("reasons")},
            "new41s": {"entity": new41.get("entity"), "correct": new41["acceptedCorrect"], "status": new41.get("weightStatus"),
                       "weightG": new41.get("weightG"), "evidenceSourceFrame": new41.get("bestSourceFrame"),
                       "reasons": new41.get("reasons")},
            "recoveredVsOld": new41["acceptedCorrect"] and not old["acceptedCorrect"],
            "regressedVsOld": old["acceptedCorrect"] and not new41["acceptedCorrect"],
            "algorithmDelta10s": new10["acceptedCorrect"] and not old["acceptedCorrect"],
        })
    recovered = [x["objectId"] for x in before_after if x["recoveredVsOld"]]
    regressed = [x["objectId"] for x in before_after if x["regressedVsOld"]]

    lens = []
    for r in rows_B:
        if not (r.get("acceptedCorrect") and r.get("lengthMm")):
            continue
        row = b_map["objectMap"].get(r["objectId"])
        pred = row["entity"].get("lengthMm") if row else None
        if not pred:
            continue
        track = by_id[r["objectId"]]
        full = set(track["fullFrames10px"])
        mframes = [760 + int(round(t * 8)) for t in (row["entity"].get("measurementFrameTimes") or [])]
        lens.append({"objectId": r["objectId"], "truthMm": r["lengthMm"], "predMm": pred,
                     "ape": abs(pred - r["lengthMm"]) / r["lengthMm"],
                     "measurementSourceFrames": mframes,
                     "measurementFramesFull10px": sum(1 for f in mframes if f in full),
                     "measurementFramesTruncated": sum(1 for f in mframes if f not in full),
                     "singleFrameLengthsMm": row["entity"].get("measurements") or []})
    length_metrics = {"n": len(lens),
                      "maeMm": sum(abs(x["predMm"] - x["truthMm"]) for x in lens) / len(lens) if lens else None,
                      "mape": sum(x["ape"] for x in lens) / len(lens) if lens else None,
                      "biasMm": sum(x["predMm"] - x["truthMm"] for x in lens) / len(lens) if lens else None,
                      "details": lens}
    out = {
        "schemaVersion": "phase2-evaluation-v2",
        "inputManifest": "validation/phase2/input-manifest.json",
        "mapping": {
            "method": "per-frame IoU>=0.3 votes, >=3 frames, mean IoU>=0.35; greedy primary; extras flagged duplicate",
            "B": {o: {"entity": r["entity"]["entityId"], "matchedFrames": r["map"]["matchedFrames"],
                      "meanIoU": r["map"]["meanIoU"]} for o, r in b_map["objectMap"].items()},
            "A_new": {o: {"entity": r["entity"]["entityId"], "matchedFrames": r["map"]["matchedFrames"],
                          "meanIoU": r["map"]["meanIoU"]} for o, r in a_new_map["objectMap"].items()},
            "duplicates": b_map["duplicates"], "identityConflicts": b_map["conflicts"],
        },
        "A_old": A_old, "A_new": A_new, "B": B, "C": C,
        "rowsA_old": a_old_rows, "rowsA_new": rows_A_new,
        "rowsB": rows_B, "rowsC": rows_C,
        "beforeAfter": before_after, "recoveredObjects": recovered, "regressedObjects": regressed,
        "length": length_metrics,
        "run": {"B_elapsedSec": b_run.get("elapsedSec"), "A_elapsedSec": a_new_run.get("elapsedSec"),
                "A_coldSec": a_new_run.get("coldRunSec"), "A_warmSec": a_new_run.get("warmRunSec"),
                "B_timing": (b_run.get("run") or {}).get("timing"), "entities": len(b_run["entities"])},
        "notes": ["A_old is the committed phase-1 artifact; A_new is the new code on the same 10 s input.",
                  "B/C use the 41 s official window and the new code.", "All denominators fixed per set."],
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"A_old": A_old, "A_new": A_new, "B": B, "C": C,
                      "recovered": recovered, "regressed": regressed,
                      "length": {k: length_metrics[k] for k in ["n", "maeMm", "mape", "biasMm"]}},
                     ensure_ascii=False, indent=1)[:5000])


if __name__ == "__main__":
    main()
