"""Freeze the phase-start baseline from the stage-2 R1 selected run.

The baseline artifact is the last deployed combination before phase 1:
cod/haddock rechecker selected, 7/13 valid weights, 2233-2234 g subtotal.
It is read, not re-run, so the phase-start numbers cannot drift.
"""
from __future__ import annotations
import csv
import hashlib
import re
import json
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
BASE_CSV = SITE / "validation" / "stage2_r1" / "upload-test" / "optimize-cod-public.csv"
BASE_JSON = SITE / "validation" / "stage2_r1" / "upload-test" / "optimize-cod-public.json"
GT = SITE / "validation" / "phase1" / "ground-truth.json"
OUT = SITE / "reports" / "phase1-baseline.json"


def sha(path: Path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    rows = list(csv.DictReader(BASE_CSV.open(encoding="utf-8")))
    ents = [r for r in rows if re.match(r"^E[0-9]+$", r.get("entity_id") or "")]
    gt = json.loads(GT.read_text(encoding="utf-8"))
    obj = {o["objectId"]: o for o in gt["objects"]}
    mapping = gt["entityToObject"]
    accepted = [r for r in ents if r["species_decision"] == "accepted"]
    valid = [r for r in ents if r["mass_status"] == "valid" and r["mass_g"]]
    correct_acc = []
    for r in accepted:
        oid = mapping.get(r["entity_id"])
        if oid and r["scientific_name"] == obj[oid]["scientificName"]:
            correct_acc.append(r["entity_id"])
    valid_correct = []
    for r in valid:
        oid = mapping.get(r["entity_id"])
        if oid and r["scientific_name"] == obj[oid]["scientificName"]:
            valid_correct.append(r["entity_id"])
    raw = json.loads(BASE_JSON.read_text(encoding="utf-8"))
    info = raw["info"]
    baseline_elapsed = raw.get("elapsed")
    out = {
        "schemaVersion": "phase1-baseline-v1",
        "phase": 1,
        "label": "Stage 2 R1 selected combination before phase 1 changes",
        "codeCommit": "e84ce18",
        "gitBranch": "stage2/r1",
        "bundleVersionAtBaseline": "stage2-r1.2-2026-12-10",
        "capturedAt": "2026-12-10T19:56:00Z",
        "artifact": {
            "path": str(BASE_CSV.relative_to(SITE)).replace("\\", "/"),
            "sha256": sha(BASE_CSV),
            "rawRunPath": str(BASE_JSON.relative_to(SITE)).replace("\\", "/"),
            "rawRunSha256": sha(BASE_JSON),
        },
        "videoId": gt["videoId"],
        "split": gt["split"],
        "statisticalUnit": "individual",
        "modelConfig": {
            "detector": "fishvis-det-r5",
            "classifier": "fishial-cls-v9.2-fc",
            "fishvisHead": "fishvis-head-stage2-2026-12-10",
            "codRechecker": "cod-haddock-rechecker-v1-2026-12-10",
            "lengthModel": "fishvis-length-l0-2026-12-10",
            "captureProfile": "aspect-ratio/duration auto-switch to fishvis (no reference resolution)",
            "interval": "ad hoc 1.645*sigma on fdwe/direct; LWR sqrt composition",
        },
        "entities": [{
            "entityId": r["entity_id"], "scientificName": r["scientific_name"] or None,
            "speciesDecision": r["species_decision"], "speciesScore": r["species_score"] or None,
            "identityStatus": r["identity_status"], "detectionValid": r["detection_valid"] == "true",
            "lengthMm": float(r["length_mm"]) if r["length_mm"] else None,
            "massG": float(r["mass_g"]) if r["mass_g"] else None,
            "massStatus": r["mass_status"], "massMethod": r["mass_method"],
            "reasons": [x for x in (r["reasons"] or "").split("|") if x],
            "officialObject": mapping.get(r["entity_id"]),
        } for r in ents],
        "counts": {
            "observedEntities": len(ents),
            "confirmedIdentities": sum(1 for r in ents if r["identity_status"] == "confirmed"),
            "accepted": len(accepted),
            "acceptedCorrect": len(correct_acc),
            "validWeights": len(valid),
            "validWeightsCorrectSpecies": len(valid_correct),
            "duplicates": 0,
            "tentative": sum(1 for r in ents if r["identity_status"] == "tentative"),
        },
        "metrics": {
            "acceptedPrecision": len(correct_acc) / len(accepted) if accepted else None,
            "acceptedCoverage": len(accepted) / len(gt["objects"]),
            "correctAcceptanceCoverage": len(correct_acc) / len(gt["objects"]),
            "observedWeightCoverage": len(valid) / len(ents) if ents else None,
            "groundTruthWeightCoverage": len(valid_correct) / len(gt["objects"]),
            "subtotalG": info["summary"].get("subtotal"),
            "completeTotalG": info["summary"].get("complete"),
            "runtimeSec": baseline_elapsed,
        },
        "knownGaps": {
            "geometryBlocked": [r["entity_id"] for r in ents if "geometry_blocked" in (r["reasons"] or "")],
            "speciesNotAccepted": [r["entity_id"] for r in ents if "species_not_accepted" in (r["reasons"] or "")],
            "notes": "5 official objects never have a full frame in the clip; 1 Haddock is top1-cod and the cod candidate is correctly rejected.",
        },
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(out["counts"], ensure_ascii=False))
    print(json.dumps(out["metrics"], ensure_ascii=False))


if __name__ == "__main__":
    main()
