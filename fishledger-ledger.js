/* FishLedger ledger: one record schema, one snapshot, one exporter.
 *
 * Every UI action creates a snapshot.  Tables, summaries and both download
 * formats read that snapshot through `visibleRows(snapshot, filters)`; a JSON
 * and a CSV download taken in a row therefore share the same snapshot_id.
 *
 * `value` is the current valid value.  A rejected or unavailable estimate is
 * exported as null with a non-empty reason list; the original observation
 * value is not leaked into the public ledger.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.FishLedger = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const C = (typeof module === "object" && module.exports)
    ? require("./fishledger-contracts.js")
    : globalThis.FishLedgerContracts;
  if (!C) throw new Error("fishledger-contracts.js must load before fishledger-ledger.js");

  const SCHEMA_VERSION = "fishledger-record-v2";
  const FDWE_FIELDS = ["fdwe_pairing", "fdwe_predicted_species", "fdwe_reference_species", "fdwe_candidate_g", "fdwe_error_g"];
  const MEASURE_FIELDS = ["reporting_tier", "study_comparison_g", "length_weight_research", "measurement_review"];
  const FIELDS = [
    // identity
    "schema_version", "run_id", "snapshot_id", "scene", "observation_id", "entity_id", "reference_id",
    "frame_index", "time_s", "track_ids",
    // data
    "dataset", "dataset_version", "dataset_doi", "split", "asset_id", "asset_sha256", "display_asset_sha256",
    "bbox", "evidence_ref",
    // computation
    "mode", "method", "method_version", "model_ids", "model_hashes", "config_sha256", "policy_id",
    "policy_version", "contract_version", "calibration_id", "depends_on",
    // result
    "type", "source", "status", "value", "unit", "checks", "reasons", "reference_value", "reference_unit",
    "reference_provenance"
  ];
  const FIELD_GROUPS = {
    identity: FIELDS.slice(0, 10),
    data: FIELDS.slice(10, 19),
    computation: FIELDS.slice(19, 30),
    result: FIELDS.slice(30)
  };

  let counter = 0;
  function hash8(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16).padStart(8, "0");
  }
  function nextSnapshotId(prefix, seed) {
    counter++;
    return `${prefix}-${hash8(JSON.stringify(seed) + "|" + counter + "|" + Date.now())}`;
  }

  function recordFrom(o, ctx) {
    const m = o.meta || {};
    const status = o.status;
    const value = status === "accepted" ? (o.effectiveValue == null ? null : o.effectiveValue) : null;
    const checks = (o.contractChecks && o.contractChecks.length) ? o.contractChecks.filter(check => status === "accepted" || check.key !== "value") : (o.checks || null);
    const measured = (o.evidenceSource || o.source) === "measured";
    const MODES = { precomputed: "precomputed_replay", cached: "cached_observation_policy_evaluation", simulation: "scale_simulation", live: "live_inference" };
    return {
      schema_version: SCHEMA_VERSION,
      run_id: ctx.run_id,
      snapshot_id: ctx.snapshot_id,
      scene: ctx.scene,
      observation_id: o.id,
      entity_id: o.entityId == null ? null : o.entityId,
      reference_id: o.referenceId == null ? null : o.referenceId,
      frame_index: o.frameIndex != null ? o.frameIndex : (m.frameIndex != null ? m.frameIndex : null),
      time_s: o.timeS != null ? o.timeS : (m.timeS != null ? m.timeS : null),
      track_ids: o.trackIds != null ? o.trackIds.slice() : (m.trackIds != null ? m.trackIds.slice() : []),
      dataset: ctx.dataset,
      dataset_version: ctx.dataset_version,
      dataset_doi: ctx.dataset_doi,
      split: o.split != null ? o.split : (ctx.split == null ? null : ctx.split),
      asset_id: o.assetId != null ? o.assetId : ctx.asset_id,
      asset_sha256: o.assetSha256 != null ? o.assetSha256 : ctx.asset_sha256,
      display_asset_sha256: o.displayAssetSha256 != null ? o.displayAssetSha256 : ctx.display_asset_sha256,
      bbox: o.bbox != null ? o.bbox : (m.box != null ? m.box : (ctx.bbox == null ? null : ctx.bbox)),
      evidence_ref: o.evidenceRef != null ? o.evidenceRef : null,
      mode: MODES[ctx.mode] || ctx.mode,
      method: measured ? null : (o.method == null ? null : o.method),
      method_version: measured ? null : (o.methodVersion != null ? o.methodVersion : (o.method == null ? null : o.method)),
      model_ids: measured ? [] : (o.modelIds || ctx.model_ids || []).slice(),
      model_hashes: measured ? [] : (o.modelHashes || ctx.model_hashes || []).slice(),
      config_sha256: o.configSha256 || ctx.config_sha256 || null,
      policy_id: o.policyId || ctx.policy_id || null,
      policy_version: ctx.policy_version || null,
      contract_version: C.VERSION,
      calibration_id: o.calibrationId != null ? o.calibrationId : (ctx.calibration_id == null ? null : ctx.calibration_id),
      depends_on: (o.dependsOn || []).slice(),
      type: o.observationType || null,
      source: o.evidenceSource || null,
      status,
      value,
      unit: o.unit == null ? null : o.unit,
      checks,
      reasons: [...new Set([...(o.reasons || []).map(x => x.code),
        ...(status !== "accepted" && Array.isArray(o.auditReasons) ? o.auditReasons : [])])],
      reference_value: o.referenceValue != null ? o.referenceValue : (ctx.reference_value == null ? null : ctx.reference_value),
      reference_unit: o.referenceUnit != null ? o.referenceUnit : (ctx.reference_unit == null ? null : ctx.reference_unit),
      reference_provenance: o.referenceProvenance != null ? o.referenceProvenance : (ctx.reference_provenance == null ? null : ctx.reference_provenance),
      ...(o.measurementReview ? { measurement_review: o.measurementReview } : {}),
      ...(o.weightResearch ? {
        reporting_tier: o.weightResearch.reportingTier || o.weightResearch.tier,
        study_comparison_g: o.weightResearch.referenceG,
        length_weight_research: o.weightResearch
      } : {})
    };
  }

  function makeSnapshot(opts) {
    const { scene, run_id, mode, policy, observations, ctx, prefix, filters } = opts;
    const evaluation = C.evaluateContracts(observations || [], policy);
    const snapshot_id = opts.snapshot_id || nextSnapshotId(prefix || scene.toLowerCase(), {
      scene, run_id, mode, policy: evaluation.policy.id, n: (observations || []).length
    });
    const policyVersion = ctx?.policy_version ?? evaluation.policyVersion;
    const baseCtx = Object.assign({}, ctx, { scene, run_id, mode, snapshot_id,
      policy_id: evaluation.policy.id, policy_version: policyVersion });
    const records = evaluation.observations.map(o => recordFrom(o, baseCtx));
    return {
      schema_version: SCHEMA_VERSION,
      snapshot_id,
      scene,
      run_id,
      created_at: new Date().toISOString(),
      mode,
      policy: evaluation.policy,
      policy_version: policyVersion,
      contract_version: C.VERSION,
      filters: filters || {},
      evaluation,
      records,
      summary: summarize(records)
    };
  }

  function summarize(records) {
    const byStatus = {}, byScene = {}, bySource = {}, byType = {};
    for (const r of records) {
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      byScene[r.scene] = (byScene[r.scene] || 0) + 1;
      bySource[r.source] = (bySource[r.source] || 0) + 1;
      byType[r.type] = (byType[r.type] || 0) + 1;
    }
    return { total: records.length, byStatus, byScene, bySource, byType };
  }

  function matches(record, filters) {
    if (!filters) return true;
    if (filters.scene && record.scene !== filters.scene) return false;
    if (filters.asset_id && record.asset_id !== filters.asset_id) return false;
    if (filters.entity_id && record.entity_id !== filters.entity_id) return false;
    if (filters.frame_index != null && record.frame_index !== filters.frame_index) return false;
    if (filters.observation_id && record.observation_id !== filters.observation_id) return false;
    if (filters.source && record.source !== filters.source) return false;
    if (filters.type && record.type !== filters.type) return false;
    if (filters.status && record.status !== filters.status) return false;
    if (filters.text) {
      const hay = [record.observation_id, record.entity_id, record.dataset, record.reasons.join(",")].join(" ").toLowerCase();
      if (!hay.includes(String(filters.text).toLowerCase())) return false;
    }
    return true;
  }

  function visibleRows(snapshot, filters) {
    return snapshot.records.filter(r => matches(r, filters));
  }

  function combine(snapshots, opts) {
    const records = [];
    for (const s of snapshots) for (const r of s.records) records.push(Object.assign({}, r));
    const snapshot_id = nextSnapshotId("ledger", { ids: snapshots.map(s => s.snapshot_id) });
    for (const r of records) r.snapshot_id = snapshot_id;
    const seen = new Set();
    const unique = [];
    for (const r of records) {
      const key = [r.scene, r.observation_id].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(r);
    }
    const MODES = { precomputed: "precomputed_replay", cached: "cached_observation_policy_evaluation", simulation: "scale_simulation", live: "live_inference" };
    const modes = [...new Set(snapshots.map(s => MODES[s.mode] || s.mode))];
    const versions = new Set(snapshots.map(s => s.policy_version));
    return {
      schema_version: SCHEMA_VERSION,
      snapshot_id,
      scene: "ALL",
      run_id: "ledger-union",
      created_at: new Date().toISOString(),
      mode: modes.length === 1 ? modes[0] : "mixed",
      policy: { id: snapshots.map(s => s.policy.id).join("+") },
      policy_version: versions.size === 1 ? snapshots[0].policy_version : null,
      contract_version: C.VERSION,
      filters: {},
      sources: snapshots.map(s => ({ scene: s.scene, snapshot_id: s.snapshot_id, policy: s.policy.id, policy_version: s.policy_version, mode: MODES[s.mode] || s.mode })),
      records: unique,
      summary: summarize(unique)
    };
  }

  function csvCell(v) {
    if (v == null) return "null";
    let text;
    if (typeof v === "object") text = JSON.stringify(v);
    else if (typeof v === "boolean") text = v ? "true" : "false";
    else text = String(v);
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function exportJSON(snapshot, filters) {
    const records = visibleRows(snapshot, filters);
    return {
      schema_version: SCHEMA_VERSION,
      snapshot_id: snapshot.snapshot_id,
      run_id: snapshot.run_id,
      exported_at: new Date().toISOString(),
      mode: snapshot.mode,
      policy: snapshot.policy,
      policy_version: snapshot.policy_version,
      ...(snapshot.sources ? { sources: snapshot.sources } : {}),
      contract_version: snapshot.contract_version,
      filters: filters || {},
      status_counts: summarize(records).byStatus,
      records
    };
  }

  function exportCSV(snapshot, filters) {
    const records = visibleRows(snapshot, filters);
    const fields = [...FIELDS];
    if (snapshot.scene === "FDWE" || records.some(record => record.scene === "FDWE")) fields.push(...FDWE_FIELDS);
    if (snapshot.scene === "FishVIS" || records.some(record => record.scene === "FishVIS")) fields.push(...MEASURE_FIELDS);
    const lines = [fields.join(",")];
    for (const r of records) lines.push(fields.map(f => csvCell(r[f])).join(","));
    return "﻿" + lines.join("\n");
  }

  return { SCHEMA_VERSION, FIELDS, FIELD_GROUPS, makeSnapshot, recordFrom, summarize, visibleRows,
           combine, exportJSON, exportCSV, csvCell, nextSnapshotId, fdweMetrics: C.fdweMetrics };
});
