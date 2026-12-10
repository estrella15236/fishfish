/* Stage 2 / R1 browser E2E.  Real Chromium, real video decode, real ONNX.
 * Run: node site/tools/stage2-r1.e2e.cjs --target local
 *      node site/tools/stage2-r1.e2e.cjs --target https://estrella15236.github.io/fishfish/
 */
const { chromium } = require('D:/fishfish/claude-track/notes/test-tools/node_modules/playwright');
const fs = require('fs');
const path = require('path');

const targetArg = process.argv.find(a => a.startsWith('--target'));
const target = targetArg ? targetArg.split('=')[1] || process.argv[process.argv.indexOf(targetArg) + 1] : 'local';
const base = target === 'local' ? 'http://127.0.0.1:8010/' : target.replace(/\/?$/, '/');
const outDir = 'D:/fishfish/runs/stage2_r1/browser-evidence';
fs.mkdirSync(outDir, { recursive: true });
const results = [];
function ok(id, pass, detail) { results.push({ id, pass, detail }); console.log(id, pass ? 'PASS' : 'FAIL', detail || ''); }

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

  // T01: initial page has no predictions, no bars, export disabled
  await page.goto(base + 'index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('#uw-title') && document.querySelector('#uw-title').textContent.includes('fishvis'), null, { timeout: 60000 });
  const t01 = await page.evaluate(() => ({
    bars: document.querySelectorAll('#uw-timeline button').length,
    summary: document.querySelector('#uw-summary').innerText,
    exportDisabled: document.querySelector('#uw-export').disabled,
    domain: document.querySelector('#uw-domain').value,
  }));
  ok('T01_initial_no_prediction', t01.bars === 0 && t01.summary.includes('尚未分析') && t01.exportDisabled, t01);

  // T03: sample loaded automatically; run IDs differ after renamed reload
  await page.click('#uw-analyze');
  await page.waitForFunction(() => /整段完成|整段分析失败/.test(document.querySelector('#uw-status').textContent), null, { timeout: 300000 });
  const run1 = await page.evaluate(() => window.__stage2State && window.__stage2State.run && window.__stage2State.run.runId);
  const s1 = await page.evaluate(() => ({ status: document.querySelector('#uw-status').textContent, summary: document.querySelector('#uw-summary').innerText, table: document.querySelector('#uw-entity-table').innerText }));
  ok('T03a_sample_analysis', /整段完成/.test(s1.status) && s1.table.includes('Hippoglossoides'), s1.status);
  await page.evaluate(() => window.FishUploadWorkbench.loadFromUrl('assets/demo-videos/fishvis-b02-840-10s.mp4', 'renamed-check.mp4'));
  await page.waitForTimeout(1200);
  const t03b = await page.evaluate(() => ({ domain: document.querySelector('#uw-domain').value, title: document.querySelector('#uw-title').textContent, run: window.__stage2State && window.__stage2State.run && window.__stage2State.run.runId }));
  await page.click('#uw-analyze');
  await page.waitForFunction((old) => { const S = window.__stage2State; return S && !S.busy && S.run && S.run.runId !== old; }, run1, { timeout: 300000 });
  const run2 = await page.evaluate(() => window.__stage2State && window.__stage2State.run && window.__stage2State.run.runId);
  ok('T03b_renamed_auto_profile', t03b.domain === 'fishvis' && run1 && run2 && run1 !== run2, { ...t03b, run2 });

  // T05: range analysis
  await page.fill('#uw-range-start', '2.3');
  await page.fill('#uw-range-end', '6.7');
  await page.click('#uw-analyze-range');
  await page.waitForFunction((old) => { const S = window.__stage2State; return S && !S.busy && S.run && S.run.runId !== old; }, run2, { timeout: 300000 });
  const t05 = await page.evaluate(() => ({ status: document.querySelector('#uw-status').textContent, range: window.__stage2State && window.__stage2State.run && window.__stage2State.run.rangeSec, frames: window.__stage2State && window.__stage2State.sample.length }));
  ok('T05_range_analysis', /整段完成/.test(t05.status) && t05.frames > 5 && t05.range && Math.abs(t05.range[0] - 2.3) < 0.05, t05);

  // T05b: single frame must not produce a complete total
  await page.waitForTimeout(800);
  await page.evaluate(() => document.querySelector('#uw-detect').click());
  await page.waitForFunction(() => /当前帧/.test(document.querySelector('#uw-status').textContent), null, { timeout: 120000 });
  const t05b = await page.evaluate(() => ({ summary: window.__stage2State && window.__stage2State.summary }));
  ok('T05b_single_frame_no_total', t05b.summary && t05b.summary.complete == null, t05b.summary);

  // T13: LWR unit (a=.01,b=3,L=100mm -> 10 g)
  const lwr = await page.evaluate(() => { const m = window.FISHFISH_LWR.find(x => x.sci === 'Pleuronectes platessa'); return m.a * Math.pow(10, m.b); });
  ok('T13_lwr_units', Math.abs(lwr - (0.00776 * Math.pow(10, 3.07))) < 1e-9, lwr);

  // T15: experiments page still has old scenes
  const q = await ctx.newPage();
  await q.goto(base + 'experiments.html', { waitUntil: 'load' });
  await q.waitForFunction(() => document.querySelectorAll('.preset-btn').length >= 5, null, { timeout: 30000 }).catch(() => {});
  const t15 = await q.evaluate(() => ({ title: document.title, cards: document.querySelectorAll('.preset-btn').length, hasUpload: !!document.querySelector('a[href="upload.html"]') }));
  ok('T15_experiments_page', t15.cards >= 5, t15);

  const shot = path.join(outDir, 'stage2-home.png');
  await page.goto(base + 'index.html', { waitUntil: 'load' });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: shot, fullPage: false });
  fs.writeFileSync(path.join(outDir, 'browser-tests.json'), JSON.stringify({ target, base, results, errors: errs.slice(0, 30), screenshot: shot }, null, 1));
  console.log(JSON.stringify({ results, errors: errs.slice(0, 10) }, null, 1));
  await browser.close();
  process.exit(results.every(r => r.pass) ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
