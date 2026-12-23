// Exercise the public download and file chooser, without the gallery's saved detections.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const base = process.argv[2] || 'http://127.0.0.1:8031/fishfish/';

(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440, height:940}});
    const errors = [], savedRuns = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('request', req => { if (req.url().includes('/video-examples/')) savedRuns.push(req.url()); });
    await page.goto(new URL('upload.html', base).href);
    const download = async selector => {
      const [file] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
      assert.equal(await file.failure(), null);
      return file;
    };
    const link = page.locator('#uw-test-video');
    assert(!(await page.locator('[data-clip]').evaluateAll(els => els.map(el => el.dataset.clip))).includes(await link.getAttribute('href')));
    const media = await download('#uw-test-video');
    const mp4 = await fs.readFile(await media.path());
    assert.equal(mp4.length, 3082838);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('label.dropzone strong')]);
    await chooser.setFiles({name:media.suggestedFilename(), mimeType:'video/mp4', buffer:mp4});
    await page.click('#uw-detect');
    await page.waitForFunction(() => !window.FishUploadWorkbench.state().busy, null,{timeout:300000});
    console.log(await page.innerText('#uw-status'));
    const out = JSON.parse(await fs.readFile(await (await download('#uw-export')).path(), 'utf8'));
    const csv = await fs.readFile(await (await download('#uw-export-csv')).path(), 'utf8');
    const measured = out.entities.filter(e => e.measurement.lengthMm > 0);
    const estimated = out.entities.filter(e => e.measurement.weightG > 0 && e.measurement.weightStatus === 'valid');
    const info = {file:out.file, profile:out.run.profile, frames:await page.locator('#uw-timeline [data-count-observation]').count(),
      tracks:out.entities.length, lengths:measured.length, weights:estimated.length, first:estimated[0]?.entityId,
      firstMm:estimated[0]?.measurement.lengthMm, firstG:estimated[0]?.measurement.weightG, errors};
    console.log(JSON.stringify(info));
    assert.equal(out.run.profileEvidence.videoId, 'fishvis-b02-840-10s');
    assert.equal(out.calibration.source, 'fixed_view_model');
    assert.equal(out.file, media.suggestedFilename());
    assert(!out.run.precomputed && info.frames > 1 && measured.length && estimated.length);
    assert.equal(info.frames, out.run.framesPlanned);
    assert.equal(await page.locator('#uw-length-plot button').count(), measured.length);
    assert.equal(await page.locator('#uw-weight-plot button').count(), estimated.length);
    assert.deepEqual(savedRuns, []);
    for (const entity of estimated) {
      const line = csv.split('\n').find(row => row.startsWith('"' + entity.entityId + '",'));
      assert(line && line.includes('"' + entity.measurement.weightG + '"') && line.includes('"' + entity.measurement.lengthMm + '"'));
    }
    // This file has single-frame lengths, unlike the supplemented gallery clip.
    // Compare the live chart with the actual export, including absent bounds.
    for (const [kind, entities] of [['length', measured], ['weight', estimated]]) {
      await page.click('[data-timeline-mode="' + kind + '"]');
      const marks = await page.locator('#uw-timeline svg [data-measurement-id]').evaluateAll(els => {
        const s = FishUploadWorkbench.state();
        return els.map(({dataset:d}) => ({
          id:'E' + s.entities[Number(d.trackIndex)].id, t:s.frames[Number(d.chartId)].t,
          value:Number(d.value), low:d.low ? Number(d.low) : null, high:d.high ? Number(d.high) : null
        }));
      });
      assert.equal(marks.length, entities.length);
      for (const e of entities) {
        assert.equal(e.measurementFrameTimes.length, 1);
        const mark = marks.find(m => m.id === e.entityId);
        assert.equal(mark.t, e.measurementFrameTimes[0]);
        if (kind === 'length') {
          assert.equal(e.observedLengthRange.mm, null);
          assert.equal(mark.low, null);
          assert.equal(mark.high, null);
          assert(Math.abs(mark.value - e.measurement.lengthMm / 10) < 1e-6);
        } else {
          assert(Math.abs(mark.value - e.measurement.weightG) < 1e-6);
          assert(Math.abs(mark.low - e.measurement.interval.lower) < 1e-6);
          assert(Math.abs(mark.high - e.measurement.interval.upper) < 1e-6);
        }
      }
      console.log('PASS', kind, marks.length, 'live measurements match exported values and interval availability');
    }
    await page.locator('#uw-weight-plot button').first().click();
    await page.waitForFunction(() => document.querySelector('#uw-result-weight').textContent.includes(' g'));
    assert.deepEqual(errors, []);
    const folder = process.argv[3];
    if (folder) {
      await fs.mkdir(folder, {recursive:true});
      await media.saveAs(path.join(folder, 'FishLedger-upload-test.mp4'));
      await fs.writeFile(path.join(folder,'results.json'), JSON.stringify(out,null,2));
      await fs.writeFile(path.join(folder,'results.csv'), csv);
      await page.evaluate(() => window.scrollTo({top:0, behavior:'instant'}));
      await page.screenshot({path:path.join(folder,'upload.jpg'), fullPage:true, quality:92});
    }
  } finally { await browser.close(); }
})().catch(e => {console.error(e); process.exitCode = 1;});
