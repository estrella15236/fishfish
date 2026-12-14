/* FishLedger contract evaluator (pure functions).
 *
 * R(P) = Evaluate(cachedObservations, policy)
 *
 * The module knows nothing about the DOM, the network, or the inference
 * pipeline.  It separates three dimensions that must not be merged:
 *   observationType: count | length | weight
 *   evidenceSource:  measured | regression | LWR | detection
 *   validityStatus:  accepted | rejected | unavailable
 *
 * Policies are resolved by ID from the generated registry
 * (fishledger-policies.generated.js).  Unknown IDs throw; no threshold is
 * duplicated here.  A missing required fact is an explicit evidence gap, not a
 * silent pass.  A measured reference is never invalidated by a model-quality
 * gate.  A failed estimate keeps `effectiveValue = null` and an explicit
 * reason; the original observation value is preserved for the audit trail.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.FishLedgerContracts = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const VERSION = "fishledger-contracts-v2";

  function registry() {
    if (typeof module === "object" && module.exports) {
      return require("./fishledger-policies.generated.js");
    }
    if (!root_registry()) throw new Error("fishledger-policies.generated.js must load before fishledger-contracts.js");
    return root_registry();
  }
  function root_registry() {
    return typeof globalThis !== "undefined" ? globalThis.FishLedgerPolicies : undefined;
  }

  const REG = registry();
  const BASE = Object.assign({}, REG.base);
  const POLICIES = REG.policies;
  const POLICY_ORDER = REG.policyOrder;

  function resolvePolicy(policy) {
    if (policy == null) throw new Error("policy is required");
    if (typeof policy === "string") {
      const p = POLICIES[policy];
      if (!p) throw new Error("unknown policy id: " + policy);
      return Object.assign({}, BASE, p);
    }
    if (typeof policy !== "object") throw new Error("unsupported policy: " + typeof policy);
    if (policy.id == null) throw new Error("policy object needs an id");
    const known = POLICIES[policy.id];
    if (!known) throw new Error("unknown policy id: " + policy.id);
    const merged = Object.assign({}, BASE, known);
    for (const key of ["minDetectorScore", "minSpeciesProb", "minEdgeMarginPx", "minSharpness"]) {
      if (policy[key] != null && Number(policy[key]) !== Number(merged[key])) {
        throw new Error("policy object for " + policy.id + " disagrees with the frozen registry on " + key);
      }
    }
    return merged;
  }

  function num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
  function reason(code, detail) { return detail == null ? { code } : { code, detail }; }

  function evidenceClass(source) {
    if (source === "measured") return "measured";
    if (source === "regression" || source === "LWR") return "estimated";
    if (source === "detection") return "detected-only";
    return "unknown";
  }

  function has(facts, key) {
    return Object.prototype.hasOwnProperty.call(facts, key) && facts[key] !== undefined;
  }

  function evaluateOne(o, p, ctx) {
    const reasons = [];
    let status = "accepted";
    const source = o.evidenceSource || o.source;
    const type = o.observationType || o.type;
    const facts = o.facts || {};
    const reject = (code, detail) => { if (status === "accepted") status = "rejected"; reasons.push(reason(code, detail)); };
    const contractChecks = [];

    function needBool(key, missingCode, falseCode, detail) {
      if (!has(facts, key)) { reject(missingCode || key + "_missing"); return null; }
      if (facts[key] !== true && facts[key] !== false) { reject("invalid_" + key); return null; }
      const ok = facts[key] === true;
      contractChecks.push({ key, ok });
      if (!ok && falseCode) reject(falseCode, detail);
      return ok;
    }
    function needNum(key, missingCode, invalidCode, min, max) {
      if (!has(facts, key)) { reject(missingCode || key + "_missing"); return null; }
      const n = num(facts[key]);
      if (n == null || (min != null && n < min) || (max != null && n > max)) {
        reject(invalidCode || "invalid_" + key);
        return null;
      }
      contractChecks.push({ key, ok: true, value: n });
      return n;
    }
    function needMethod() {
      if (!has(facts, "methodKnown")) { reject("method_evidence_missing"); return; }
      if (facts.methodKnown === false) { reject("unknown_method", o.method || null); return; }
      if (!o.method) { reject("method_missing"); return; }
      contractChecks.push({ key: "methodKnown", ok: true });
    }
    function needValue(min) {
      const n = num(o.value);
      if (n == null) { reject(o.value == null ? "value_missing" : "value_not_finite"); return; }
      if (min != null && n < min) { reject("value_invalid", String(n)); return; }
      contractChecks.push({ key: "value", ok: true, value: n });
    }

    // A dependency that is missing, cyclic or itself rejected invalidates the dependent value.
    for (const dep of o.dependsOn || []) {
      if (!ctx.byId.has(dep)) { reject("dependency_missing", dep); continue; }
      if (ctx.visiting.has(dep)) { reject("dependency_cycle", dep); continue; }
      const d = ctx.evalById(dep);
      if (!d || d.status !== "accepted") reject("dependency_rejected", dep);
    }

    if (source === "measured") {
      const present = needBool("referencePresent", "reference_present_missing", "reference_missing");
      needBool("linkValid", "reference_link_missing", "reference_link_invalid");
      needValue(0);
      if (present !== true) { /* already rejected */ }
      return finish(o, status, reasons, source, type, contractChecks);
    }

    if (source === "detection") {
      needBool("detectionValid", "detection_fact_missing", "detection_invalid");
      if (type === "length") {
        needBool("bboxValid", "bbox_valid_fact_missing", "bbox_invalid");
        needBool("imageValid", "image_valid_fact_missing", "image_invalid");
      }
      if (o.uniqueCount === true && p.requireIdentityForUniqueCount) {
        const resolved = needBool("identityResolved", "identity_resolved_missing", "identity_unresolved");
        if (resolved !== true && o.value != null) reject("identity_unresolved");
      }
      if (o.uniqueCount === true && o.value == null) {
        // An explicitly unresolved identity keeps the request but has no count.
        if (!reasons.some(r => r.code === "identity_unresolved" || r.code === "identity_resolved_missing")) {
          reject("identity_resolved_missing");
        }
      } else {
        needValue(0);
      }
      return finish(o, status, reasons, source, type, contractChecks);
    }

    if (source === "regression") {
      needMethod();
      if (type === "weight") {
        if (!has(facts, "requiresScale")) reject("requires_scale_flag_missing");
        else if (facts.requiresScale === true) needBool("scaleValid", "scale_missing", "scale_missing");
        else if (facts.requiresScale !== false) reject("invalid_requires_scale");
        if (p.requireDomainMatch) {
          needBool("domainMatch", "domain_fact_missing", "domain_mismatch");
        }
        if (p.requireSpeciesInDomain) {
          needBool("speciesInDomain", "species_domain_fact_missing", "species_out_of_domain");
        }
        const score = needNum("detectorScore", "detector_score_missing", "invalid_detector_score", 0, 1);
        if (score != null && score < p.minDetectorScore) reject("detector_below_threshold", score + "<" + p.minDetectorScore);
        const sp = needNum("speciesProb", "species_prob_missing", "invalid_species_prob", 0, 1);
        if (sp != null && sp < p.minSpeciesProb) reject("species_below_threshold", sp + "<" + p.minSpeciesProb);
        needBool("speciesAccepted", "species_accept_fact_missing", "species_not_accepted");
        needBool("imageValid", "image_valid_fact_missing", "image_invalid");
        needBool("bboxValid", "bbox_valid_fact_missing", "bbox_invalid");
        if (p.minCompleteness > 0) {
          const comp = needNum("completeness", "completeness_missing", "invalid_completeness", 0, 1);
          if (comp != null && comp < p.minCompleteness) reject("completeness_below_threshold", comp + "<" + p.minCompleteness);
        }
        const sharp = needNum("sharpness", "sharpness_missing", "invalid_sharpness", 0);
        if (sharp != null && sharp < p.minSharpness) reject("sharpness_below_threshold", sharp + "<" + p.minSharpness);
        const edge = needNum("edgeMarginPx", "edge_margin_missing", "invalid_edge_margin");
        if (edge != null && edge < p.minEdgeMarginPx) reject("edge_margin_below_threshold", edge + "<" + p.minEdgeMarginPx);
        needValue(0);
        return finish(o, status, reasons, source, type, contractChecks);
      }
      if (type === "length" && (o.unit === "px" || o.unit == null)) {
        needBool("detectionValid", "detection_fact_missing", "detection_invalid");
        needBool("bboxValid", "bbox_valid_fact_missing", "bbox_invalid");
        needBool("imageValid", "image_valid_fact_missing", "image_invalid");
        needValue(0);
        return finish(o, status, reasons, source, type, contractChecks);
      }
      if (type === "length" && (o.unit === "mm" || o.unit === "cm")) {
        if (!has(facts, "requiresScale")) reject("requires_scale_flag_missing");
        else if (facts.requiresScale === true) needBool("scaleValid", "scale_missing", "scale_missing");
        else if (facts.requiresScale !== false) reject("invalid_requires_scale");
        if (p.requireLengthDefinitionMatch) {
          needBool("lengthTypeMatch", "length_type_fact_missing", "length_definition_mismatch");
        }
        needBool("imageValid", "image_valid_fact_missing", "image_invalid");
        if (facts.calibrationRequired === true && !o.calibrationId) reject("calibration_missing");
        if (!(o.dependsOn || []).length) reject("length_dependency_missing");
        needValue(0);
        return finish(o, status, reasons, source, type, contractChecks);
      }
      reject("unsupported_regression_type", String(type));
      return finish(o, status, reasons, source, type, contractChecks);
    }

    if (source === "LWR") {
      needMethod();
      if (p.requireScaleForLWR) needBool("scaleValid", "scale_missing", "scale_missing");
      needBool("lengthValid", "length_missing", "length_missing");
      if (p.requireLengthDefinitionMatch) needBool("lengthTypeMatch", "length_type_fact_missing", "length_definition_mismatch");
      if (p.requireLengthRange) needBool("lengthInRange", "length_range_fact_missing", "length_out_of_range");
      needBool("speciesFormula", "species_formula_missing", "species_formula_missing");
      needBool("speciesAccepted", "species_accept_fact_missing", "species_not_accepted");
      needBool("imageValid", "image_valid_fact_missing", "image_invalid");
      if (p.minCompleteness > 0) {
        const comp = needNum("completeness", "completeness_missing", "invalid_completeness", 0, 1);
        if (comp != null && comp < p.minCompleteness) reject("completeness_below_threshold", comp + "<" + p.minCompleteness);
      }
      needValue(0);
      return finish(o, status, reasons, source, type, contractChecks);
    }

    reject("unsupported_source", String(source));
    return finish(o, "unavailable", reasons, source, type, contractChecks);
  }

  function finish(o, status, reasons, source, type, contractChecks) {
    const out = Object.assign({}, o, {
      observationType: type || null,
      evidenceSource: source || null,
      validityStatus: status,
      status,
      reasons,
      evidenceClass: evidenceClass(source),
      effectiveValue: status === "accepted" ? o.value : null,
      contractChecks: contractChecks || []
    });
    if (status !== "accepted") out.effectiveValue = null;
    return out;
  }

  function evaluateContracts(observations, policy) {
    return evaluate(observations, resolvePolicy(policy));
  }

  function evaluateFdweDevelopment(observations, thresholds) {
    const policy = resolvePolicy("fdwe_baseline");
    for (const [key, min, max] of [
      ["minDetectorScore", 0.25, 1], ["minSpeciesProb", 0.8, 1],
      ["minEdgeMarginPx", 0, 640], ["minSharpness", 0, Infinity]
    ]) {
      const value = num(thresholds[key]);
      if (value == null || value < min || value > max) throw new RangeError("unsupported development threshold " + key);
      policy[key] = value;
    }
    policy.id = "fdwe_development_custom";
    policy.label = "Development custom";
    return evaluate(observations, policy);
  }

  function evaluate(observations, p) {
    const list = Array.isArray(observations) ? observations : [];
    const byId = new Map();
    const duplicateIds = new Set();
    for (const o of list) {
      if (!o || o.id == null) continue;
      if (byId.has(o.id)) duplicateIds.add(o.id);
      else byId.set(o.id, o);
    }
    const memo = new Map();
    const visiting = new Set();
    const ctx = { byId, visiting, evalById };
    function evalById(id) {
      if (memo.has(id)) return memo.get(id);
      const o = byId.get(id);
      if (!o) return null;
      visiting.add(id);
      const r = evaluateOne(o, p, ctx);
      visiting.delete(id);
      memo.set(id, r);
      return r;
    }
    const raw = [];
    const seenIds = new Set();
    for (const o of list) {
      if (!o || o.id == null) continue;
      if (seenIds.has(o.id)) {
        raw.push(Object.assign({}, o, {
          observationType: o.observationType || o.type || null,
          evidenceSource: o.evidenceSource || o.source || null,
          validityStatus: "rejected", status: "rejected",
          reasons: [reason("duplicate_observation_id", o.id)],
          effectiveValue: null, evidenceClass: evidenceClass(o.evidenceSource || o.source),
          contractChecks: []
        }));
        continue;
      }
      seenIds.add(o.id);
      raw.push(evalById(o.id));
    }

    // Explicit dedupe keys (scene scoped) prevent counting the same observation twice.
    const seen = new Map();
    const results = raw.map(r => {
      if (!p.rejectDuplicates || r.dedupeKey == null) return r;
      const key = r.dedupeKey;
      if (seen.has(key)) {
        return Object.assign({}, r, {
          status: "rejected", validityStatus: "rejected", effectiveValue: null,
          reasons: r.reasons.concat([reason("duplicate_observation", key)])
        });
      }
      seen.set(key, r.id);
      return r;
    });

    const accepted = results.filter(r => r.status === "accepted");
    const rejected = results.filter(r => r.status === "rejected");
    const unavailable = results.filter(r => r.status === "unavailable");
    const bySource = {};
    for (const r of accepted) bySource[r.evidenceSource] = (bySource[r.evidenceSource] || 0) + 1;
    const byType = {};
    for (const r of accepted) byType[r.observationType] = (byType[r.observationType] || 0) + 1;
    const reasons = {};
    for (const r of results) for (const x of r.reasons) reasons[x.code] = (reasons[x.code] || 0) + 1;
    const acceptedEntities = new Set(accepted.map(r => r.entityId).filter(v => v != null));
    const allEntities = new Set(results.map(r => r.entityId).filter(v => v != null));
    return {
      version: VERSION,
      policy: { id: p.id, name: p.name || p.label, family: p.family || null, targetPrecision: p.targetPrecision },
      policyVersion: REG.policyVersion,
      observations: results,
      duplicateIds: [...duplicateIds],
      summary: {
        total: results.length,
        accepted: accepted.length,
        rejected: rejected.length,
        unavailable: unavailable.length,
        measuredAccepted: accepted.filter(r => r.evidenceSource === "measured").length,
        regressionAccepted: accepted.filter(r => r.evidenceSource === "regression").length,
        lwrAccepted: accepted.filter(r => r.evidenceSource === "LWR").length,
        detectionAccepted: accepted.filter(r => r.evidenceSource === "detection").length,
        uniqueEntities: allEntities.size,
        acceptedUniqueEntities: acceptedEntities.size,
        bySource, byType, rejectedReasons: reasons
      }
    };
  }

  /* K = accepted, one-to-one matched and correct species.  Weight error is the
   * arithmetic mean of per-instance absolute / relative absolute errors.  The
   * matched-including-wrong-species set is kept as an auxiliary column. */
  function fdweMetrics(results) {
    const accepted = results.filter(r => r.status === "accepted");
    const matched = accepted.filter(r => r.meta && r.meta.matched);
    const correct = matched.filter(r => r.meta.species === r.meta.trueSpecies);
    const refs = correct.map(r => r.meta.referenceId || r.referenceId).filter(v => v != null);
    if (new Set(refs).size !== refs.length) throw new Error("correct predictions are not one-to-one on references");
    const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    const errs = set => set.filter(r => r.meta.trueW != null && num(r.effectiveValue) != null)
      .map(r => ({ abs: Math.abs(r.effectiveValue - r.meta.trueW), rel: Math.abs(r.effectiveValue / r.meta.trueW - 1) }));
    const kE = errs(correct), mE = errs(matched);
    return {
      acceptedN: accepted.length,
      matchedN: matched.length,
      K: correct.length,
      weightCorrectN: correct.length,
      weightCorrectMaeG: mean(kE.map(e => e.abs)),
      weightCorrectMape: mean(kE.map(e => e.rel)),
      weightMatchedIncludingWrongSpeciesN: matched.length,
      weightMatchedIncludingWrongSpeciesMaeG: mean(mE.map(e => e.abs)),
      weightMatchedIncludingWrongSpeciesMape: mean(mE.map(e => e.rel)),
      acceptedUnmatched: accepted.filter(r => !(r.meta && r.meta.matched)).length,
      acceptedWrongSpecies: matched.filter(r => r.meta.species !== r.meta.trueSpecies).length
    };
  }

  return { VERSION, REGISTRY: REG, BASE, POLICIES, POLICY_ORDER, resolvePolicy, policyOf: resolvePolicy,
           evaluateContracts, evaluateFdweDevelopment, evidenceClass, fdweMetrics };
});
