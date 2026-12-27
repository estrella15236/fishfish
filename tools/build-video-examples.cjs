// Build the demo recordings from real browser inference on the local site.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const {useLabVideoFixture} = require('./lab-video-fixture.cjs');
(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const requested = process.argv.slice(2);
    for (const name of requested.length ? requested : ['conveyor','trawl','tank']) {
      const page = await browser.newPage();
      page.on('pageerror', e => {throw e;});
      await page.route('**/video-examples/**', r => r.abort());
      if (name === 'lab') await useLabVideoFixture(page);
      await page.goto((process.env.FISHLEDGER_BASE || 'http://127.0.0.1:8188/fishfish/') + 'upload.html?examples&from=fishvis');
      const button = page.locator(`[data-example=${name}]`);
      const clip = await button.getAttribute('data-clip');
      const hash = createHash('sha256').update(fs.readFileSync(path.join(__dirname,'..',clip))).digest('hex');
      if (name === 'tank') {
        // Use the audited detector boxes from the Count task on its exact original video.
        const scene = require('../assets/demo-videos/griidc-scene.json');
        const evidence = require('../validation/fishledger/v2/griidc-counts-v2.json');
        const tracks = require('../validation/fishledger/v2/griidc-tracks-24fps.json');
        assert.equal(tracks.sourceSha256,hash);
        const frames = scene.frames.map(({t,count,fishes},i) => {
          assert.equal(count,fishes.length);
          assert.equal(t,i);
          return {t,n:count,dets:fishes.map(({bbox:[l,t,r,b],score})=>({
            x1:l*tracks.width,y1:t*tracks.height,x2:r*tracks.width,y2:b*tracks.height,score,track:-1
          }))};
        });
        const run = {inputSha256:'sha256:'+hash,modelDomain:'general',captureProfileId:'general-upload',
          policyVersion:'r6-whole-clip-v1',analysisComplete:true,framesProcessed:frames.length,
          framesPlanned:frames.length,fullVideoDurationSec:tracks.frames/tracks.fps,
          samplingPolicy:'GRIIDC Count · one sample per second from 0 s',
          detectorEvidence:scene.countsSource,detectorSettings:evidence.parameters};
        fs.writeFileSync(path.resolve(__dirname,'../assets/video-examples/tank.json'),
          JSON.stringify({frames,tracks:[],entities:[],summary:null,run})+'\n');
        console.log('tank',frames.map(f=>f.n));
        await page.close();
        continue;
      }
      await button.click();
      await page.click('#uw-detect');
      const progress = setInterval(async()=>console.log(name,await page.locator('#uw-status').innerText().catch(()=>'')),15000);
      progress.unref();
      await page.waitForFunction(() => !window.FishUploadWorkbench.state().busy,null,{timeout:900000});
      clearInterval(progress);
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
      assert.equal(record.frames.length,record.run.framesPlanned);
      console.log(name, record.frames.map(f=>f.n), 'lengths', record.tracks.flatMap(t=>t.observations).filter(o=>o.lenPx>0).length);
      assert(record.frames.some(f=>f.n>0), 'no detections');
      console.log(name, data.length, record.entities.length);
      const dir = path.resolve(__dirname,'../assets/video-examples');
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,name+'.json'),data+'\n');
      await page.close();
    }
  } finally {await browser.close();}
})().catch(e => {console.error(e);process.exitCode=1;});
