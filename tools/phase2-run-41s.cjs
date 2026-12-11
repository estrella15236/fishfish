/* Phase 2A automatic run on the 41 s FishVIS window (source frames 760-1087).
 * The clip is unbound by content hash, so the FishVIS profile is selected
 * explicitly for this diagnostic input; this override is recorded.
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

const video = process.argv[2] || path.resolve(__dirname, '..', '..', '..', 'validation-data', 'fishvis', 'phase2', 'fishvis-b04-760-1087.webm');
const base = (process.argv[3] || 'http://127.0.0.1:8010/').replace(/\/?$/, '/');
const outPath = process.argv[4] || path.resolve(__dirname, '..', 'validation', 'phase2', 'run-41s.json');
const measureFrames = Math.max(1, Math.min(5, Number(process.argv[5]) || 1));
fs.mkdirSync(path.dirname(outPath), { recursive: true });

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(base + 'index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.FishUploadWorkbench && /fishvis|griidc/.test(document.querySelector('#uw-title').textContent), null, { timeout: 120000 });
  await page.waitForTimeout(800);
  await page.setInputFiles('#uw-file', path.resolve(video));
  await page.waitForFunction(name => document.querySelector('#uw-title').textContent.includes(name) && window.FishUploadWorkbench.state().capture, path.basename(video), { timeout: 180000 });
  // Explicit profile for this unbound diagnostic clip.
  await page.evaluate(n => { window.FISHFISH_MEASURE_FRAMES = n; }, measureFrames);
  const override = await page.evaluate(() => {
    const dom = document.querySelector('#uw-domain');
    dom.value = 'fishvis';
    dom.dispatchEvent(new Event('change'));
    const S = window.FishUploadWorkbench.state();
    S.capture = {
      source: 'explicit_profile_override', videoId: 'fishvis-b04-760-1087',
      profileId: 'fishvis-v102-rectified', profileDomain: 'fishvis', matched: false,
      note: '41 s diagnostic window; content hash is not in the public capture manifest'
    };
    return S.capture;
  });
  const t0 = Date.now();
  await page.evaluate(() => document.querySelector('#uw-analyze').click());
  await page.waitForFunction(() => {
    const S = window.FishUploadWorkbench.state();
    return S && !S.busy && S.run && /整段完成|整段分析失败/.test(document.querySelector('#uw-status').textContent);
  }, null, { timeout: 1500000 });
  const elapsed = (Date.now() - t0) / 1000;
  const out = await page.evaluate(() => {
    const W = window.FishUploadWorkbench;
    const S = W.state();
    const payload = W.exportPayload();
    const obs = S.entities.map(tr => ({
      entityId: 'E' + tr.id,
      trackletIds: tr.trackletIds.slice(),
      mergedFrom: (tr.mergedFrom || []).slice(),
      superseded: !!tr.superseded,
      supersededBy: tr.supersededBy != null ? 'E' + tr.supersededBy : null,
      identityStatus: tr.result && tr.result.identityStatus,
      speciesDecision: tr.speciesDecision,
      bestFrameTime: tr.result && tr.result.evidence ? tr.result.evidence.bestFrameTime : null,
      measurementFrameTimes: tr.result && tr.result.evidence ? tr.result.evidence.measurementFrameTimes : [],
      speciesFrameTimes: tr.result && tr.result.evidence ? tr.result.evidence.speciesFrameTimes : [],
      rejectedFrames: tr.result && tr.result.evidence ? tr.result.evidence.rejectedFrames : [],
      lengthMm: tr.result && tr.result.length ? tr.result.length.mm : null,
      weightG: tr.result && tr.result.mass ? tr.result.mass.g : null,
      weightStatus: tr.result && tr.result.mass ? tr.result.mass.status : null,
      reasons: tr.result && tr.result.mass ? tr.result.mass.reasons : [],
      observations: tr.observations.map(o => ({
        t: o.t,
        x1: o.d.x1, y1: o.d.y1, x2: o.d.x2, y2: o.d.y2,
        detValid: !!o.detValid,
        measureValid: o.measureValid !== false,
        measureReason: o.measureReason || null,
        qualityBlocks: (o.d._q || []).filter(x => x.level === 'block').map(x => x.kind || x.text),
        lenMm: o.lenMm != null ? o.lenMm : null,
        lenPx: o.lenPx != null ? o.lenPx : null,
        reason: o.measurementRejectReason || (o.detValid ? (o.measureValid === false ? 'measurement_blocked' : null) : 'geometry_blocked')
      }))
    }));
    return {
      status: document.querySelector('#uw-status').textContent,
      speciesStatus: document.querySelector('#uw-species-status').textContent,
      summary: S.summary, run: S.run, capture: S.capture, payload, obs
    };
  });
  const report = {
    input: { video: path.resolve(video), sourceFrameStart: 760, sourceFrameEnd: 1087, fps: 8, width: 678, height: 542, measureFrames },
    override, elapsedSec: Math.round(elapsed * 10) / 10,
    status: out.status, speciesStatus: out.speciesStatus,
    summary: out.summary, run: out.run, capture: out.capture,
    entities: out.obs, pageErrors: errs
  };
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(path.join(path.dirname(outPath), 'run-41s-export.json'), JSON.stringify(out.payload, null, 2), 'utf8');
  console.log(JSON.stringify({ elapsedSec: report.elapsedSec, entities: report.entities.length, summary: report.summary, errors: errs.length }, null, 2));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
