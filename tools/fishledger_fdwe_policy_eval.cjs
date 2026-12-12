/* Frozen FDWE policy evaluation using the shared contract module.
 *
 * Val selects nothing here: thresholds are already frozen in
 * configs/fishledger-fdwe-policies.json.  Test is executed once as a replay.
 */
const fs = require('node:fs');
const path = require('node:path');
const C = require('../fishledger-contracts.js');

const root = path.resolve(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'configs/fishledger-fdwe-policies.json'), 'utf8'));
const val = JSON.parse(fs.readFileSync(path.join(root, 'validation/fishledger/fdwe-observations-val.json'), 'utf8'));
const test = JSON.parse(fs.readFileSync(path.join(root, 'validation/fishledger/fdwe-observations-test.json'), 'utf8'));

function pct(a, b) { return b ? a / b : null; }
function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; }

function evaluate(dataset, policy) {
  const r = C.evaluateContracts(dataset.observations, policy);
  const accepted = r.observations.filter(o => o.validityStatus === 'accepted');
  const acceptedMatched = accepted.filter(o => o.meta && o.meta.matched);
  const acceptedCorrect = acceptedMatched.filter(o => o.meta.species === o.meta.trueSpecies);
  const mae = acceptedMatched.filter(o => o.meta.trueW != null).map(o => Math.abs(o.effectiveValue - o.meta.trueW));
  const mape = acceptedMatched.filter(o => o.meta.trueW != null).map(o => Math.abs(o.effectiveValue - o.meta.trueW) / o.meta.trueW);
  const maeCorrect = acceptedCorrect.filter(o => o.meta.trueW != null).map(o => Math.abs(o.effectiveValue - o.meta.trueW));
  const mapeCorrect = acceptedCorrect.filter(o => o.meta.trueW != null).map(o => Math.abs(o.effectiveValue - o.meta.trueW) / o.meta.trueW);
  const N = dataset.denominator;
  const rejected = r.observations.filter(o => o.validityStatus === 'rejected');
  const reasons = {};
  for (const o of rejected) for (const x of o.reasons) reasons[x.code] = (reasons[x.code] || 0) + 1;
  const groups = (key) => {
    const out = {};
    for (const o of r.observations.filter(x => x.meta && x.meta.matched)) {
      const g = o.meta[key] || 'unknown';
      out[g] = out[g] || { true: 0, acceptedCorrect: 0, acceptedAny: 0, rejected: 0 };
      out[g].true++;
      if (o.validityStatus === 'accepted') out[g].acceptedAny++;
      if (o.validityStatus === 'accepted' && o.meta.species === o.meta.trueSpecies) out[g].acceptedCorrect++;
      if (o.validityStatus === 'rejected') out[g].rejected++;
    }
    return out;
  };
  return {
    policy: { id: policy.id, label: policy.label, targetPrecision: policy.targetPrecision,
      thresholds: { detectorScore: policy.minDetectorScore, speciesProb: policy.minSpeciesProb,
        edgeMarginPx: policy.minEdgeMarginPx, sharpness: policy.minSharpness } },
    split: dataset.split, N,
    predictions: dataset.observations.length,
    accepted: accepted.length,
    acceptedMatched: acceptedMatched.length,
    acceptedCorrect: acceptedCorrect.length,
    acceptedPrecision: pct(acceptedCorrect.length, accepted.length),
    coverageCorrect: pct(acceptedCorrect.length, N),
    coverageAcceptedMatched: pct(acceptedMatched.length, N),
    falseAccepts: accepted.length - acceptedCorrect.length,
    acceptedUnmatched: accepted.filter(o => !o.meta.matched).length,
    acceptedWrongSpecies: acceptedMatched.filter(o => o.meta.species !== o.meta.trueSpecies).length,
    weightMaeG: mean(mae), weightMape: mean(mape), weightN: mae.length,
    weightCorrectMaeG: mean(maeCorrect), weightCorrectMape: mean(mapeCorrect), weightCorrectN: maeCorrect.length,
    rejected: rejected.length,
    rejectionReasons: reasons,
    byTrueSpecies: groups('trueSpecies'),
    byOcclusion: groups('occlusion'),
    audit: r.audit || { version: r.version, policy: r.policy, summary: r.summary }
  };
}

function main() {
  const out = { schemaVersion: 'fishledger-fdwe-policy-eval-v1', dataset: 'FDWE',
    policyConfig: 'configs/fishledger-fdwe-policies.json',
    testDisclosure: 'The test split was inspected during P1; this is a frozen replay, not a fresh blinded test.',
    val: [], test: [] };
  for (const p of cfg.policies) out.val.push(evaluate(val, p));
  for (const p of cfg.policies) out.test.push(evaluate(test, p));
  out.notes = cfg.notes;
  const outPath = path.join(root, 'validation/fishledger/fdwe-policy-eval.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

  const cols = ['policy', 'split', 'N', 'predictions', 'accepted', 'acceptedMatched', 'acceptedCorrect',
    'acceptedPrecision', 'coverageCorrect', 'coverageAcceptedMatched', 'falseAccepts', 'acceptedWrongSpecies',
    'acceptedUnmatched', 'weightN', 'weightMaeG', 'weightMape', 'rejected'];
  const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = [cols.map(esc).join(',')];
  for (const split of ['val', 'test']) for (const x of out[split]) {
    lines.push([x.policy.id, split, x.N, x.predictions, x.accepted, x.acceptedMatched, x.acceptedCorrect,
      x.acceptedPrecision, x.coverageCorrect, x.coverageAcceptedMatched, x.falseAccepts, x.acceptedWrongSpecies,
      x.acceptedUnmatched, x.weightN, x.weightMaeG, x.weightMape, x.rejected].map(esc).join(','));
  }
  const csvPath = path.join(root, 'validation/fishledger/fdwe-policy-curve.csv');
  fs.writeFileSync(csvPath, '﻿' + lines.join('\n'));

  // Representative browser cache: 12 test images, all predictions, truth only as meta.
  const byImg = {};
  for (const o of test.observations) {
    const img = o.meta.img;
    (byImg[img] = byImg[img] || []).push(o);
  }
  const chosen = Object.keys(byImg).sort((a, b) => byImg[b].length - byImg[a].length).slice(0, 12);
  const names = ['plaice','common_sole','brill','grey_gurnard','turbot','dab','starry_ray','whiting','lesser_spotted_dogfish'];
  const labelDir = 'D:/fishfish/validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset/labels/test';
  const samples = chosen.map(img => {
    const stem = img.replace(/\.png$/, '');
    const refs = [];
    const lf = path.join(labelDir, stem + '.txt');
    if (fs.existsSync(lf)) {
      fs.readFileSync(lf, 'utf8').split(/\r?\n/).forEach((line, idx) => {
        const p = line.trim().split(/\s+/);
        if (p.length < 7) return;
        const c = +p[0], cx = +p[1], cy = +p[2], w = +p[3], h = +p[4], wt = +p[5];
        refs.push({ id: `ref:gt:${stem}:${idx}`, entityId: `gt:${stem}:${idx}`,
          observationType: 'weight', evidenceSource: 'measured', value: wt * 1000, unit: 'g',
          facts: { referencePresent: true, linkValid: true },
          source: `FDWE labels/test/${stem}.txt instance ${idx}`,
          meta: { img, species: names[c], trueW: wt * 1000, occlusion: p[6],
            box: [(cx - w / 2) * 1280, (cy - h / 2) * 1280, (cx + w / 2) * 1280, (cy + h / 2) * 1280] } });
      });
    }
    return { imageId: img, imagePath: `assets/fdwe/test-samples/${stem}.jpg`, width: 1280, height: 1280,
      observations: byImg[img], references: refs };
  });
  const cache = { schemaVersion: 'fishledger-browser-cache-v1', dataset: 'FDWE', split: 'test',
    policyConfig: 'configs/fishledger-fdwe-policies.json', policies: cfg.policies,
    samples, note: 'Representative test images only; not the full 99-image / 197-instance evaluation.' };
  fs.writeFileSync(path.join(root, 'validation/fishledger/fdwe-browser-cache.json'), JSON.stringify(cache, null, 2));

  console.log(JSON.stringify({ out: outPath, csv: csvPath, cache: 'validation/fishledger/fdwe-browser-cache.json',
    val: out.val.map(x => ({ id: x.policy.id, precision: x.acceptedPrecision, coverage: x.coverageCorrect, accepted: x.accepted })),
    test: out.test.map(x => ({ id: x.policy.id, precision: x.acceptedPrecision, coverage: x.coverageCorrect, accepted: x.accepted, mae: x.weightMaeG, mape: x.weightMape })) }, null, 2));
}

main();
