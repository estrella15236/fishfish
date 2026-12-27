const {chromium}=require('../../notes/test-tools/node_modules/playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {useLabVideoFixture}=require('./lab-video-fixture.cjs');
const base=process.argv[2]||'http://127.0.0.1:8188/fishfish/';
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
 const p=await browser.newPage({viewport:{width:1366,height:800}});
 const errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 await useLabVideoFixture(p);
 await p.goto(base+'upload.html');
 const read=()=>p.evaluate(()=>{
   const s=FishUploadWorkbench.state(),x=FishUploadWorkbench.exportPayload();
   return {domain:document.querySelector('#uw-domain').value,matched:s.capture?.matched,measuring:s.measuring,pts:s.manual.length,cal:x.calibration,cm:x.entities.map(e=>e.length.mm),px:x.entities.map(e=>e.length.px),mass:x.entities.map(e=>e.mass.g),status:document.querySelector('#uw-status').textContent,weightVisible:!!document.querySelector('#uw-result-weight').offsetWidth,overflow:document.documentElement.scrollWidth-innerWidth}
 });
 const ready=()=>p.waitForFunction(()=>FishUploadWorkbench.state().ready);
 const choose=async id=>{await p.click('[data-example='+id+']');await ready()};
 const apply=async()=>{
   await p.click('#uw-manual-start');
   assert(await p.isDisabled('#uw-detect'));
   const c=p.locator('#upload-canvas');
   await c.click({position:{x:55,y:55}});
   await c.click({position:{x:55,y:55}});
   assert.equal((await read()).pts,1);
   await c.click({position:{x:150,y:55}});
   assert.equal((await read()).pts,2);
   await p.fill('#uw-mm','0');await p.click('#uw-apply');
   assert.equal((await read()).measuring,true);
   await p.fill('#uw-mm','100');await p.click('#uw-apply');
   const r=await read();
   console.log('manual',r);
   assert.equal(r.cal.source,'manual');
   assert(r.cal.mmPerPx>0 && r.cal.points.length===2);
   assert.equal(r.overflow,0);
   return r;
 };
 assert.equal(await p.locator('select#uw-domain,select#uw-scale-mode').count(),0);
 await choose('conveyor');
 assert.equal((await read()).cal.source,'fixed_view_model');
 assert(await p.isHidden('#uw-manual-start'));
 const file=fs.readFileSync('assets/demo-videos/fishvis-multispecies-10s.mp4');
 await p.setInputFiles('#uw-file',{name:'different-name.mp4',mimeType:'video/mp4',buffer:file});
 await ready();assert.equal((await read()).domain,'fishvis');
 await p.setInputFiles('#uw-file',{name:'fishvis-multispecies-10s.mp4',mimeType:'video/mp4',buffer:Buffer.concat([file,Buffer.of(0)])});
 await ready();assert.equal((await read()).domain,'general');assert.equal((await read()).cal.source,'none');
 await p.click('#uw-manual-start');await p.keyboard.press('Escape');
 assert.equal((await read()).measuring,false);
 await apply();await choose('trawl');assert.equal((await read()).cal.source,'none');
 await p.setViewportSize({width:320,height:800});
 await p.setInputFiles('#uw-file','assets/fdwe/test-samples/2021_02_25_den_helder_1006_rgb.jpg');
 await ready();assert.equal((await read()).domain,'general');
 await apply();await p.click('#uw-clear-distance');assert.equal((await read()).cal.source,'none');
 {
   assert(fs.existsSync('assets/video-examples/lab.json'));
   await choose('lab');await p.click('#uw-detect');
   await p.waitForFunction(()=>!FishUploadWorkbench.state().busy);
   const a=await read();console.log('before',a);
   assert(a.px.some(v=>v>0)&&a.cm.every(v=>v==null)&&!a.weightVisible);
   const result=await p.evaluate(()=>({times:FishUploadWorkbench.exportPayload().entities[0].measurementFrameTimes, csv:FishUploadWorkbench.toCSV()}));
   assert.equal(result.times.length,8);
   assert.match(result.csv,/length_px/);
   assert.match(result.csv,/156\.433/);
   await p.click('[data-timeline-mode=length]');
   const b=await apply();
   assert(b.cm.some(v=>v>0)&&b.px.every((v,i)=>!v||Math.abs(v*b.cal.mmPerPx-b.cm[i])<.001));
   assert.match(await p.innerText('#uw-timeline'),/mm/);
   await p.click('#uw-clear-distance');const d=await read();
   assert(d.cm.every(v=>v==null)&&d.mass.every(v=>v==null)&&!d.weightVisible);
   assert.deepEqual(d.px,a.px);assert.match(await p.innerText('#uw-timeline'),/px/);
   await choose('conveyor');assert.equal((await read()).cal.source,'fixed_view_model');
 }
 assert.deepEqual(errors,[]);
 console.log('PASS automatic matching and two-point calibration');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
