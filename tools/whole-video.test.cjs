// Run with the local preview server, or pass the published /fishfish/ URL.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const {useLabVideoFixture} = require('./lab-video-fixture.cjs');
const base = process.argv[2] || 'http://127.0.0.1:8031/fishfish/';
const mode = process.argv[3] || 'trawl';

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1366,height:768}, hasTouch:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => { if (r.status() >= 400) console.warn(r.status(),r.url()); });
    if (mode === 'lab') await useLabVideoFixture(page);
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
        windows:Math.min(24, Math.ceil((s.run?.framesPlanned ?? s.frames.length) / 3)),
        points:document.querySelectorAll('#uw-timeline [data-count-observation]').length};
    });
    console.log(info);
    assert(info.points > 1 && info.points === info.frames);
    assert.equal(info.saved, mode !== 'file');
    assert(info.first < info.duration*.15 && info.last > info.duration*.85);
    const timelineMode = name => page.locator(`[data-timeline-mode="${name}"]`);
    const timelineLayout = () => page.locator('#uw-timeline svg').evaluate(svg => {
      const bounds = svg.getBoundingClientRect();
      const labels = [...svg.querySelectorAll('text')];
      const boxes = labels.map(label => label.getBoundingClientRect());
      const pad = .25;
      return {
        fit: boxes.every(box => box.left >= bounds.left - pad && box.top >= bounds.top - pad &&
          box.right <= bounds.right + pad && box.bottom <= bounds.bottom + pad),
        overlap: boxes.some((a, i) => boxes.slice(i + 1).some(b =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > pad &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > pad)),
        readable: labels.every(label => parseFloat(getComputedStyle(label).fontSize) * svg.getScreenCTM().a >= 10),
        ticks: labels.filter(label => (label.style.textAnchor || label.getAttribute('text-anchor')) === 'middle' &&
          /^\d+(?:\.\d+)?$/.test(label.textContent)).map(label => Number(label.textContent)),
      };
    });
    const expectedTicks = await page.evaluate(() => FishLedgerCharts.uploadTimeTicks(document.querySelector('#upload-video').duration));
    assert.deepEqual(await page.evaluate(() => [10.023, 15.041, .36].map(FishLedgerCharts.uploadTimeTicks)),
      [[0, 2, 4, 6, 8, 10], [0, 5, 10, 15], [0, .1, .2, .3]]);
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
      const v = document.querySelector('#upload-video');
      return !v.seeking && Math.abs(v.currentTime - time) < .025 &&
        s.dets[s.selected]?._tr?.id === fish && Math.abs(s.currentFrameTime - time) < .025;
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
      assert.match(await row('length', 9).getAttribute('aria-label'), /Observed range 145\.4–161\.8 mm across 4 frames.*crop edge/);
      assert.equal(await row('length', 9).locator('.plotValue').innerText(), '≈ 170.7 mm');
      assert.match(await page.locator('#uw-length-plot > .rangeNote').innerText(), /Fish E9.*outline touched the crop edge/);
      const aligned = await page.locator('.fishResultPlot .plotInterval').evaluateAll(lines => lines.every(line => {
        const range = line.getBoundingClientRect(), point = line.nextElementSibling.getBoundingClientRect();
        return Math.abs((range.top + range.bottom) / 2 - (point.top + point.bottom) / 2) < .1;
      }));
      assert(aligned, 'reported points and ranges share a center line');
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
      assert.match(await page.innerText('#uw-result-length'), /170\.7 mm.*145\.4–161\.8 mm across 4 other frames/);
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
      const points = page.locator('#uw-timeline [data-measurement-id]');
      const point = (frame, track) => page.locator(`#uw-timeline [data-measurement-id="${frame}:${track}"]`);
      const details = page.locator('[data-measurement-details]');
      const frameStrip = page.locator('#uw-timeline [data-timeline-frame]');
      assert.equal(await points.count(), 12);
      assert.equal(await frameStrip.count(), 20);
      const [e1, e9] = [point(2, 0), point(2, 8)];
      await e1.press('Enter');
      await waitForSelection(1, 1.25);
      assert.match(await details.innerText(), /Fish E1 · 1\.25 s/);
      await e9.press('Space');
      await waitForSelection(9, 1.25);
      assert.equal(await e1.getAttribute('aria-pressed'), 'false');
      assert.equal(await e9.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await e9.evaluate(el => [Number(el.dataset.value), Number(el.dataset.low), Number(el.dataset.high)]),
        [pointMm, rangeMm.min, rangeMm.max]);
      assert.match(await details.innerText(), /Fish E9 · 1\.25 s · 170\.7 mm.*145\.4–161\.8 mm across 4 other frames.*crop edge/);
      await details.getByRole('button', {name:'Fish E1', exact:true}).click();
      await waitForSelection(1, 1.25);
      assert.equal(await e1.getAttribute('aria-pressed'), 'true');

      await timelineMode('weight').click();
      const weightMarks = await points.evaluateAll(rows => {
        const frames = window.FishUploadWorkbench.state().frames;
        return rows.map(({dataset}) => [frames[Number(dataset.chartId)].t, +dataset.value, +dataset.low, +dataset.high]);
      });
      assert.deepEqual(weightMarks.map(([time]) => time), [2.25, 2.75, 3.25, 4.25]);
      assert(Math.abs(weightMarks[0][1] - 211.1480993736553) < .0001);
      assert(weightMarks.every(([, value, low, high]) => low < value && value < high));
      const e4 = point(8, 3);
      await e4.scrollIntoViewIfNeeded();
      const e4Center = await e4.locator('circle').evaluate(dot => {
        const center = new DOMPoint(dot.cx.baseVal.value, dot.cy.baseVal.value).matrixTransform(dot.getScreenCTM());
        return {x:center.x,y:center.y};
      });
      await page.mouse.click(e4Center.x, e4Center.y);
      await waitForSelection(4, 4.25);
      assert.equal(await e4.getAttribute('aria-pressed'), 'true');
      assert.match(await details.innerText(), /Fish E4 · 4\.25 s · 86\.1 g.*Nominal 90% prediction interval 56\.0–132\.3 g/);
      const e4Model = await page.evaluate(() => FishUploadWorkbench.exportPayload().entities.find(entity => entity.entityId === 'E4').mass);
      assert.deepEqual(weightMarks.at(-1).slice(1), [e4Model.g, e4Model.interval.lower, e4Model.interval.upper]);
      assert.equal(await page.locator('#uw-timeline [data-interval-for="8:3"] line').count(), 3);

      const zoom = page.locator('[data-timeline-zoom]');
      const domain = () => page.locator('#uw-timeline svg').evaluate(el => [Number(el.dataset.measurementFrom), Number(el.dataset.measurementTo)]);
      const focused = await domain();
      assert(focused[0] > 0 && focused[1] < info.duration);
      assert.equal(await zoom.innerText(), 'Full timeline');
      await zoom.click();
      assert.deepEqual(await domain(), [0, info.duration]);
      assert.equal(await zoom.innerText(), 'Zoom to data');
      assert.equal(await e4.getAttribute('aria-pressed'), 'true');
      await zoom.click();
      assert.deepEqual(await domain(), focused);

      await secondWeightRow.press('Enter');
      await waitForSelection(2, 2.25);
      assert.equal(await secondWeightRow.getAttribute('aria-pressed'), 'true');
      const missing = frameStrip.nth(19);
      assert.equal(await missing.getAttribute('data-has-value'), 'false');
      await missing.press('Enter');
      await checkTime(.975);
      assert.equal(await missing.getAttribute('aria-pressed'), 'true');
      assert.match(await details.innerText(), /No weight estimate at 9\.75 s/);
      assert.match(await page.locator('#uw-result-weight').innerText(), /Fish E2 across its track/);
      assert.equal(await secondWeightRow.getAttribute('aria-pressed'), 'true');
      await row('length', 1).press('Enter');
      await waitForSelection(1, 1.25);
      await missing.press('Space');
      await checkTime(.975);
      assert.equal(await row('length', 1).getAttribute('aria-pressed'), 'true');
      assert.match(await page.locator('#uw-entity-badge').innerText(),/Outside this frame/);
      assert(await firstLengthRow.evaluate(el => el.isConnected));
      await page.setViewportSize({width:390,height:940});
      await timelineMode('length').click();
      await e9.scrollIntoViewIfNeeded();
      const e9Center = await e9.locator('circle').evaluate(dot => {
        const center = new DOMPoint(dot.cx.baseVal.value, dot.cy.baseVal.value).matrixTransform(dot.getScreenCTM());
        return {x:center.x,y:center.y};
      });
      await page.touchscreen.tap(e9Center.x, e9Center.y);
      await waitForSelection(9, 1.25);
      await details.getByRole('button', {name:'Fish E1', exact:true}).tap();
      await waitForSelection(1, 1.25);
      await details.getByRole('button', {name:'Fish E9', exact:true}).tap();
      await waitForSelection(9, 1.25);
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
      await timelineMode('detections').click();
      assert.deepEqual(await timelineLayout(), {fit: true, overlap: false, readable: true, ticks: expectedTicks});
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
    }
    if (mode === 'lab') {
      assert(await timelineMode('weight').isDisabled());
      assert(await page.locator('#uw-result-weight').isHidden());
      assert(await timelineMode('length').isEnabled());
      await timelineMode('length').click();
      assert.match(await page.locator('#uw-timeline').innerText(), /px/);
      const pixelPoints = page.locator('[data-measurement-id]');
      assert.equal(await pixelPoints.count(), 8);
      assert.equal(await page.locator('#uw-length-plot .plotValue').innerText(), '≈ 156.4 px');
      assert.match(await page.locator('#uw-result-length').innerText(), /136\.2–170\.9 px across 8 frames.*Millimetres require a scale/);
      assert.match(await page.locator('#uw-length-plot button').getAttribute('aria-label'), /Median length 156\.4 px/);
      const range = await page.evaluate(() => FishUploadWorkbench.exportPayload().entities[0].observedLengthRange);
      assert.equal(range.mm, null);
      assert.deepEqual(range.px.frameTimesSec, [.5,1.5,2.5,3.5,4.5,5.5,6.5,7.5]);
      assert.equal(range.px.min, 136.23509092741122);
      assert.equal(range.px.max, 170.85666507338834);
      await pixelPoints.last().press('Enter');
      await checkTime(.9375);
      const pixelReading = await pixelPoints.last().getAttribute('data-value');
      assert.match(await page.locator('[data-measurement-details]').innerText(),
        new RegExp(`7\\.50 s · ${Number(pixelReading).toFixed(1)} px.*136\\.2–170\\.9 px across 8 frames`));
      assert.equal(await page.locator('#uw-length-plot button').count(), 1);
      // Exercise the single-reading case with the lab clip's first real observation.
      const initialValidity = await page.evaluate(() => {
        const observations = FishUploadWorkbench.state().entities[0].observations;
        const previous = observations.map(observation => observation.measureValid);
        observations.slice(1).forEach(observation => { observation.measureValid = false; });
        return previous;
      });
      try {
        await timelineMode('detections').click();
        await timelineMode('length').click();
        assert.equal(await pixelPoints.count(), 1);
        assert.equal(await pixelPoints.first().getAttribute('data-low'), '');
        assert.equal(await pixelPoints.first().getAttribute('data-high'), '');
        assert.equal(await page.locator('[data-timeline-frame][data-has-value="false"]').count(), 7);
        await pixelPoints.first().press('Enter');
        await checkTime(.0625);
        assert.match(await page.locator('[data-measurement-details]').innerText(), /at least two valid frames/);
      } finally {
        await page.evaluate(validity => {
          FishUploadWorkbench.state().entities[0].observations.forEach((observation, index) => {
            observation.measureValid = validity[index];
          });
        }, initialValidity);
        await timelineMode('detections').click();
        await timelineMode('length').click();
      }
      assert.equal(await pixelPoints.count(), 8);
    }
    if (process.env.PREVIEW_PNG) await page.screenshot({path:process.env.PREVIEW_PNG,fullPage:true});
    for (const width of [1600,1366,1121,1024,750,390,320]) {
      await page.setViewportSize({width,height:800});
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow at '+width);
      for (const chart of ['detections', 'length', 'weight']) {
        const tab = timelineMode(chart);
        if (await tab.isDisabled()) continue;
        if (await tab.getAttribute('aria-pressed') !== 'true') await tab.click();
        const layout = await timelineLayout();
        assert(layout.fit && !layout.overlap && layout.readable, `${chart} axis at ${width} px: ${JSON.stringify(layout)}`);
        if (chart === 'detections') {
          assert.deepEqual(layout.ticks, expectedTicks);
          assert.match(await page.locator('#uw-tl-help').innerText(), new RegExp(`^${info.windows} time windows?`));
        } else {
          assert.match(await page.locator('#uw-tl-help').innerText(), chart === 'weight' ? /Coverage has not been verified/ : /shortest and longest valid lengths/);
        }
      }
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
