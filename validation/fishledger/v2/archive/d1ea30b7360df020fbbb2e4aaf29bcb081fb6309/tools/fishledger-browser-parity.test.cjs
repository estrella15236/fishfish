/* Offline/browser policy replay parity on the frozen FDWE browser cache. */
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
const C = require('../fishledger-contracts.js');
const root = path.resolve(__dirname, '..');
const port = 8020, base = `http://127.0.0.1:${port}/`;
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'configs/fishledger-fdwe-policies.json'), 'utf8'));
const cache = JSON.parse(fs.readFileSync(path.join(root, 'validation/fishledger/fdwe-browser-cache.json'), 'utf8'));
function offline(policy) {
  let accepted = 0, correct = 0, errs = [];
  for (const s of cache.samples) {
    const r = C.evaluateContracts(s.observations, policy);
    for (const o of r.observations) {
      if (o.validityStatus !== 'accepted') continue;
      accepted++;
      if (o.meta && o.meta.matched && o.meta.species === o.meta.trueSpecies) correct++;
      if (o.meta && o.meta.trueW != null) errs.push(Math.abs(o.effectiveValue - o.meta.trueW));
    }
  }
  return { accepted, correct, precision: accepted ? correct / accepted : null,
    mae: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null };
}
const waitServer = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => http.get(base + 'fishledger-replay.html', r => { r.resume(); resolve(); })
    .on('error', () => Date.now() - t0 > 15000 ? reject(new Error('server timeout')) : setTimeout(tick, 250));
  tick();
});
(async () => {
  const server = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  try {
    await waitServer();
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('response', r => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ' ' + r.url()); });
    await page.goto(base + 'fishledger-replay.html', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__fishledgerReplay, null, { timeout: 60000 });
    const browserResults = await page.evaluate(() => {
      const out = {};
      for (const [id, r] of Object.entries(window.__fishledgerReplay.results)) {
        out[id] = { accepted: r.accepted, correct: r.correct, precision: r.precision, mae: r.mae };
      }
      return out;
    });
    const comparisons = [];
    for (const p of cfg.policies) {
      const a = offline(p), b = browserResults[p.id];
      comparisons.push({ policy: p.id, offline: a, browser: b,
        pass: a.accepted === b.accepted && a.correct === b.correct &&
          Math.abs((a.precision || 0) - (b.precision || 0)) < 1e-12 &&
          Math.abs((a.mae || 0) - (b.mae || 0)) < 1e-9 });
    }
    const report = { schemaVersion: 'fishledger-browser-parity-v1', samples: cache.samples.length,
      comparisons, errors, allPassed: comparisons.every(x => x.pass) && errors.length === 0 };
    fs.writeFileSync(path.join(root, 'validation/fishledger/browser-parity.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    await browser.close();
    process.exit(report.allPassed ? 0 : 1);
  } finally { server.kill(); }
})().catch(e => { console.error(e); process.exit(2); });
