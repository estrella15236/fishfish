/* Entity ledger: the single place that turns per-entity results into counts and
 * weights.  Semantics (see configs/selected-pipeline.json):
 *
 *   observed entities     every unique non-superseded entity seen in the clip,
 *                         including a confirmed fish that has left the frame
 *   confirmed identities  observed entities whose identity evidence is complete
 *   valid weights         confirmed identity + mass.status === "valid"
 *   experimental weights  confirmed identity + mass.status === "experimental"
 *   pending               confirmed identity with neither valid nor experimental
 *   excluded/superseded   tracklets merged into another identity; they keep a
 *                         source relation but never contribute a second count
 *   tentative estimates   visible for inspection, excluded from every formal
 *                         subtotal and from the complete-batch total
 *
 * A complete batch requires a full analysis range, every observed entity
 * confirmed, no pending entity, no tentative estimate and a valid weight for
 * every confirmed identity.  null means "not established"; numeric 0 is a real
 * weight and is kept.
 */
window.FishEntityLedger = (function () {
  "use strict";

  function tallyReasons(target, reasons) {
    for (const r of reasons || []) target[r] = (target[r] || 0) + 1;
    return target;
  }

  function identityState(e) {
    if (e.superseded) return "superseded";
    const s = e.identityStatus || "";
    if (s === "confirmed" || s === "recovered" || s === "tentative_recovered") return "confirmed";
    if (s === "ended") return "tentative"; // an ended track without confirmation is not an identity
    return "tentative";
  }

  function massStatus(e) {
    const m = e.mass || {};
    if (m.g == null) return "none";
    if (m.status === "valid") return "valid";
    if (m.status === "experimental") return "experimental";
    return "none";
  }

  function summarize(entities, opts) {
    const options = opts || {};
    const seen = new Set();
    const unique = [];
    const duplicates = [];
    for (const e of entities || []) {
      const key = e.entityId || null;
      if (key && seen.has(key)) { duplicates.push(key); continue; }
      if (key) seen.add(key);
      unique.push(e);
    }
    const observed = unique.filter(e => !e.superseded);
    const superseded = unique.filter(e => e.superseded);
    const confirmed = observed.filter(e => identityState(e) === "confirmed");
    const tentative = observed.filter(e => identityState(e) === "tentative");
    const valid = [], experimental = [], pending = [], tentativeEst = [];
    const pendingReasons = {}, experimentalReasons = {};
    for (const e of confirmed) {
      const st = massStatus(e);
      if (st === "valid") valid.push(e);
      else if (st === "experimental") { experimental.push(e); tallyReasons(experimentalReasons, (e.mass && e.mass.reasons) || ["experimental"]); }
      else { pending.push(e); tallyReasons(pendingReasons, (e.mass && e.mass.reasons) || ["weight_unavailable"]); }
    }
    for (const e of tentative) {
      const m = e.mass || {};
      if (m.g != null) tentativeEst.push({ entityId: e.entityId || null, g: m.g, status: m.status || "tentative" });
      else tallyReasons(pendingReasons, (m.reasons && m.reasons.length) ? m.reasons : ["identity_tentative"]);
    }
    const sum = arr => arr.length ? arr.reduce((a, e) => a + e.mass.g, 0) : null;
    const validSubtotalG = sum(valid);
    const experimentalSubtotalG = sum(experimental);
    const analysisComplete = !!options.analysisComplete;
    const frames = options.frames != null ? options.frames : null;
    const singleFrame = frames != null && frames <= 1 && !options.allowSingleFrame;
    const completeReasons = [];
    if (!analysisComplete) completeReasons.push("analysis_range_incomplete");
    if (singleFrame) completeReasons.push("single_frame_analysis");
    if (!observed.length) completeReasons.push("no_entities");
    if (tentative.length) completeReasons.push("tentative_identities_present");
    if (pending.length) completeReasons.push("pending_weights_present");
    if (experimental.length) completeReasons.push("experimental_weights_excluded");
    if (duplicates.length) completeReasons.push("duplicate_entity_ids");
    if (confirmed.length && valid.length !== confirmed.length) completeReasons.push("confirmed_identity_without_valid_weight");
    const complete = completeReasons.length === 0;
    const pendingEntityCount = pending.length + experimental.length;
    const status = !observed.length ? "empty" : complete ? "complete" : "partial";
    return {
      frames,
      entities: observed.length,
      observedEntityCount: observed.length,
      confirmedIdentityCount: confirmed.length,
      tentativeEntityCount: tentative.length,
      validWeightCount: valid.length,
      experimentalWeightCount: experimental.length,
      pendingEntityCount,
      pendingWeightCount: pending.length,
      confirmedEntityCount: confirmed.length, // legacy alias
      weighedEntityCount: valid.length,       // legacy alias: valid only
      weighed: valid.length,                  // legacy alias: valid only
      pending: pendingEntityCount,            // legacy alias
      excludedTrackletCount: superseded.length,
      duplicateEntityCount: duplicates.length,
      duplicateEntityIds: duplicates,
      validSubtotalG,
      experimentalSubtotalG,
      tentativeEstimates: tentativeEst,
      tentativeEstimateCount: tentativeEst.length,
      subtotal: validSubtotalG,               // legacy alias: valid only
      estimatedSubtotalG: validSubtotalG,
      completeTotalG: complete ? validSubtotalG : null,
      complete: complete ? validSubtotalG : null,
      estimatedTotalG: complete ? validSubtotalG : null,
      observedWeightCoverage: observed.length ? valid.length / observed.length : null,
      confirmedWeightCoverage: confirmed.length ? valid.length / confirmed.length : null,
      completeReasons,
      status,
      pendingReasons,
      experimentalReasons,
      countSemantics: singleFrame ? "single_frame" : "individuals_seen_in_range",
      oncePerIdentity: true
    };
  }

  /* Merge evidence from a superseded tracklet into its surviving identity.
   * Used by the workbench merge pass: the merged entity is measured again from
   * the union of observations, and the source tracklet only keeps a pointer. */
  function mergeObservations(target, source) {
    const have = new Set((target.observations || []).map(o => Math.round((o.t || 0) * 1000)));
    for (const o of source.observations || []) {
      const k = Math.round((o.t || 0) * 1000);
      if (!have.has(k)) { target.observations.push(o); have.add(k); }
    }
    target.observations.sort((a, b) => (a.t || 0) - (b.t || 0));
    target.trackletIds = Array.from(new Set([].concat(target.trackletIds || [], source.trackletIds || [])));
    target.mergedFrom = Array.from(new Set([].concat(target.mergedFrom || [], [source.id])));
    target.hits = target.observations.length;
    return target;
  }

  return { summarize, mergeObservations, identityState, massStatus };
})();
