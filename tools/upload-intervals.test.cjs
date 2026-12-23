// Verify all marks against the original clip records, then hit the actual
// screen coordinates with a mouse or a touchscreen (no synthetic DOM clicks).
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const base = process.argv[2] || 'http://127.0.0.1:8212/fishfish/';
const clip = require('../assets/video-examples/conveyor.json');
const expected = {length: [], weight: []};
for (const key of clip.entities) {
  const track = clip.tracks[key], id = track.id;
  const observations = track.observations.filter(o => o.detValid && o.measureValid !== false && o.lenMm > 0);
  if (!observations.length) continue;
  assert.equal(observations.length, 1);
  const {t, lenMm} = observations[0], mass = track.result.mass;
  const samples = new Map();
  if (!clip.run.lengthRangeSource.replay.originalMaskBlocks.some(o => o.trackId === id && o.t === t)) {
    samples.set(t, lenMm / 10);
  }
  for (const o of track.lengthRangeObservations || []) {
    if (Number.isFinite(o.t) && o.lenMm > 0 && !samples.has(o.t)) samples.set(o.t, o.lenMm / 10);
  }
  assert(samples.size > 1);
  expected.length.push({id, t, value: lenMm / 10, low: Math.min(...samples.values()), high: Math.max(...samples.values())});
  if (mass.status === 'valid' && mass.method === 'length_weight') {
    assert.equal(mass.interval.nominalCoverage, .9);
    expected.weight.push({id, t, value: mass.g, low: mass.interval.lower, high: mass.interval.upper});
  }
}
assert.equal(expected.length.length, 12);
assert.equal(expected.weight.length, 4);

async function check(browser, width) {
  const touch = width < 500, errors = [];
  const page = await browser.newPage({viewport:{width,height:touch ? 844 : 960}, isMobile:touch, hasTouch:touch});
  page.setDefaultTimeout(15000);
  const mediaRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/fishvis-multispecies-10s.mp4')) mediaRequests.push(request.url());
  });
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
  await page.goto(new URL('upload.html?examples&from=fishvis',base).href,{timeout:90000, waitUntil:'domcontentloaded'});
  const activate = loc => touch ? loc.tap() : loc.click();
  const mode = name => page.locator('[data-timeline-mode="' + name + '"]');
  await activate(page.locator('[data-example="conveyor"]'));
  // A delayed initial seek used to expose enabled tabs while their handler
  // was still ignoring input. Observe first insertion, even on fast machines.
  await page.evaluate(() => {
    const panel = document.querySelector('#uw-timeline-panel');
    const observer = new MutationObserver(() => {
      if (!panel.querySelector('[data-count-observation]') || panel.hidden) return;
      window.firstPlotReady = !FishUploadWorkbench.state().busy;
      observer.disconnect();
    });
    observer.observe(panel, {childList:true,subtree:true,attributes:true});
  });
  await page.locator('#uw-detect:not([disabled])').waitFor({timeout:90000});
  await activate(page.locator('#uw-detect'));
  await page.locator('#uw-timeline [data-count-observation]').first().waitFor({timeout:90000});
  assert.equal(await page.evaluate(() => window.firstPlotReady),true,'chart must accept clicks as soon as it appears');
  const counts = () => page.locator('#uw-timeline [data-count-observation]').evaluateAll(els => els.map(el => el.dataset.countObservation));
  const before = await counts();
  assert.equal(before.length, clip.frames.length);
  const host = page.locator('#uw-timeline');
  const marks = host.locator('svg [data-measurement-id]');
  const zoom = page.locator('[data-timeline-zoom]');
  const strip = page.locator('[data-timeline-frame]');
  const readout = page.locator('[data-measurement-details]');
  for (const kind of ['weight','length']) {
    await activate(mode(kind));
    await marks.first().waitFor();
    assert.equal(await marks.count(), expected[kind].length);
    assert.equal(await strip.count(), clip.frames.length);
    assert.equal(await host.locator('[data-measurement-trend],[data-measurement-bin]').count(), 0);
    assert.doesNotMatch(await page.innerText('#uw-timeline-panel'), /Frame means|Fish \+ ranges|Fit data/i);
    assert.match(await zoom.innerText(), /Full timeline/i);
    const flags = await strip.evaluateAll(items => items.map(el => el.dataset.hasValue === 'true'));
    assert.deepEqual(flags,clip.frames.map(f => expected[kind].some(r => r.t === f.t)));
    for (const view of ['focused','full']) {
      if (view === 'full') {
        await activate(zoom);
        assert.match(await zoom.innerText(), /Zoom to data/i);
      }
      const ids = await marks.evaluateAll(els => els.map(el => {
        const d = el.dataset, s = FishUploadWorkbench.state();
        return {id:s.entities[Number(d.trackIndex)].id,t:s.frames[Number(d.chartId)].t,
          value:Number(d.value),low:Number(d.low),high:Number(d.high)};
      }));
      for (const item of expected[kind]) {
        const i = ids.findIndex(r => r.id === item.id && r.t === item.t);
        assert(i >= 0, JSON.stringify(item));
        for (const field of ['value','low','high']) assert(Math.abs(item[field] - ids[i][field]) < 1e-6, JSON.stringify({item,actual:ids[i]}));
        const point = marks.nth(i).locator('circle').last();
        await point.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
        const box = await point.boundingBox();
        const x = box.x + box.width/2, y = box.y + box.height/2;
        assert(x > 0 && x < width && y > 0);
        if (touch) await page.touchscreen.tap(x,y);
        else await page.mouse.click(x,y);
        await page.waitForFunction(({id,t}) => {
          const s = FishUploadWorkbench.state(), v = document.querySelector('#upload-video');
          return !v.seeking && Math.abs(v.currentTime-t)<.025 && s.currentFrameTime===t && s.dets[s.selected]?._tr?.id===id;
        },item,{timeout:5000}).catch(async err => {
          console.error('Missed mark',width,kind,view,item,x,y,await readout.innerText());
          throw err;
        });
        const details = await readout.innerText();
        assert(details.includes('E'+item.id) && details.includes(item.value.toFixed(1)),details);
        if (kind === 'weight' && item.id === 4) assert.match(details,/56\.0.*132\.3/s);
        if (kind === 'length' && item.id === 9) assert.match(details,/14\.5.*16\.2/s);
        if (process.argv[3] && view === 'focused' && ((kind==='weight' && item.id===4) || (kind==='length' && item.id===9))) {
          await page.locator('#uw-timeline-panel').screenshot({path:path.join(process.argv[3],kind+'-'+width+'.png')});
        }
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    await activate(zoom);
    const last = clip.frames.at(-1);
    await activate(strip.last());
    await page.waitForFunction(t => FishUploadWorkbench.state().currentFrameTime === t,last.t,{timeout:5000});
    assert.doesNotMatch(await readout.innerText(), /86\.1 g|17\.1 cm/);
    console.log(width, kind, expected[kind].length * 2, 'point selections, zoom and missing frame passed');
  }
  await activate(mode('detections'));
  assert.deepEqual(await counts(),before);
  assert.equal(mediaRequests.length,1,'all video seeks reuse the downloaded and verified clip');
  assert.deepEqual(errors,[]);
  await page.close();
}
(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    for (const width of [1440,390,320]) await check(browser,width);
  } finally { await browser.close(); }
})().catch(e => { console.error(e);process.exitCode=1; });
