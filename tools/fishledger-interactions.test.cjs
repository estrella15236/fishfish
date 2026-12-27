// Run against the preview from tools/fishledger-ui.test.cjs --serve.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const base = process.argv[2] || 'http://127.0.0.1:8031/fishfish/';

// A prediction that missed a match may have the same suffix as a scale ID.
// Exercise all photos, including Photo 1's P3/#3 and P4/#4.
async function photoLabels(page, width, policy) {
  await page.setViewportSize({width, height:875});
  await page.goto(new URL('index.html#fdwe', base).href);
  await page.waitForFunction(() => window.__fishledger?.state.scenes.fdwe.gallery?.length === 12);
  await page.locator('#fdwePolicyButtons [data-policy="fdwe_' + policy + '"]').click();
  const photos = await page.locator('#fdweSample option').evaluateAll(opts => opts.map(o => o.value));
  assert.equal(photos.length, 12);
  let unpaired = 0;
  for (const photo of photos) {
    await page.selectOption('#fdweSample', photo);
    await page.waitForFunction(id => window.__fishledger.state.scenes.fdwe.sample?.imageId === id, photo);
    const rows = await page.locator('#fdweCanvas').evaluate(async canvas => {
      const s = window.__fishledger.state.scenes.fdwe;
      const source = new Image();
      source.src = s.sample.imagePath;
      await source.decode();
      canvas.scrollIntoView({block:'center', behavior:'instant'});
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rotated = canvas.dataset.rotated === 'true';
      return s.snapshot.evaluation.observations.filter(o => o.evidenceSource === 'regression').map(o => {
        const rect = canvas.getBoundingClientRect();
        const [l,t,r,b] = o.meta.box;
        const x = rotated ? source.naturalHeight - (t+b)/2 : (l+r)/2;
        const y = (rotated ? (l+r)/2 : (t+b)/2) - Number(canvas.dataset.cropY);
        canvas.dispatchEvent(new MouseEvent('click', {clientX:rect.left+x*rect.width/canvas.width,
          clientY:rect.top+y*rect.height/canvas.height}));
        return {id:o.id, entity:o.entityId, selected:s.selected, matched:o.meta.matched,
          label:document.querySelector('#verifyBody .resultName').textContent};
      });
    });
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#fdweExportJson')]);
    const {records} = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
    for (const row of rows) {
      const suffix = row.entity.split(':').at(-1);
      assert.equal(row.selected, row.id);
      assert(row.label.includes((row.matched ? 'Fish #' : 'Unmatched prediction P') + suffix), row.label);
      assert.equal(records.find(r => r.observation_id === row.id).entity_id, row.entity);
      if (!row.matched) unpaired++;
    }
  }
  assert(unpaired > 0);
  console.log('PASS ', width, policy, 'selection, unmatched IDs and exports across 12 photos');
}

async function chartGestures(page) {
  await page.goto(new URL('index.html#fdwe', base).href);
  await page.click('[data-weight-chart="scatter"]');
  const chart = page.locator('#fdwePlot');
  await chart.waitFor();
  await page.click('[data-plot-zoom="in"]');
  for (const mode of ['pan', 'group']) {
    await page.click('[data-plot-mode="' + mode + '"]');
    await chart.evaluate(el => el.scrollIntoView({block:'center', behavior:'instant'}));
    // Cross axis labels and leave the SVG. Also start on the tick itself.
    for (const startOnTick of [true, false]) {
      const tick = await chart.locator('text[text-anchor=end]').first().boundingBox();
      const box = await chart.boundingBox();
      const start = startOnTick ? [tick.x + 2, tick.y + tick.height / 2] :
        [box.x + box.width * .35, box.y + box.height * .35];
      await page.mouse.move(...start);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * .63, box.y + box.height + 5, {steps:12});
      assert.equal(await page.evaluate(() => getSelection().toString()), '', mode + ' drag selected text');
      await page.mouse.up();
      assert.equal(await page.evaluate(() => getSelection().toString()), '', mode + ' left a selection');
    }
  }
  assert.notEqual(await page.locator('#chartTitle').evaluate(e => getComputedStyle(e).userSelect), 'none');
  console.log('PASS  Pan and Select area across axis text');
}

async function measureControls(page) {
  await page.click('[data-tab=fishvis]');
  await page.locator('#fishvisPlot').waitFor();
  const fish = page.locator('#fvFish');
  for (const width of [1440, 390, 1152]) {
    await page.setViewportSize({width, height:875});
    const first = await fish.inputValue();
    for (const layer of ['original', 'evidence']) {
      const button = page.locator('#fvVideoLayers [data-layer="' + layer + '"]');
      await button.click();
      assert.equal(await button.getAttribute('aria-pressed'), 'true');
      assert.equal(await fish.inputValue(), first);
    }
    await page.locator('#fvJumpFrame').press('Enter');
    assert.notEqual(await fish.inputValue(), first);
    await page.locator('#fvPrevFish').click();
    assert.equal(await fish.inputValue(), first);
    assert.equal(await page.locator('#fvVideoLayers [data-layer=evidence]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#fishvisPlot:visible').count(), 1);
  }
  console.log('PASS  Measure box controls and previous/next fish across viewport changes');
}

async function resultTransitions(page) {
  await page.setViewportSize({width:1440, height:875});
  await page.goto(new URL('upload.html?examples&from=fishvis', base).href);
  await page.click('[data-example=conveyor]');
  await page.click('#uw-detect');
  await page.waitForFunction(() => !FishUploadWorkbench.state().busy && !!document.querySelector('#uw-length-plot button'));
  const row = (plot, id) => page.locator('#uw-' + plot + '-plot button').filter({hasText:new RegExp('E' + id + '\\b')});
  const ready = id => page.waitForFunction(id => {
    const s = FishUploadWorkbench.state(), v = document.querySelector('#upload-video');
    return !v.seeking && s.dets[s.selected]?._tr?.id === id && Math.abs(s.currentFrameTime - v.currentTime) < .004;
  }, id);
  await row('length', 7).click();
  await ready(7);
  await row('length', 9).click();
  await ready(9);
  await row('weight', 4).click();
  await ready(4);
  await row('weight', 7).evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
  const coords = {};
  for (const id of [4,7]) {
    const rect = await row('weight', id).boundingBox();
    coords[id] = [rect.x + 12, rect.y + rect.height / 2];
  }
  for (const [last, other] of [[7,4],[4,7],[7,4]]) {
    for (const id of [last,other,last,other,last]) await page.mouse.click(...coords[id]);
    await ready(last);
    assert.doesNotMatch(await page.innerText('#uw-status'), /could not open/);
    assert.equal(await page.locator('[data-seeking]').count(),0);
  }
  console.log('PASS  Repeated pointer bursts finish decoding the last choice');
  for (const width of [1440, 390]) {
    await page.setViewportSize({width, height:875});
    for (const plot of ['length', 'weight']) {
      for (const id of [4, 7]) {
        const button = row(plot, id);
        // Position the row before sampling. Scrolling to find a clipped row is expected.
        await button.evaluate(e => e.scrollIntoView({block:'center', behavior:'instant'}));
        await page.evaluate(() => {
          const list = document.querySelector('#uw-length-plot .fishResultPlot');
          const measure = () => {
            const s = FishUploadWorkbench.state();
            return [list.getBoundingClientRect().top, scrollY, s.dets[s.selected]?._tr?.id, list.isConnected];
          };
          const frames = [measure()];
          let handle;
          const sample = () => { frames.push(measure()); handle = requestAnimationFrame(sample); };
          sample();
          window.endTrace = () => { cancelAnimationFrame(handle); return [...frames, measure()]; };
        });
        await button.click();
        await ready(id);
        const frames = await page.evaluate(async () => {
          await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
          return window.endTrace();
        });
        const [top, scroll] = frames[0];
        for (const [y, offset, fish, attached] of frames) {
          assert(attached && [4,7].includes(fish), 'Result or selection disappeared during seek');
          assert(Math.abs(y-top) <= 1 && Math.abs(offset-scroll) <= 1,
            JSON.stringify({width,plot,id,top,y,scroll,offset}));
        }
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
        assert.equal(await button.evaluate(e => e === document.activeElement), true);
        assert.match(await page.innerText('#uw-result-weight'), id === 4 ? /86\.1 g/ : /107\.7 g/);
      }
      console.log('PASS ', width, plot, 'E7 → E4 → E7');
    }
  }
  await page.locator('#uw-weight-plot').evaluate(plot => {
    const buttons = [...plot.querySelectorAll('button')];
    for (const id of [4, 7, 2, 6, 4]) buttons.find(b => b.textContent.includes('E'+id)).click();
  });
  await ready(4);
  assert.match(await page.innerText('#uw-result-length'), /224\.5 mm.*224\.0–225\.5 mm/);
  assert.match(await page.innerText('#uw-result-weight'), /86\.1 g/);
  console.log('PASS  Rapid changes end at E4 with matching evidence');
}

(async () => {
  const browser = await chromium.launch({channel:'chrome', headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440, height:875}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await chartGestures(page);
    await measureControls(page);
    await resultTransitions(page);
    await photoLabels(page, 390, 'baseline');
    await photoLabels(page, 320, 'strict');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(e => {console.error(e); process.exitCode = 1;});
