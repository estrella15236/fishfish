// Cross-check browser results against the stored observations and the frozen evaluation.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const base = process.argv[2] || 'http://127.0.0.1:8177/fishfish/';
const observations = require('../validation/fishledger/fdwe-observations-test.json');
const evaluations = require('../validation/fishledger/fdwe-policy-eval.json').test;
const photos = require('../validation/fishledger/v2/fdwe-full-test.json').samples;
const video = require('../validation/fishledger/v2/fishvis-run41s.json');
const config = require('../configs/fishledger-fishvis-v2.json');
const contracts = require('../fishledger-contracts.js');
const sortIds = rows => rows.map(r => r.observation_id).sort();
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
async function checkPhotos() {
  assert.equal(photos.length, 99);
  const refs = new Map(observations.groundTruth.map(r => [r.id, r]));
  const preds = new Map(observations.observations.map(r => [r.id, r]));
  for (const photo of photos) {
    const jpeg = await fs.readFile(path.join(__dirname,'..',photo.imagePath));
    assert.equal(sha(jpeg),photo.displayAssetSha256);
    for (const r of photo.references) {
      const original = refs.get(r.referenceId);
      assert.equal(original.img, photo.imageId);
      assert.equal(original.species, r.meta.species);
      assert.equal(original.weightG, r.value);
      assert.deepEqual(original.box,r.meta.box);
      refs.delete(r.referenceId);
    }
    for (const r of photo.observations) {
      assert.equal(r.meta.img,photo.imageId);
      assert.deepEqual(r,preds.get(r.id));
      preds.delete(r.id);
    }
  }
  assert.equal(refs.size+preds.size,0);
  console.log('PASS 99 photo checksums, 197 scale readings, 137 predictions');
}
async function readExport(page) {
  const download = async id => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click(id)]);
    return fs.readFile(await file.path(),'utf8');
  };
  const json = JSON.parse(await download('#fdweExportJson'));
  const lines = (await download('#fdweExportCsv')).replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  const fields = lines.shift().split(',');
  assert.equal(json.records.length,lines.length);
  for (const [i, line] of lines.entries()) {
    const values = [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|(null))/g)].map(m => m[2] ? null : m[1].replaceAll('""','"'));
    assert.equal(values.length,fields.length);
    for (const [j,key] of fields.entries()) {
      const value = json.records[i][key];
      assert.equal(values[j],value == null ? null : typeof value === 'object' ? JSON.stringify(value) : String(value), key);
    }
  }
  return json.records;
}
async function checkMeasure(p) {
  await p.goto(base+'#fishvis');
  await p.waitForFunction(()=>window.__fishledger?.state.scenes.fishvis.snapshot);
  const records = () => p.evaluate(()=>window.__fishledger.state.scenes.fishvis.snapshot.records);
  const all = await records();
  assert.equal(all.length,88);
  for (const e of video.entities) {
    const entity = all.filter(r=>r.entity_id===e.entityId);
    assert.equal(entity.length,4);
    const byUnit = unit => entity.find(r=>r.unit===unit);
    const row = e.observations.find(o=>o.detValid && o.measureValid && o.lenPx>0 && o.lenMm>0);
    if (!row) {
      assert(entity.every(r=>r.value===null && r.reasons.includes('geometry_blocked')));
      continue;
    }
    assert.equal(byUnit('px').value,row.lenPx);
    assert(Math.abs(byUnit('mm').value-row.lenMm)<1e-7);
    const m=config.species[e.speciesDecision.scientificName];
    const allowed=e.speciesDecision.accepted && m && row.lenMm>=m.minMm && row.lenMm<=m.maxMm;
    if (allowed) assert(Math.abs(byUnit('g').value-m.a*Math.pow(row.lenMm/10,m.b))<1e-7);
    else assert(byUnit('g').value===null && byUnit('g').reasons.length);
    assert(entity.every(r=>r.frame_index===760+Math.round(row.t*8)));
  }
  const count = rows => ['px','mm','g'].map(unit=>rows.filter(r=>r.unit===unit && r.value!=null).length);
  assert.deepEqual(count(all),[19,19,12]);
  await p.click('[data-scale=off]');
  assert.deepEqual(count(await records()),[19,0,0]);
  await p.click('[data-scale=on]');
  await p.click('[data-offset="5"]');
  assert.deepEqual(count(await records()),[19,19,10]);
  await p.click('[data-offset="0"]');
  await p.click('#fvBatchView');
  await p.selectOption('#fvCoverageScope','evaluation');
  assert.deepEqual(count(await records()),[13,13,8]);
  await p.selectOption('#fvCoverageScope','all');
  assert.deepEqual(count(await records()),[19,19,12]);
  console.log('PASS all 22 video records, original frames, calibration, adjustment, frozen cohort and recovery');
}
async function checkWeights(p, requests) {
  await p.click('[data-tab=fdwe]');
  await p.waitForFunction(()=>window.__fishledger.state.scenes.fdwe.gallery?.length===12);
  assert.equal(requests.length,0);
  await p.selectOption('#fdweCoverage','full');
  await p.waitForFunction(()=>window.__fishledger.state.scenes.fdwe.gallery?.length===99);
  assert.deepEqual(requests,['fdwe-full-test.json']);
  await p.click('[data-weight-chart=scatter]');
  await p.waitForSelector('.fdweRecords');
  assert.equal(await p.locator('button.fdweRecord').count(),218);
  for (const evaluation of evaluations) {
    const policy = evaluation.policy.id;
    await p.click('[data-policy="'+policy+'"]');
    const rows = await readExport(p);
    assert.equal(rows.length,334);
    assert.equal(new Set(rows.map(r=>r.asset_id)).size,99);
    assert.equal(new Set(sortIds(rows)).size,334);
    const ledger = await p.evaluate(()=>window.__fishledger.state.ledger.snapshot.records.filter(r=>r.scene==='FDWE'));
    assert.deepEqual(sortIds(ledger),sortIds(rows));
    const estimates = rows.filter(r=>r.source==='regression');
    const expected = contracts.evaluateContracts(observations.observations,policy).observations;
    for (const row of estimates) {
      const ref=expected.find(o=>o.id===row.observation_id);
      assert.equal(row.status,ref.status);
      assert.equal(row.value,ref.effectiveValue);
      const eligible=ref.status==='accepted' && ref.meta.matched && ref.meta.trueSpecies===ref.meta.species;
      assert.equal(row.fdwe_error_g,eligible ? ref.effectiveValue-ref.meta.trueW : null);
      if (row.value===null) assert(row.reasons.length);
    }
    assert.equal(rows.filter(r=>r.fdwe_pairing==='unmatched_reference').length,81);
    assert.equal(estimates.filter(r=>r.fdwe_pairing==='species_mismatch').length,11);
    assert.equal(estimates.filter(r=>r.fdwe_pairing==='unmatched_prediction').length,21);
    assert.equal(estimates.filter(r=>r.status==='accepted').length,evaluation.accepted);
    const errors = estimates.filter(r=>r.fdwe_error_g!=null).map(r=>Math.abs(r.fdwe_error_g));
    assert.equal(errors.length,evaluation.acceptedCorrect);
    assert(Math.abs(errors.reduce((a,b)=>a+b,0)/errors.length-evaluation.weightCorrectMaeG)<1e-7);
    console.log('PASS',policy,'CSV/JSON and Ledger rows',rows.length,'kept',evaluation.accepted,'eligible',errors.length);
  }
  const species = await p.locator('#fdweSpecies option').evaluateAll(opts=>opts.map(o=>o.value).filter(Boolean));
  assert.equal(species.length,9);
  const selected = [];
  for(const sp of species) {
    await p.selectOption('#fdweSpecies',sp);
    const group=await readExport(p);
    assert(group.length && group.every(r=>(r.fdwe_reference_species||r.fdwe_predicted_species)===sp));
    selected.push(...sortIds(group));
  }
  assert.equal(selected.length,334);
  assert.equal(new Set(selected).size,334);
  await p.selectOption('#fdweSpecies','');
  await p.click('[data-weight-chart=paired]');
  for(const {imageId,observations,references} of photos) {
    await p.selectOption('#fdweSample',imageId);
    await p.waitForFunction(id=>{
      const s=window.__fishledger.state.scenes.fdwe;
      return s.sample?.imageId===id && s.snapshot && !!document.querySelector('#fdweCanvas').onclick;
    },imageId);
    const ids=await p.evaluate(()=>window.__fishledger.state.scenes.fdwe.snapshot.records.map(r=>r.observation_id).sort());
    assert.deepEqual(ids,[...observations,...references].map(o=>o.id).sort());
  }
  await p.selectOption('#fdweCoverage','demo');
  await p.waitForFunction(()=>window.__fishledger.state.scenes.fdwe.gallery?.length===12);
  assert.equal(await p.locator('#fdweSample option').count(),12);
  console.log('PASS nine species partition, 99 decoded photos with their exact record sets and return to demo');
}
(async()=>{
  await checkPhotos();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1366,height:768}});
    const requests=[], errors=[];
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack)});
    page.on('request',r=>{if(/fdwe-full-test\.json|fdwe\/full-test\//.test(r.url())) requests.push(path.basename(new URL(r.url()).pathname))});
    await checkMeasure(page);
    await checkWeights(page,requests);
    assert.deepEqual(errors,[]);
  } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
