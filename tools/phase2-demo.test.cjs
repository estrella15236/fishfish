/* Interactive demo smoke test on a real local server. */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

function loadPlaywright() {
  const candidates = [];
  if (process.env.PLAYWRIGHT_PATH) candidates.push(process.env.PLAYWRIGHT_PATH);
  candidates.push(path.resolve(__dirname, '..', '..', 'notes', 'test-tools', 'node_modules', 'playwright'));
  candidates.push('playwright');
  for (const c of candidates) { try { return require(c); } catch (e) {} }
  throw new Error('playwright not found');
}
const { chromium } = loadPlaywright();
const root = path.resolve(__dirname, '..');
const port = 8012;
const base = `http://127.0.0.1:${port}/`;
const results = [];
const ok = (id, pass, detail) => { results.push({ id, pass: !!pass, detail }); console.log(id, pass ? 'PASS' : 'FAIL', detail || ''); };

function waitServer() {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      http.get(base + 'phase2-demo.html', r => { r.resume(); resolve(); })
        .on('error', () => Date.now() - t0 > 15000 ? reject(new Error('server timeout')) : setTimeout(tick, 300));
    };
    tick();
  });
}

(async () => {
  const server = spawn('python', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
  try {
    await waitServer();
    const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 980 }, acceptDownloads: true });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text() + ' @ ' + (m.location() && m.location().url || '')); });
    page.on('response', r => { if (r.status() >= 400) errs.push('HTTP ' + r.status() + ' ' + r.url()); });
    await page.goto(base + 'phase2-demo.html', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__demo, null, { timeout: 60000 });
    const basic = await page.evaluate(() => ({
      kpis: document.querySelector('#kpis').innerText,
      timeline: document.querySelectorAll('#timeline .tl-row').length,
      timeline10: document.querySelectorAll('#timeline10 .tl-row').length,
      chips: document.querySelector('#versionChips').innerText,
      recovered: document.querySelectorAll('#recoveredList [data-open-object]').length
    }));
    ok('D01_data_loaded', /11\/13/.test(basic.kpis) && basic.chips.length > 10, basic);
    ok('D02_timeline_rows', basic.timeline === 13 && basic.timeline10 > 0, basic);
    ok('D03_recovered_cards', basic.recovered === 4, basic.recovered);

    // select recovered object 31 and open evidence
    await page.evaluate(() => window.__demo.selectObject('31'));
    await page.click('#tabs button[data-tab="evidence"]');
    await page.waitForTimeout(300);
    const ev = await page.evaluate(() => ({
      badge: document.querySelector('#evBadge').textContent,
      body: document.querySelector('#evBody').innerText,
      crop: document.querySelector('#evCrop').getAttribute('src'),
      frames: document.querySelectorAll('#evFrames tr').length,
      reasons: document.querySelector('#evReasons').innerText
    }));
    ok('D04_evidence_detail', /Gadus|Melanogrammus/.test(ev.body) && ev.frames > 2 && !!ev.crop, ev.badge);
    ok('D05_evidence_reasons', ev.reasons.length > 0, ev.reasons.slice(0, 80));

    // compare both dimensions
    await page.click('#tabs button[data-tab="compare"]');
    await page.waitForTimeout(200);
    const c1 = await page.evaluate(() => ({ k: document.querySelector('#cmpKpis').innerText, table: document.querySelector('#cmpTable').innerText }));
    await page.click('[data-cmp="time"]');
    await page.waitForTimeout(200);
    const c2 = await page.evaluate(() => ({ k: document.querySelector('#cmpKpis').innerText, table: document.querySelector('#cmpTable').innerText }));
    ok('D06_compare_same_video', /7\/13/.test(c1.k) && c1.table.length > 100, c1.k.slice(0, 80));
    ok('D07_compare_time', /11\/13/.test(c2.k) && /21/.test(c2.table), c2.k.slice(0, 80));

    // params: lower cod threshold to 0.6, expect a wrong species weight; restore
    await page.click('#tabs button[data-tab="params"]');
    await page.evaluate(() => { const el = document.querySelector('#pmCod'); el.value = '0.6'; el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#pmApply').click(); });
    await page.waitForTimeout(400);
    const p1 = await page.evaluate(() => ({ k: document.querySelector('#pmKpis').innerText, changed: document.querySelector('#pmChanged').innerText, explain: document.querySelector('#pmExplain').innerText }));
    ok('D08_param_threshold_recompute', /B 正确覆盖/.test(p1.k) && /1|2|3/.test(p1.k) && p1.changed.length > 10, p1.k.replace(/\n/g, ' ').slice(0, 120));
    await page.evaluate(() => document.querySelector('#pmRestore').click());
    await page.waitForTimeout(300);
    const p2 = await page.evaluate(() => ({ state: document.querySelector('#paramState').textContent, frames: document.querySelector('#pmFrames').value, cod: document.querySelector('#pmCod').value }));
    ok('D09_param_restore', p2.state === '推荐配置' && p2.frames === '1' && p2.cod === '0.9', p2);

    // frame-count candidate changes cached aggregation
    await page.evaluate(() => { const el = document.querySelector('#pmFrames'); el.value = '3'; el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#pmApply').click(); });
    await page.waitForTimeout(400);
    const p3 = await page.evaluate(() => ({ note: document.querySelector('#pmFramesNote').textContent, changed: document.querySelector('#pmChanged').innerText, k: document.querySelector('#pmKpis').innerText }));
    ok('D10_param_frames_candidate', /B 11\/13/.test(p3.note) && p3.changed.length > 5, p3.note.slice(0, 120));
    await page.evaluate(() => document.querySelector('#pmRestore').click());

    // charts render and have clickable points
    await page.click('#tabs button[data-tab="charts"]');
    await page.waitForTimeout(500);
    const charts = await page.evaluate(() => ({
      frames: document.querySelectorAll('#cFrames rect').length,
      scatter: document.querySelectorAll('#cScatter circle').length,
      weight: document.querySelectorAll('#cWeight circle').length,
      timing: document.querySelectorAll('#cTiming rect').length,
      threshold: document.querySelectorAll('#cThreshold path').length
    }));
    ok('D11_charts', charts.frames >= 13 && charts.scatter >= 10 && charts.weight === 17 && charts.timing >= 5, charts);

    // exports
    const exp = await page.evaluate(() => {
      const can = window.__demo.canonical('31');
      return { json: JSON.stringify(can), csv: window.__demo.entityCsv([can]), id: can.entityId };
    });
    ok('D12_export_json_csv', /officialObject/.test(exp.json) && exp.csv.includes(exp.id) && exp.csv.includes('interval_method'), { id: exp.id, csvLen: exp.csv.length });

    // quality panel sample + object hints
    await page.click('#tabs button[data-tab="quality"]');
    await page.evaluate(() => document.querySelector('#qSample').click());
    await page.waitForTimeout(300);
    const q = await page.evaluate(() => ({ report: document.querySelector('#qReport').innerText, hints: document.querySelectorAll('#qObjects tbody tr').length }));
    ok('D13_quality_guidance', q.hints === 21 && /完整/.test(q.report), q.hints);

    // self check
    await page.click('#tabs button[data-tab="selfcheck"]');
    await page.evaluate(() => document.querySelector('#scRun').click());
    await page.waitForTimeout(800);
    const sc = await page.evaluate(() => ({ table: document.querySelector('#scResults').innerText, version: document.querySelector('#versionBox').innerText }));
    ok('D14_selfcheck', /PASS/.test(sc.table) && /B_count/.test(sc.table), sc.table.split('\n').slice(0, 4).join(' | '));
    ok('D15_version_display', /fishvis|Bundle|视频哈希/.test(sc.version) && sc.version.length > 80, sc.version.slice(0, 120));
    ok('D16_no_page_errors', errs.length === 0, errs.slice(0, 5));
    {
      await page.click('#tabs button[data-tab="quality"]');
      await page.evaluate(() => document.querySelector('#qRun').click());
      await page.waitForFunction(() => window.__lastDemoRun || /分析失败|工作台未就绪/.test(document.querySelector('#runReport').innerText), null, { timeout: 900000 });
      const run = await page.evaluate(() => ({
        report: document.querySelector('#runReport').innerText,
        summary: window.__lastDemoRun ? window.__lastDemoRun.summary : null
      }));
      ok('D17_full_analysis_from_page', !!(run.summary && run.summary.validWeightCount >= 13), run.summary || run.report);
    }

    const report = { target: base, checks: results, allPassed: results.every(r => r.pass), errors: errs };
    fs.writeFileSync(path.resolve(__dirname, '..', 'validation/phase2/demo-check.json'), JSON.stringify(report, null, 2), 'utf8');
    await browser.close();
    process.exit(report.allPassed ? 0 : 1);
  } finally {
    server.kill();
  }
})().catch(e => { console.error(e); process.exit(2); });
