/* P3 performance protocol: same machine, browser, viewport and origin.
 *
 * 5 cold/warm pairs for the old workbench and the new entry, alternating order.
 * Each pair uses a new browser context for the first visit and the same context
 * for the second navigation; transfer sizes check whether the warm visit hit
 * the cache.  Cached actions are repeated 30 times; heavy actions at least 5
 * where the protocol asks for it.  Raw values, median, range and failures are
 * saved to validation/fishledger/v2/performance.json.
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
const out = path.join(root, "validation/fishledger/v2/performance.json");
const port = 8037;
const base = `http://127.0.0.1:${port}/fishfish/`;
function startServer() {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
    ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
    ".webm": "video/webm", ".mp4": "video/mp4", ".onnx": "application/octet-stream", ".wasm": "application/wasm" };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || "/").split("?")[0]);
    if (!url.startsWith("/fishfish/")) { res.writeHead(404); return res.end("not found"); }
    const file = path.resolve(root, url.slice("/fishfish/".length));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end("forbidden"); }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); return res.end("not found"); }
      res.writeHead(200, { "Content-Type": types[path.extname(file).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "public, max-age=3600" });
      fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve, reject) => { server.on("error", reject); server.listen(port, "127.0.0.1", () => resolve(server)); });
}
function stats(values) {
  const v = values.filter(x => x != null && isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, median: null, min: null, max: null };
  return { n: v.length, median: v[Math.floor(v.length / 2)], min: v[0], max: v[v.length - 1] };
}
async function visit(page, target) {
  const t0 = Date.now();
  let failures = [];
  const onFail = r => { if (r.status() >= 400) failures.push(r.status() + " " + r.url()); };
  page.on("response", onFail);
  await page.goto(base + target, { waitUntil: "load", timeout: 180000 });
  const loadMs = Date.now() - t0;
  if (target === "index.html") {
    await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot &&
      document.querySelector("#fdweCanvas") && document.querySelector("#fdweCanvas").width === 1280, null, { timeout: 60000 });
  } else {
    await page.waitForFunction(() => {
      const c = document.querySelector("canvas");
      return window.FishUploadWorkbench || (c && c.width > 0);
    }, null, { timeout: 60000 });
  }
  const readyMs = Date.now() - t0;
  const perf = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0] || {};
    const fcp = performance.getEntriesByName("first-contentful-paint")[0];
    const res = performance.getEntriesByType("resource").map(r => ({ name: r.name.split("/").pop(), bytes: r.transferSize || 0, ms: r.duration }));
    const c = document.querySelector("canvas");
    return { fcp: fcp ? fcp.startTime : null, domContentLoaded: nav.domContentLoadedEventEnd, loadEvent: nav.loadEventEnd,
      resources: res.length, resourceBytes: res.reduce((a, r) => a + r.bytes, 0),
      slowest: res.sort((a, b) => b.ms - a.ms).slice(0, 6), longTasks: (window.__longTasks || []).slice() };
  }).catch(() => ({}));
  page.off("response", onFail);
  return { target, loadMs, readyMs, ...perf, failures };
}
(async () => {
  const server = await startServer();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const report = { schemaVersion: "fishledger-performance-v2", measuredAt: new Date().toISOString(),
    environment: { browser: browser.version(), viewport: "1600x1000", origin: base, device: "local headless Chrome" },
    firstScreenPairs: [], cachedActions: {}, heavy: {}, errors: [] };
  try {
    // 5 cold/warm pairs, alternating order.
    for (let i = 0; i < 5; i++) {
      const order = i % 2 === 0 ? ["legacy-workbench.html", "index.html"] : ["index.html", "legacy-workbench.html"];
      const pair = { i, order, runs: [] };
      for (const target of order) {
        const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          window.__longTasks = [];
          try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__longTasks.push(e.duration); }).observe({ entryTypes: ["longtask"] }); } catch (e) {}
        });
        const cold = await visit(page, target);
        const warm = await visit(page, target);
        pair.runs.push({ target, cold, warm });
        await ctx.close();
      }
      report.firstScreenPairs.push(pair);
    }

    // Cached actions on the new entry: policy change and scale toggle, 30 each.
    {
      const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
      const page = await ctx.newPage();
      await page.goto(base + "index.html", { waitUntil: "load", timeout: 120000 });
      await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });
      const policyTimes = await page.evaluate(async () => {
        const out = [];
        const sel = document.querySelector("#fdwePolicy");
        for (let i = 0; i < 30; i++) {
          const t = performance.now();
          sel.value = i % 2 ? "fdwe_baseline" : "fdwe_strict";
          sel.dispatchEvent(new Event("change"));
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          out.push(performance.now() - t);
        }
        return out;
      });
      await page.click('#tabs button[data-tab="fishvis"]');
      await page.waitForFunction(() => window.__fishledger.state.scenes.fishvis.snapshot, null, { timeout: 30000 });
      const scaleTimes = await page.evaluate(async () => {
        const out = [];
        for (let i = 0; i < 30; i++) {
          const t = performance.now();
          document.querySelector(i % 2 ? '#scaleToggle button[data-scale="on"]' : '#scaleToggle button[data-scale="off"]').click();
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          out.push(performance.now() - t);
        }
        return out;
      });
      await page.click('#tabs button[data-tab="ledger"]');
      await page.waitForFunction(() => window.__fishledger.state.ledger.snapshot, null, { timeout: 60000 });
      const ledgerTimes = await page.evaluate(async () => {
        const out = [];
        for (let i = 0; i < 30; i++) {
          const t = performance.now();
          document.querySelector("#ledgerScene").value = i % 2 ? "FishVIS" : "";
          document.querySelector("#ledgerScene").dispatchEvent(new Event("change"));
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          out.push(performance.now() - t);
        }
        return out;
      });
      report.cachedActions = { policy: { raw: policyTimes, ...stats(policyTimes) },
        scale: { raw: scaleTimes, ...stats(scaleTimes) }, ledger: { raw: ledgerTimes, ...stats(ledgerTimes) } };
      await ctx.close();
    }

    // Heavy: FDWE image full inference + policy recompute.
    {
      const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      const t0 = Date.now();
      await page.goto(base + "upload.html", { waitUntil: "load", timeout: 180000 });
      await page.waitForFunction(() => window.FishCore && window.FishCore.ensureModels, null, { timeout: 60000 });
      const init = await page.evaluate(async () => {
        const t = () => performance.now();
        const a = t(); await FishCore.ensureModels(); const detectInit = t() - a;
        const b = t(); await FishCore.ensureClassifier(); const clsInit = t() - b;
        return { detectInitMs: detectInit, classifierInitMs: clsInit, status: FishCore.pipelineStatus ? FishCore.pipelineStatus() : {} };
      });
      const infer = await page.evaluate(async () => {
        const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = "assets/fdwe/2021_02_25_den_helder_1002_rgb.jpg"; });
        const cv = document.createElement("canvas"); cv.width = im.naturalWidth; cv.height = im.naturalHeight;
        cv.getContext("2d").drawImage(im, 0, 0);
        const a = performance.now(); const dets = await FishCore.detectOnCanvas(cv); const detectMs = performance.now() - a;
        let classifyMs = null;
        if (dets.length) { const b = performance.now(); await FishCore.classifyCrop(cv, dets[0]); classifyMs = performance.now() - b; }
        return { width: cv.width, height: cv.height, detections: dets.length, detectMs, classifyMs };
      });
      const heavy = { modelInit: init, image: infer, wallMs: Date.now() - t0, errors };
      await page.goto(base + "index.html", { waitUntil: "load", timeout: 120000 });
      await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });
      heavy.policyRecompute = await page.evaluate(async () => {
        const out = [];
        for (let i = 0; i < 5; i++) {
          const t = performance.now();
          const sel = document.querySelector("#fdwePolicy");
          sel.value = i % 2 ? "fdwe_baseline" : "fdwe_strict";
          sel.dispatchEvent(new Event("change"));
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          out.push(performance.now() - t);
        }
        return { raw: out };
      }).catch(e => ({ error: e.message }));
      report.heavy.fdweImage = heavy;
      await ctx.close();
    }

    // Heavy: 41 s replay preparation, cached scale recompute and full upload.
    {
      const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(base + "upload.html", { waitUntil: "load", timeout: 180000 });
      await page.waitForFunction(() => window.FishUploadWorkbench, null, { timeout: 60000 });
      const t0 = Date.now();
      await page.setInputFiles("#uw-file", path.join(root, "assets/phase2/fishvis-b04-760-1087.webm"));
      await page.waitForFunction(() => window.FishUploadWorkbench.state().capture?.matched, null, { timeout: 60000 });
      const prepMs = Date.now() - t0;
      const runs = [];
      for (let i = 0; i < 5; i++) {
        await page.click("#uw-analyze");
        await page.waitForFunction(() => !window.FishUploadWorkbench.state().busy && /整段完成|整段分析失败/.test(document.querySelector("#uw-status").textContent), null, { timeout: 1800000 });
        const state = await page.evaluate(() => ({ status: document.querySelector("#uw-status").textContent,
          entities: window.FishUploadWorkbench.state().entities.length, summary: window.FishUploadWorkbench.state().summary }));
        runs.push({ i, status: state.status, entities: state.entities, completed: /整段完成/.test(state.status) });
      }
      report.heavy.fishvisUpload = { replayPrepMs: prepMs, runs, errors };
      await ctx.close();
    }

    report.cachedActions30 = true;
    fs.writeFileSync(out, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ pairs: report.firstScreenPairs.length, cached: report.cachedActions,
      heavy: { fdweImage: report.heavy.fdweImage && { wallMs: report.heavy.fdweImage.wallMs, init: report.heavy.fdweImage.modelInit },
        fishvis: report.heavy.fishvisUpload && { prepMs: report.heavy.fishvisUpload.replayPrepMs, completed: report.heavy.fishvisUpload.runs.filter(r => r.completed).length } } }, null, 1));
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
