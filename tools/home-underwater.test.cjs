/* Homepage underwater detection/counting showcase check. */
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
const port = 8018, base = `http://127.0.0.1:${port}/`;
const waitServer = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => http.get(base + 'legacy-workbench.html', r => { r.resume(); resolve(); }).on('error', () => Date.now() - t0 > 15000 ? reject(new Error('server timeout')) : setTimeout(tick, 250));
  tick();
});
(async () => {
  const server = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  try {
    await waitServer();
    const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('response', r => { if (r.status() >= 400) errs.push('HTTP ' + r.status() + ' ' + r.url()); });
    await page.goto(base + 'legacy-workbench.html', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => /检出/.test(document.querySelector('#uw-demo-count').textContent), null, { timeout: 60000 });
    const before = await page.evaluate(() => document.querySelector('#uw-demo-count').textContent);
    await page.evaluate(async () => { await document.querySelector('#uw-demo-video').play().catch(() => {}); });
    await page.waitForTimeout(1400);
    const out = await page.evaluate(() => {
      const c = document.querySelector('#uw-demo-canvas');
      return {
        count: document.querySelector('#uw-demo-count').textContent,
        canvas: [c.width, c.height],
        text: document.querySelector('#underwater-showcase').innerText,
        section: !!document.querySelector('#underwater-showcase'),
        videoTime: document.querySelector('#uw-demo-video').currentTime
      };
    });
    await page.screenshot({ path: path.resolve(root, 'validation/phase2/underwater-homepage.png') });
    const pass = out.section && out.canvas[0] > 100 && /16/.test(out.text) && /12\/16/.test(out.text) && /非测重/.test(out.text) && out.count !== before && errs.length === 0;
    const report = { pass, before, after: out, errors: errs };
    fs.writeFileSync(path.resolve(root, 'validation/phase2/underwater-home-check.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify({ pass, before, count: out.count, videoTime: out.videoTime, errors: errs }, null, 2));
    await browser.close();
    process.exit(pass ? 0 : 1);
  } finally { server.kill(); }
})().catch(e => { console.error(e); process.exit(2); });
