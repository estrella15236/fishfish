/* FishLedger contract evaluator (pure functions).
 *
 * R(P) = Evaluate(cachedObservations, policy)
 *
 * The module deliberately knows nothing about the DOM, the network, or the
 * inference pipeline.  It separates three dimensions that must not be merged:
 *   observationType: count | length | weight
 *   evidenceSource:  measured | regression | LWR | detection
 *   validityStatus:  accepted | rejected | unavailable
 *
 * A measured reference is never invalidated by a model-quality gate.  A failed
 * estimate keeps `effectiveValue = null` and an explicit reason; the original
 * observation value is preserved for the audit trail.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.FishLedgerContracts = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const VERSION = "fishledger-contracts-v1";

  const BASE = {
    id: "default",
    name: "Default evidence policy",
    requireDomainMatch: true,
    requireSpeciesInDomain: true,
    minDetectorScore: 0.25,
    minSpeciesProb: 0.8,
    minCompleteness: 0,
    minSharpness: 0,
    minEdgeMarginPx: 0,
    requireScaleForLWR: true,
    requireLengthDefinitionMatch: true,
    requireLengthRange: true,
    requireIdentityForUniqueCount: true,
    rejectDuplicates: true
  };

  const POLICIES = {
    fdwe_baseline: Object.assign({}, BASE, { id: "fdwe_baseline", name: "FDWE baseline (no extra quality gate)" }),
    fdwe_lenient: Object.assign({}, BASE, { id: "fdwe_lenient", name: "FDWE lenient", minDetectorScore: 0.25, minSpeciesProb: 0.80 }),
    fdwe_moderate: Object.assign({}, BASE, { id: "fdwe_moderate", name: "FDWE moderate", minDetectorScore: 0.35, minSpeciesProb: 0.85, minCompleteness: 0.5 }),
    fdwe_strict: Object.assign({}, BASE, { id: "fdwe_strict", name: "FDWE strict", minDetectorScore: 0.50, minSpeciesProb: 0.90, minCompleteness: 0.8, minSharpness: 10 }),
    fishvis_scale_on: Object.assign({}, BASE, { id: "fishvis_scale_on", name: "FishVIS with physical scale", minDetectorScore: 0, minSpeciesProb: 0, requireDomainMatch: false, requireSpeciesInDomain: false }),
    fishvis_scale_off: Object.assign({}, BASE, { id: "fishvis_scale_off", name: "FishVIS without physical scale", minDetectorScore: 0, minSpeciesProb: 0, requireDomainMatch: false, requireSpeciesInDomain: false, requireScaleForLWR: true }),
    count_only: Object.assign({}, BASE, { id: "count_only", name: "Detection/count only", minDetectorScore: 0.25, minSpeciesProb: 1.01, requireDomainMatch: false, requireSpeciesInDomain: false })
  };

  function policyOf(policy) {
    if (!policy) return Object.assign({}, BASE);
    if (typeof policy === "string") return Object.assign({}, POLICIES[policy] || BASE, { id: policy });
    return Object.assign({}, BASE, policy);
  }

  function num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
  function reason(code, detail) { return detail == null ? { code } : { code, detail }; }

  function evidenceClass(source) {
    if (source === "measured") return "measured";
    if (source === "regression" || source === "LWR") return "estimated";
    if (source === "detection") return "detected-only";
    return "unknown";
  }

  function evaluateOne(o, p, context, evalById) {
    const reasons = [];
    let status = "accepted";
    const source = o.evidenceSource || o.source;
    const type = o.observationType || o.type;
    const facts = o.facts || {};
    const reject = (code, detail) => { status = "rejected"; reasons.push(reason(code, detail)); };

    // A dependency that is itself rejected invalidates the dependent value.
    for (const dep of o.dependsOn || []) {
      const d = evalById(dep);
      if (!d || d.status !== "accepted") reject("dependency_rejected", dep);
    }

    if (source === "measured") {
      // Reference measurements are independent of model quality gates.
      if (facts.referencePresent === false) reject("reference_missing");
      if (facts.linkValid === false) reject("reference_link_invalid");
      if (num(o.value) == null) reject("value_missing");
      if (status === "accepted" && type !== "weight" && type !== "length" && type !== "count") reject("unsupported_type", type);
      return finish(o, status, reasons, source, type);
    }

    if (source === "regression") {
      if (facts.requiresScale === true && facts.scaleValid !== true) reject("scale_missing");
      if (p.requireDomainMatch && facts.domainMatch === false) reject("domain_mismatch");
      if (p.requireSpeciesInDomain && facts.speciesInDomain === false) reject("species_out_of_domain");
      const score = num(facts.detectorScore);
      if (score != null && score < p.minDetectorScore) reject("detector_below_threshold", `${score}<${p.minDetectorScore}`);
      const sp = num(facts.speciesProb);
      if (sp != null && sp < p.minSpeciesProb) reject("species_below_threshold", `${sp}<${p.minSpeciesProb}`);
      if (facts.speciesAccepted === false) reject("species_not_accepted");
      if (facts.imageValid === false) reject("image_invalid");
      if (facts.bboxValid === false) reject("bbox_invalid");
      const comp = num(facts.completeness);
      if (p.minCompleteness > 0 && comp == null) reject("completeness_missing");
      else if (comp != null && comp < p.minCompleteness) reject("completeness_below_threshold", `${comp}<${p.minCompleteness}`);
      const sharp = num(facts.sharpness);
      if (p.minSharpness > 0 && sharp == null) reject("sharpness_missing");
      else if (sharp != null && sharp < p.minSharpness) reject("sharpness_below_threshold", `${sharp}<${p.minSharpness}`);
      const edge = num(facts.edgeMarginPx);
      if (p.minEdgeMarginPx > 0 && edge == null) reject("edge_margin_missing");
      else if (edge != null && edge < p.minEdgeMarginPx) reject("edge_margin_below_threshold", `${edge}<${p.minEdgeMarginPx}`);
      if (num(o.value) == null) reject("value_missing");
      return finish(o, status, reasons, source, type);
    }

    if (source === "LWR") {
      if (p.requireScaleForLWR && facts.scaleValid !== true) reject("scale_missing");
      if (facts.lengthValid !== true) reject("length_missing");
      if (p.requireLengthDefinitionMatch && facts.lengthTypeMatch === false) reject("length_definition_mismatch");
      if (p.requireLengthRange && facts.lengthInRange === false) reject("length_out_of_range");
      if (facts.speciesFormula === false) reject("species_formula_missing");
      if (facts.speciesAccepted === false) reject("species_not_accepted");
      if (facts.imageValid === false) reject("image_invalid");
      const comp = num(facts.completeness);
      if (p.minCompleteness > 0 && comp != null && comp < p.minCompleteness) reject("completeness_below_threshold");
      if (num(o.value) == null) reject("value_missing");
      return finish(o, status, reasons, source, type);
    }

    if (source === "detection") {
      if (facts.detectionValid === false) reject("detection_invalid");
      if (p.requireIdentityForUniqueCount && o.uniqueCount === true && facts.identityResolved !== true) reject("identity_unresolved");
      if (num(o.value) == null) reject("value_missing");
      return finish(o, status, reasons, source, type);
    }

    return finish(o, "unavailable", [reason("unsupported_source", source)], source, type);
  }

  function finish(o, status, reasons, source, type) {
    return Object.assign({}, o, {
      observationType: type || null,
      evidenceSource: source || null,
      validityStatus: status,
      status,
      reasons,
      evidenceClass: evidenceClass(source),
      effectiveValue: status === "accepted" ? o.value : null
    });
  }

  function evaluateContracts(observations, policy) {
    const p = policyOf(policy);
    const list = Array.isArray(observations) ? observations : [];
    const byId = new Map();
    const order = [];
    for (const o of list) {
      if (o && o.id != null) { byId.set(o.id, o); order.push(o.id); }
    }
    const memo = new Map();
    const evalById = (id) => {
      if (memo.has(id)) return memo.get(id);
      const o = byId.get(id);
      if (!o) return null;
      const r = evaluateOne(o, p, null, evalById);
      memo.set(id, r);
      return r;
    };
    const raw = order.map(id => evalById(id)).filter(Boolean);
    // Duplicate audit records for the same observation are rejected, not counted twice.
    const seen = new Map();
    const results = raw.map(r => {
      if (!p.rejectDuplicates) return r;
      const key = r.dedupeKey || (r.entityId != null ? [r.entityId, r.observationType, r.evidenceSource].join("|") : null);
      if (!key) return r;
      if (seen.has(key)) {
        return Object.assign({}, r, { status: "rejected", validityStatus: "rejected", effectiveValue: null,
          reasons: r.reasons.concat([reason("duplicate_observation", key)]) });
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
      policy: { id: p.id, name: p.name },
      observations: results,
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
        bySource,
        byType,
        rejectedReasons: reasons
      }
    };
  }

  return { VERSION, BASE, POLICIES, policyOf, evaluateContracts, evidenceClass };
});
