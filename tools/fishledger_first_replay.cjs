/* Verify the cached first replay performs zero ONNX requests and record the
 * first-screen resource envelope.  Runs under /fishfish/. */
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
const port = 8038;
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
      res.writeHead(200, { "Content-Type": types[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "public, max-age=3600" });
      fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve, reject) => { server.on("error", reject); server.listen(port, "127.0.0.1", () => resolve(server)); });
}
(async () => {
  const server = await startServer();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const onnx = [], failures = [];
  page.on("request", r => { if (/\.onnx(\?|$)/.test(r.url())) onnx.push(r.url()); });
  page.on("response", r => { if (r.status() >= 400) failures.push(r.status() + " " + r.url()); });
  try {
    await page.goto(base + "index.html", { waitUntil: "load", timeout: 120000 });
    await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot &&
      document.querySelector("#fdweCanvas").width === 1280, null, { timeout: 60000 });
    const perf = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0] || {};
      const fcp = performance.getEntriesByName("first-contentful-paint")[0];
      const res = performance.getEntriesByType("resource").map(r => ({ name: r.name.split("/").pop(), bytes: r.transferSize || 0 }));
      return { fcp: fcp ? fcp.startTime : null, load: nav.loadEventEnd, domContentLoaded: nav.domContentLoadedEventEnd,
        resources: res.length, resourceBytes: res.reduce((a, r) => a + r.bytes, 0), resourceNames: res.map(r => r.name),
        mode: document.querySelector("#modeBadge").textContent, buildId: window.__fishledger.state.entry.buildId };
    });
    const out = { schemaVersion: "fishledger-first-replay-v2", target: base, onnxRequests: onnx.length,
      onnx: onnx, failures, ...perf, allPassed: onnx.length === 0 && failures.length === 0 };
    fs.writeFileSync(path.join(root, "validation/fishledger/v2/first-replay.json"), JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 1));
    process.exit(out.allPassed ? 0 : 1);
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(2); });
