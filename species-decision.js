/* Canonical species decision entry.
 *
 * Every surface (current frame, whole-video entities, detail panel, status bar,
 * CSV and JSON export) must read the species decision through this module.
 * Precedence is fixed and independent of which dropdown happens to be active:
 *
 *   1. human override (an explicit source of its own; never a model result)
 *   2. FishVIS domain head (+ cod/haddock binary rechecker)
 *   3. FDWE domain head
 *   4. general Fishial classifier
 *
 * A FishVIS accepted result stays accepted even when the general head would
 * reject the same crop.  The reverse is also true: the general head can never
 * promote a FishVIS candidate that the domain head rejected.
 */
window.FishSpeciesDecision = (function () {
  "use strict";

  function topK(list) {
    return (Array.isArray(list) ? list : []).slice(0, 5).map(x => ({
      scientificName: x.sci || x.scientificName || x.name || null,
      commonName: x.commonName || (x.sci ? x.name : null) || null,
      prob: x.prob != null ? x.prob : null
    }));
  }

  function unknown(reason, extra) {
    return Object.assign({
      scientificName: null,
      commonName: null,
      accepted: false,
      decision: "unknown",
      score: null,
      threshold: null,
      scoreMeaning: "none",
      source: "none",
      modelVersion: "unknown",
      reason: reason || "species_unknown",
      topK: [],
      domain: null
    }, extra || {});
  }

  function fromManual(name, extra) {
    if (!name) return null;
    return Object.assign({
      scientificName: name,
      commonName: null,
      accepted: true,
      decision: "accepted",
      score: null,
      threshold: null,
      scoreMeaning: "human_override",
      source: "human_override",
      modelVersion: "human",
      reason: "accepted_human_override",
      topK: []
    }, extra || {});
  }

  function fromFishvis(fv, extra) {
    if (!fv) return null;
    const accepted = !!fv.accepted;
    const rechecker = fv.rechecker || null;
    let reason;
    if (accepted && rechecker === "cod") reason = "accepted_cod_rechecker";
    else if (accepted) reason = "accepted_fishvis_head";
    else if (rechecker === "cod_rejected") reason = "rejected_cod_rechecker";
    else if (rechecker === "cod_review") reason = "rechecker_middle_region";
    else reason = "fishvis_below_threshold";
    return Object.assign({
      scientificName: fv.name || null,
      commonName: fv.commonName || null,
      accepted,
      decision: accepted ? "accepted" : (fv.name ? "review" : "unknown"),
      score: fv.prob != null ? fv.prob : null,
      threshold: fv.threshold != null ? fv.threshold : null,
      scoreMeaning: rechecker ? "binary_rechecker_probability" : "raw_softmax",
      source: (rechecker === "cod" || rechecker === "cod_rejected" || rechecker === "cod_review" || rechecker === "haddock")
        ? "fishvis_head+cod_rechecker" : "fishvis_head",
      codProb: fv.codProb != null ? fv.codProb : null,
      modelVersion: fv.modelVersion || "unknown",
      reason,
      topK: fv.topK ? topK(fv.topK) : [],
      domain: "fishvis"
    }, extra || {});
  }

  function fromFdwe(fd, extra) {
    if (!fd) return null;
    const accepted = !!fd.accepted;
    return Object.assign({
      scientificName: fd.species || null,
      commonName: fd.zh || null,
      accepted,
      decision: accepted ? "accepted" : (fd.species ? "review" : "unknown"),
      score: fd.prob != null ? fd.prob : null,
      threshold: fd.threshold != null ? fd.threshold : null,
      scoreMeaning: "fdwe_linear_head",
      source: "fdwe_head",
      modelVersion: fd.modelVersion || "unknown",
      reason: accepted ? "accepted_fdwe_head" : "fdwe_below_threshold",
      topK: fd.topK ? topK(fd.topK) : [],
      domain: "fdwe"
    }, extra || {});
  }

  function fromGeneral(g, extra) {
    if (!g) return null;
    const accepted = !!g.accepted;
    let reason;
    if (accepted) reason = "accepted_general_support";
    else if (g.supportStatus === "unlisted") reason = "general_class_unlisted";
    else if (g.supportStatus === "validated_review") reason = "general_below_validated_acceptance";
    else reason = "general_below_threshold";
    return Object.assign({
      scientificName: g.name || null,
      commonName: null,
      accepted,
      decision: accepted ? "accepted" : (g.name ? "review" : "unknown"),
      score: g.prob != null ? g.prob : null,
      threshold: g.support && g.support.minProb != null ? g.support.minProb : null,
      scoreMeaning: g.scoreMeaning || "raw_softmax",
      source: "general_classifier",
      modelVersion: g.modelVersion || "unknown",
      reason,
      topK: g.top ? topK(g.top) : [],
      domain: "general"
    }, extra || {});
  }

  /* Collect the model outputs available for one detection/track.  The result
   * records the species decision *and* the source outputs, so a later export
   * can show which step changed the decision. */
  function decide(input) {
    const x = input || {};
    const dom = x.domain || null;
    let d = null;
    if (x.override) d = fromManual(x.override);
    if (!d) {
      if (dom === "fishvis" && x.fishvis) d = fromFishvis(x.fishvis);
      else if (dom === "fishvis" && x.general) d = fromGeneral(x.general);
      else if (dom === "fdwe" && x.fdwe) d = fromFdwe(x.fdwe);
      else if (dom === "fdwe" && x.general) d = fromGeneral(x.general);
      else if (x.general) d = fromGeneral(x.general);
      else if (x.fishvis) d = fromFishvis(x.fishvis);
      else if (x.fdwe) d = fromFdwe(x.fdwe);
    }
    if (!d) d = unknown(dom === "fishvis" ? "fishvis_head_missing" : "species_unknown", { domain: dom });
    return {
      scientificName: d.scientificName,
      commonName: d.commonName,
      accepted: d.accepted,
      decision: d.decision,
      score: d.score,
      threshold: d.threshold,
      scoreMeaning: d.scoreMeaning,
      source: d.source,
      modelVersion: d.modelVersion,
      reason: d.reason,
      codProb: d.codProb != null ? d.codProb : (x.fishvis && x.fishvis.codProb != null ? x.fishvis.codProb : null),
      topK: d.topK,
      domain: d.domain || x.domain || null,
      generalCandidate: x.general ? {
        scientificName: x.general.name || null,
        accepted: !!x.general.accepted,
        score: x.general.prob != null ? x.general.prob : null
      } : null,
      fishvisCandidate: x.fishvis ? {
        scientificName: x.fishvis.name || null,
        accepted: !!x.fishvis.accepted,
        score: x.fishvis.prob != null ? x.fishvis.prob : null,
        codProb: x.fishvis.codProb != null ? x.fishvis.codProb : null,
        rechecker: x.fishvis.rechecker || null
      } : null
    };
  }

  /* Status-bar text is derived from the same decisions, never from a second
   * classification path. */
  function statusText(decisions, scope) {
    const list = (decisions || []).filter(Boolean);
    const accepted = list.filter(d => d.accepted);
    const review = list.filter(d => !d.accepted && d.decision === "review");
    const unknownN = list.filter(d => d.decision === "unknown").length;
    const sources = {};
    for (const d of accepted) sources[d.source] = (sources[d.source] || 0) + 1;
    const src = Object.entries(sources).map(([k, v]) => `${k}×${v}`).join(", ");
    return `${scope || "鱼种"}：${accepted.length}/${list.length} 自动接受` +
      (review.length ? `，${review.length} 候选` : "") +
      (unknownN ? `，${unknownN} 未知` : "") +
      (src ? `（${src}）` : "");
  }

  return { decide, statusText, unknown, fromManual, fromFishvis, fromFdwe, fromGeneral };
})();
