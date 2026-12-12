/* Golden tests for the pure FishLedger contract evaluator. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../fishledger-contracts.js');

const cases = [];
function test(id, fn) {
  try { const observed = fn(); cases.push({ id, pass: true, observed }); }
  catch (e) { cases.push({ id, pass: false, error: e.message }); console.error(id, e.message); }
}

function baseFDWE(overrides = {}) {
  return [
    {
      id: 'ref', entityId: 'fish-1', observationType: 'weight', evidenceSource: 'measured',
      value: 120, unit: 'g', facts: { referencePresent: true, linkValid: true }, source: 'FDWE label weight_kg'
    },
    {
      id: 'est', entityId: 'fish-1', observationType: 'weight', evidenceSource: 'regression',
      value: 135, unit: 'g', facts: { domainMatch: true, speciesInDomain: true, detectorScore: 0.9,
        speciesProb: 0.95, speciesAccepted: true, imageValid: true, bboxValid: true, completeness: 0.95, sharpness: 40 },
      method: 'fdwe-logits-head-v2', dependsOn: []
    }
  ];
}

test('C01 measured reference survives rejected regression', () => {
  const obs = baseFDWE(); obs[1].facts.speciesProb = 0.5; obs[1].facts.speciesAccepted = false;
  const r = C.evaluateContracts(obs, 'fdwe_baseline');
  assert.equal(r.observations[0].status, 'accepted');
  assert.equal(r.observations[1].status, 'rejected');
  assert(r.observations[1].reasons.some(x => x.code === 'species_below_threshold'));
  assert.equal(r.summary.measuredAccepted, 1);
  assert.equal(r.summary.regressionAccepted, 0);
  return r.summary;
});

test('C02 FDWE baseline keeps both measured and estimated', () => {
  const r = C.evaluateContracts(baseFDWE(), 'fdwe_baseline');
  assert.equal(r.summary.accepted, 2);
  assert.equal(r.summary.measuredAccepted, 1);
  assert.equal(r.summary.regressionAccepted, 1);
  return r.summary;
});

test('C03 removing scale invalidates absolute length and LWR weight, keeps detection', () => {
  const obs = [
    { id: 'det', entityId: 'f1', observationType: 'count', evidenceSource: 'detection', value: 1, unit: 'fish',
      facts: { detectionValid: true } },
    { id: 'px', entityId: 'f1', observationType: 'length', evidenceSource: 'regression', value: 210, unit: 'px',
      facts: { domainMatch: true, speciesInDomain: true, imageValid: true, bboxValid: true } },
    { id: 'mm', entityId: 'f1', observationType: 'length', evidenceSource: 'regression', value: 31.5, unit: 'cm',
      facts: { scaleValid: false, requiresScale: true, imageValid: true }, dependsOn: ['px'] },
    { id: 'w', entityId: 'f1', observationType: 'weight', evidenceSource: 'LWR', value: 310, unit: 'g',
      facts: { scaleValid: false, lengthValid: true, lengthTypeMatch: true, lengthInRange: true, speciesFormula: true, speciesAccepted: true },
      dependsOn: ['mm'] }
  ];
  const r = C.evaluateContracts(obs, 'fishvis_scale_off');
  assert.equal(r.observations[0].status, 'accepted');
  assert.equal(r.observations[2].status, 'rejected');
  assert(r.observations[2].reasons.some(x => x.code === 'scale_missing'));
  assert.equal(r.observations[3].status, 'rejected');
  assert.equal(r.observations[3].effectiveValue, null);
  assert(r.observations[3].reasons.some(x => x.code === 'scale_missing' || x.code === 'dependency_rejected'));
  return r.summary;
});

test('C04 restoring scale recovers LWR result', () => {
  const obs = [
    { id: 'mm', entityId: 'f1', observationType: 'length', evidenceSource: 'regression', value: 31.5, unit: 'cm',
      facts: { imageValid: true, scaleValid: true } },
    { id: 'w', entityId: 'f1', observationType: 'weight', evidenceSource: 'LWR', value: 310, unit: 'g',
      facts: { scaleValid: true, lengthValid: true, lengthTypeMatch: true, lengthInRange: true, speciesFormula: true, speciesAccepted: true },
      dependsOn: ['mm'] }
  ];
  const r = C.evaluateContracts(obs, 'fishvis_scale_on');
  assert.equal(r.observations[1].status, 'accepted');
  assert.equal(r.observations[1].effectiveValue, 310);
  return r.summary;
});

test('C05 species condition invalidates species-dependent estimate', () => {
  const obs = baseFDWE(); obs[1].facts.speciesInDomain = false;
  const r = C.evaluateContracts(obs, 'fdwe_baseline');
  assert(r.observations[1].reasons.some(x => x.code === 'species_out_of_domain'));
  return r.summary;
});

test('C06 strict quality policy rejects lower-score estimate; baseline accepts', () => {
  const obs = baseFDWE(); obs[1].facts.detectorScore = 0.3; obs[1].facts.speciesProb = 0.86; obs[1].facts.completeness = 0.6;
  const lo = C.evaluateContracts(obs, 'fdwe_baseline');
  const hi = C.evaluateContracts(obs, 'fdwe_strict');
  assert.equal(lo.observations[1].status, 'accepted');
  assert.equal(hi.observations[1].status, 'rejected');
  return { baseline: lo.summary, strict: hi.summary };
});

test('C07 rejected estimate keeps null effective value and reason', () => {
  const obs = baseFDWE(); obs[1].facts.imageValid = false;
  const r = C.evaluateContracts(obs, 'fdwe_baseline');
  const e = r.observations[1];
  assert.equal(e.effectiveValue, null);
  assert.equal(e.value, 135);
  assert(e.reasons.some(x => x.code === 'image_invalid'));
  return e;
});

test('C08 duplicate observation is rejected and not counted twice', () => {
  const a = baseFDWE()[1]; const b = Object.assign({}, a, { id: 'est-2', dedupeKey: 'fish-1|weight|regression' });
  a.dedupeKey = 'fish-1|weight|regression';
  const r = C.evaluateContracts([a, b], 'fdwe_baseline');
  assert.equal(r.summary.regressionAccepted, 1);
  assert(r.observations[1].reasons.some(x => x.code === 'duplicate_observation'));
  return r.summary;
});

test('C09 unique count needs identity resolution', () => {
  const r = C.evaluateContracts([
    { id: 'c', entityId: 'pool', observationType: 'count', evidenceSource: 'detection', value: 12, unit: 'fish',
      uniqueCount: true, facts: { detectionValid: true, identityResolved: false } }
  ], 'count_only');
  assert.equal(r.observations[0].status, 'rejected');
  assert(r.observations[0].reasons.some(x => x.code === 'identity_unresolved'));
  return r.summary;
});

test('C10 deterministic policy evaluation', () => {
  const a = C.evaluateContracts(baseFDWE(), 'fdwe_moderate');
  const b = C.evaluateContracts(baseFDWE(), 'fdwe_moderate');
  assert.deepEqual(a, b);
  return a.summary;
});

test('C11 dependency rejection propagates to dependent estimate', () => {
  const r = C.evaluateContracts([
    { id: 'len', entityId: 'f1', observationType: 'length', evidenceSource: 'regression', value: 30, unit: 'cm',
      facts: { imageValid: false } },
    { id: 'w', entityId: 'f1', observationType: 'weight', evidenceSource: 'LWR', value: 300, unit: 'g',
      facts: { scaleValid: true, lengthValid: true, lengthTypeMatch: true, lengthInRange: true, speciesFormula: true, speciesAccepted: true },
      dependsOn: ['len'] }
  ], 'fishvis_scale_on');
  assert(r.observations[1].reasons.some(x => x.code === 'dependency_rejected'));
  return r.summary;
});

const out = { version: C.VERSION, cases, allPassed: cases.every(c => c.pass) };
fs.writeFileSync(path.join(__dirname, 'fishledger-contracts-results.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ allPassed: out.allPassed, cases: cases.map(c => [c.id, c.pass]) }, null, 2));
process.exit(out.allPassed ? 0 : 1);
