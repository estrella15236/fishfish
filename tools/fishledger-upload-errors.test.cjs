/* Upload-side acceptance: legal file, invalid file, offline, ONNX 503,
 * return-to-cached-demo, retry-after-failure, archive deep link and old URL.
 * Runs under the live /fishfish/ prefix with a clean Chrome context.
 */
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");

function loadPlaywright() {
  const c = [];
  if (process.env.PLAYWRIGHT_PATH) c.push(process.env.PLAYWRIGHT_PATH);
  c.push(path.resolve(__dirname, "..", "..", "notes", "test-tools", "node_modules", "playwright"));
  c.push("playwright");
  for (const x of c) { try { return require(x); } catch (e) {} }
  throw new Error("playwright not found");
}
const { chromium } = loadPlaywright();
const root = path.resolve(__dirname, "..");
const port = 8032;
const base = `http://127.0.0.1:${port}/fishfish/`;
const results = [];
function check(id, expected, actual, pass) {
  const row = { id, expected, actual, pass: !!pass };
  results.push(row);
  console.log(id, row.pass ? "PASS" : "FAIL", JSON.stringify({ expected, actual }).slice(0, 400));
  return row.pass;
}
function startServer() {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
    ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webm": "video/webm",
    ".mp4": "video/mp4", ".onnx": "application/octet-stream" };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || "/").split("?")[0]);
    if (!url.startsWith("/fishfish/")) { res.writeHead(404); return res.end("not found"); }
    const file = path.resolve(root, url.slice("/fishfish/".length));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end("forbidden"); }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "Content-Type": types[path.extname(file).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store" });
      fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve, reject) => { server.on("error", reject); server.listen(port, "127.0.0.1", () => resolve(server)); });
}
async function ready(page) {
  await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });
}

(async () => {
  const server = await startServer();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  await context.route(/^https:\/\/(cdn\.tailwindcss\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, r => r.abort());
  const errors = [];
  try {
    /* legal file: the 41 s clip binds by content hash */
    const page = await context.newPage();
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(base + "upload.html", { waitUntil: "domcontentloaded", timeout: 120000 });
    await page.waitForFunction(() => window.FishUploadWorkbench, null, { timeout: 60000 });
    await page.setInputFiles("#uw-file", path.join(root, "assets/phase2/fishvis-b04-760-1087.webm"));
    await page.waitForFunction(() => { const S = window.FishUploadWorkbench.state(); return S && S.capture; }, null, { timeout: 60000 });
    const legal = await page.evaluate(() => ({ capture: window.FishUploadWorkbench.state().capture, domain: document.querySelector("#uw-domain").value }));
    check("U01_legal_file_bound", { source: "content_hash_manifest", matched: true, profile: "fishvis-v102-rectified" },
      { source: legal.capture.source, matched: legal.capture.matched, profile: legal.capture.profileId },
      legal.capture.source === "content_hash_manifest" && legal.capture.matched === true && legal.capture.profileId === "fishvis-v102-rectified");

    /* invalid file: a text file must fail cleanly */
    const bad = path.join(root, "validation/fishledger/v2/_invalid-upload.txt");
    fs.writeFileSync(bad, "not an image or a video\n");
    await page.setInputFiles("#uw-file", bad);
    await page.waitForTimeout(800);
    const invalid = await page.evaluate(() => ({ status: document.querySelector("#uw-status").textContent, entities: window.FishUploadWorkbench.state().entities.length, kind: window.FishUploadWorkbench.state().kind }));
    check("U02_invalid_file_clean_failure", { noEntities: true, kind: null, status: "unreadable" },
      { status: invalid.status, entities: invalid.entities, kind: invalid.kind },
      invalid.entities === 0 && invalid.kind === null && /无法解码|Unreadable|invalid/.test(invalid.status) && errors.length === 0);
    fs.unlinkSync(bad);

    /* ONNX 503 shows a reason and the return link works */
    const p2 = await context.newPage();
    const failed = [];
    p2.on("pageerror", e => errors.push(e.message));
    await p2.goto(base + "upload.html", { waitUntil: "domcontentloaded", timeout: 120000 });
    await p2.waitForFunction(() => window.FishUploadWorkbench, null, { timeout: 60000 });
    await p2.setInputFiles("#uw-file", path.join(root, "assets/demo-videos/fishvis-b02-840-10s.mp4"));
    await p2.waitForFunction(() => window.FishUploadWorkbench.state().capture?.matched, null, { timeout: 60000 });
    await p2.route("**/*.onnx*", r => { failed.push(new URL(r.request().url()).pathname); return r.fulfill({ status: 503, body: "offline preflight" }); });
    await p2.click("#uw-detect");
    await p2.waitForFunction(() => !window.FishUploadWorkbench.state().busy && /detector could not load|analysis failed/i.test(document.querySelector("#uw-status").textContent), null, { timeout: 60000 });
    const fault = await p2.evaluate(() => ({ status: document.querySelector("#uw-status").textContent, entities: window.FishUploadWorkbench.state().entities.length, hasReturn: !!document.querySelector('a[href="index.html#fdwe"]') }));
    check("U03_onnx_503_reason", { failed: true, entities: 0, hasReturn: true }, { failed: failed.length > 0, entities: fault.entities, hasReturn: fault.hasReturn },
      failed.length > 0 && fault.entities === 0 && fault.hasReturn && /detector could not load|analysis failed/i.test(fault.status));
    await p2.click('a[href="index.html#fdwe"]');
    await p2.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });
    const back = await p2.evaluate(() => ({ policy: window.__fishledger.state.scenes.fdwe.snapshot.policy.id, refs: window.__fishledger.state.scenes.fdwe.sample.references.length }));
    check("U04_return_to_cached_demo", { policy: "fdwe_baseline", refs: 5 }, back, back.policy === "fdwe_baseline" && back.refs === 5);
    await p2.close();

    /* offline: no external dependency blocks the entry */
    const off = await context.newPage();
    off.on("pageerror", e => errors.push(e.message));
    await off.route("https://**", r => r.abort());
    await off.goto(base + "index.html", { waitUntil: "load", timeout: 60000 });
    await off.waitForFunction(() => window.__fishledger?.state.scenes.fishvis.snapshot &&
      document.querySelector("#fvVideo").videoWidth > 0, null, { timeout: 60000 });
    const offline = await off.evaluate(() => ({
      task: window.__fishledger.state.tab, chart: !!document.querySelector("#fishvisPlot"),
      mode: document.querySelector("#modeBadge").textContent
    }));
    check("U05_offline_entry", { task: "fishvis", chart: true, mode: "Saved example results" }, offline,
      offline.task === "fishvis" && offline.chart && offline.mode === "Saved example results");
    await off.close();

    /* retry after a failed scene resource */
    const retry = await context.newPage();
    retry.on("pageerror", e => errors.push(e.message));
    let first = true;
    await retry.route("**/2021_02_25_den_helder_1148_rgb.json*", r => {
      if (first) { first = false; return r.fulfill({ status: 404, body: "temporarily missing" }); }
      return r.continue();
    });
    await retry.goto(base + "index.html#fdwe", { waitUntil: "load", timeout: 60000 });
    await retry.waitForFunction(() => /could not load|entry unavailable/i.test(document.querySelector("#fdweError").innerText || ""), null, { timeout: 30000 });
    await retry.unroute("**/2021_02_25_den_helder_1148_rgb.json*");
    await retry.click('[data-retry="fdwe"]');
    await ready(retry);
    const retried = await retry.evaluate(() => window.__fishledger.state.scenes.fdwe.snapshot.records.length);
    check("U06_retry_after_failure", 10, retried, retried === 10);
    await retry.close();

    /* archive deep link and old URL */
    const arc = await context.newPage();
    await arc.goto(base + "archive/index.html", { waitUntil: "load", timeout: 60000 });
    const links = await arc.locator("a").evaluateAll(a => a.map(x => new URL(x.href).pathname));
    check("U07_archive_deep_links", true, links, links.some(x => x.endsWith("/legacy-workbench.html")) && links.some(x => x.endsWith("/upload.html")) && links.some(x => x.endsWith("/phase2-demo.html")));
    await arc.click('a[href="../legacy-workbench.html"]');
    await arc.waitForFunction(() => document.querySelector("#legacyBanner"), null, { timeout: 30000 });
    check("U08_legacy_banner", true, await arc.evaluate(() => document.querySelector("#legacyBanner").innerText.includes("Legacy workspace")), true);
    await arc.close();
    const old = await context.newPage();
    await old.goto(base + "fishledger.html?x=1#griidc", { waitUntil: "domcontentloaded", timeout: 60000 });
    await old.waitForFunction(() => /index\.html/.test(location.pathname) && location.search === "?x=1" && location.hash === "#griidc", null, { timeout: 30000 });
    await ready(old);
    check("U09_old_url", true, await old.evaluate(() => ({ p: location.pathname, s: location.search, h: location.hash })), true);
    await old.close();

    check("U10_no_page_errors", 0, errors.length, errors.length === 0);
  } catch (e) {
    check("U_fatal", "no exception", e.message, false);
    console.error(e);
  } finally {
    const passed = results.filter(r => r.pass).length, total = results.length;
    const report = { schemaVersion: "fishledger-upload-errors-v2", target: base, checks: results, passed, total, allPassed: passed === total, errors };
    const outputPath = process.env.FISHLEDGER_UPLOAD_ERRORS_OUT || path.join(root, "validation/fishledger/v2/upload-errors.json");
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed, total, allPassed: report.allPassed }, null, 1));
    await browser.close();
    server.close();
    process.exit(report.allPassed ? 0 : 1);
  }
})().catch(e => { console.error(e); process.exit(2); });
