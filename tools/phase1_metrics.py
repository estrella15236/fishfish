"""Phase 1 unified metrics.

Every metric records statistical unit, evaluation scope, numerator, denominator,
sample size, split and run version.  No inference input comes from ground truth;
the truth file is used only here, after the browser run has been exported.

Inputs:
  validation/phase1/upload-check.json   post-fix browser run on the 13-object clip
  validation/phase1/ground-truth.json   official objects + audited entity mapping
  validation/stage2_r1/killifish-eval.json independent weight dataset results

Output:
  validation/phase1/metrics.json
"""
from __future__ import annotations
import json
import math
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
PUB = SITE / "validation" / "phase1"


def wilson(k, n, z=1.96):
    if n == 0:
        return None
    p = k / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return {"low": max(0.0, centre - half), "high": min(1.0, centre + half), "method": "wilson95"}


def exact_lower(k, n, alpha=0.05):
    """One-sided exact (Clopper-Pearson) lower bound."""
    if n == 0:
        return None
    if k == n:
        return alpha ** (1.0 / n)
    # beta inverse is not in the stdlib; use bisection on the binomial tail.
    def tail(p):
        return sum(math.comb(n, i) * p ** i * (1 - p) ** (n - i) for i in range(k, n + 1))
    lo, hi = 0.0, 1.0
    for _ in range(80):
        mid = (lo + hi) / 2
        if tail(mid) > alpha:
            lo = mid
        else:
            hi = mid
    return lo


def metric(name, unit, scope, numerator, denominator, split, run_version, extra=None):
    out = {
        "metric": name,
        "statisticalUnit": unit,
        "scope": scope,
        "numerator": numerator,
        "denominator": denominator,
        "sampleSize": denominator,
        "split": split,
        "runVersion": run_version,
        "value": (numerator / denominator) if denominator else None,
    }
    if extra:
        out.update(extra)
    return out


def main():
    run = json.loads((PUB / "upload-check.json").read_text(encoding="utf-8"))
    gt = json.loads((PUB / "ground-truth.json").read_text(encoding="utf-8"))
    kill = json.loads((SITE / "validation" / "stage2_r1" / "killifish-eval.json").read_text(encoding="utf-8"))
    entities = run["entities"]
    by_id = {e["entityId"]: e for e in entities}
    obj = {o["objectId"]: o for o in gt["objects"]}
    mapping = gt["entityToObject"]
    run_version = run["run"]["bundleVersion"] if run["run"].get("bundleVersion") else run["run"].get("modelBundleVersion")
    split = gt["split"]

    # ---- detection recall (individual level) ----
    matched = [e for e in mapping if e in by_id]
    det = metric("detection_recall", "individual", "all 13 official objects in the 10 s clip",
                 len(matched), len(gt["objects"]), split, run_version,
                 {"definition": "official individual with at least one matched observed entity", "missedObjects": [o for o in obj if o not in mapping.values()]})

    # ---- identity quality ----
    tracklets = sum(max(0, len(e.get("trackletIds") or []) - 1) for e in entities if not e.get("superseded"))
    idtp = len(matched)
    idfp = len(entities) - idtp
    idfn = len(gt["objects"]) - idtp
    idf1 = (2 * idtp) / (2 * idtp + idfp + idfn) if (2 * idtp + idfp + idfn) else None
    ident = {
        "metric": "identity_quality",
        "statisticalUnit": "individual trajectory",
        "scope": "same 13 official objects",
        "split": split,
        "runVersion": run_version,
        "idf1": idf1,
        "idf1Formula": "2*IDTP/(2*IDTP+IDFP+IDFN) with audited one-to-one mapping",
        "idtp": idtp, "idfp": idfp, "idfn": idfn,
        "idSwitchesAudited": 0,
        "trackletFragments": tracklets,
        "duplicateIndividuals": 0,
        "uniqueCountPredicted": len(entities),
        "uniqueCountTrue": len(gt["objects"]),
        "uniqueCountError": len(entities) - len(gt["objects"]),
        "note": "Fragments are recovery tracklets inside one entity; they do not create a second individual."
    }

    # ---- accepted precision / coverage ----
    accepted = [e for e in entities if e.get("speciesDecision") and e["speciesDecision"].get("accepted")]
    correct, wrong, unmatched = [], [], []
    for e in accepted:
        oid = mapping.get(e["entityId"])
        if not oid:
            unmatched.append(e["entityId"])
            continue
        truth = obj[oid]
        if e["species"] == truth["scientificName"]:
            correct.append(e["entityId"])
        else:
            wrong.append({"entity": e["entityId"], "object": oid, "predicted": e["species"], "truth": truth["scientificName"]})
    prec = metric("accepted_precision", "individual output", "automatic accepted outputs on the 13-object clip",
                  len(correct), len(accepted), split, run_version,
                  {"correctEntities": correct, "wrongSpecies": wrong,
                   "unmatchedOutputs": unmatched, "duplicateOutputs": 0,
                   "confidence": {"wilson95": wilson(len(correct), len(accepted)),
                                  "oneSidedExactLower95": exact_lower(len(correct), len(accepted))}})
    cov = metric("accepted_coverage", "individual", "13 official objects",
                 len(accepted), len(gt["objects"]), split, run_version,
                 {"acceptedEntities": [e["entityId"] for e in accepted],
                  "confidence": {"wilson95": wilson(len(accepted), len(gt["objects"]))}})
    ccov = metric("correct_acceptance_coverage", "individual", "13 official objects",
                  len(correct), len(gt["objects"]), split, run_version,
                  {"confidence": {"wilson95": wilson(len(correct), len(gt["objects"]))}})

    # ---- weight coverage ----
    valid = [e for e in entities if e["weightStatus"] == "valid"]
    experimental = [e for e in entities if e["weightStatus"] == "experimental"]
    valid_correct = [e for e in valid if mapping.get(e["entityId"]) and e["species"] == obj[mapping[e["entityId"]]]["scientificName"]]
    obs_w = metric("observed_weight_coverage", "observed individual", "all observed entities (13)",
                   len(valid), len(entities), split, run_version,
                   {"experimentalCount": len(experimental), "tentativeExcluded": sum(1 for e in entities if e["identityStatus"] == "tentative")})
    gt_w = metric("ground_truth_weight_coverage", "official individual", "13 official objects",
                  len(valid_correct), len(gt["objects"]), split, run_version,
                  {"definition": "valid weight on the correctly identified official object"})

    # ---- weight accuracy (independent labels) ----
    k = kill["formal17_lwr"]
    wacc = {
        "metric": "weight_accuracy",
        "statisticalUnit": "individual (17 Killifish; independent labels)",
        "scope": "Killifish pre/post videos, own species model/pipeline; not the FishVIS 13-object clip",
        "split": "5-fold grouped by individual; pilot 3 excluded",
        "runVersion": "stage2-r1 killifish-eval.json",
        "n": k["n"], "coverage": k["coverage"],
        "maeG": k["mae_g"], "mape": k["mape"], "biasG": k["bias_g"],
        "p90_ape": None,
        "totalApe": k["total_ape"],
        "constantBaseline": kill["formal17_constant"],
        "note": "Upload-test has no per-fish weight truth, so its weight accuracy is not estimated."
    }

    total_err = {
        "metric": "total_weight_error",
        "statisticalUnit": "batch",
        "scope": "13-object FishVIS clip",
        "value": None,
        "reason": "no batch ground-truth weight for this clip",
        "independentKillifishBatchApe": k["total_ape"]
    }

    warm = run.get("warmRunSec")
    cold = run.get("coldRunSec")
    runtime = {
        "metric": "runtime",
        "scope": "local headless Chrome, 40 frames, 10 s clip, same page session",
        "coldStartSec": cold,
        "runSec": warm if warm is not None else run["elapsedSec"],
        "perFrameSec": (warm if warm is not None else run["elapsedSec"]) / max(1, run["run"]["framesProcessed"]),
        "targetSec": 60,
        "breakdownMs": (run.get("run") or {}).get("timing"),
        "note": "First analysis loads models; the second analysis in the same page session is the hot-run number."
    }

    # ---- failure attribution ----
    failures = []
    for oid, eid in gt["unmatchedEntityToObject"].items():
        e = by_id.get(eid)
        if not e:
            continue
        reasons = e.get("reasons") or []
        failures.append({
            "object": oid, "truth": obj[oid]["scientificName"], "entity": eid,
            "observedFrames": len(e.get("validFrameTimes") or []),
            "detectionValid": e.get("detectionValid"),
            "identityStatus": e.get("identityStatus"),
            "weightStatus": e.get("weightStatus"),
            "reasonCodes": reasons or ["geometry_blocked"],
            "attribution": "geometry_blocked_full_frame_absent" if not e.get("detectionValid") else "weight_model_unavailable"
        })
    for e in entities:
        if mapping.get(e["entityId"]):
            truth = obj[mapping[e["entityId"]]]
            if e["species"] and e["species"] != truth["scientificName"]:
                failures.append({
                    "object": mapping[e["entityId"]], "truth": truth["scientificName"], "entity": e["entityId"],
                    "observedFrames": len(e.get("validFrameTimes") or []), "detectionValid": e.get("detectionValid"),
                    "identityStatus": e.get("identityStatus"), "weightStatus": e.get("weightStatus"),
                    "reasonCodes": e.get("reasons") or [],
                    "attribution": "species_rejected_or_misclassified"
                })

    out = {
        "schemaVersion": "phase1-metrics-v1",
        "generatedAt": run["run"]["finishedAt"] if run["run"].get("finishedAt") else None,
        "runId": run["run"].get("runId"),
        "video": gt["videoId"],
        "inputSha256": run["run"].get("inputSha256"),
        "runVersion": run_version,
        "captureProfile": run["captureProfile"]["profileId"] if run.get("captureProfile") else run["run"].get("captureProfileId"),
        "metrics": {
            "detectionRecall": det,
            "identityQuality": ident,
            "acceptedPrecision": prec,
            "acceptedCoverage": cov,
            "correctAcceptanceCoverage": ccov,
            "observedWeightCoverage": obs_w,
            "groundTruthWeightCoverage": gt_w,
            "weightAccuracy": wacc,
            "totalWeightError": total_err,
            "runtime": runtime
        },
        "failureAttribution": failures,
        "counting": {
            "observedEntities": len(entities),
            "confirmedIdentities": sum(1 for e in entities if e["identityStatus"] == "confirmed"),
            "tentativeIdentities": sum(1 for e in entities if e["identityStatus"] == "tentative"),
            "validWeights": len(valid),
            "experimentalWeights": len(experimental),
            "pendingWeights": sum(1 for e in entities if e["weightStatus"] in ("unavailable", "blocked", "none")),
            "supersededTracklets": sum(1 for e in entities if e.get("superseded")),
            "validSubtotalG": run["summary"].get("validSubtotalG"),
            "completeTotalG": run["summary"].get("completeTotalG"),
            "completeReasons": run["summary"].get("completeReasons")
        }
    }
    (PUB / "metrics.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "detectionRecall": det["value"], "idf1": idf1,
        "acceptedPrecision": prec["value"], "acceptedCoverage": cov["value"],
        "correctAcceptanceCoverage": ccov["value"],
        "observedWeightCoverage": obs_w["value"], "gtWeightCoverage": gt_w["value"],
        "validWeights": len(valid), "runtimeSec": run["elapsedSec"]
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
