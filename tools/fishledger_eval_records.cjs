/* Apply the shared contract evaluator to a FishLedger observation record. */
const fs = require('node:fs');
const C = require('../fishledger-contracts.js');

const input = process.argv[2];
if (!input) { console.error('usage: fishledger_eval_records.cjs <record.observations.json> [policy] [out]'); process.exit(2); }
const policy = process.argv[3] || 'fdwe_baseline';
const out = process.argv[4] || input.replace(/\.observations\.json$/, '.audited.json');
const rec = JSON.parse(fs.readFileSync(input, 'utf8'));
const r = C.evaluateContracts(rec.observations, policy);
const audited = Object.assign({}, rec, {
  audit: {
    version: r.version,
    policy: r.policy,
    summary: r.summary,
    observations: r.observations
  },
  observations: r.observations
});
fs.writeFileSync(out, JSON.stringify(audited, null, 2));

const csvPath = out.replace(/\.audited\.json$/, '.audited.csv');
const cols = ['run_id', 'dataset', 'split', 'image_id', 'entity_id', 'observation_type', 'evidence_source',
  'validity_status', 'value', 'effective_value', 'unit', 'method', 'model_version', 'reasons', 'source'];
const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
const lines = [cols.map(esc).join(',')];
for (const o of r.observations) {
  lines.push([
    rec.runId, rec.dataset && rec.dataset.name, rec.dataset && rec.dataset.split, rec.input && rec.input.imageId,
    o.entityId, o.observationType, o.evidenceSource, o.validityStatus, o.value, o.effectiveValue, o.unit,
    o.method || '', o.modelVersion || (rec.config && rec.config.heads && rec.config.heads.id),
    (o.reasons || []).map(x => x.code + (x.detail ? ':' + x.detail : '')).join('|'), o.source || ''
  ].map(esc).join(','));
}
fs.writeFileSync(csvPath, '﻿' + lines.join('\n'));
console.log(JSON.stringify({ out, csv: csvPath, policy: r.policy, summary: r.summary }, null, 2));
