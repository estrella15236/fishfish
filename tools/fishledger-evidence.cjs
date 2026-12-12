/* Capture the English three-scenario screenshots and download originals for
 * the P3 closeout package.  Runs under /fishfish/ with a clean Chrome context. */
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
const out = path.join(root, "validation/fishledger/v2");
const port = 8036;
const base = `http://127.0.0.1:${port}/fishfish/`;
function startServer() {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
    ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webm": "video/webm", ".mp4": "video/mp4" };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || "/").split("?")[0]);
    if (!url.startsWith("/fishfish/")) { res.writeHead(404); return res.end("not found"); }
    const file = path.resolve(root, url.slice("/fishfish/".length));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end("forbidden"); }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "Content-Type": types[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-store" });
      fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve, reject) => { server.on("error", reject); server.listen(port, "127.0.0.1", () => resolve(server)); });
}
async function download(page, selector, name) {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click(selector)]);
  const dest = path.join(out, name);
  await dl.saveAs(dest);
  return dest;
}
(async () => {
  fs.mkdirSync(path.join(out, "screens"), { recursive: true });
  const server = await startServer();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1050 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    await page.goto(base + "index.html", { waitUntil: "load", timeout: 120000 });
    await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });
    await page.selectOption("#fdweSample", "2021_02_25_den_helder_1148_rgb.png");
    await page.waitForFunction(() => window.__fishledger.state.scenes.fdwe.sampleId === "2021_02_25_den_helder_1148_rgb.png");
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, "screens/fdwe-1148-baseline.png"), fullPage: true });
    await download(page, "#fdweExportJson", "fdwe-1148-baseline.json");
    await download(page, "#fdweExportCsv", "fdwe-1148-baseline.csv");
    await page.selectOption("#fdwePolicy", "fdwe_strict");
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, "screens/fdwe-1148-strict.png"), fullPage: true });
    await download(page, "#fdweExportJson", "fdwe-1148-strict.json");
    await download(page, "#fdweExportCsv", "fdwe-1148-strict.csv");

    // FishVIS rejected cases #26, #35 and range #31
    await page.click('#tabs button[data-tab="fishvis"]');
    await page.waitForFunction(() => window.__fishledger.state.scenes.fishvis.snapshot, null, { timeout: 30000 });
    await page.waitForFunction(() => { const v = document.querySelector("#fvVideo"); return v && v.videoWidth > 0; }, null, { timeout: 30000 });
    for (const [obj, name] of [["26", "fishvis-26-species"], ["35", "fishvis-35-species"], ["31", "fishvis-31-range"]]) {
      await page.click(`#fvTable tr[data-obj="${obj}"]`);
      await page.waitForTimeout(700);
      await page.screenshot({ path: path.join(out, `screens/${name}.png`), fullPage: true });
    }
    await page.click('#scaleToggle button[data-scale="off"]');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, "screens/fishvis-scale-off.png"), fullPage: true });

    // GRIIDC 4 s frame (17 detections) and track #6 sampling gap
    await page.click('#tabs button[data-tab="griidc"]');
    await page.waitForFunction(() => window.__fishledger.state.scenes.griidc.snapshot, null, { timeout: 30000 });
    await page.waitForTimeout(600);
    await page.selectOption("#gFrame", "4");
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(out, "screens/griidc-frame4.png"), fullPage: true });
    const track6 = await page.evaluate(() => {
      const c = window.__fishledger.state.scenes.griidc.counts;
      return { trackId: 6, times: c.stats.samplingGapExample, frame4: c.stats.frame4Example,
        counts: c.stats.counts, median: c.stats.median, unique: c.stats.uniqueCount,
        inventory: c.inventory };
    });
    fs.writeFileSync(path.join(out, "griidc-track6.json"), JSON.stringify(track6, null, 2));

    // Ledger default state 1148 + Strict + Scale off = 78 records / 32 rejected
    await page.click('#tabs button[data-tab="ledger"]');
    await page.waitForFunction(() => window.__fishledger.state.ledger.snapshot, null, { timeout: 60000 });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(out, "screens/ledger-78.png"), fullPage: true });
    await download(page, "#ledgerJson", "ledger-78.json");
    await download(page, "#ledgerCsv", "ledger-78.csv");

    const ui = await page.evaluate(() => {
      const s = window.__fishledger.state.ledger.snapshot;
      const by = k => { const o = {}; for (const r of s.records) o[r[k]] = (o[r[k]] || 0) + 1; return o; };
      return { snapshot_id: s.snapshot_id, records: s.records.length, status: by("status"), scene: by("scene"),
        source: by("source"), type: by("type"), mode: s.mode, policy: s.policy.id };
    });
    fs.writeFileSync(path.join(out, "contract-ui.json"), JSON.stringify({ schemaVersion: "fishledger-contract-ui-v2", ledger: ui,
      screenshots: fs.readdirSync(path.join(out, "screens")).filter(x => x.endsWith(".png")).sort(), errors }, null, 2));
    console.log(JSON.stringify({ ui, screenshots: fs.readdirSync(path.join(out, "screens")).length, errors }, null, 1));
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
