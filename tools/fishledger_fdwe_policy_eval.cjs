/* Frozen FDWE policy evaluation using the shared contract module.
 *
 * Val selects nothing here: thresholds are already frozen in
 * configs/fishledger-fdwe-policies.json.  Test is executed once as a replay.
 *
 * Main weight error is computed on K = accepted, one-to-one matched, correct
 * species.  The matched-including-wrong-species set is kept as an auxiliary
 * column with the `_matched_including_wrong_species` suffix.
 */
const fs = require('node:fs');
const path = require('node:path');
const C = require('../fishledger-contracts.js');

const root = path.resolve(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'configs/fishledger-fdwe-policies.json'), 'utf8'));
const val = JSON.parse(fs.readFileSync(path.join(root, 'validation/fishledger/fdwe-observations-val.json'), 'utf8'));
const test = JSON.parse(fs.readFileSync(path.join(root, 'validation/fishledger/fdwe-observations-test.json'), 'utf8'));

function pct(a, b) { return b ? a / b : null; }

function evaluate(dataset, policy) {
  const r = C.evaluateContracts(dataset.observations, policy);
  const m = C.fdweMetrics(r.observations);
  if (m.weightCorrectN !== m.K) throw new Error('weightCorrectN must equal K');
  const N = dataset.denominator;
  const accepted = r.observations.filter(o => o.status === 'accepted');
  const K = accepted.filter(o => o.meta && o.meta.matched && o.meta.species === o.meta.trueSpecies);
  const kIds = new Set(K.map(o => o.referenceId));
  if (kIds.size !== K.length) throw new Error('K is not one-to-one on references');
  const rejected = r.observations.filter(o => o.status === 'rejected');
  const reasons = {};
  for (const o of rejected) for (const x of o.reasons) reasons[x.code] = (reasons[x.code] || 0) + 1;

  const groups = (key) => {
    const out = {};
    for (const g of dataset.groundTruth) {
      const name = g[key] == null ? 'unknown' : g[key];
      out[name] = out[name] || { N: 0, K: 0, acceptedMatched: 0, acceptedUnmatched: 0, rejected: 0, missed: 0 };
      out[name].N++;
    }
    for (const o of r.observations) {
      if (!o.meta || !o.meta.matched) continue;
      const name = o.meta[key == 'species' ? 'trueSpecies' : 'occlusion'] == null ? 'unknown'
        : o.meta[key == 'species' ? 'trueSpecies' : 'occlusion'];
      if (!out[name]) out[name] = { N: 0, K: 0, acceptedMatched: 0, acceptedUnmatched: 0, rejected: 0, missed: 0 };
      if (o.status === 'accepted') out[name].acceptedMatched++;
      if (o.status === 'rejected') out[name].rejected++;
      if (K.some(k => k.id === o.id)) out[name].K++;
    }
    for (const g of dataset.groundTruth) {
      const name = g[key] == null ? 'unknown' : g[key];
      if (!r.observations.some(o => o.meta && o.meta.matched && o.meta.img === g.img && (o.referenceId === g.id))) {
        out[name].missed++;
      }
    }
    for (const name of Object.keys(out)) out[name].coverageCorrect = pct(out[name].K, out[name].N);
    return out;
  };

  return {
    policy: { id: policy.id, label: policy.label, family: 'FDWE', targetPrecision: policy.targetPrecision,
      thresholds: { detectorScore: policy.minDetectorScore, speciesProb: policy.minSpeciesProb,
        edgeMarginPx: policy.minEdgeMarginPx, sharpness: policy.minSharpness } },
    split: dataset.split, N,
    predictions: dataset.observations.length,
    accepted: m.acceptedN,
    acceptedMatched: m.matchedN,
    acceptedCorrect: m.K,
    acceptedPrecision: pct(m.K, m.acceptedN),
    coverageCorrect: pct(m.K, N),
    coverageAcceptedMatched: pct(m.matchedN, N),
    falseAccepts: m.acceptedN - m.K,
    acceptedUnmatched: m.acceptedUnmatched,
    acceptedWrongSpecies: m.acceptedWrongSpecies,
    weightCorrectN: m.weightCorrectN,
    weightCorrectMaeG: m.weightCorrectMaeG,
    weightCorrectMape: m.weightCorrectMape,
    weightMatchedIncludingWrongSpeciesN: m.weightMatchedIncludingWrongSpeciesN,
    weightMatchedIncludingWrongSpeciesMaeG: m.weightMatchedIncludingWrongSpeciesMaeG,
    weightMatchedIncludingWrongSpeciesMape: m.weightMatchedIncludingWrongSpeciesMape,
    // Legacy field names retained for existing report readers; they point at K.
    weightMaeG: m.weightCorrectMaeG,
    weightMape: m.weightCorrectMape,
    weightN: m.weightCorrectN,
    weightMaeG_matched_including_wrong_species: m.weightMatchedIncludingWrongSpeciesMaeG,
    weightMape_matched_including_wrong_species: m.weightMatchedIncludingWrongSpeciesMape,
    weightN_matched_including_wrong_species: m.weightMatchedIncludingWrongSpeciesN,
    rejected: rejected.length,
    rejectionReasons: reasons,
    byTrueSpecies: groups('species'),
    byOcclusion: groups('occlusion'),
    audit: { version: r.version, policy: r.policy, summary: r.summary }
  };
}

function browserCache(imageOrder) {
  const byImg = {};
  for (const o of test.observations) (byImg[o.meta.img] = byImg[o.meta.img] || []).push(o);
  const chosen = Object.keys(byImg).sort((a, b) => byImg[b].length - byImg[a].length || a.localeCompare(b)).slice(0, 12);
  const order = imageOrder || ['2021_02_25_den_helder_1148_rgb.png', ...chosen.filter(x => x !== '2021_02_25_den_helder_1148_rgb.png').sort()];
  const display = id => `assets/fdwe/test-samples/${id.replace(/\.png$/, '.jpg')}`;
  const samples = order.map(img => {
    const stem = img.replace(/\.png$/, '');
    const gt = test.groundTruth.filter(g => g.img === img);
    const refs = gt.map(g => ({
      id: `ref:${g.id}`, entityId: g.id, referenceId: g.id,
      observationType: 'weight', evidenceSource: 'measured', value: g.weightG, unit: 'g',
      facts: { referencePresent: true, linkValid: true },
      checks: { referencePresent: { value: true, source: `FDWE labels/test/${stem}.txt` },
                linkValid: { value: true, source: 'reference_id joins label row' } },
      dedupeKey: `ref:${g.id}`,
      source: `FDWE labels/test/${stem}.txt line ${g.id.split(':').pop()}`,
      referenceSpecies: g.species,
      referenceProvenance: { split: 'test', file: `labels/test/${stem}.txt`, line: +g.id.split(':').pop(),
        raw: g.labelLine, conversion: 'weight kg -> g (x1000)' },
      meta: { img, species: g.species, trueW: g.weightG, occlusion: g.occlusion, box: g.box }
    }));
    return { imageId: img, imagePath: display(img), width: 1280, height: 1280,
      originalPath: `images/test/${img}`,
      observations: byImg[img] || [], references: refs };
  });
  return { schemaVersion: 'fishledger-browser-cache-v2', dataset: 'FDWE', split: 'test',
    policyConfig: 'configs/fishledger-fdwe-policies.json', policies: cfg.policies,
    defaultSampleId: '2021_02_25_den_helder_1148_rgb.png',
    samples,
    note: 'Representative test images only; summary shown in the sample view is not the full 99-image / 197-instance frozen replay.' };
}

function main() {
  const out = { schemaVersion: 'fishledger-fdwe-policy-eval-v2', dataset: 'FDWE',
    policyConfig: 'configs/fishledger-fdwe-policies.json',
    contractVersion: C.VERSION, policyVersion: C.REGISTRY.policyVersion,
    testDisclosure: 'The test split was inspected during P1; this is a frozen replay, not a fresh blinded test.',
    val: [], test: [] };
  const policies = C.POLICY_ORDER.filter(id => C.POLICIES[id].family === 'FDWE').map(id => C.resolvePolicy(id));
  for (const p of policies) out.val.push(evaluate(val, p));
  for (const p of policies) out.test.push(evaluate(test, p));
  out.notes = cfg.notes;
  const outPath = path.join(root, 'validation/fishledger/fdwe-policy-eval.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

  const cols = ['policy', 'split', 'N', 'predictions', 'A', 'M', 'K', 'K_over_A', 'K_over_N', 'falseAccepts',
    'acceptedUnmatched', 'acceptedWrongSpecies', 'weightCorrectN', 'weightCorrectMaeG', 'weightCorrectMape',
    'weightMatchedIncludingWrongSpeciesN', 'weightMatchedIncludingWrongSpeciesMaeG',
    'weightMatchedIncludingWrongSpeciesMape', 'rejected'];
  const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = [cols.map(esc).join(',')];
  for (const split of ['val', 'test']) for (const x of out[split]) {
    lines.push([x.policy.id, split, x.N, x.predictions, x.accepted, x.acceptedMatched, x.acceptedCorrect,
      x.acceptedPrecision, x.coverageCorrect, x.falseAccepts, x.acceptedUnmatched, x.acceptedWrongSpecies,
      x.weightCorrectN, x.weightCorrectMaeG, x.weightCorrectMape,
      x.weightMatchedIncludingWrongSpeciesN, x.weightMatchedIncludingWrongSpeciesMaeG,
      x.weightMatchedIncludingWrongSpeciesMape, x.rejected].map(esc).join(','));
  }
  fs.writeFileSync(path.join(root, 'validation/fishledger/fdwe-policy-curve.csv'), '﻿' + lines.join('\n'));

  fs.writeFileSync(path.join(root, 'validation/fishledger/fdwe-browser-cache.json'), JSON.stringify(browserCache(), null, 2));

  const summary = {
    val: out.val.map(x => [x.policy.id, x.accepted, x.acceptedCorrect, x.weightCorrectMaeG, x.weightCorrectMape]),
    test: out.test.map(x => [x.policy.id, x.accepted, x.acceptedCorrect, x.weightCorrectMaeG, x.weightCorrectMape])
  };
  console.log(JSON.stringify(summary, null, 1));
}

if (require.main === module) main();
module.exports = { browserCache };
