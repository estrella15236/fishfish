// Build the two demo recordings from real browser inference on the local site.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    for (const name of ['conveyor','trawl']) {
      const page = await browser.newPage();
      page.on('pageerror', e => {throw e;});
      await page.route('**/video-examples/**', r => r.abort());
      await page.goto('http://127.0.0.1:8031/fishfish/upload.html?examples&from=fishvis');
      const button = page.locator(name === 'trawl' ? '[data-count-only]' : '[data-clip]:not([data-count-only])');
      const clip = await button.getAttribute('data-clip');
      const hash = createHash('sha256').update(fs.readFileSync(path.join(__dirname,'..',clip))).digest('hex');
      await button.click();
      await page.click('#uw-detect');
      await page.waitForFunction(() => !window.FishUploadWorkbench.state().busy,null,{timeout:360000});
      console.log(name, await page.locator('#uw-status').innerText());
      const data = await page.evaluate(() => {
        const s = window.FishUploadWorkbench.state();
        if (!s.analysisComplete || s.classifierError || s.run?.precomputed) throw Error('Incomplete live analysis');
        const detections = s.frames.flatMap(f => f.dets);
        const tracks = [...new Set([...s.entities,...detections.map(d => d._tr).filter(Boolean)])];
        const id = d => {
          const i = detections.indexOf(d);
          if (i < 0) throw Error('Missing detection');
          return i;
        };
        const frames = s.frames.map(f => ({...f,dets:f.dets.map(({_frameDets,_tr,mask,...d}) => {
          const edges = [];
          if (mask) {
            for (let i=0;i<mask.length;i++) if (mask[i] !== (mask[i-1] || 0)) edges.push(i);
            if (edges.length % 2) edges.push(mask.length);
          }
          return {...d,track:tracks.indexOf(_tr),edges:mask ? edges : undefined};
        })}));
        return JSON.stringify({frames,run:s.run,summary:s.summary,
          entities:s.entities.map(t => tracks.indexOf(t)),
          tracks:tracks.map(t => ({...t,box:id(t.box),best:t.best && {...t.best,box:id(t.best.box)},
            observations:t.observations.map(o => ({...o,d:id(o.d),profile:undefined}))}))});
      });
      const record = JSON.parse(data);
      assert.equal(record.run.inputSha256,'sha256:'+hash);
      assert.equal(record.frames.length,name === 'trawl' ? 10 : 20);
      console.log(name, data.length, record.entities.length);
      const dir = path.resolve(__dirname,'../assets/video-examples');
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,name+'.json'),data+'\n');
      await page.close();
    }
  } finally {await browser.close();}
})().catch(e => {console.error(e);process.exitCode=1;});
