/* Online GRIIDC overlay check: boxes follow the nearest sampled frame and the
 * default-off toggle clears them. Saves JSON + screenshot for the release log. */
const { chromium } = require("D:/fishfish/claude-track/notes/test-tools/node_modules/playwright");
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const base = "https://estrella15236.github.io/fishfish/";
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push("page: " + e.message));
  page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("response", r => { if (r.status() >= 400) errors.push("http " + r.status() + " " + r.url()); });
  const alpha = () => page.evaluate(() => {
    const c = document.querySelector("#griidcCanvas");
    const g = c.getContext("2d");
    if (!c.width || !c.height) return 0;
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  });
  const seek = async t => {
    await page.evaluate(t => { document.querySelector("#griidcVideo").currentTime = t; }, t);
    await page.waitForTimeout(2500);
    return page.evaluate(() => document.querySelector("#gTime").textContent);
  };
  try {
    await page.goto(base, { waitUntil: "load", timeout: 120000 });
    await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });
    await page.click('#tabs button[data-tab="griidc"]');
    await page.waitForFunction(() => window.__fishledger.state.scenes.griidc.snapshot, null, { timeout: 30000 });
    await page.waitForFunction(() => document.querySelector("#griidcVideo").readyState >= 1, null, { timeout: 30000 });
    const initial = await page.evaluate(() => ({ checked: document.querySelector("#gBoxes").checked, time: document.querySelector("#gTime").textContent }));
    const off = await alpha();
    await page.check("#gBoxes");
    const t0 = await seek(0), a0 = await alpha();
    const t4 = await seek(4), a4 = await alpha();
    const t10 = await seek(10), a10 = await alpha();
    const t45 = await seek(4.5), a45 = await alpha();
    await page.uncheck("#gBoxes"); await page.waitForTimeout(400);
    const off2 = await alpha();
    await page.screenshot({ path: path.join(root, "validation/fishledger/v2/screens/live-griidc-boxes.png"), fullPage: true });
    const out = { schemaVersion: "fishledger-live-griidc-v1", base, initial, off, t0, a0, t4, a4, t10, a10, t45, a45, off2, errors,
      expected: { off: 0, t0: 0, t4: 4, t10: 10, t45: 4.5, off2: 0 } };
    fs.writeFileSync(path.join(root, "validation/fishledger/v2/live-griidc-boxes.json"), JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 1));
    process.exit(errors.length ? 1 : 0);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(2); });
