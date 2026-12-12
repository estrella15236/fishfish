/* Golden tests for the pure FishLedger contract evaluator (v2). */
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
      id: 'ref', entityId: 'fish-1', referenceId: 'gt:1', observationType: 'weight', evidenceSource: 'measured',
      value: 120, unit: 'g', facts: { referencePresent: true, linkValid: true }, source: 'FDWE label weight_kg'
    },
    {
      id: 'est', entityId: 'fish-1', referenceId: 'gt:1', observationType: 'weight', evidenceSource: 'regression',
      value: 135, unit: 'g', method: 'fdwe-logits-head-v2',
      facts: { domainMatch: true, speciesInDomain: true, detectorScore: 0.9, edgeMarginPx: 100,
        speciesProb: 0.95, speciesAccepted: true, imageValid: true, bboxValid: true, requiresScale: false,
        completeness: null, sharpness: 40, methodKnown: true },
      meta: { matched: true, species: 'plaice', trueSpecies: 'plaice', trueW: 120, referenceId: 'gt:1' },
      dependsOn: []
    }
  ];
}

function fishvisObs(scale = true) {
  return [
    { id: 'det:f1', entityId: 'f1', observationType: 'count', evidenceSource: 'detection', value: 1, unit: 'fish',
      facts: { detectionValid: true }, method: 'det', dedupeKey: 'f1|count|detection' },
    { id: 'px:f1', entityId: 'f1', observationType: 'length', evidenceSource: 'detection', value: 210, unit: 'px',
      facts: { detectionValid: true, bboxValid: true, imageValid: true }, method: 'det', dedupeKey: 'f1|length|px' },
    { id: 'tl:f1', entityId: 'f1', observationType: 'length', evidenceSource: 'regression', value: 330.5, unit: 'mm',
      facts: { requiresScale: true, scaleValid: scale, lengthTypeMatch: true, imageValid: true, methodKnown: true },
      method: 'fixed-view-ratio', calibrationId: 'fishvis-fixed-view', dependsOn: ['px:f1'], dedupeKey: 'f1|length|mm' },
    { id: 'w:f1', entityId: 'f1', observationType: 'weight', evidenceSource: 'LWR', value: 310, unit: 'g',
      facts: { scaleValid: scale, lengthValid: true, lengthTypeMatch: true, lengthInRange: true, speciesFormula: true,
        speciesAccepted: true, imageValid: true, methodKnown: true }, method: 'LWR-v2', dependsOn: ['tl:f1'], dedupeKey: 'f1|weight|LWR' }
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
  const r = C.evaluateContracts(fishvisObs(false), 'fishvis_v2_scale_off');
  assert.equal(r.observations[0].status, 'accepted');
  assert.equal(r.observations[1].status, 'accepted');
  assert.equal(r.observations[2].status, 'rejected');
  assert(r.observations[2].reasons.some(x => x.code === 'scale_missing'));
  assert.equal(r.observations[3].status, 'rejected');
  assert.equal(r.observations[3].effectiveValue, null);
  assert(r.observations[3].reasons.some(x => x.code === 'scale_missing' || x.code === 'dependency_rejected'));
  return r.summary;
});

test('C04 restoring scale recovers LWR result', () => {
  const r = C.evaluateContracts(fishvisObs(true), 'fishvis_v2_scale_on');
  assert.equal(r.observations[2].status, 'accepted');
  assert.equal(r.observations[3].status, 'accepted');
  assert.equal(r.observations[3].effectiveValue, 310);
  return r.summary;
});

test('C05 species condition invalidates species-dependent estimate', () => {
  const obs = baseFDWE(); obs[1].facts.speciesInDomain = false;
  const r = C.evaluateContracts(obs, 'fdwe_baseline');
  assert(r.observations[1].reasons.some(x => x.code === 'species_out_of_domain'));
  return r.summary;
});

test('C06 strict quality policy rejects lower-score estimate; baseline accepts', () => {
  const obs = baseFDWE(); obs[1].facts.detectorScore = 0.3; obs[1].facts.speciesProb = 0.86;
  const lo = C.evaluateContracts(obs, 'fdwe_baseline');
  const hi = C.evaluateContracts(obs, 'fdwe_strict');
  assert.equal(lo.observations[1].status, 'accepted');
  assert.equal(hi.observations[1].status, 'rejected');
  assert(hi.observations[1].reasons.some(x => x.code === 'detector_below_threshold'));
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

test('C08 duplicate observation key is rejected and not counted twice', () => {
  const a = baseFDWE()[1];
  const b = Object.assign({}, a, { id: 'est-2', dedupeKey: 'fish-1|weight|regression' });
  a.dedupeKey = 'fish-1|weight|regression';
  const r = C.evaluateContracts([a, b], 'fdwe_baseline');
  assert.equal(r.summary.regressionAccepted, 1);
  assert(r.observations[1].reasons.some(x => x.code === 'duplicate_observation'));
  return r.summary;
});

test('C09 unique count needs identity resolution', () => {
  const r = C.evaluateContracts([
    { id: 'c', entityId: 'pool', observationType: 'count', evidenceSource: 'detection', value: null, unit: 'fish',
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
  const obs = fishvisObs(true); obs[1].facts.bboxValid = false;
  const r = C.evaluateContracts(obs, 'fishvis_v2_scale_on');
  assert.equal(r.observations[1].status, 'rejected');
  assert(r.observations[2].reasons.some(x => x.code === 'dependency_rejected'));
  return r.summary;
});

test('C12 string policy ids and tree-built objects give the frozen test counts', () => {
  const test = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'validation/fishledger/fdwe-observations-test.json'), 'utf8'));
  const byString = {};
  for (const id of ['fdwe_baseline', 'fdwe_lenient', 'fdwe_moderate', 'fdwe_strict']) {
    byString[id] = C.evaluateContracts(test.observations, id).summary.accepted;
  }
  const byObject = {};
  for (const id of ['fdwe_baseline', 'fdwe_lenient', 'fdwe_moderate', 'fdwe_strict']) {
    const p = Object.assign({}, C.POLICIES[id]);
    byObject[id] = C.evaluateContracts(test.observations, p).summary.accepted;
  }
  assert.deepEqual(byString, { fdwe_baseline: 120, fdwe_lenient: 93, fdwe_moderate: 57, fdwe_strict: 39 });
  assert.deepEqual(byObject, byString);
  return { byString, byObject };
});

test('C13 missing required facts are explicit evidence gaps', () => {
  const o = { id: 'est', entityId: 'f1', observationType: 'weight', evidenceSource: 'regression', value: 100, unit: 'g', facts: {} };
  const r = C.evaluateContracts([o], 'fdwe_baseline');
  const codes = r.observations[0].reasons.map(x => x.code);
  for (const c of ['domain_fact_missing', 'species_domain_fact_missing', 'detector_score_missing',
    'species_prob_missing', 'species_accept_fact_missing', 'image_valid_fact_missing', 'bbox_valid_fact_missing',
    'requires_scale_flag_missing', 'sharpness_missing', 'edge_margin_missing', 'method_evidence_missing']) {
    assert(codes.includes(c), c + ' missing from ' + codes.join(','));
  }
  assert.equal(r.observations[0].status, 'rejected');
  return codes;
});

test('C14 completeness is explicitly not evaluated by the frozen policies', () => {
  const obs = baseFDWE();
  assert.equal(obs[1].facts.completeness, null);
  const r = C.evaluateContracts(obs, 'fdwe_baseline');
  assert.equal(r.observations[1].status, 'accepted');
  assert.equal(C.POLICIES.fdwe_baseline.minCompleteness, 0);
  return r.summary;
});

test('C15 unknown method is rejected', () => {
  const obs = baseFDWE(); obs[1].facts.methodKnown = false;
  const r = C.evaluateContracts(obs, 'fdwe_baseline');
  assert(r.observations[1].reasons.some(x => x.code === 'unknown_method'));
  return r.summary;
});

test('C16 unknown policy id throws', () => {
  assert.throws(() => C.evaluateContracts(baseFDWE(), 'no_such_policy'), /unknown policy id/);
  return 'threw';
});

test('C17 non-finite numeric fact is rejected', () => {
  const obs = baseFDWE(); obs[1].facts.detectorScore = NaN;
  const r = C.evaluateContracts(obs, 'fdwe_baseline');
  assert(r.observations[1].reasons.some(x => x.code === 'invalid_detector_score'));
  return r.summary;
});

test('C18 duplicate observation id is rejected and dependencies use the first', () => {
  const obs = fishvisObs(true);
  const dup = Object.assign({}, obs[1], { id: 'tl:f1' });
  const r = C.evaluateContracts([...obs, dup], 'fishvis_v2_scale_on');
  assert(r.duplicateIds.includes('tl:f1'));
  assert.equal(r.observations[4].status, 'rejected');
  assert(r.observations[4].reasons.some(x => x.code === 'duplicate_observation_id'));
  assert.equal(r.observations[3].status, 'accepted');
  return r.summary;
});

test('C19 fdweMetrics returns K and the auxiliary matched set', () => {
  const cache = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'validation/fishledger/fdwe-browser-cache.json'), 'utf8'));
  const s = cache.samples.find(x => x.imageId === '2021_02_25_den_helder_1148_rgb.png');
  const r = C.evaluateContracts([...s.references, ...s.observations], 'fdwe_baseline');
  const m = C.fdweMetrics(r.observations);
  assert.equal(m.acceptedN, 10);
  assert.equal(m.weightCorrectN, 2);
  assert.equal(m.weightMatchedIncludingWrongSpeciesN, 2);
  const strict = C.evaluateContracts([...s.references, ...s.observations], 'fdwe_strict');
  assert.equal(C.fdweMetrics(strict.observations).weightCorrectN, 0);
  assert.equal(C.fdweMetrics(strict.observations).weightCorrectMaeG, null);
  return m;
});

test('C20 measured reference is valid even under strict and with no quality facts', () => {
  const r = C.evaluateContracts(baseFDWE(), 'fdwe_strict');
  assert.equal(r.observations[0].status, 'accepted');
  assert.equal(r.observations[0].effectiveValue, 120);
  return r.summary;
});

const out = { version: C.VERSION, policyVersion: C.REGISTRY.policyVersion, cases, allPassed: cases.every(c => c.pass) };
fs.writeFileSync(path.join(__dirname, 'fishledger-contracts-results.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ allPassed: out.allPassed, cases: cases.map(c => [c.id, c.pass]) }, null, 2));
process.exit(out.allPassed ? 0 : 1);
