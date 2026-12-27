// Package the existing frozen observations. The browser only requests the selected photograph.
// Run with node tools/build-fdwe-full.cjs [path/to/images/test] after building the demo cache.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const { browserCache } = require('./fishledger_fdwe_policy_eval.cjs');
const root = path.resolve(__dirname, '..');
const source = path.resolve(process.argv[2] || path.join(root, '../../validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset/images/test'));
const get = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const entry = get('validation/fishledger/v2/entry-manifest.json');
const demo = get(entry.assets.fdweIndex);
const observations = get('validation/fishledger/fdwe-observations-test.json');
const images = fs.readdirSync(source).filter(name => name.endsWith('.png')).sort();
const first = demo.samples.map(row => row.imageId);
const ids = [...first, ...images.filter(id => !first.includes(id))];
assert.equal(images.length, 99);
assert.equal(first.length, 12);
assert.deepEqual([...ids].sort(), images);
const { samples } = browserCache(ids);
assert.equal(samples.flatMap(s => s.references).length, observations.denominator);
assert.equal(samples.flatMap(s => s.observations).length, observations.observations.length);
assert.deepEqual(new Set(samples.flatMap(s => s.references.map(r => r.referenceId))), new Set(observations.groundTruth.map(g => g.id)));
for (const row of demo.samples) assert.deepEqual(samples.find(s => s.imageId === row.imageId), get(row.path));

async function build() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    fs.mkdirSync(path.join(root, 'assets/fdwe/full-test'), { recursive: true });
    for (const sample of samples) {
      const { imageId } = sample;
      const original = fs.readFileSync(path.join(source, imageId));
      sample.assetSha256 = hash(original);
      if (!first.includes(imageId)) {
        sample.imagePath = 'assets/fdwe/full-test/' + path.parse(imageId).name + '.jpg';
        const jpeg = await page.evaluate(async png => {
          const blob = await (await fetch('data:image/png;base64,' + png)).blob();
          const bitmap = await createImageBitmap(blob);
          if (bitmap.width !== 1280 || bitmap.height !== 1280) throw Error('Unexpected source dimensions');
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext('2d').drawImage(bitmap, 0, 0);
          bitmap.close();
          return canvas.toDataURL('image/jpeg', .89).split(',')[1];
        }, original.toString('base64'));
        fs.writeFileSync(path.join(root, sample.imagePath), Buffer.from(jpeg, 'base64'));
      }
      sample.displayAssetSha256 = hash(fs.readFileSync(path.join(root, sample.imagePath)));
      if (first.includes(imageId)) assert.deepEqual(entry.assetHashes.fdwe[imageId],
        { original: sample.assetSha256, display: sample.displayAssetSha256 });
    }
  } finally { await browser.close(); }
  const payload = { schemaVersion: 'fishledger-fdwe-full-v1', split: 'test', dataset: 'FDWE',
    defaultSampleId: demo.defaultSampleId, source: 'validation/fishledger/fdwe-observations-test.json',
    denominator: observations.denominator, samples };
  fs.writeFileSync(path.join(root, entry.assets.fdweFullTest), JSON.stringify(payload) + '\n');
  console.log({ images: samples.length, ...observations.stats, bytes: Buffer.byteLength(JSON.stringify(payload)) });
}
build().catch(e => { console.error(e); process.exitCode = 1; });
