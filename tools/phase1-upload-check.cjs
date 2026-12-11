/* Phase 1 upload regression run on a known development clip.
 * Run: node site/tools/phase1-upload-check.cjs D:/path/to/upload-test.mp4
 * The clip is bound to its capture profile by content hash (capture-manifest).
 * Writes validation/phase1/upload-check.json + upload-export.json.
 */
const path = require('path');
function loadPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_PATH) candidates.push(process.env.PLAYWRIGHT_PATH);
  candidates.push(path.resolve(__dirname, '..', '..', 'notes', 'test-tools', 'node_modules', 'playwright'));
  candidates.push('playwright');
  for (const c of candidates) { try { return require(c); } catch (e) {} }
  throw new Error('playwright not found; set PLAYWRIGHT_PATH');
}
const { chromium } = loadPlaywright();
const fs = require('fs');

const fileArg = process.argv[2];
if (!fileArg) { console.error('usage: phase1-upload-check.cjs <video>'); process.exit(2); }
const videoPath = path.resolve(fileArg);
const base = (process.argv[3] || 'http://127.0.0.1:8010/').replace(/\/?$/, '/');
const outDir = path.resolve(__dirname, '..', 'validation', 'phase1');
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(base + 'index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.FishUploadWorkbench && window.FishUploadWorkbench.loadFromUrl, null, { timeout: 60000 });
  // let the homepage's own sample finish loading before replacing it
  await page.waitForFunction(() => /fishvis|griidc/.test(document.querySelector('#uw-title').textContent), null, { timeout: 90000 });
  await page.waitForTimeout(800);
  await page.setInputFiles('#uw-file', videoPath);
  await page.waitForFunction(name => {
    const t = document.querySelector('#uw-title');
    const s = window.FishUploadWorkbench && window.FishUploadWorkbench.state();
    return t && t.textContent.includes(name) && s && s.capture;
  }, path.basename(videoPath), { timeout: 120000 });
  const binding = await page.evaluate(() => ({
    capture: window.FishUploadWorkbench.state().capture,
    domain: document.querySelector('#uw-domain').value,
    dimensions: [document.querySelector('#upload-canvas').width, document.querySelector('#upload-canvas').height]
  }));
  const run0 = await page.evaluate(() => window.FishUploadWorkbench.state().run && window.FishUploadWorkbench.state().run.runId);
  const t0 = Date.now();
  await page.click('#uw-analyze');
  await page.waitForFunction(old => {
    const S = window.FishUploadWorkbench.state();
    return S && !S.busy && S.run && S.run.runId !== old;
  }, run0, { timeout: 480000 });
  const coldSec = (Date.now() - t0) / 1000;
  const run1 = await page.evaluate(() => window.FishUploadWorkbench.state().run.runId);
  const t1 = Date.now();
  await page.click('#uw-analyze');
  await page.waitForFunction(old => {
    const S = window.FishUploadWorkbench.state();
    return S && !S.busy && S.run && S.run.runId !== old;
  }, run1, { timeout: 480000 });
  const warmSec = (Date.now() - t1) / 1000;
  const elapsed = warmSec;
  const out = await page.evaluate(() => {
    const W = window.FishUploadWorkbench;
    return {
      status: document.querySelector('#uw-status').textContent,
      speciesStatus: document.querySelector('#uw-species-status').textContent,
      summary: W.summary(), run: W.state().run, capture: W.state().capture,
      payload: W.exportPayload(),
      observationsByEntity: W.state().entities.map(tr => ({
        entityId: 'E' + tr.id,
        trackletIds: tr.trackletIds.slice(),
        observations: tr.observations.map(o => ({
          t: o.t, x1: o.d.x1, y1: o.d.y1, x2: o.d.x2, y2: o.d.y2,
          detValid: !!o.detValid, measureValid: o.measureValid !== false,
          lenMm: o.lenMm != null ? o.lenMm : null }))
      })),
      table: document.querySelector('#uw-entity-table').innerText
    };
  });
  const ents = out.payload.entities || [];
  const obsMap = new Map((out.observationsByEntity || []).map(x => [x.entityId, x]));
  const report = {
    target: base, file: path.basename(videoPath), elapsedSec: Math.round(elapsed * 10) / 10,
    coldRunSec: Math.round(coldSec * 10) / 10, warmRunSec: Math.round(warmSec * 10) / 10,
    binding, status: out.status, speciesStatus: out.speciesStatus,
    summary: out.summary, run: out.run, capture: out.capture,
    entities: ents.map(e => ({
      entityId: e.entityId, species: e.scientificName, speciesDecision: e.speciesDecision,
      identityStatus: e.identityStatus, detectionValid: e.detectionValid,
      bestFrameTime: e.evidence.bestFrameTime, validFrameTimes: e.evidence.validFrameTimes,
      measurementFrameTimes: e.evidence.measurementFrameTimes,
      speciesFrameTimes: e.evidence.speciesFrameTimes,
      rejectedFrames: e.evidence.rejectedFrames,
      lengthMm: e.measurement.lengthMm, weightG: e.measurement.weightG,
      weightStatus: e.measurement.weightStatus, interval: e.measurement.interval,
      reasons: e.measurement.reasons, trackletIds: e.trackIds, mergedFrom: e.mergedFrom,
      observations: (obsMap.get(e.entityId) || {}).observations || []
    })),
    pageErrors: errs
  };
  fs.writeFileSync(path.join(outDir, 'upload-check.json'), JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, 'upload-export.json'), JSON.stringify(out.payload, null, 2), 'utf8');
  console.log(JSON.stringify({ elapsedSec: report.elapsedSec, summary: report.summary, speciesStatus: report.speciesStatus }, null, 2));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
