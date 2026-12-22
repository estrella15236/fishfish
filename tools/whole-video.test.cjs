// Run with the local preview server, or pass the published /fishfish/ URL.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const base = process.argv[2] || 'http://127.0.0.1:8031/fishfish/';
const mode = process.argv[3] || 'trawl';

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1366,height:768}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => { if (r.status() >= 400) console.warn(r.status(),r.url()); });
    await page.goto(new URL('upload.html?examples&from=fishvis',base).href, {timeout:90000});
    assert.equal(await page.locator('#uw-analysis-scope:visible').count(),0);
    if (mode === 'file') {
      await page.setInputFiles('#uw-file',path.join(__dirname,'../assets/demo-videos/fishvis-multispecies-10s.mp4'));
    } else {
      await page.locator(`[data-example="${mode}"]`).click();
    }
    const start = Date.now();
    await page.locator('#uw-detect').click();
    await page.waitForFunction(() => !window.FishUploadWorkbench.state().busy,null,{timeout:300000});
    console.log(mode,Date.now()-start,await page.locator('#uw-status').innerText(),errors);
    const info = await page.evaluate(() => {
      const s = window.FishUploadWorkbench.state();
      return {frames:s.frames.length, first:s.frames[0]?.t,last:s.frames.at(-1)?.t,
        duration:document.querySelector('#upload-video').duration,saved:!!s.run?.precomputed,
        points:document.querySelectorAll('#uw-timeline [data-count-observation]').length};
    });
    console.log(info);
    assert(info.points > 1 && info.points === info.frames);
    assert.equal(info.saved, mode !== 'file');
    assert(info.first < info.duration*.15 && info.last > info.duration*.85);
    const timelineMode = name => page.locator(`[data-timeline-mode="${name}"]`);
    assert.equal(await timelineMode('detections').getAttribute('aria-pressed'), 'true');
    if (mode === 'trawl' || mode === 'tank') {
      assert(await timelineMode('length').isDisabled());
      assert(await timelineMode('weight').isDisabled());
      assert.match(await page.locator('#uw-tl-unavailable').innerText(), /detection counts only/);
      assert.equal(await page.locator('[data-fish-result]').count(), 0);
    }
    const slider = await page.locator('#uw-scrub').boundingBox();
    await page.mouse.move(slider.x+slider.width*.2,slider.y+slider.height/2);
    await page.mouse.down();
    await page.mouse.move(slider.x+slider.width*.72,slider.y+slider.height/2,{steps:15});
    await page.mouse.up();
    const checkTime = fraction => page.waitForFunction(f => {
      const s = window.FishUploadWorkbench.state(), v = document.querySelector('#upload-video');
      return !v.seeking && Math.abs(v.currentTime/v.duration-f)<.10 &&
        s.frames.some(frame => Math.abs(frame.t-v.currentTime)<.025 && frame.dets.length && frame.dets === s.dets);
    },fraction,{timeout:8000});
    await checkTime(.72);
    await page.locator('#uw-timeline [data-chart-id="1"]').press('Enter');
    await checkTime(1.5/info.frames);
    if (mode === 'conveyor') {
      const row = (kind, fish) => page.locator(`#uw-${kind}-plot button`).filter({hasText:new RegExp(`Fish E${fish}\\b`)});
      const waitForSelection = (fish, time) => page.waitForFunction(({fish, time}) => {
        const s = window.FishUploadWorkbench.state();
        return s.dets[s.selected]?._tr?.id === fish && Math.abs(s.currentFrameTime - time) < .025;
      }, {fish, time}, {timeout:8000});
      const lengthRows = page.locator('#uw-length-plot button');
      const weightRows = page.locator('#uw-weight-plot button');
      assert.equal(await lengthRows.count(), 12);
      assert.equal(await weightRows.count(), 4);
      const lengthEvidence = await page.evaluate(() => {
        const state = FishUploadWorkbench.state();
        const exported = FishUploadWorkbench.exportPayload();
        const e9 = exported.entities.find(entity => entity.entityId === 'E9');
        return {source: exported.run.lengthRangeSource, ranges: document.querySelectorAll('#uw-length-plot .plotInterval').length,
          e9: {pointMm: e9.length.mm, originalTimes: e9.measurementFrameTimes, rangeMm: e9.observedLengthRange.mm},
          supplementTimes: state.entities.find(track => track.id === 9).lengthRangeObservations?.map(obs => obs.t)};
      });
      assert(lengthEvidence.source && lengthEvidence.ranges > 0, 'conveyor has recorded repeat measurements');
      assert.equal(lengthEvidence.e9.pointMm, 170.72334829766305);
      assert.deepEqual(lengthEvidence.e9.originalTimes, [1.25]);
      const {rangeMm, pointMm} = lengthEvidence.e9;
      assert.deepEqual(rangeMm.frameTimesSec, [3.75,5.75,7.75,9.75]);
      assert.deepEqual(rangeMm.frameTimesSec, lengthEvidence.supplementTimes);
      assert(rangeMm.max < pointMm);
      assert.match(await row('length', 9).getAttribute('aria-label'), /Observed range 14\.5–16\.2 cm across 4 frames.*crop edge/);
      const firstLengthRow = await lengthRows.first().elementHandle();
      const secondWeightRow = row('weight', 2);
      await row('length', 3).press('Enter');
      await waitForSelection(3, 1.75);
      assert.equal(await row('length', 3).getAttribute('aria-pressed'), 'true');
      await secondWeightRow.press('Enter');
      await waitForSelection(2, 2.25);
      assert.equal(await secondWeightRow.getAttribute('aria-pressed'), 'true');
      assert.equal(await row('length', 2).getAttribute('aria-pressed'), 'true');
      assert(await secondWeightRow.evaluate(el => document.activeElement === el));
      assert.match(await page.locator('#uw-result-weight').innerText(),/211\.1 g/);
      const burst = await page.evaluate(() => {
        const button = (plot, fish) => [...document.querySelectorAll(`#uw-${plot}-plot button`)]
          .find(el => el.firstElementChild.textContent === `Fish E${fish}`);
        button('weight', 7).click();
        button('length', 4).click();
        button('weight', 4).click();
        const state = FishUploadWorkbench.state();
        return {committed:state.dets[state.selected]._tr.id, time:state.currentFrameTime,
          pending7:button('weight', 7).hasAttribute('data-seeking'),
          pending4:button('weight', 4).hasAttribute('data-seeking'),
          live:document.querySelector('#uw-seek-status').textContent};
      });
      assert.deepEqual(burst, {committed:2, time:2.25, pending7:false, pending4:true, live:'Opening Fish E4…'});
      await waitForSelection(4, 4.25);
      assert.equal(await page.locator('.resultOverview [data-seeking]').count(), 0);
      await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#uw-length-plot button')];
        for (const fish of ['Fish E1', 'Fish E9']) rows.find(row => row.firstElementChild.firstChild.textContent === fish).click();
      });
      await waitForSelection(9, 1.25);
      assert.match(await page.innerText('#uw-gate'), /crop edge/);
      await secondWeightRow.press('Enter');
      await waitForSelection(2, 2.25);

      for (const kind of ['length', 'weight']) {
        for (const [from, to, time] of [[2, 7, 3.25], [7, 4, 4.25], [4, 7, 3.25]]) {
          const duringSeek = page.evaluate(() => new Promise(resolve => {
            document.querySelector('#upload-video').addEventListener('seeking', () => {
              const s = window.FishUploadWorkbench.state();
              resolve({fish: s.dets[s.selected]?._tr?.id, time: s.currentFrameTime});
            }, {once:true});
          }));
          await row(kind, to).press('Enter');
          assert.deepEqual(await duringSeek, {fish: from, time: from === 2 ? 2.25 : from === 4 ? 4.25 : 3.25});
          await waitForSelection(to, time);
        }
        await secondWeightRow.press('Enter');
        await waitForSelection(2, 2.25);
      }

      await timelineMode('length').click();
      const lengthBins = await page.locator('[data-measurement-bin]').evaluateAll(rows => rows.map(row => ({
        n: Number(row.dataset.values), min: Number(row.dataset.min),
        mean: Number(row.dataset.mean), max: Number(row.dataset.max)
      })));
      assert.equal(lengthBins.reduce((sum, bin) => sum + bin.n, 0), 12);
      assert(lengthBins.some(bin => bin.min < bin.mean && bin.mean < bin.max));
      await timelineMode('weight').click();
      const weightMarks = await page.locator('[data-measurement-observation][data-missing="false"]').evaluateAll(rows => {
        const frames = window.FishUploadWorkbench.state().frames;
        return rows.map(row => [frames[Number(row.parentElement.dataset.chartId)].t, +row.dataset.measurementObservation]);
      });
      assert.deepEqual(weightMarks.map(([time]) => time), [2.25, 2.75, 3.25, 4.25]);
      assert(Math.abs(weightMarks[0][1] - 211.1480993736553) < .0001);
      assert.equal(await secondWeightRow.getAttribute('aria-pressed'), 'true');
      const missing = page.locator('#uw-timeline [data-chart-id="19"]');
      assert.equal(await missing.locator('[data-missing]').getAttribute('data-missing'), 'true');
      await missing.press('Enter');
      await checkTime(.975);
      assert.equal(await secondWeightRow.getAttribute('aria-pressed'), 'true');
      await row('length', 1).press('Enter');
      await waitForSelection(1, 1.25);
      await missing.press('Space');
      await checkTime(.975);
      assert.equal(await row('length', 1).getAttribute('aria-pressed'), 'true');
      assert.match(await page.locator('#uw-entity-badge').innerText(),/Outside this frame/);
      assert(await firstLengthRow.evaluate(el => el.isConnected));
      await page.setViewportSize({width:390,height:940});
      await row('length', 4).press('Enter');
      await waitForSelection(4, 4.25);
      await row('length', 4).scrollIntoViewIfNeeded();
      await page.evaluate(() => {
        const plot = document.querySelector('#uw-length-plot .fishResultPlot');
        const row = [...plot.querySelectorAll('button')].find(button => button.textContent.includes('Fish E4'));
        plot.scrollTop += row.getBoundingClientRect().top - plot.getBoundingClientRect().top;
      });
      const plotPosition = () => page.evaluate(() => ({
        y: scrollY, top: document.querySelector('#uw-length-plot .fishResultPlot').getBoundingClientRect().top
      }));
      const beforeMobileSwitch = await plotPosition();
      const mobileButton = await row('length', 7).boundingBox();
      await page.mouse.click(mobileButton.x + mobileButton.width / 2, mobileButton.y + mobileButton.height / 2);
      await waitForSelection(7, 3.25);
      assert.deepEqual(await plotPosition(), beforeMobileSwitch);
      await page.setViewportSize({width:320,height:800});
      const labelsFit = await page.locator('#uw-timeline svg').evaluate(svg => [...svg.querySelectorAll('text')].every(label => {
        const box = label.getBBox(), view = svg.viewBox.baseVal;
        return box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height;
      }));
      assert(labelsFit, 'measurement chart labels fit at 320 px');
      const nearDot = page.locator('#uw-timeline [data-chart-id="4"] circle');
      await nearDot.scrollIntoViewIfNeeded();
      const near = await nearDot.evaluate(dot => {
        const center = new DOMPoint(dot.cx.baseVal.value, dot.cy.baseVal.value).matrixTransform(dot.getScreenCTM());
        const y = center.y + 12;
        return {x:center.x,y,hit:!!document.elementFromPoint(center.x,y)?.closest('[data-chart-id]')};
      });
      assert.equal(near.hit,false,'test click lands outside the small SVG hit rectangle');
      await page.mouse.click(near.x,near.y);
      await checkTime(.225);
      assert.equal(await nearDot.evaluate(dot => dot.parentElement.getAttribute('aria-pressed')), 'true');
      await page.setViewportSize({width:1366,height:768});
      await timelineMode('detections').click();
    }
    if (mode === 'lab') {
      assert(await timelineMode('weight').isDisabled());
      assert(await page.locator('#uw-result-weight').isHidden());
      assert(await timelineMode('length').isEnabled());
      await timelineMode('length').click();
      assert.match(await page.locator('#uw-timeline').innerText(), /px/);
      assert.equal(await page.locator('[data-measurement-observation][data-missing="false"]').count(), 8);
      assert.match(await page.locator('#uw-length-plot').innerText(), /136\.2–170\.9 px/);
      assert.match(await page.locator('#uw-result-length').innerText(), /8 frames.*Centimetres require a scale/);
      assert.match(await page.locator('#uw-length-plot button').getAttribute('aria-label'), /Median length 156\.4 px/);
      const range = await page.evaluate(() => FishUploadWorkbench.exportPayload().entities[0].observedLengthRange);
      assert.equal(range.mm, null);
      assert.deepEqual(range.px.frameTimesSec, [.5,1.5,2.5,3.5,4.5,5.5,6.5,7.5]);
      assert.equal(range.px.min, 136.23509092741122);
      assert.equal(range.px.max, 170.85666507338834);
      assert.equal(await page.locator('#uw-length-plot button').count(), 1);
    }
    if (process.env.PREVIEW_PNG) await page.screenshot({path:process.env.PREVIEW_PNG,fullPage:true});
    for (const width of [1366,1024,750,390,320]) {
      await page.setViewportSize({width,height:800});
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow at '+width);
    }
    if (mode === 'conveyor') {
      await page.locator('[data-example="trawl"]').click();
      assert(await page.locator('#uw-timeline-panel').isHidden());
      assert.equal(await page.locator('[data-fish-result]').count(), 0);
    }
    assert.deepEqual(errors,[]);
    console.log('Whole clip, drag, point selection and widths passed');
  } finally { await browser.close(); }
})().catch(e => {console.error(e);process.exitCode=1;});
