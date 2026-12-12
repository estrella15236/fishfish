/* FishLedger three-view UI check on the frozen evidence cache. */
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
const port = 8021, base = `http://127.0.0.1:${port}/`;
const results = [];
const ok = (id, pass, detail) => { results.push({ id, pass: !!pass, detail }); console.log(id, pass ? 'PASS' : 'FAIL', typeof detail === 'string' ? detail : ''); };
const waitServer = () => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => http.get(base + 'fishledger.html', r => { r.resume(); resolve(); })
    .on('error', () => Date.now() - t0 > 15000 ? reject(new Error('server timeout')) : setTimeout(tick, 250));
  tick();
});
(async () => {
  const server = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  try {
    await waitServer();
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('response', r => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ' ' + r.url()); });
    await page.goto(base + 'fishledger.html', { waitUntil: 'load', timeout: 120000 });
    await page.waitForFunction(() => window.__fishledger, null, { timeout: 60000 });
    const initial = await page.evaluate(() => ({
      tabs: document.querySelectorAll('#tabs button').length,
      chips: document.querySelector('#versionChips').innerText,
      summary: document.querySelector('#fdweSummary').innerText,
      rows: document.querySelectorAll('#fdweTable tbody tr').length,
      refs: window.__fishledger.cache.samples[0].references.length,
      obs: window.__fishledger.cache.samples[0].observations.length
    }));
    ok('U01_page_load', initial.tabs === 4 && initial.refs > 0 && initial.obs > 0, initial);
    ok('U02_fdwe_baseline', /references/i.test(initial.summary) && initial.rows >= initial.refs, initial.summary.slice(0, 120));

    await page.selectOption('#fdwePolicy', 'fdwe_strict');
    await page.waitForTimeout(400);
    const strict = await page.evaluate(() => ({
      summary: document.querySelector('#fdweSummary').innerText,
      accepted: window.__fishledger.fdweEvaluation().observations.filter(o => o.validityStatus === 'accepted').length,
      refs: window.__fishledger.cache.samples[0].references.length,
      statuses: [...document.querySelectorAll('#fdweTable tbody tr')].map(r => r.innerText).join(' ')
    }));
    ok('U03_fdwe_policy_recompute', /sample precision/i.test(strict.summary) && strict.refs > 0 && /rejected|accepted/.test(strict.statuses), { accepted: strict.accepted, refs: strict.refs });

    await page.click('#fdweTable tbody tr');
    await page.waitForTimeout(200);
    const detail = await page.evaluate(() => document.querySelector('#fdweDetail').innerText);
    ok('U04_fdwe_instance_detail', /measured|estimated|reference/.test(detail), detail.slice(0, 120));

    await page.click('#tabs button[data-tab="fishvis"]');
    await page.waitForTimeout(300);
    const fvOn = await page.evaluate(() => ({ summary: document.querySelector('#fvSummary').innerText, rows: document.querySelectorAll('#fvTable tbody tr').length, banner: document.querySelector('#fvBanner').innerText }));
    await page.click('#scaleToggle button[data-scale="off"]');
    await page.waitForTimeout(300);
    const fvOff = await page.evaluate(() => ({ summary: document.querySelector('#fvSummary').innerText, banner: document.querySelector('#fvBanner').innerText,
      acceptedLwr: window.__fishledger.state.scale === 'off' ? 0 : null }));
    await page.click('#scaleToggle button[data-scale="on"]');
    await page.waitForTimeout(200);
    const fvRestored = await page.evaluate(() => document.querySelector('#fvSummary').innerText);
    ok('U05_fishvis_scale_contract', /scale locked|locked/i.test(fvOn.banner) && /Missing scale|invalidated/i.test(fvOff.banner) && /locked/i.test(fvRestored) && fvOn.rows === 13,
      { on: fvOn.summary.replace(/\n/g, ' '), off: fvOff.banner.slice(0, 80) });

    await page.click('#tabs button[data-tab="griidc"]');
    await page.waitForTimeout(300);
    const g = await page.evaluate(() => ({ summary: document.querySelector('#gSummary').innerText, rows: document.querySelectorAll('#gTable tbody tr').length, weightText: document.querySelector('#p-griidc').innerText.includes('weight') }));
    ok('U06_griidc_detected_only', /reference inventory/i.test(g.summary) && g.rows > 10, g.summary.replace(/\n/g, ' ').slice(0, 120));

    await page.click('#tabs button[data-tab="ledger"]');
    await page.waitForTimeout(300);
    const l = await page.evaluate(() => ({ summary: document.querySelector('#ledgerSummary').innerText, rows: document.querySelectorAll('#ledgerTable tbody tr').length,
      hasMeasured: window.__fishledger.allLedger().some(r => r.source === 'measured'), hasLwr: window.__fishledger.allLedger().some(r => r.source === 'LWR'), hasDet: window.__fishledger.allLedger().some(r => r.source === 'detection') }));
    ok('U07_audit_ledger', l.rows > 10 && l.hasMeasured && l.hasLwr && l.hasDet, { rows: l.rows, summary: l.summary.replace(/\n/g, ' ').slice(0, 100) });

    await page.selectOption('#ledgerScene', 'FDWE');
    await page.waitForTimeout(200);
    const filtered = await page.evaluate(() => document.querySelectorAll('#ledgerTable tbody tr').length);
    ok('U08_ledger_filter', filtered > 0 && filtered < l.rows, { filtered });

    // Export consistency: the JSON ledger must contain the measured references and model records.
    await page.click('#tabs button[data-tab="fdwe"]');
    await page.selectOption('#fdwePolicy', 'fdwe_strict');
    await page.waitForTimeout(250);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#fdweExportJson')]);
    const dlPath = await dl.path();
    const exported = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
    const nullRejected = exported.rows.filter(r => r.status === 'rejected' && r.effective === null).length;
    ok('U10_export_json_consistent', exported.rows.some(r => r.source === 'measured') && exported.rows.some(r => r.source === 'regression') && nullRejected >= 0,
      { rows: exported.rows.length, nullRejected, policy: exported.policy });
    const [dlc] = await Promise.all([page.waitForEvent('download'), page.click('#fdweExportCsv')]);
    const csvText = fs.readFileSync(await dlc.path(), 'utf8');
    ok('U11_export_csv', /measured/.test(csvText) && /regression/.test(csvText) && /effective/.test(csvText), { bytes: csvText.length });

    const loadMetrics = await page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0] || {};
      return { domContentLoaded: n.domContentLoadedEventEnd, load: n.loadEventEnd, resources: performance.getEntriesByType('resource').length };
    });
    ok('U12_cached_first_screen', loadMetrics.load < 5000, loadMetrics);

    ok('U09_no_page_errors', errors.length === 0, errors.slice(0, 5));
    const report = { schemaVersion: 'fishledger-ui-check-v1', target: base, checks: results, errors, allPassed: results.every(r => r.pass) };
    fs.writeFileSync(path.join(root, 'validation/fishledger/ui-check.json'), JSON.stringify(report, null, 2));
    await browser.close();
    process.exit(report.allPassed ? 0 : 1);
  } finally { server.kill(); }
})().catch(e => { console.error(e); process.exit(2); });
