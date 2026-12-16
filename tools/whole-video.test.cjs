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
      await page.locator(mode === 'trawl' ? '[data-count-only]' : '[data-clip]:not([data-count-only])').click();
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
      await page.locator('#uw-weight-plot button').filter({hasText:/Fish E2\b/}).click();
      await page.waitForFunction(() => {
        const s = window.FishUploadWorkbench.state();
        return s.dets[s.selected]?._tr?.id === 2 && Math.abs(s.currentFrameTime-2.25)<.025;
      },null,{timeout:8000});
      assert.match(await page.locator('#uw-result-weight').innerText(),/211\.1 g/);
    }
    if (process.env.PREVIEW_PNG) await page.screenshot({path:process.env.PREVIEW_PNG,fullPage:true});
    for (const width of [1366,1024,750,390,320]) {
      await page.setViewportSize({width,height:800});
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow at '+width);
    }
    assert.deepEqual(errors,[]);
    console.log('Whole clip, drag, point selection and widths passed');
  } finally { await browser.close(); }
})().catch(e => {console.error(e);process.exitCode=1;});
