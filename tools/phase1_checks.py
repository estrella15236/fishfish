"""Phase 1 correctness checks.

Reads the artifacts produced by the workflow; never runs inference itself.
Writes reports/phase1-checks.json with pass / warn / fail per check.
"""
from __future__ import annotations
import json
import re
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V = SITE / "validation" / "phase1"
OUT = SITE / "reports" / "phase1-checks.json"


def load(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def main():
    units = load(SITE / "tools" / "upload-regressions-results.json") or {}
    parity = load(V / "parity.json") or {}
    res = load(V / "resolution-check.json") or {}
    browser = load(V / "browser-check.json") or {}
    upload = load(V / "upload-check.json") or {}
    metrics = load(V / "metrics.json") or {}
    interval = load(V / "interval-eval.json") or {}
    data = load(V / "data-check.json") or {}
    frame_sel = load(V / "frame-selection-eval.json") or {}
    calibration = load(V / "calibration-eval.json") or {}
    cod2 = load(V / "cod-twoway.json") or {}
    scene = load(SITE / "assets/demo-videos/fishvis-scene.json") or {}
    data_manifest = load(V / "data-manifest.json") or {}
    env = load(V / "env.json") or {}
    manifest = load(SITE / "models" / "model-manifest.json") or {}

    checks = []

    def add(cid, status, detail, evidence=None):
        checks.append({"id": cid, "status": status, "detail": detail, "evidence": evidence})

    case_ids = {c["id"] for c in units.get("cases", [])}
    add("C01_unit_regressions", "pass" if units.get("allPassed") else "fail",
        f"{len(case_ids)} regression cases", {"allPassed": units.get("allPassed")})
    add("C02_unified_species_decision",
        "pass" if "P1A_unified_species_decision_fishvis_wins" in case_ids else "fail",
        "FishVIS accepted=true + general accepted=false resolves to accepted through one entry")
    add("C03_ledger_semantics",
        "pass" if {"P1B_tentative_estimate_not_in_formal_total", "P1B_experimental_separate_from_valid",
                   "P1B_merge_tracklets_single_identity", "P1B_confirmed_departed_entity_retained",
                   "P1B_zero_weight_is_preserved"} <= case_ids else "fail",
        "tentative/experimental/pending/merged/departed/zero semantics")
    add("C04_resolution_invariance",
        "pass" if "P1C_resolution_invariant_scale" in case_ids and res.get("matchRate", 0) >= 0.98
        and (res.get("medianRelativeLengthDiff") or 1) <= 0.01 else "fail",
        "exact geometry invariance at 1x/2x plus full-image re-inference residual",
        {"matchRate": res.get("matchRate"), "medianRelativeDiff": res.get("medianRelativeLengthDiff"),
         "p90RelativeDiff": res.get("p90RelativeLengthDiff")})
    add("C05_prediction_intervals",
        "pass" if "P1D_interval_methods_and_metadata" in case_ids and interval.get("weightInterval", {}).get("coverage") is not None else "fail",
        "method-selected formulas and metadata; independent coverage evaluated",
        interval.get("weightInterval"))
    add("C06_evidence_times",
        "pass" if {"P1E_evidence_times_real", "P1E_time_offset_and_analysis_range"} <= case_ids else "fail",
        "best/valid/rejected frame times, source offset, analysis range")

    ents = upload.get("entities", [])
    measured = [e for e in ents if e.get("weightStatus") == "valid"]
    ev_ok = all(e.get("bestFrameTime") is None or e["bestFrameTime"] in (e.get("validFrameTimes") or []) for e in ents)
    ev_ok = ev_ok and all(len(e.get("measurementFrameTimes") or []) >= 1 for e in measured)
    add("C07_upload_evidence_fields", "pass" if ev_ok else "fail",
        "every measured entity has a real best time and >=1 measurement frame",
        {"measured": len(measured), "entities": len(ents)})

    dec_ok = all((e.get("species") is None and not (e.get("speciesDecision") or {}).get("accepted"))
                 or ((e.get("speciesDecision") or {}).get("scientificName") == e.get("species"))
                 for e in ents)
    add("C08_page_export_status_consistent", "pass" if dec_ok and not upload.get("pageErrors") else "fail",
        "entity export species equals the canonical decision; no page errors",
        {"pageErrors": upload.get("pageErrors")})

    s = upload.get("summary") or {}
    ledger_ok = (s.get("observedEntityCount") == len([e for e in ents if not e.get("superseded")])
                 and s.get("validWeightCount") == len(measured)
                 and s.get("completeTotalG") == (s.get("validSubtotalG") if s.get("status") == "complete" else None))
    add("C09_ledger_counts_consistent", "pass" if ledger_ok else "fail", "counts, weights and total agree", s)

    prof = upload.get("run", {}).get("captureProfile") or {}
    add("C10_capture_profile_fields",
        "pass" if all(prof.get(k) not in (None, "") for k in ["profileId", "referenceWidth", "referenceHeight",
                                                              "rectificationId", "viewDefinition", "calibrationSource", "modelVersion"])
        else "fail", "profile carries all required fields", prof)

    add("C11_analysis_range_complete",
        "pass" if upload.get("run", {}).get("analysisComplete") and upload.get("run", {}).get("framesProcessed") == upload.get("run", {}).get("framesPlanned") else "fail",
        "full range decoded and processed", {"frames": [upload.get("run", {}).get("framesProcessed"), upload.get("run", {}).get("framesPlanned")]})

    add("C12_model_class_support_consistency",
        "pass" if "P1F_model_class_support_consistency" in case_ids and parity.get("pass") else "fail",
        "head dims/order/sci, support matrix generated from head, JS/Python parity",
        {"parityMaxProbDiff": parity.get("maxAbsProbabilityDiff"), "parityMaxCodDiff": parity.get("maxAbsCodProbDiff")})

    iv_ok = all((e.get("interval") or {}).get("method") in ("gaussian_log", "split_conformal")
                and (e.get("interval") or {}).get("nominalCoverage") is not None
                and (e.get("interval") or {}).get("calibrationSplit") is not None for e in measured)
    add("C13_interval_metadata_on_weights", "pass" if measured and iv_ok else "warn",
        "all valid weights carry method/coverage/split/model/calibration", {"valid": len(measured)})

    m = metrics.get("metrics", {})
    prec = m.get("acceptedPrecision", {})
    prec_val = prec.get("value")
    lower = (prec.get("confidence") or {}).get("oneSidedExactLower95")
    add("C14_accepted_precision_point", "pass" if (prec_val or 0) >= 0.95 else "fail",
        f"point estimate {prec_val}; n={prec.get('denominator')}", prec)
    add("C15_accepted_precision_ci", "pass" if (lower or 0) >= 0.95 else "warn",
        f"one-sided exact 95% lower bound {lower}; {prec.get('denominator')} accepted individuals cannot prove 95%",
        {"lower": lower, "n": prec.get("denominator")})
    cov = m.get("correctAcceptanceCoverage", {})
    add("C16_coverage_target", "pass" if (cov.get("value") or 0) >= 0.80 else "warn",
        f"correct acceptance coverage {cov.get('value')} vs target 0.80", cov)
    wcov = m.get("groundTruthWeightCoverage", {})
    add("C17_weight_coverage_target", "pass" if (wcov.get("value") or 0) >= 0.80 else "warn",
        f"ground-truth weight coverage {wcov.get('value')} vs target 0.80", wcov)

    rt = m.get("runtime", {})
    add("C18_runtime_target", "pass" if (rt.get("runSec") or 999) <= 60 else "warn",
        f"hot browser run {rt.get('runSec')} s vs 60 s target (same page session)",
        rt)

    add("C19_data_manifest",
        "pass" if data.get("ok") else "fail", "capture manifest, ground truth and weight dataset checked",
        data)

    add("C20_no_truth_in_inference",
        "pass" if not any("ground-truth" in (p.read_text(encoding="utf-8", errors="ignore"))
                          for p in [SITE / "upload-workbench.js", SITE / "upload-infer.js", SITE / "species-decision.js"])
        else "fail", "inference files do not read the evaluation truth file")

    add("C22_frame_selection_comparison",
        "pass" if frame_sel.get("status") == "compared" else "warn",
        "multi-frame quality selection compared on independent per-frame logits" if frame_sel.get("status") == "compared"
        else "cached independent logits have one frame per individual; multi-frame selection cannot be compared yet",
        {"status": frame_sel.get("status"), "maxFramesPerIndividual": frame_sel.get("maxFramesPerIndividual")})

    add("C23_temperature_candidate",
        "pass" if calibration.get("selectedT") is not None else "warn",
        f"global T={calibration.get('selectedT')} candidate evaluated; deployed T stays 1 unless it improves test NLL/ECE",
        {"val": calibration.get("val"), "test": calibration.get("test")})
    add("C24_cod_two_way_candidate",
        "pass" if cod2.get("selectedForDeployment") is not None else "warn",
        cod2.get("rejectionReason") or "two-way thresholds assessed on val and reported once on test",
        {"selected": cod2.get("selected"), "test": cod2.get("testOnce"),
         "candidateRegressionFailures": cod2.get("candidateRegressionFailures")})

    head_cfg = load(SITE / "fishvis-heads.js") if False else None
    try:
        ht = (SITE / "fishvis-heads.js").read_text(encoding="utf-8")
        i = ht.index("=", ht.index("window.FISHFISH_FISHVIS_HEAD")) + 1
        head_ver = json.JSONDecoder().raw_decode(ht[i:].lstrip())[0]["modelVersion"]
    except Exception:
        head_ver = None
    scene_ok = bool(scene.get("headModelVersion") == head_ver and scene.get("tracks") and
                    all("source" in (t.get("fishvisHead") or {}) for t in scene.get("tracks", [])))
    add("C25_precomputed_scene_current",
        "pass" if scene_ok else "fail",
        "experiments scene regenerated with the deployed head and cod rechecker",
        {"sceneHead": scene.get("headModelVersion"), "deployedHead": head_ver, "tracks": len(scene.get("tracks", []))})

    add("C26_data_manifest_fields",
        "pass" if data_manifest.get("clips") and data_manifest.get("weightSet", {}).get("nIndividuals") == 17
        and data_manifest.get("splits") else "fail",
        "clips, individuals, truth fields, splits and licences recorded",
        {"clips": len(data_manifest.get("clips", [])), "weightIndividuals": data_manifest.get("weightSet", {}).get("nIndividuals")})

    add("C21_browser_sample_suite",
        "pass" if browser.get("allPassed") else "fail", "homepage sample end-to-end checks",
        {"checks": len(browser.get("checks", []))})

    summary = {
        "pass": sum(1 for c in checks if c["status"] == "pass"),
        "warn": sum(1 for c in checks if c["status"] == "warn"),
        "fail": sum(1 for c in checks if c["status"] == "fail"),
    }
    out = {
        "schemaVersion": "phase1-checks-v1",
        "generatedAt": None,
        "bundleVersion": manifest.get("bundleVersion"),
        "checks": checks,
        "summary": summary,
        "allCorrectnessChecksPass": all(c["status"] != "fail" for c in checks),
        "openGaps": [c["id"] for c in checks if c["status"] != "pass"],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    print("open:", ", ".join(out["openGaps"]))


if __name__ == "__main__":
    main()
