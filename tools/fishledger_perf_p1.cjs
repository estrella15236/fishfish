/* P1 performance diagnosis: first screen, model init, single FDWE image. */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
function loadPlaywright() {
  const c = [];
  if (process.env.PLAYWRIGHT_PATH) c.push(process.env.PLAYWRIGHT_PATH);
  c.push(path.resolve(__dirname, '..', '..', 'notes', 'test-tools', 'node_modules', 'playwright'));
  c.push('playwright');
  for (const x of c) { try { return require(x); } catch (e) {} }
  throw new Error('playwright not found');
}
const { chromium } = loadPlaywright();
const root = path.resolve(__dirname, '..');
const port = 8019, base = `http://127.0.0.1:${port}/`;
const target = process.env.PERF_TARGET || 'legacy-workbench.html';
const outPath = path.join(root, process.env.PERF_OUT || 'validation/fishledger/performance-p1.json');
const waitServer = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => http.get(base + target, r => { r.resume(); resolve(); }).on('error', () => Date.now() - t0 > 15000 ? reject(new Error('server timeout')) : setTimeout(tick, 250));
  tick();
});
(async () => {
  const server = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  try {
    await waitServer();
    const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => {
      window.__longTasks = [];
      try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__longTasks.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch (e) {}
    });
    const t0 = Date.now();
    await page.goto(base + target, { waitUntil: 'load', timeout: 120000 });
    const firstScreenMs = Date.now() - t0;
    const pagePerf = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] || {};
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      const res = performance.getEntriesByType('resource').map(r => ({ name: r.name.split('/').pop(), type: r.initiatorType, bytes: r.transferSize || 0, ms: Math.round(r.duration) }));
      const totalBytes = res.reduce((a, r) => a + r.bytes, 0);
      return { domContentLoaded: nav.domContentLoadedEventEnd, loadEvent: nav.loadEventEnd,
        fcp: fcp ? fcp.startTime : null, resources: res.length, resourceBytes: totalBytes,
        slowest: res.sort((a, b) => b.ms - a.ms).slice(0, 8), longTasks: (window.__longTasks || []).slice(0, 20) };
    });

    await page.goto(base + 'upload.html', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.FishCore && window.FishCore.ensureModels, null, { timeout: 60000 });
    const modelPerf = await page.evaluate(async () => {
      const t = k => performance.now();
      const a = t(); await FishCore.ensureModels(); const detectInitMs = t() - a;
      const b = t(); await FishCore.ensureClassifier(); const classifierInitMs = t() - b;
      const status = FishCore.pipelineStatus ? FishCore.pipelineStatus() : {};
      return { detectInitMs, classifierInitMs, status };
    });
    const infer = await page.evaluate(async () => {
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = 'assets/fdwe/2021_02_25_den_helder_1002_rgb.jpg'; });
      const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight;
      cv.getContext('2d').drawImage(img, 0, 0);
      const t0 = performance.now(); const dets = await FishCore.detectOnCanvas(cv); const detectMs = performance.now() - t0;
      let classifyMs = null, cls = null;
      if (dets.length) { const t1 = performance.now(); cls = await FishCore.classifyCrop(cv, dets[0]); classifyMs = performance.now() - t1; }
      return { width: cv.width, height: cv.height, detections: dets.length, detectMs, classifyMs,
        scores: dets.map(d => d.score), top: cls ? cls.slice(0, 3) : null };
    });
    const report = {
      schemaVersion: 'fishledger-perf-v2',
      target,
      measuredAt: new Date().toISOString(),
      environment: { browser: await page.evaluate(() => navigator.userAgent), viewport: '1600x1000',
        executionProvider: modelPerf.status.executionProvider, device: 'local headless Chrome' },
      firstScreen: { wallMs: firstScreenMs, ...pagePerf },
      modelInit: { detectSegMs: Math.round(modelPerf.detectInitMs), classifierMs: Math.round(modelPerf.classifierInitMs),
        status: modelPerf.status },
      singleImage: Object.assign({}, infer, { detectMs: Math.round(infer.detectMs), classifyMs: infer.classifyMs == null ? null : Math.round(infer.classifyMs) }),
      errors
    };
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ firstScreenMs: report.firstScreen.wallMs, resourceBytes: pagePerf.resourceBytes,
      modelInit: report.modelInit, singleImage: report.singleImage, errors }, null, 2));
    await browser.close();
  } finally { server.kill(); }
})().catch(e => { console.error(e); process.exit(2); });
