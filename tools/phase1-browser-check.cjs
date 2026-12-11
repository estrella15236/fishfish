/* Phase 1 browser end-to-end check on the real site sample.
 * Run: node site/tools/phase1-browser-check.cjs [http://127.0.0.1:8010/]
 * Writes validation/phase1/browser-check.json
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

const base = (process.argv[2] || 'http://127.0.0.1:8010/').replace(/\/?$/, '/');
const outDir = path.resolve(__dirname, '..', 'validation', 'phase1');
fs.mkdirSync(outDir, { recursive: true });
const results = [];
function check(id, pass, detail) {
  results.push({ id, pass: !!pass, detail });
  console.log(id, pass ? 'PASS' : 'FAIL', typeof detail === 'string' ? detail : '');
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  const t0 = Date.now();
  await page.goto(base + 'index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#uw-title') && document.querySelector('#uw-title').textContent.includes('fishvis'), null, { timeout: 90000 });
  const loaded = await page.evaluate(() => ({
    title: document.querySelector('#uw-title').textContent,
    domain: document.querySelector('#uw-domain').value,
    capture: window.FishUploadWorkbench.state().capture,
    dimensions: [document.querySelector('#upload-canvas').width, document.querySelector('#upload-canvas').height]
  }));
  check('P1_B01_sample_bound_by_content_hash', loaded.capture && loaded.capture.matched === true && loaded.capture.source === 'content_hash_manifest' && loaded.domain === 'fishvis',
    { capture: loaded.capture, domain: loaded.domain, dims: loaded.dimensions });

  await page.click('#uw-analyze');
  await page.waitForFunction(() => /整段完成|整段分析失败/.test(document.querySelector('#uw-status').textContent), null, { timeout: 420000 });
  const elapsed = (Date.now() - t0) / 1000;

  const out = await page.evaluate(() => {
    const W = window.FishUploadWorkbench;
    const s = W.state();
    const payload = W.exportPayload();
    const cv = document.querySelector('#upload-canvas');
    const G = window.FishCaptureGeometry;
    const prof = payload.captureProfile;
    const lm = window.FISHFISH_FISHVIS_LENGTH;
    const oneX = G.lengthMm(prof, lm, 100, cv.width, cv.height);
    const twoX = G.lengthMm(prof, lm, 200, cv.width * 2, cv.height * 2);
    return {
      status: document.querySelector('#uw-status').textContent,
      speciesStatus: document.querySelector('#uw-species-status').textContent,
      summary: s.summary,
      run: s.run,
      capture: s.capture,
      payload,
      oneX, twoX,
      table: document.querySelector('#uw-entity-table').innerText,
      detail: document.querySelector('#uw-entity').innerText,
      badge: document.querySelector('#uw-summary-badge').textContent,
      evidenceCount: s.entities.filter(t => t.result && t.result.evidence && t.result.evidence.rejectedFrames.length).length
    };
  });

  const ents = out.payload.entities || [];
  const accepted = ents.filter(e => e.speciesDecision && e.speciesDecision.accepted);
  const weighed = ents.filter(e => e.measurement.weightStatus === 'valid');
  const exp = ents.filter(e => e.measurement.weightStatus === 'experimental');
  const withBest = ents.filter(e => e.evidence.bestFrameTime != null);
  const bestInValid = withBest.filter(e => (e.validFrameTimes || []).includes(e.bestFrameTime));
  const rej = ents.reduce((a, e) => a + (e.rejectedFrames || []).length, 0);
  const intervalsOk = weighed.every(e => e.measurement.interval && ['split_conformal', 'gaussian_log'].includes(e.measurement.interval.method)
    && e.measurement.interval.nominalCoverage != null && e.measurement.interval.calibrationSplit != null);

  check('P1_B02_analysis_completes', /整段完成/.test(out.status), out.status);
  check('P1_B03_status_and_export_same_species_decision',
    out.speciesStatus.includes(`自动接受`) &&
    ents.every(e => !e.speciesDecision || ((e.species.decision === 'accepted') === !!e.speciesDecision.accepted)),
    { status: out.speciesStatus, accepted: accepted.length });
  check('P1_B04_capture_profile_fields', out.payload.captureProfile &&
    out.payload.captureProfile.profileId === 'fishvis-v102-rectified' &&
    out.payload.captureProfile.referenceWidth === 678 &&
    out.payload.captureProfile.rectificationId &&
    out.payload.captureProfile.viewDefinition &&
    out.payload.captureProfile.calibrationSource &&
    out.payload.captureProfile.modelVersion,
    out.payload.captureProfile);
  check('P1_B05_resolution_invariant_length', Math.abs(out.oneX - out.twoX) < 1e-9, { oneX: out.oneX, twoX: out.twoX });
  check('P1_B06_evidence_times_are_real', withBest.length > 0 && bestInValid.length === withBest.length && rej > 0,
    { entities: ents.length, withBest: withBest.length, bestInValid: bestInValid.length, rejectedFrames: rej });
  check('P1_B07_prediction_interval_metadata', weighed.length ? intervalsOk : true, { weighed: weighed.length });
  check('P1_B08_ledger_counts_consistent',
    out.summary.observedEntityCount === ents.filter(e => !e.superseded).length &&
    out.summary.validWeightCount === weighed.length &&
    out.summary.experimentalWeightCount === exp.length &&
    out.summary.completeTotalG === (out.summary.status === 'complete' ? out.summary.validSubtotalG : null),
    { summary: out.summary });
  check('P1_B09_input_hash_and_model_hashes', !!out.run.inputSha256 && out.run.modelHashes && Object.keys(out.run.modelHashes).length >= 6 && typeof out.run.analysisComplete === 'boolean',
    { inputSha256: out.run.inputSha256, bundle: out.run.modelBundleVersion, analysisComplete: out.run.analysisComplete });
  check('P1_B10_no_page_errors', errs.length === 0, errs.slice(0, 5));

  // Current frame must use the same decision entry as the whole-video entity.
  const firstAccepted = accepted[0];
  let currentFrame = null;
  if (firstAccepted && firstAccepted.evidence.bestFrameTime != null) {
    await page.evaluate(t => { const v = document.querySelector('#upload-video'); if (v) v.currentTime = t; }, firstAccepted.evidence.bestFrameTime);
    await page.waitForTimeout(500);
    await page.evaluate(() => document.querySelector('#uw-detect').click());
    await page.waitForFunction(() => /当前帧/.test(document.querySelector('#uw-status').textContent), null, { timeout: 180000 });
    currentFrame = await page.evaluate(() => {
      const W = window.FishUploadWorkbench;
      const S = W.state();
      const payload = W.exportPayload();
      const cv = document.querySelector('#upload-canvas');
      const idx = S.dets.findIndex(d => d._speciesDecision && d._speciesDecision.accepted);
      if (idx >= 0) {
        const d = S.dets[idx], r = cv.getBoundingClientRect();
        cv.dispatchEvent(new MouseEvent('click', { clientX: r.left + (d.x1 + d.x2) / 2, clientY: r.top + (d.y1 + d.y2) / 2, bubbles: true }));
      }
      const decisions = S.dets.map(d => d._speciesDecision).filter(Boolean);
      return {
        status: document.querySelector('#uw-status').textContent,
        speciesStatus: document.querySelector('#uw-species-status').textContent,
        detail: document.querySelector('#uw-entity').innerText,
        currentAccepted: decisions.filter(d => d.accepted).length,
        currentAcceptedSources: decisions.filter(d => d.accepted).map(d => d.source),
        exportAccepted: payload.entities.filter(e => e.speciesDecision && e.speciesDecision.accepted).length,
        videoEntities: S.entities.length
      };
    });
  }
  check('P1_B11_current_frame_same_decision',
    !!currentFrame && currentFrame.videoEntities === ents.length && currentFrame.speciesStatus.includes('同一决定') &&
    currentFrame.exportAccepted === accepted.length && currentFrame.currentAccepted > 0 &&
    currentFrame.currentAcceptedSources.every(x => /fishvis/.test(x)) && /fishvis/.test(currentFrame.detail),
    currentFrame);

  const report = {
    target: base,
    elapsedSec: Math.round(elapsed * 10) / 10,
    loaded,
    status: out.status,
    speciesStatus: out.speciesStatus,
    summary: out.summary,
    run: out.run,
    capture: out.capture,
    captureProfile: out.payload.captureProfile,
    oneX: out.oneX, twoX: out.twoX,
    entities: ents.map(e => ({
      entityId: e.entityId,
      species: e.scientificName,
      speciesDecision: e.speciesDecision,
      identityStatus: e.identityStatus,
      detectionValid: e.detectionValid,
      bestFrameTime: e.evidence.bestFrameTime,
      validFrameTimes: e.evidence.validFrameTimes,
      rejectedFrames: e.evidence.rejectedFrames,
      lengthMm: e.measurement.lengthMm,
      weightG: e.measurement.weightG,
      weightStatus: e.measurement.weightStatus,
      interval: e.measurement.interval,
      reasons: e.measurement.reasons
    })),
    currentFrame,
    checks: results,
    allPassed: results.every(r => r.pass)
  };
  fs.writeFileSync(path.join(outDir, 'browser-check.json'), JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(path.join(outDir, 'browser-export.json'), JSON.stringify(out.payload, null, 2), 'utf8');
  console.log(JSON.stringify({ allPassed: report.allPassed, elapsedSec: report.elapsedSec, summary: report.summary }, null, 2));
  await browser.close();
  process.exit(report.allPassed ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
