/* FishLedger end-to-end UI acceptance (10 categories + extra paths).
 *
 * Serves the site under /fishfish/, uses a clean Chrome context, reads real DOM,
 * snapshots, downloads and the browser cache.  Each case records input,
 * expected, actual and pass/fail in validation/fishledger/v2/ui-acceptance.json.
 */
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const C = require('../fishledger-contracts.js');

function loadPlaywright() {
  const c = [];
  if (process.env.PLAYWRIGHT_PATH) c.push(process.env.PLAYWRIGHT_PATH);
  c.push(path.resolve(__dirname, '..', '..', 'notes', 'test-tools', 'node_modules', 'playwright'));
  c.push('playwright');
  for (const x of c) { try { return require(x); } catch (e) {} }
  throw new Error('playwright not found');
}
const root = path.resolve(__dirname, '..');
const port = Number(process.env.FISHLEDGER_TEST_PORT || 8031);
const base = `http://127.0.0.1:${port}/fishfish/`;
const results = [];
const serveOnly = process.argv.includes("--serve");
const reportPath = process.env.FISHLEDGER_UI_REPORT || path.join(root, "validation/fishledger/v2/ui-acceptance.json");
function check(id, expected, actual, pass) {
  const row = { id, expected, actual, pass: !!pass };
  results.push(row);
  console.log(id, row.pass ? 'PASS' : 'FAIL', JSON.stringify({ expected, actual }).slice(0, 500));
  return row.pass;
}
function section(name) { results.push({ id: name, section: true, pass: true }); }

/* Static server that exposes the site at /fishfish/ exactly like Pages. */
function startServer() {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
    ".wasm": "application/wasm", ".css": "text/css",
    ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webm": "video/webm",
    ".mp4": "video/mp4", ".onnx": "application/octet-stream", ".csv": "text/csv" };
  const server = http.createServer((req, res) => {
    let url = decodeURIComponent((req.url || "/").split("?")[0]);
    if (url === "/" || url === "/fishfish" || url === "/fishfish/") { res.writeHead(302, { Location: "/fishfish/index.html" }); return res.end(); }
    if (!url.startsWith("/fishfish/")) { res.writeHead(404); return res.end("not under /fishfish/"); }
    const rel = url.slice("/fishfish/".length);
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) && file !== root) { res.writeHead(403); return res.end("forbidden"); }
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); return res.end("not found"); }
      const headers = { "Content-Type": types[path.extname(file).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store", "Accept-Ranges": "bytes", "Content-Length": st.size };
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
        if (start > end) {
          res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
          return res.end();
        }
        res.writeHead(206, { ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${st.size}` });
        return req.method === "HEAD" ? res.end() : fs.createReadStream(file, { start, end }).pipe(res);
      }
      res.writeHead(200, headers);
      return req.method === "HEAD" ? res.end() : fs.createReadStream(file).pipe(res);
    });
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function parseCSV(text) {
  const rows = []; let row = []; let cell = ""; let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  const header = rows.shift();
  return rows.filter(r => r.length > 1).map(r => {
    const o = {}; for (let i = 0; i < header.length; i++) o[header[i]] = r[i]; return o;
  });
}
function csvValue(text) { return text === "null" ? null : (() => { try { return JSON.parse(text); } catch (e) { return text; } })(); }

async function download(page, selector) {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click(selector)]);
  return dl.path();
}
async function waitFdwe(page, imageId) {
  await page.waitForFunction(id => {
    const s = window.__fishledger.state.scenes.fdwe;
    return s && s.snapshot && s.sampleId === id;
  }, imageId, { timeout: 30000 });
}
async function setPolicy(page, id) {
  await page.click(`#fdwePolicyButtons button[data-policy="${id}"]`);
  await page.waitForFunction(pid => window.__fishledger.state.scenes.fdwe.snapshot.policy.id === pid, id, { timeout: 15000 });
}
async function openTab(page, tab) {
  if (tab === "ledger") {
    await page.click("#openLedger");
    await page.waitForFunction(() => window.__fishledger.state.ledger.snapshot, null, { timeout: 60000 });
    await page.waitForTimeout(100);
    return;
  }
  await page.click(`#tabs button[data-tab="${tab}"]`);
  if (tab === "fishvis") await page.waitForFunction(() => window.__fishledger.state.scenes.fishvis.snapshot, null, { timeout: 30000 });
  if (tab === "griidc") await page.waitForFunction(() => window.__fishledger.state.scenes.griidc.snapshot, null, { timeout: 30000 });
  await page.waitForTimeout(150);
}
async function setGriidcFrame(page, value) {
  await page.evaluate(v => window.__fishledger.setGriidcFrame(v), value);
  await page.waitForTimeout(80);
}
async function fdweCounts(page) {
  return page.evaluate(() => {
    const ev = window.__fishledger.state.scenes.fdwe.snapshot.evaluation;
    const preds = ev.observations.filter(o => o.evidenceSource === "regression");
    const accepted = preds.filter(o => o.status === "accepted");
    const K = accepted.filter(o => o.meta && o.meta.matched && o.meta.species === o.meta.trueSpecies);
    return { accepted: accepted.length, K: K.length, mae: window.__fishledger.C.fdweMetrics(preds).weightCorrectMaeG };
  });
}
async function fvCounts(page) {
  return page.evaluate(() => {
    const ev = window.__fishledger.state.scenes.fishvis.snapshot.evaluation.observations;
    const c = f => ev.filter(f).length;
    return {
      det: c(o => o.status === "accepted" && o.evidenceSource === "detection" && o.observationType === "count"),
      px: c(o => o.status === "accepted" && o.evidenceSource === "detection" && o.observationType === "length"),
      tl: c(o => o.status === "accepted" && o.evidenceSource === "regression" && o.observationType === "length"),
      lwr: c(o => o.status === "accepted" && o.evidenceSource === "LWR"),
      entities: window.__fishledger.state.scenes.fishvis.entities.entities.length,
      video: (() => { const v = document.querySelector("#fvVideo"); return !!v && !!v.getAttribute("src") && v.videoWidth > 0; })(),
      canvas: (() => { const c = document.querySelector("#fvCanvas"); return !!c && c.width > 0; })()
    };
  });
}
async function useFrozenCohort(page) {
  await page.click('#fvBatchView');
  await page.selectOption('#fvCoverageScope', 'evaluation');
  await page.waitForFunction(() => window.__fishledger.state.scenes.fishvis.snapshot.records.length === 52);
  await page.click('#fvBatchView');
}
async function ledgerState(page) {
  return page.evaluate(() => {
    const s = window.__fishledger.state.ledger.snapshot;
    const by = k => { const o = {}; for (const r of s.records) o[r[k]] = (o[r[k]] || 0) + 1; return o; };
    return { n: s.records.length, status: by("status"), scene: by("scene"), source: by("source"),
      snapshot_id: s.snapshot_id, rows: document.querySelectorAll("#ledgerTable tbody tr[data-obs]").length };
  });
}
async function setFilters(page, f) {
  await page.evaluate(x => window.__fishledger.setLedgerFilters(x), f);
  await page.waitForTimeout(120);
}

(async () => {
  const server = await startServer();
  if (serveOnly) {
    console.log(base);
    return;
  }
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await context.route(/^https:\/\/(cdn\.tailwindcss\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, r => r.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("response", r => { if (r.status() >= 400) errors.push("http " + r.status() + " " + r.url()); });

  try {
    await page.goto(base + "index.html", { waitUntil: "load", timeout: 120000 });
    await page.locator("#opening button").click();
    await page.locator("#opening").waitFor({state:"hidden"});
    await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });

    /* ---------------------------------------------------------------- 01 撤销 */
    section("01 撤销 · scale off");
    await openTab(page, "fishvis");
    const fullVideo = await fvCounts(page);
    check("01_full_video", "22 recorded entities, 19 lengths and 12 estimates", fullVideo,
      fullVideo.entities === 22 && fullVideo.px === 19 && fullVideo.tl === 19 && fullVideo.lwr === 12);
    await useFrozenCohort(page);
    await page.click('#scaleToggle button[data-scale="off"]');
    await page.waitForTimeout(250);
    let fv = await fvCounts(page);
    check("01_scale_off_counts", { det: 13, px: 13, tl: 0, lwr: 0 }, { det: fv.det, px: fv.px, tl: fv.tl, lwr: fv.lwr },
      fv.det === 13 && fv.px === 13 && fv.tl === 0 && fv.lwr === 0);
    check("01_video_and_boxes_retained", { entities: 13, video: true, canvas: true }, { entities: fv.entities, video: fv.video, canvas: fv.canvas },
      fv.entities === 13 && fv.video && fv.canvas);
    const weightText = await page.evaluate(() => {
      const ev = window.__fishledger.state.scenes.fishvis.snapshot.evaluation.observations.filter(o => o.evidenceSource === "LWR");
      return { allNull: ev.every(o => o.effectiveValue === null), reasons: ev.every(o => (o.reasons || []).length > 0) };
    });
    check("01_weight_summary_empty", { allNull: true, reasons: true }, weightText, weightText.allNull && weightText.reasons);

    /* ---------------------------------------------------------------- 02 恢复 */
    section("02 恢复 · three toggle rounds");
    await page.click('#scaleToggle button[data-scale="on"]');
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => {
      const ev = window.__fishledger.state.scenes.fishvis.snapshot.evaluation.observations;
      const m = {};
      for (const o of ev) if (o.evidenceSource === "LWR" || (o.observationType === "length" && o.unit === "mm"))
        m[o.id] = [o.status, o.effectiveValue, (o.reasons || []).map(x => x.code)];
      return m;
    });
    for (let i = 0; i < 3; i++) {
      await page.click('#scaleToggle button[data-scale="off"]'); await page.waitForTimeout(80);
      await page.click('#scaleToggle button[data-scale="on"]'); await page.waitForTimeout(80);
    }
    const after = await page.evaluate(() => {
      const ev = window.__fishledger.state.scenes.fishvis.snapshot.evaluation.observations;
      const m = {};
      for (const o of ev) if (o.evidenceSource === "LWR" || (o.observationType === "length" && o.unit === "mm"))
        m[o.id] = [o.status, o.effectiveValue, (o.reasons || []).map(x => x.code)];
      return m;
    });
    fv = await fvCounts(page);
    check("02_restore_counts", { tl: 13, lwr: 8 }, { tl: fv.tl, lwr: fv.lwr }, fv.tl === 13 && fv.lwr === 8);
    check("02_restore_identical", before, after, JSON.stringify(before) === JSON.stringify(after));

    /* ---------------------------------------------------------------- 03 物种 */
    section("03 物种 · revoke #21 species");
    const sp = await page.evaluate(() => {
      const s = window.__fishledger.state.scenes.fishvis;
      const e = s.entities.entities.find(x => x.objectId === "21");
      e.speciesAccepted = false;
      window.__fishledger.rebuildFishvis();
      const ev = s.snapshot.evaluation.observations;
      const count = (f) => ev.filter(f).length;
      const revoked = { tl: count(o => o.status === "accepted" && o.observationType === "length" && o.unit === "mm"),
        lwr: count(o => o.status === "accepted" && o.evidenceSource === "LWR") };
      e.speciesAccepted = true;
      window.__fishledger.rebuildFishvis();
      const ev2 = s.snapshot.evaluation.observations;
      const restored = ev2.filter(o => o.status === "accepted" && o.evidenceSource === "LWR").length;
      const bad = s.entities.entities.filter(x => ["26", "35"].includes(x.objectId)).map(x => [x.objectId, x.speciesAccepted, x.reasons]);
      const ranged = s.entities.entities.filter(x => ["25", "28", "31"].includes(x.objectId)).map(x => [x.objectId, x.inRange]);
      return { revoked, restored, bad, ranged };
    });
    check("03_species_revoke", { tl: 13, lwr: 7 }, sp.revoked, sp.revoked.tl === 13 && sp.revoked.lwr === 7);
    check("03_species_restore", 8, sp.restored, sp.restored === 8);
    check("03_species_26_35", true, sp.bad, sp.bad.length === 2 && sp.bad.every(x => x[1] === false && Array.isArray(x[2])));
    check("03_range_25_28_31", true, sp.ranged, sp.ranged.length === 3 && sp.ranged.every(x => x[1] === false));

    /* ---------------------------------------------------------------- 04 策略 */
    section("04 策略 · 1148 and 1471");
    await openTab(page, "fdwe");
    await page.selectOption("#fdweSample", "2021_02_25_den_helder_1148_rgb.png");
    await waitFdwe(page, "2021_02_25_den_helder_1148_rgb.png");
    const seq = {};
    for (const pid of ["fdwe_baseline", "fdwe_strict", "fdwe_baseline"]) {
      await setPolicy(page, pid);
      seq[pid + ":" + Object.keys(seq).length] = await fdweCounts(page);
    }
    const vals = Object.values(seq);
    check("04_1148_A_5_0_5", [5, 0, 5], vals.map(v => v.accepted), JSON.stringify(vals.map(v => v.accepted)) === "[5,0,5]");
    check("04_1148_K_2_0_2", [2, 0, 2], vals.map(v => v.K), JSON.stringify(vals.map(v => v.K)) === "[2,0,2]");
    check("04_1148_K0_mae_null", null, vals[1].mae, vals[1].mae === null);
    await page.selectOption("#fdweSample", "2021_04_01_wageningen_1471_rgb.png");
    await waitFdwe(page, "2021_04_01_wageningen_1471_rgb.png");
    const p1471 = {};
    for (const pid of ["fdwe_baseline", "fdwe_lenient", "fdwe_moderate", "fdwe_strict"]) {
      await setPolicy(page, pid);
      p1471[pid] = (await fdweCounts(page)).accepted;
    }
    check("04_1471_3_2_0_2", [3, 2, 0, 2], Object.values(p1471), JSON.stringify(Object.values(p1471)) === "[3,2,0,2]");

    /* ---------------------------------------------------------------- 05 实称 */
    section("05 实称 · 5 measured references");
    await page.selectOption("#fdweSample", "2021_02_25_den_helder_1148_rgb.png");
    await waitFdwe(page, "2021_02_25_den_helder_1148_rgb.png");
    const measured = {};
    for (const pid of ["fdwe_baseline", "fdwe_strict", "fdwe_baseline"]) {
      await setPolicy(page, pid);
      measured[pid + ":" + Object.keys(measured).length] = await page.evaluate(() => {
        const ev = window.__fishledger.state.scenes.fdwe.snapshot.evaluation.observations.filter(o => o.evidenceSource === "measured");
        return ev.map(o => [o.id, o.effectiveValue, o.unit, o.evidenceSource]).sort();
      });
    }
    const mvals = Object.values(measured);
    check("05_measured_5", 5, mvals[0].length, mvals.every(x => x.length === 5));
    check("05_measured_identical", mvals[0], mvals[2], JSON.stringify(mvals[0]) === JSON.stringify(mvals[2]));
    const missed = await page.evaluate(() => {
      const s = window.__fishledger.state.scenes.fdwe;
      const preds = s.snapshot.evaluation.observations.filter(o => o.evidenceSource === "regression");
      return s.sample.references.filter(r => !preds.some(p => p.entityId === r.entityId)).length;
    });
    check("05_three_missed", 3, missed, missed === 3);
    const jp = await download(page, "#fdweExportJson");
    const cp = await download(page, "#fdweExportCsv");
    const jd = JSON.parse(fs.readFileSync(jp, "utf8"));
    const cd = parseCSV(fs.readFileSync(cp, "utf8"));
    const jMeasured = jd.records.filter(r => r.source === "measured");
    const cMeasured = cd.filter(r => r.source === "measured");
    check("05_download_measured", 5, { json: jMeasured.length, csv: cMeasured.length }, jMeasured.length === 5 && cMeasured.length === 5);
    check("05_download_values_match", jMeasured.map(r => r.value).sort(), cMeasured.map(r => csvValue(r.value)).sort(),
      JSON.stringify(jMeasured.map(r => r.value).sort()) === JSON.stringify(cMeasured.map(r => csvValue(r.value)).sort()));

    /* ---------------------------------------------------------------- 06 去重 */
    section("06 去重 · GRIIDC frames");
    await openTab(page, "griidc");
    const g = await page.evaluate(() => {
      const s = window.__fishledger.state.scenes.griidc;
      const ev = s.snapshot.evaluation.observations;
      const frames = ev.filter(o => !o.uniqueCount);
      const obs = window.__fishledger.griidcObservations();
      // Simulate the same run being computed twice: every record repeats.
      const dup = obs.map(o => Object.assign({}, o));
      const snap = window.__fishledger.L.makeSnapshot({
        scene: "GRIIDC", run_id: "dup-test", mode: "cached", policy: "count_only",
        observations: [...obs, ...dup],
        ctx: { dataset: "GRIIDC", dataset_version: "x", dataset_doi: "x", mode: "cached",
          policy_version: "x", config_sha256: null, model_ids: [], model_hashes: [],
          asset_id: "x", asset_sha256: null, display_asset_sha256: null }
      });
      const dedup = snap.evaluation.observations.filter(o => o.status === "accepted" && !o.uniqueCount).length;
      return { accepted: frames.filter(o => o.status === "accepted").length,
        median: s.counts.stats.median, unique: ev.find(o => o.uniqueCount).status,
        uniqueReasons: ev.find(o => o.uniqueCount).reasons.map(x => x.code), dedup };
    });
    check("06_15_frame_counts", { accepted: 15, median: 12 }, { accepted: g.accepted, median: g.median }, g.accepted === 15 && g.median === 12);
    check("06_duplicate_same_frame", 15, g.dedup, g.dedup === 15);
    check("06_unique_rejected", { status: "rejected", reasons: ["identity_unresolved"] }, { status: g.unique, reasons: g.uniqueReasons },
      g.unique === "rejected" && g.uniqueReasons.includes("identity_unresolved"));

    /* ---------------------------------------------------------------- 07 空值 */
    section("07 空值 · 32 rejected");
    await openTab(page, "fdwe");
    await page.selectOption("#fdweSample", "2021_02_25_den_helder_1148_rgb.png");
    await waitFdwe(page, "2021_02_25_den_helder_1148_rgb.png");
    await setPolicy(page, "fdwe_strict");
    await openTab(page, "fishvis");
    await page.click('#scaleToggle button[data-scale="off"]');
    await page.waitForTimeout(150);
    await openTab(page, "ledger");
    const led = await ledgerState(page);
    check("07_78_32", { n: 78, rejected: 32 }, { n: led.n, rejected: led.status.rejected }, led.n === 78 && led.status.rejected === 32);
    const nullChecks = await page.evaluate(() => {
      const recs = window.__fishledger.state.ledger.snapshot.records.filter(r => r.status === "rejected");
      return {
        n: recs.length,
        nullValues: recs.every(r => r.value === null),
        reasons: recs.every(r => Array.isArray(r.reasons) && r.reasons.length > 0),
        griidcNoRef: recs.filter(r => r.scene === "GRIIDC").every(r => r.reference_value === null && r.reference_provenance === null),
        fdweNoCal: recs.filter(r => r.scene === "FDWE").every(r => r.calibration_id === null),
        fishvisCal: recs.filter(r => r.scene === "FishVIS").every(r => r.calibration_id != null)
      };
    });
    check("07_rejected_nulls", true, nullChecks, nullChecks.n === 32 && nullChecks.nullValues && nullChecks.reasons &&
      nullChecks.griidcNoRef && nullChecks.fdweNoCal && nullChecks.fishvisCal);
    const jp7 = await download(page, "#ledgerJson");
    const cp7 = await download(page, "#ledgerCsv");
    const j7 = JSON.parse(fs.readFileSync(jp7, "utf8"));
    const c7 = parseCSV(fs.readFileSync(cp7, "utf8"));
    const jr = j7.records.filter(r => r.status === "rejected");
    const cr = c7.filter(r => r.status === "rejected");
    check("07_json_csv_rejected", 32, { json: jr.length, csv: cr.length }, jr.length === 32 && cr.length === 32);
    check("07_csv_null_literal", true, cr.every(r => r.value === "null" && r.reasons !== "[]"),
      cr.every(r => r.value === "null" && r.reasons !== "[]"));

    /* ---------------------------------------------------------------- 08 隔离 */
    section("08 隔离 · per-scene state");
    await openTab(page, "fdwe");
    await page.selectOption("#fdweSample", "2021_04_01_wageningen_1471_rgb.png");
    await waitFdwe(page, "2021_04_01_wageningen_1471_rgb.png");
    await setPolicy(page, "fdwe_strict");
    await openTab(page, "fishvis"); await page.click('#scaleToggle button[data-scale="off"]');
    await openTab(page, "griidc"); await setGriidcFrame(page, 3);
    await openTab(page, "ledger");
    await openTab(page, "fdwe");
    const iso = await page.evaluate(() => {
      const s = window.__fishledger.state;
      return { sample: s.scenes.fdwe.sampleId, policy: s.scenes.fdwe.policy,
        scale: s.scenes.fishvis.scale, frame: s.scenes.griidc.frame,
        griidcTypes: [...new Set(s.ledger.snapshot.records.filter(r => r.scene === "GRIIDC").map(r => r.type))],
        fishvisWeights: s.ledger.snapshot.records.filter(r => r.scene === "FishVIS" && r.type === "weight").length };
    });
    check("08_state_retained", { sample: "2021_04_01_wageningen_1471_rgb.png", policy: "fdwe_strict", scale: "off", frame: 3 },
      { sample: iso.sample, policy: iso.policy, scale: iso.scale, frame: iso.frame },
      iso.sample === "2021_04_01_wageningen_1471_rgb.png" && iso.policy === "fdwe_strict" && iso.scale === "off" && iso.frame === 3);
    check("08_griidc_no_length_weight", ["count"], iso.griidcTypes, iso.griidcTypes.length === 1 && iso.griidcTypes[0] === "count");
    check("08_fishvis_weights_retained", 13, iso.fishvisWeights, iso.fishvisWeights === 13);
    await page.click("#resetDemo");
    await page.waitForTimeout(500);
    const reset = await page.evaluate(() => {
      const s = window.__fishledger.state;
      return { sample: s.scenes.fdwe.sampleId, policy: s.scenes.fdwe.policy, scale: s.scenes.fishvis.scale,
        frame: s.scenes.griidc.frame, mode: document.querySelector("#modeBadge").innerText };
    });
    check("08_reset_defaults", { sample: "2021_02_25_den_helder_1148_rgb.png", policy: "fdwe_baseline", scale: "on", frame: 0, mode: "Saved example" },
      reset, reset.sample === "2021_02_25_den_helder_1148_rgb.png" && reset.policy === "fdwe_baseline" && reset.scale === "on" && reset.frame === 0 && reset.mode === "Saved example");

    // Unknown upload -> general, not an inherited sample contract.
    const up = await context.newPage();
    const upErrors = [];
    up.on("pageerror", e => upErrors.push(e.message));
    await up.goto(base + "upload.html", { waitUntil: "domcontentloaded", timeout: 120000 });
    await up.waitForFunction(() => window.FishUploadWorkbench, null, { timeout: 60000 });
    await up.setInputFiles("#uw-file", path.join(root, "assets/fdwe/test-samples/2021_02_25_den_helder_1006_rgb.jpg"));
    await up.waitForFunction(() => { const S = window.FishUploadWorkbench.state(); return S && S.capture; }, null, { timeout: 60000 });
    const cap = await up.evaluate(() => ({ capture: window.FishUploadWorkbench.state().capture, domain: document.querySelector("#uw-domain").value, scale: window.FishUploadWorkbench.state().scale }));
    check("08_unknown_upload_general", { matched: false, domain: "general", scale: null }, { matched: cap.capture.matched, domain: cap.domain, scale: cap.scale },
      cap.capture.matched === false && cap.domain === "general" && cap.scale == null && /unbound/.test(cap.capture.source));
    await up.close();

    /* ---------------------------------------------------------------- 09 一致 */
    section("09 一致 · filters and downloads");
    await openTab(page, "fishvis");
    await useFrozenCohort(page);
    await openTab(page, "fdwe");
    await page.selectOption("#fdweSample", "2021_02_25_den_helder_1148_rgb.png"); await waitFdwe(page, "2021_02_25_den_helder_1148_rgb.png");
    await setPolicy(page, "fdwe_strict");
    await openTab(page, "fishvis"); await page.click('#scaleToggle button[data-scale="off"]');
    await openTab(page, "ledger");
    const snapIdBefore = (await ledgerState(page)).snapshot_id;
    const cases = [
      { name: "all", f: {}, n: 78 },
      { name: "FishVIS", f: { scene: "FishVIS" }, n: 52 },
      { name: "FishVIS+LWR", f: { scene: "FishVIS", source: "LWR" }, n: 13 },
      { name: "empty", f: { scene: "FDWE", source: "LWR" }, n: 0 }
    ];
    for (const cse of cases) {
      await setFilters(page, cse.f);
      const vis = await page.evaluate(f => window.__fishledger.visibleRows(f), cse.f);
      const domRows = await page.evaluate(() => [...document.querySelectorAll("#ledgerTable tbody tr[data-obs]")].map(tr => [tr.dataset.obs, tr.dataset.status]));
      const jp9 = await download(page, "#ledgerJson");
      const cp9 = await download(page, "#ledgerCsv");
      const j9 = JSON.parse(fs.readFileSync(jp9, "utf8"));
      const c9 = parseCSV(fs.readFileSync(cp9, "utf8"));
      const domIds = domRows.map(r => r[0]).sort();
      const visIds = vis.map(r => r.scene + "|" + r.observation_id).sort();
      check(`09_${cse.name}_count`, cse.n, { dom: domRows.length, json: j9.records.length, csv: c9.length },
        domRows.length === cse.n && j9.records.length === cse.n && c9.length === cse.n);
      check(`09_${cse.name}_ids`, true, { dom: domIds.length, vis: visIds.length },
        JSON.stringify(domIds) === JSON.stringify(visIds) && JSON.stringify(j9.records.map(r => r.scene + "|" + r.observation_id).sort()) === JSON.stringify(visIds));
      check(`09_${cse.name}_json_csv`, true, { json: j9.records.length, csv: c9.length }, j9.records.length === c9.length);
    }
    const snapIdAfter = (await ledgerState(page)).snapshot_id;
    check("09_snapshot_stable", snapIdBefore, snapIdAfter, snapIdBefore === snapIdAfter);
    await setFilters(page, {});
    const lwrNull = await page.evaluate(() => {
      const rows = window.__fishledger.state.ledger.snapshot.records.filter(r => r.scene === "FishVIS" && r.source === "LWR");
      return { n: rows.length, allNull: rows.every(r => r.value === null), reasons: rows.every(r => r.reasons.length > 0) };
    });
    check("09_lwr_13_null", { n: 13, allNull: true, reasons: true }, lwrNull, lwrNull.n === 13 && lwrNull.allNull && lwrNull.reasons);

    /* ---------------------------------------------------------------- 10 对等 */
    section("10 对等 · offline vs browser");
    await openTab(page, "fdwe");
    const cache = JSON.parse(fs.readFileSync(path.join(root, "validation/fishledger/fdwe-browser-cache.json"), "utf8"));
    const full = JSON.parse(fs.readFileSync(path.join(root, "validation/fishledger/fdwe-observations-test.json"), "utf8"));
    const fullById = new Map(full.observations.map(o => [o.id, o]));
    let predTotal = 0, boxMissing = 0, sameIds = 0;
    const offline = {};
    for (const sample of cache.samples) {
      predTotal += sample.observations.length;
      for (const o of sample.observations) {
        boxMissing += (o.meta && Array.isArray(o.meta.box)) ? 0 : 1;
        const f = fullById.get(o.id);
        if (f && JSON.stringify(f.meta.box) === JSON.stringify(o.meta.box) && Math.abs(f.facts.detectorScore - o.facts.detectorScore) < 1e-12) sameIds++;
      }
      offline[sample.imageId] = {};
      for (const pid of ["fdwe_baseline", "fdwe_lenient", "fdwe_moderate", "fdwe_strict"]) {
        const r = C.evaluateContracts([...sample.references, ...sample.observations], pid);
        offline[sample.imageId][pid] = Object.fromEntries(r.observations
          .filter(o => o.evidenceSource === "regression")
          .map(o => [o.id, [o.status, o.effectiveValue, (o.reasons || []).map(x => x.code).join("|")]]));
      }
    }
    check("10_35_predictions_boxes", { total: 35, missing: 0, sameIds: 35 }, { total: predTotal, missing: boxMissing, sameIds },
      predTotal === 35 && boxMissing === 0 && sameIds === 35);
    let browserParity = 0, browserTotal = 0;
    for (const sample of cache.samples) {
      await page.selectOption("#fdweSample", sample.imageId);
      await waitFdwe(page, sample.imageId);
      for (const pid of ["fdwe_baseline", "fdwe_lenient", "fdwe_moderate", "fdwe_strict"]) {
        await setPolicy(page, pid);
        const got = await page.evaluate(() => {
          const ev = window.__fishledger.state.scenes.fdwe.snapshot.evaluation.observations.filter(o => o.evidenceSource === "regression");
          return Object.fromEntries(ev.map(o => [o.id, [o.status, o.effectiveValue, (o.reasons || []).map(x => x.code).join("|")]]));
        });
        for (const id of Object.keys(offline[sample.imageId][pid])) {
          browserTotal++;
          const a = JSON.stringify(got[id]), b = JSON.stringify(offline[sample.imageId][pid][id]);
          if (a === b) browserParity++;
        }
      }
    }
    check("10_browser_offline_parity", browserTotal, browserParity, browserParity === browserTotal && browserTotal === 140);
    const fvParity = (() => {
      const cfg = JSON.parse(fs.readFileSync(path.join(root, "configs/fishledger-fishvis-v2.json"), "utf8"));
      const fvc = JSON.parse(fs.readFileSync(path.join(root, "validation/fishledger/v2/fishvis-entities.json"), "utf8"));
      let tlOk = 0, wOk = 0;
      for (const e of fvc.entities) {
        if (Math.abs(e.lengthMm - e.pxLength * cfg.lengthModel.mmPerFeretPx) < 1e-9) tlOk++;
        const w = e.formula.a * Math.pow(e.lengthMm / 10, e.formula.b);
        if (e.weightG == null || Math.abs(w - e.weightG) < 1e-6) wOk++;
      }
      return { tlOk, wOk, n: fvc.entities.length };
    })();
    check("10_fishvis_px_recompute", { tlOk: 13, wOk: 13, n: 13 }, fvParity, fvParity.tlOk === 13 && fvParity.wOk === 13);
    const gParity = (() => {
      const gc = JSON.parse(fs.readFileSync(path.join(root, "validation/fishledger/v2/griidc-counts-v2.json"), "utf8"));
      return gc.frames.every(f => f.boxes.length === f.count && f.trackIds.length === f.count);
    })();
    check("10_griidc_boxes_reaggregate", true, gParity, gParity);

    /* ---------------------------------------------------------------- extra */
    section("extra · old URL, archive, rapid switching");
    const old = await context.newPage();
    await old.goto(base + "fishledger.html?from=old#fdwe", { waitUntil: "domcontentloaded", timeout: 60000 });
    await old.waitForFunction(() => /index\.html/.test(location.pathname) && location.search === "?from=old" && location.hash === "#fdwe", null, { timeout: 30000 });
    await old.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });
    check("X_old_url_preserved", true, await old.evaluate(() => ({ path: location.pathname, search: location.search, hash: location.hash })),
      await old.evaluate(() => /index\.html/.test(location.pathname) && location.search === "?from=old" && location.hash === "#fdwe"));
    await old.close();
    const links = await page.evaluate(async () => {
      const r = await fetch("archive/index.html"); const t = await r.text();
      return { ok: r.ok, hasLegacy: t.includes("../legacy-workbench.html"), hasUpload: t.includes("../upload.html"), hasPhase2: t.includes("../phase2-demo.html") };
    });
    check("X_archive_links", { ok: true, hasLegacy: true, hasUpload: true, hasPhase2: true }, links,
      links.ok && links.hasLegacy && links.hasUpload && links.hasPhase2);
    const rapid = [];
    for (const tab of ["fishvis", "griidc", "fdwe", "fishvis", "griidc"]) {
      await page.click(`#tabs button[data-tab="${tab}"]`);
      rapid.push(tab);
    }
    await page.waitForTimeout(600);
    check("X_rapid_switch", true, { tabs: rapid, errors: errors.length }, errors.length === 0);

    section("FDWE chart views and scatter gestures");
    await openTab(page, "fdwe");
    await page.click("#resetTask");
    const photoSelect = page.locator("#fdweSample");
    const options = await photoSelect.locator("option").allInnerTexts();
    const selections = [];
    for (const name of ["Photo 5", "Photo 12", "Photo 1"]) {
      const [imageId] = await photoSelect.selectOption({ label: name });
      await waitFdwe(page, imageId);
      selections.push(await page.locator("#mediaLabel").innerText());
      selections.push((await page.locator("#verifyBody .resultName").first().innerText()).split(" · ")[0]);
    }
    check("FDWE_all_photos_interaction", "all 12 labelled photos in one menu, with the selected photo and result in sync", { options, selections },
      options.join() === Array.from({ length: 12 }, (_, i) => `Photo ${i + 1}`).join() &&
      selections.join() === "Photo 5,Photo 5,Photo 12,Photo 12,Photo 1,Photo 1");
    const picture = page.locator("#fdweCanvas");
    const clicked = await picture.evaluate(async canvas => {
      const scene = window.__fishledger.state.scenes.fdwe;
      const source = new Image();
      source.src = scene.sample.imagePath;
      await source.decode();
      const preds = scene.snapshot.evaluation.observations.filter(row => row.evidenceSource === "regression" && row.meta?.box);
      const target = preds.sort((a, b) => (a.meta.box[2] - a.meta.box[0]) * (a.meta.box[3] - a.meta.box[1]) - (b.meta.box[2] - b.meta.box[0]) * (b.meta.box[3] - b.meta.box[1]))[0];
      const [left, top, right, bottom] = target.meta.box;
      const rect = canvas.getBoundingClientRect();
      const x = source.naturalHeight - (top + bottom) / 2;
      const y = (left + right) / 2 - Number(canvas.dataset.cropY);
      canvas.dispatchEvent(new MouseEvent("click", { clientX: rect.left + x * rect.width / canvas.width, clientY: rect.top + y * rect.height / canvas.height }));
      return { rotated: canvas.dataset.rotated === "true", selected: scene.selected, expected: target.id };
    });
    check("FDWE_rotated_photo_hit_test", "clicking the transformed fish box selects the same underlying audit record", clicked, clicked.rotated && clicked.selected === clicked.expected);
    check("FDWE_primary_pairs", "This photo is the default", await page.locator("#fdwePairs").count(),
      await page.locator("#fdwePairs").isVisible() && !await page.locator("#fdwePlot").isVisible() &&
      await page.locator("#fdweView").inputValue() === "compare");
    await page.selectOption("#fdweView", "intervals");
    await page.click('[data-weight-action="calculation"]');
    const previousViewport = page.viewportSize();
    for (const width of [320, 1121, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const math = await page.locator(".weightMath").evaluate(el => ({
        width: el.clientWidth, content: el.scrollWidth, fraction: !!el.querySelector("mfrac"),
        powers: el.querySelectorAll("msup").length
      }));
      check("FDWE_math_fit_" + width, "fraction and powers fit the result column", math,
        math.width > 0 && math.content <= math.width && math.fraction && math.powers === 2);
    }
    await page.setViewportSize(previousViewport);
    await page.click('[data-weight-action="calculation"]');
    await waitFdwe(page, "2021_02_25_den_helder_1148_rgb.png");
    await page.selectOption("#fdweView", "compare");
    const pairs = page.locator('#fdwePairs [data-chart-action="weight"]');
    await pairs.first().waitFor();
    const pairsMatch = await pairs.evaluateAll(marks => {
      const state = window.__fishledger.state.scenes.fdwe;
      return marks.every(mark => state.candidateRows.get(mark.dataset.chartId)?.imageId === state.sampleId);
    });
    const pairLabels = await pairs.allInnerTexts();
    check("FDWE_pair_weight_unit_clear", "two rows with fish numbers and weights in grams", pairLabels,
      pairLabels.length === 2 && pairLabels.some(t => /#3/.test(t) && /116\.0\s*g/.test(t) && /112\.9\s*g/.test(t)) &&
      pairLabels.some(t => /#4/.test(t) && /136\.0\s*g/.test(t) && /93\.9\s*g/.test(t)));
    const lastPair = pairs.last();
    const scalePositions = () => pairs.locator(".fdwePairMeasured").evaluateAll(marks =>
      marks.map(mark => { const { x, y } = mark.getBoundingClientRect(); return [x, y]; }));
    const basicPositions = await scalePositions();
    const differences = await pairs.locator(".fdwePairDifference").allInnerTexts();
    check("FDWE_signed_difference", "estimate minus scale reading for #3 and #4", differences,
      differences.join() === "−3.1 g,−42.1 g");
    await setPolicy(page, "fdwe_strict");
    const withheld = await pairs.allInnerTexts();
    check("FDWE_pair_reasons", "measured references and individual reasons remain in place", withheld,
      withheld.length === 2 && withheld.some(t => /#3/.test(t) && /116\.0\s*g/.test(t) && /Near image edge/i.test(t)) &&
      withheld.some(t => /#4/.test(t) && /136\.0\s*g/.test(t) && /Low species score/i.test(t)) &&
      !/112\.9|93\.9|−3\.1|−42\.1/.test(withheld.join(" ")));
    const strictPositions = await scalePositions();
    check("FDWE_scale_positions", "two fixed scale marks, no current estimate or gap after withdrawal",
      { basicPositions, strictPositions }, basicPositions.length === 2 && strictPositions.length === 2 &&
      basicPositions.every(([x,y], i) => Math.abs(x-strictPositions[i][0]) < 1 && Math.abs(y-strictPositions[i][1]) < 1) &&
      await pairs.locator(".fdwePairEstimate,.fdwePairGap,.fdwePairInterval").count() === 0);
    await page.selectOption("#fdweView", "intervals");
    await page.waitForFunction(() => !document.querySelector("#fdweLevel").disabled);
    check("FDWE_empty_matched_intervals", "enabled target with no accepted pairs in this image",
      await page.locator("#chartActions").innerText(),
      await page.locator("#fdweLevel").isEnabled() &&
      /No available intervals in the current view/.test(await page.locator("#chartActions").innerText()));
    await page.selectOption("#fdweView", "compare");
    await setPolicy(page, "fdwe_baseline");
    await page.selectOption("#fdweView", "intervals");
    await page.click('[data-level="0.95"]');
    check("FDWE_target_and_observed_coverage", "95% target with observed coverage for accepted pairs",
      await page.locator("#chartActions").innerText(),
      await page.locator("#fdweLevel").inputValue() === "0.95" &&
      /Observed coverage.*\(2\/2\)/.test(await page.locator("#chartActions").innerText()));
    await page.click('[data-level="0.90"]');
    await page.selectOption("#fdweView", "compare");
    const pairId = await lastPair.getAttribute("data-chart-id");
    await lastPair.press("Enter");
    await page.waitForFunction(id => window.__fishledger.state.scenes.fdwe.selected === id, pairId);
    check("Z00_paired_primary", "current-image data, keyboard selection and visible selected pair",
      { pairsMatch, pairId }, pairsMatch && await lastPair.getAttribute("aria-pressed") === "true");
    await page.click('[data-weight-chart="scatter"]');
    await page.waitForFunction(() => window.__fishledger.state.scenes.fdwe.gallery?.length &&
      !!document.querySelector("#fdwePlot"));
    const speciesPicker = page.locator("select#fdweSpecies");
    const expectedSpecies = new Map();
    const galleryIndex = JSON.parse(fs.readFileSync(path.join(root, "validation/fishledger/v2/fdwe-index.json"), "utf8"));
    for (const entry of galleryIndex.samples) {
      const photo = JSON.parse(fs.readFileSync(path.join(root, entry.path), "utf8"));
      for (const { evidenceSource, meta } of photo.observations) {
        if (evidenceSource !== "regression" || !meta?.matched || meta.trueSpecies !== meta.species || !(meta.trueW > 0)) continue;
        const species = meta.trueSpecies;
        if (!expectedSpecies.has(species)) expectedSpecies.set(species, []);
        expectedSpecies.get(species).push(photo.imageId);
      }
    }
    const speciesOptions = await speciesPicker.locator("option").evaluateAll(nodes => nodes.map(o => [o.value, o.textContent.trim()]));
    check("FDWE_species_options", "All species and every paired species", speciesOptions,
      await speciesPicker.inputValue() === "" && speciesOptions[0]?.[1] === "All species" &&
      speciesOptions.map(o => o[0]).sort().join() === ["", ...expectedSpecies.keys()].sort().join());
    await speciesPicker.selectOption("whiting");
    const firstWhiting = "2021_09_30_den_helder_462_rgb.png";
    const secondWhiting = "2021_09_30_den_helder_464_rgb.png";
    await waitFdwe(page, firstWhiting);
    const inspectSpecies = () => page.evaluate(() => {
      const scene = window.__fishledger.state.scenes.fdwe;
      const marks = [...document.querySelectorAll('#chartSurface [data-chart-action="weight"]')]
        .map(point => scene.candidateRows.get(point.dataset.chartId));
      return {
        count: marks.length, photos: [...new Set(marks.map(mark => mark.imageId))],
        allMatch: marks.every(mark => mark.row.meta.trueSpecies === "whiting" && mark.row.meta.species === "whiting"),
        selected: scene.candidateRows.get(scene.selected)?.row.meta,
        summary: document.querySelector("#chartSummary").textContent,
        verify: document.querySelector("#verifyBody .resultName").textContent
      };
    });
    const acrossWhiting = await inspectSpecies();
    check("FDWE_species_filter_direct", "Whiting shows three pairs across two photos and opens Photo 10 with matched whiting selected", acrossWhiting,
      acrossWhiting.count === 3 && acrossWhiting.photos.join() === [firstWhiting, secondWhiting].join() && acrossWhiting.allMatch &&
      acrossWhiting.selected?.trueSpecies === "whiting" && acrossWhiting.selected?.species === "whiting" &&
      /Whiting.*2 of 12 photos.*3 matched pairs.*3 estimates available/i.test(acrossWhiting.summary) &&
      /Photo 10.*whiting/.test(acrossWhiting.verify));
    const whitingJSON = JSON.parse(fs.readFileSync(await download(page, "#fdweExportJson"), "utf8"));
    check("FDWE_species_export", "three scale readings and three available estimates", whitingJSON.records.length,
      whitingJSON.records.length === 6 && ["measured", "regression"].every(source =>
        whitingJSON.records.filter(r => r.source === source && r.value > 0).length === 3));
    await page.click('[data-weight-chart="paired"]');
    const photoTen = await inspectSpecies();
    await page.selectOption("#fdweSample", secondWhiting);
    await waitFdwe(page, secondWhiting);
    const photoEleven = await inspectSpecies();
    const sourceJson = JSON.parse(fs.readFileSync(await download(page, "#fdweExportJson"), "utf8"));
    check("FDWE_whiting_photo_scope", "Photo 10 shows two pairs, Photo 11 shows one, and exports keep all selected-photo records", {
      photoTen: photoTen.summary, photoEleven: photoEleven.summary, records: sourceJson.records.length
    }, photoTen.count === 2 && photoTen.allMatch && photoEleven.count === 1 && photoEleven.allMatch &&
      /Photo 11.*whiting/.test(photoEleven.verify) && sourceJson.records.length > photoEleven.count &&
      sourceJson.records.some(record => record.observation_id === "pred:2021_09_30_den_helder_464_rgb:0"));
    const defaultPhoto = "2021_02_25_den_helder_1148_rgb.png";
    await page.selectOption("#fdweSample", defaultPhoto);
    await waitFdwe(page, defaultPhoto);
    await page.click('[data-weight-chart="scatter"]');
    const clearedSpecies = await inspectSpecies();
    check("FDWE_whiting_clear_on_other_photo", "choosing a photo without comparable whiting restores all species", clearedSpecies,
      clearedSpecies.count === 20 && clearedSpecies.summary.includes("All species") &&
      await speciesPicker.inputValue() === "" &&
      /Photo 1\b/.test(clearedSpecies.verify));
    for (const [species, photos] of expectedSpecies) {
      await speciesPicker.selectOption(species);
      await page.waitForFunction(key => {
        const s = window.__fishledger.state.scenes.fdwe;
        return s.snapshot && s.species === key && s.candidateRows.get(s.selected)?.row.meta.trueSpecies === key;
      }, species);
      const scope = await inspectSpecies();
      check("FDWE_species_" + species, "matches the paired observations in the saved gallery", scope.summary,
        scope.count === photos.length && scope.photos.sort().join() === [...new Set(photos)].sort().join() &&
        scope.selected.trueSpecies === species && scope.summary.includes(photos.length + " matched pair"));
    }
    await speciesPicker.selectOption("");
    const allSpecies = await inspectSpecies();
    check("FDWE_species_restore", "All species restores the entire gallery", allSpecies.summary,
      allSpecies.count === 20 && /All species.*12 photos.*20 matched pairs/.test(allSpecies.summary));
    await page.selectOption("#fdweSample", defaultPhoto);
    await waitFdwe(page, defaultPhoto);
    await page.click('[data-weight-chart="scatter"]');
    const plotArea = page.locator("#fdwePlot .scatterHitArea");
    const plotMarks = page.locator('#fdwePlot [data-chart-action="weight"]');
    const originalCount = await plotMarks.count();
    const originalSummary = await page.locator("#chartSummary").innerText();
    await setPolicy(page, "fdwe_strict");
    const rejected = page.locator('#fdwePlot [data-interval-status="rejected"]').first();
    const rejectedLabel = await rejected.getAttribute("aria-label");
    const affectedToggle = page.locator('[data-weight-action="toggle-changed"]');
    const affectedLabel = await affectedToggle.innerText();
    await affectedToggle.click();
    const changedJSON = JSON.parse(fs.readFileSync(await download(page, "#fdweExportJson"), "utf8"));
    const changedCSV = parseCSV(fs.readFileSync(await download(page, "#fdweExportCsv"), "utf8"));
    check("FDWE_affected_export", "13 changed pairs, each with a scale record and a withheld estimate, one snapshot",
      { affectedLabel, records: changedJSON.records.length, csv: changedCSV.length, marks: await plotMarks.count() },
      /\b13\b/.test(affectedLabel) && await plotMarks.count() === 13 && changedJSON.records.length === 26 &&
      changedJSON.records.filter(r => r.source === "measured" && r.value > 0).length === 13 &&
      changedJSON.records.filter(r => r.source === "regression" && r.value === null && r.reasons.length).length === 13 &&
      changedCSV.length === 26 && changedCSV.every((r, i) => r.snapshot_id === changedJSON.snapshot_id &&
        r.observation_id === changedJSON.records[i].observation_id && csvValue(r.value) === changedJSON.records[i].value));
    await affectedToggle.click();
    check("FDWE_scatter_rejected_shape", "20 pairs from 12 images with a named rejection marker",
      { originalCount, originalSummary, rejectedLabel }, originalCount === 20 &&
      /12 photos/.test(originalSummary) && /estimate withheld/i.test(rejectedLabel) &&
      await rejected.locator("path").count() === 1);
    await setPolicy(page, "fdwe_baseline");
    await plotArea.evaluate(el => el.scrollIntoView({ block: "center" }));
    const near = await plotMarks.evaluateAll(points => {
      const matrix = points[0].ownerSVGElement.getScreenCTM();
      const coordinates = points.map(point => {
        const transform = point.transform.baseVal.getItem(0).matrix;
        return { id: point.dataset.chartId, x: transform.e, y: transform.f };
      });
      const farRight = coordinates.reduce((a, b) => a.x > b.x ? a : b);
      const center = new DOMPoint(farRight.x, farRight.y).matrixTransform(matrix);
      return { id: farRight.id, x: center.x - 12, y: center.y };
    });
    await page.mouse.move(near.x, near.y);
    const hover = await page.locator("#fdwePlot [data-near]").getAttribute("data-chart-id");
    await page.mouse.click(near.x, near.y);
    await page.waitForFunction(id => window.__fishledger.state.scenes.fdwe.selected === id, near.id);
    check("FDWE_scatter_nearby_pick", "a click 12 CSS pixels from a point selects the hovered fish", { hover, id: near.id }, hover === near.id);
    async function dragPlot(from, to) {
      await plotArea.evaluate(el => el.scrollIntoView({ block: "center" }));
      const box = await plotArea.boundingBox();
      await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 9 });
      await page.mouse.up();
    }
    const readView = () => page.evaluate(() => window.__fishledger.state.scenes.fdwe.plot.viewport);
    const movePlot = page.locator('[data-plot-mode="pan"]');
    const selectArea = page.locator('[data-plot-mode="group"]');
    const panAtHome = await movePlot.isVisible() && await movePlot.getAttribute("aria-pressed") === "true";
    await dragPlot([0.13, 0.48], [0.53, 0.96]);
    const homeDrag = await page.evaluate(() => window.__fishledger.state.scenes.fdwe.brush);
    await page.click('[data-plot-zoom="in"]');
    const zoomed = await readView();
    const zoomedCount = await plotMarks.count();
    check("Z01_button_zoom", "Pan is the default, and zoom narrows the view so it can move", { zoomed, zoomedCount, originalCount, panAtHome, homeDrag },
      !!zoomed && zoomedCount > 0 && zoomedCount < originalCount && panAtHome && homeDrag === null &&
      await movePlot.getAttribute("aria-pressed") === "true" &&
      await page.locator("#chartSummary").innerText() === originalSummary);

    await dragPlot([0.40, 0.35], [0.24, 0.35]);
    const panned = await readView();
    check("Z02_drag_pan", "x range moves without changing its width", panned, !!zoomed && !!panned &&
      panned.x[0] > zoomed.x[0] && Math.abs((panned.x[1] - panned.x[0]) - (zoomed.x[1] - zoomed.x[0])) < 1e-6);
    const plotTextSelection = await page.evaluate(() => ({
      selection: getSelection().toString(),
      axis: getComputedStyle(document.querySelector("#fdwePlot .chartText")).userSelect,
      hint: getComputedStyle(document.querySelector("#weightPlotHint")).userSelect
    }));
    check("FDWE_drag_preserves_page_selection", "pan leaves no highlighted text, with selection disabled only in the scatter plot", plotTextSelection,
      plotTextSelection.selection === "" && plotTextSelection.axis === "none" && plotTextSelection.hint !== "none");
    const point = plotMarks.first();
    const id = await point.getAttribute("data-chart-id");
    await point.press("Enter");
    await page.waitForFunction(id => window.__fishledger.state.scenes.fdwe.selected === id, id);
    const afterSelection = await readView();
    check("Z03_select_in_zoom", panned, afterSelection, !!panned && !!afterSelection &&
      panned.x.every((n, i) => Math.abs(n - afterSelection.x[i]) < 1e-6));

    await selectArea.click();
    await page.locator("#fdwePlot").press("ArrowLeft");
    const lockedWithKeyboard = await readView();
    await dragPlot([0.02, 0.05], [0.15, 0.2]);
    const lockedWithPointer = await readView();
    check("Z10_select_area_locks_pan", "Select area keeps the same view during pointer drags and arrow keys", { panned, lockedWithKeyboard, lockedWithPointer },
      JSON.stringify(lockedWithKeyboard) === JSON.stringify(afterSelection) &&
      JSON.stringify(lockedWithPointer) === JSON.stringify(afterSelection));
    await movePlot.click();
    await page.locator("#fdwePlot").press("ArrowLeft");
    const keyboardPan = await readView();
    check("Z11_pan_keyboard", "an arrow key moves the view in Pan mode", { panned, keyboardPan }, keyboardPan.x[0] < panned.x[0]);
    await page.click('[data-plot-zoom="reset"]');
    const resetView = await readView();
    check("Z04_reset_view", null, resetView, resetView === null && await plotMarks.count() === originalCount);
    await selectArea.click();
    await dragPlot([0.13, 0.48], [0.53, 0.96]);
    const group = await page.evaluate(() => window.__fishledger.state.scenes.fdwe.brush.size);
    check("Z05_group_selection_preserved", "selected subset without zoom", group,
      group > 0 && group < originalCount && await readView() === null);
    const emptyPoint = await page.locator("#fdwePlot .scatterHitArea").evaluate(el => {
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width * 0.06, y: box.y + box.height * 0.07 };
    });
    await page.mouse.click(emptyPoint.x, emptyPoint.y);
    const cleared = await page.evaluate(() => {
      const scene = window.__fishledger.state.scenes.fdwe;
      return { brush: scene.brush, selected: scene.selected, viewport: scene.plot.viewport };
    });
    check("Z07_blank_plot_clears_group", "clicking empty plot space clears the group and preserves the current fish and view", cleared,
      cleared.brush === null && cleared.selected === id && cleared.viewport === null &&
      await page.locator("#chartSummary").innerText() === originalSummary);
    await dragPlot([0.13, 0.48], [0.53, 0.96]);
    await page.locator("#fdwePlot").press("Escape");
    const keyboardClear = await page.evaluate(() => ({
      brush: window.__fishledger.state.scenes.fdwe.brush, focus: document.activeElement.id
    }));
    check("Z08_escape_clears_group", "Escape clears the group and keeps keyboard focus on the plot", keyboardClear,
      keyboardClear.brush === null && keyboardClear.focus === "fdwePlot");

    await page.selectOption("#fdweView", "test");
    const testDots = page.locator('#fdweEvalCard [data-chart-action="policy"]');
    const testIds = await testDots.evaluateAll(dots => dots.map(dot => dot.dataset.chartId));
    const testFocus = [];
    for (const policy of testIds) {
      const dot = page.locator(`#fdweEvalCard [data-chart-id="${policy}"]`);
      await dot.press("Enter");
      testFocus.push(await dot.evaluate(el => el === document.activeElement && el.dataset.chartId === window.__fishledger.state.scenes.fdwe.policy));
    }
    const testResults = (await page.locator("#fdweTestHeading").innerText()) + "\n" + await page.locator("#fdweEvalCard").innerText();
    check("FDWE_visible_test_dots", "all four dots are keyboard-operable and Species + edge shows the original results", { testIds, testFocus, testResults },
      testIds.length === 4 && testFocus.every(Boolean) && ["197 annotated fish", "94.9%", "37 / 39 kept estimates",
        "18.8%", "37 / 197 annotated fish", "24.30 g", "n = 37 correct matches", "Basic checks 38.56 g"].every(text => testResults.includes(text)));
    await page.selectOption("#fdweView", "practice");
    const detectionScore = page.locator("#fdweCustomDetection");
    const speciesScore = page.locator("#fdweCustomSpecies");
    const customEdge = page.getByLabel("Exclude fish near the image edge");
    const customBlur = page.getByLabel("Exclude blurry photos");
    const practiceResult = page.locator("#fdweCustomResult");
    const practicePlot = page.locator("#fdweCustomPlot");
    await page.click("#fdweCustomReset");
    const strict = C.POLICIES.fdwe_strict;
    const strictValues = [await detectionScore.inputValue(), await speciesScore.inputValue()];
    const detectionUp = page.getByRole("button", { name: "Increase minimum detection score" });
    const speciesDown = page.getByRole("button", { name: "Decrease minimum species score" });
    await detectionUp.click();
    await speciesDown.press("Space");
    const stepped = [await detectionScore.inputValue(), await speciesScore.inputValue()];
    await detectionScore.press("ArrowUp");
    await speciesScore.press("ArrowDown");
    const keyboardStepped = [await detectionScore.inputValue(), await speciesScore.inputValue()];
    check("FDWE_practice_score_steppers", "both score steppers change by 0.01 on mouse click and keyboard input",
      { strictValues, stepped, keyboardStepped },
      strictValues.join() === [strict.minDetectorScore, strict.minSpeciesProb].join() &&
      Math.abs(Number(stepped[0]) - strict.minDetectorScore - 0.01) < 1e-12 &&
      Math.abs(Number(stepped[1]) - strict.minSpeciesProb + 0.01) < 1e-12 &&
      Math.abs(Number(keyboardStepped[0]) - Number(stepped[0]) - 0.01) < 1e-12 &&
      Math.abs(Number(keyboardStepped[1]) - Number(stepped[1]) + 0.01) < 1e-12 &&
      await page.locator("#fdweCustomDetectionHint").innerText() === "Confidence that a fish is present." &&
      await page.locator("#fdweCustomSpeciesHint").innerText() === "Confidence in the species label.");
    await detectionScore.fill("");
    const invalidScore = await practiceResult.innerText();
    const clearedPracticePlot = await practicePlot.locator("svg").count() === 0;
    await detectionScore.fill("0.998");
    await detectionScore.press("ArrowUp");
    const atMax = await detectionScore.inputValue();
    await speciesScore.fill("0.801");
    await speciesScore.press("ArrowDown");
    const atMin = await speciesScore.inputValue();
    check("FDWE_practice_score_bounds", "invalid edits clear stale results and score steps stop at their limits",
      { invalidScore, clearedPracticePlot, atMax, atMin },
      invalidScore === "Enter a detection score from 0.25 to 1." && clearedPracticePlot &&
      atMax === "1" && atMin === "0.8" && await detectionUp.isDisabled() && await speciesDown.isDisabled());
    await speciesScore.fill("1");
    const noKeptResult = await page.locator("#fdweCustomResult").innerText();
    const noKeptLegend = await page.locator("#fdweCustomPlot").innerText();
    await page.click("#fdweCustomReset");
    check("FDWE_visible_practice_zero", "zero accepted estimates still show recall against 424 annotations, with no custom point", { noKeptResult, noKeptLegend },
      ["No estimates passed.", "0.0%", "0 / 424 annotated fish", "n = 0 correct matches"].every(text => noKeptResult.includes(text)) &&
      !noKeptLegend.includes("Filled dot") && (await page.locator("#fdweCustomPlot").innerText()).includes("Same point"));
    const checkedAfterReset = await customEdge.isChecked() && await customBlur.isChecked();
    await customEdge.uncheck();
    const noEdge = await practiceResult.innerText();
    await customEdge.check();
    await customBlur.uncheck();
    const noBlur = await practiceResult.innerText();
    await page.selectOption("#fdweView", "compare");
    await setPolicy(page, "fdwe_baseline");
    await page.selectOption("#fdweView", "practice");
    const retained = await practiceResult.innerText();
    await page.click("#fdweCustomReset");
    await customEdge.check();
    const fallbackEdge = await practiceResult.innerText();
    await customEdge.uncheck();
    await customBlur.check();
    const fallbackBlur = await practiceResult.innerText();
    check("FDWE_practice_quality_checkboxes", "checkboxes reuse preset cutoffs, retain custom checks on policy switch, and reset explicitly",
      { checkedAfterReset, noEdge, noBlur, retained, fallbackEdge, fallbackBlur },
      checkedAfterReset && noEdge.includes(" / 152 kept estimates") && noBlur.includes(" / 98 kept estimates") &&
      noBlur === retained && fallbackEdge.includes(" / 247 kept estimates") && fallbackBlur.includes(" / 240 kept estimates"));

    await page.selectOption("#fdweView", "compare");
    await page.click('[data-weight-chart="paired"]');
    section("Media layout and count range");
    for (const width of [1600, 750, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const tab of ["fdwe", "fishvis", "griidc"]) {
        await openTab(page, tab);
        const layout = await page.evaluate(() => {
          const bounds = id => {
            const { x, y, width, height } = document.getElementById(id).getBoundingClientRect();
            return { x, y, width, height };
          };
          const videoButtons = selector => [...document.querySelectorAll(selector)].map(b => ({
            y: b.getBoundingClientRect().y, fits: b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight
          }));
          const steps = [...document.querySelectorAll("#verifyBody [data-step]")];
          return { observe: bounds("observe"), media: bounds("canvasStage"), explore: bounds("explore"), verify: bounds("verifyBody"),
            chart: bounds("workChart"), chartParent: document.querySelector("#workChart").parentElement.id,
            summary: bounds("fvBatchSummary"), pairVisible: !!document.querySelector("#fdwePairs")?.getClientRects().length,
            practiceVisible: !!document.querySelector("#fdwePractice").getClientRects().length,
            testVisible: !!document.querySelector("#fdweTestHeading").getClientRects().length,
            fishButtons: videoButtons("#fvFrameTools .chartButtons button"), boxButtons: videoButtons("#tools-fishvis #fvVideoLayers button"),
            steps: steps.map(button => ({ label: button.innerText, y: button.getBoundingClientRect().y, fits: button.scrollWidth <= button.clientWidth })),
            overflow: document.documentElement.scrollWidth > innerWidth };
        });
        const sameRow = (buttons, n) => buttons.length === n && buttons.every(b => b.fits && Math.abs(b.y - buttons[0].y) <= 3);
        const desktop = width > 900;
        const measurementLayout = (desktop ? layout.chartParent === "fvExploreChart" : layout.chart.y > layout.media.y) &&
          layout.summary.y >= layout.media.y + layout.media.height - 1 && layout.steps.length === 4 &&
          layout.steps.every(step => step.label && step.fits) && layout.fishButtons.every(b => b.fits) &&
          sameRow(layout.fishButtons, 2) &&
          layout.steps[0].y >= layout.media.y + layout.media.height - 1 &&
          layout.boxButtons.length === 3 && layout.boxButtons.every(b => b.fits &&
            (b.y < layout.media.y || b.y >= layout.media.y + layout.media.height - 1)) &&
          (!desktop || sameRow(layout.boxButtons, 3));
        const estimateLayout = layout.pairVisible && !layout.practiceVisible && !layout.testVisible &&
          (desktop ? layout.chart.x >= layout.media.x + layout.media.width - 1 &&
            Math.abs(layout.chart.y - layout.media.y) < 70 :
            layout.chart.y >= layout.media.y + layout.media.height - 1);
        check(`media_${tab}_${width}`, "media and controls fit their responsive locations", layout,
          !layout.overflow && (tab === "griidc" ?
            layout.chart.y >= layout.media.y + layout.media.height - 1 &&
            (desktop ? layout.observe.x < layout.verify.x && layout.chart.width > layout.observe.width
              : layout.media.y < layout.verify.y && layout.verify.y < layout.chart.y && layout.chart.y < layout.explore.y) :
            tab === "fdwe" ? layout.media.y < layout.verify.y :
            desktop ? layout.media.x + layout.media.width <= layout.chart.x + 1 :
            layout.media.y < Math.min(layout.explore.y, layout.verify.y)) &&
          (tab !== "fishvis" || measurementLayout) && (tab !== "fdwe" || estimateLayout));
      }
    }
    await openTab(page, "fdwe");
    const gateAxes = [];
    for (const view of ["test", "practice"]) {
      await page.selectOption("#fdweView", view);
      gateAxes.push(await page.locator("#fdweChecks .gatePlot:visible").evaluate(plot => {
      const outer = plot.getBoundingClientRect();
      return [...plot.querySelectorAll("text")].every(text => {
        const bounds = text.getBoundingClientRect();
        return bounds.left >= outer.left && bounds.right <= outer.right && bounds.top >= outer.top && bounds.bottom <= outer.bottom;
      });
      }));
    }
    await page.selectOption("#fdweView", "compare");
    check("FDWE_metrics_at_320", "test and practice plot labels fit their charts at 320 px", gateAxes, gateAxes.length === 2 && gateAxes.every(Boolean));
    await page.setViewportSize({ width: 1600, height: 844 });
    await openTab(page, "fishvis");
    await page.click("#resetTask");
    const advance = page.locator("#fvGuideNext");
    const guideStage = () => page.evaluate(() => window.__fishledger.state.scenes.fishvis.guide);
    const verifyGate = async (step) => {
      // Include a dispatched click to check the event handler as well as native disabled behavior.
      const locked = await advance.isDisabled();
      await advance.dispatchEvent("click");
      await advance.press("Enter");
      await advance.press("Space");
      const active = await guideStage();
      check("FishVIS_locked_" + step, "cannot progress before the task is complete", { locked, active },
        locked && active === step - 1);
    };
    await page.click("#fvGuideStart");
    await verifyGate(1);
    await page.locator('[data-step="frame"]').press("Enter");
    await page.waitForSelector("#fvGuideNext:enabled");
    await advance.click();
    await verifyGate(2);
    await page.click('[data-scale="off"]');
    await advance.click();
    await verifyGate(3);
    await page.click('[data-scale="on"]');
    const adjust = page.locator("#fvOffset");
    const lengthResult = page.locator('[data-step="length"]');
    const weightResult = page.locator('[data-step="weight"]');
    for (let i = 0; i < 6; i++) await adjust.press("ArrowRight");
    const nearLimit = await lengthResult.innerText();
    const nearWeight = await weightResult.innerText();
    const withinRange = await advance.isDisabled();
    await adjust.press("ArrowRight");
    const overLimit = await lengthResult.innerText();
    const withheldWeight = await weightResult.innerText();
    const beyondRange = await advance.isEnabled();
    await adjust.press("ArrowLeft");
    check("FishVIS_one_notch", "3%, 3.5%, 3% withdraws and restores only the estimate",
      { nearLimit, nearWeight, overLimit, withheldWeight }, /323\.8 mm/.test(nearLimit) &&
      /\d+\.\d g/.test(nearWeight) && /325\.4 mm/.test(overLimit) && /—/.test(withheldWeight) &&
      withinRange && beyondRange && await advance.isDisabled() && await weightResult.innerText() === nearWeight);
    await page.click('[data-offset="5"]');
    await advance.click();
    await verifyGate(4);
    await page.click('[data-offset="0"]');
    await advance.click();
    check("FishVIS_finished", "the restored estimate can be audited", await weightResult.innerText(),
      await guideStage() < 0 && /270\.7 g/.test(await weightResult.innerText()) &&
      await page.locator('[data-audit="FishVIS"]').first().isVisible());
    await page.click("#resetTask");
    await page.click('#scaleToggle [data-scale="off"]');
    const explanationText = await page.locator("#verifyBody").innerText();
    check("FishVIS_visible_result_explanations", "missing calibration is explained once and pixels stay available", explanationText,
      (explanationText.match(/Calibration missing/g) || []).length === 1 && /199\.8 px/.test(explanationText) &&
      !/314\.4 mm|270\.7 g/.test(explanationText) && await page.locator("#fvOffset").isDisabled());
    await page.click("#resetTask");
    const scaleSlider = page.locator("#fvOffset");
    const scaleExplanation = () => page.locator("#verifyBody,#fvBatchSummary").allInnerTexts().then(text => text.join(" "));
    for (let i = 0; i < 10; i++) await scaleSlider.press("ArrowRight");
    const withdrawn = await scaleExplanation();
    const plusFive = await scaleSlider.inputValue();
    for (let i = 0; i < 10; i++) await scaleSlider.press("ArrowLeft");
    const restored = await scaleExplanation();
    check("FishVIS_scale_keyboard_comparison", "ten right arrows withdraw the estimate from 270.7 g and ten left arrows restore it",
      { plusFive, withdrawn, restored }, plusFive === "5" && await scaleSlider.inputValue() === "0" &&
      withdrawn.includes("330.1 mm") && withdrawn.includes("Above the 325 mm limit") && !withdrawn.includes("270.7 g") &&
      restored.includes("270.7 g") && restored.includes("314.4 mm"));
    await scaleSlider.scrollIntoViewIfNeeded();
    const sliderBox = await scaleSlider.boundingBox();
    const sliderY = sliderBox.y + sliderBox.height / 2;
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.5, sliderY);
    await page.mouse.down();
    await page.mouse.move(sliderBox.x + sliderBox.width * 0.75, sliderY, { steps: 12 });
    await page.mouse.up();
    const pointerChange = await scaleExplanation();
    check("FishVIS_scale_pointer_comparison", "one mouse drag compares the final estimate with the drag starting value",
      { scale: await scaleSlider.inputValue(), pointerChange }, Number(await scaleSlider.inputValue()) >= 4 &&
      pointerChange.includes("Above the 325 mm limit") && /2 withheld/.test(pointerChange));
    await openTab(page, "griidc");
    await page.click("#resetTask");
    await page.click('[data-count-view="window"]');
    const sampleTime = target => target.locator("#gFrameRange").inputValue().then(v => v + " s");
    await page.selectOption("#gTrackSelect", "6");
    const trackMarks = await page.locator('#countPlot [data-track-present]').evaluateAll(nodes => nodes.map(node => node.dataset.trackPresent));
    check("Count_track_presence_strip", "markers align with recorded samples at 0, 2 and 3 s", trackMarks,
      trackMarks.length === 15 && trackMarks.flatMap((value, i) => value === "true" ? [i] : []).join() === "0,2,3");
    const countBounds = ["#gWindowStart", "#gWindowEnd"];
    const countRange = async (targetPage = page) => Promise.all(countBounds.map(id => targetPage.locator(id).inputValue()));
    const rangeSummary = () => page.evaluate(() => {
      const { counts, start, end } = window.__fishledger.state.scenes.griidc;
      const values = counts.frames.slice(start, end + 1).map(f => f.count).sort((a, b) => a - b);
      const median = (values[Math.floor((values.length - 1) / 2)] + values[Math.ceil((values.length - 1) / 2)]) / 2;
      const plot = document.querySelector("#countPlot");
      const bins = [...plot.querySelectorAll("[data-count-bin]")].map(mark => ({
        index: Number(mark.dataset.countBin),
        frames: Number(mark.dataset.countSamples),
        minimum: Number(mark.dataset.countMin),
        mean: Number(mark.dataset.countMean),
        maximum: Number(mark.dataset.countMax),
        whisker: mark.querySelector(".countRangeStem line") !== null
      }));
      const observations = [...plot.querySelectorAll("[data-count-observation]")].map(dot => Number(dot.dataset.countObservation));
      return { start, end, median, shown: Number(document.querySelector("#gMedian").textContent), bins, observations,
        expectedObservations: counts.frames.map(f => f.count), segments: plot.querySelector(".countMeanLine").getAttribute("d").match(/L/g)?.length ?? 0 };
    });
    const fullRange = await rangeSummary();
    check("Count_window_means", "5 groups of 3 sampled counts, with a mean line joining the five windows", fullRange,
      fullRange.bins.length === 5 && fullRange.segments === 4 &&
      fullRange.bins.map(bin => bin.frames).join() === "3,3,3,3,3" &&
      fullRange.bins.map(bin => bin.mean).join() === [35/3,44/3,41/3,12,11].join());
    const countVideo = page.locator("#griidcVideo");
    await page.click("#gPlay");
    await page.waitForFunction(() => !document.querySelector("#griidcVideo").paused);
    const countHighest = page.locator("#gCountHighest");
    const countLowest = page.locator("#gCountLowest");
    await countHighest.click();
    await page.waitForFunction(() => {
      const v = document.querySelector("#griidcVideo");
      return v.paused && !v.seeking && Math.abs(v.currentTime - 4) < 0.1;
    });
    const high = await sampleTime(page);
    const highResult = await page.locator("#verifyBody .resultNumber").innerText();
    const highlighted = await page.locator("#gCountWarning").isVisible();
    await page.click("#gWhy");
    const review = await page.locator("#verifyBody").innerText();
    check("Count_peak_review", "17 detections with inventory 16 and a review prompt", review,
      highlighted && /17\s*detections/i.test(highResult) && /16 fish/i.test(review) && /duplicate boxes or false detections/i.test(review));
    await page.click("#gTrackJump");
    const recorded = await sampleTime(page);
    const trackResult = await page.locator("#verifyBody .resultNumber").innerText();
    await page.click("#gNext");
    const gap = await page.locator("#gTrackHint").innerText();
    check("Count_no_automatic_warning", "stepping to the peak keeps the review prompt hidden",
      await page.locator("#verifyBody").innerText(), await page.locator("#gCountWarning").count() === 0);
    await page.click("#gNext");
    const afterPeak = await page.locator("#verifyBody").innerText();
    check("Count_track_revisit", "recorded at 3 s, missing at 4 s, no review warning at 5 s",
      {recorded, trackResult, gap, afterPeak}, recorded === "3 s" && /13\s*detections/i.test(trackResult) &&
      /not recorded at 4 s/i.test(gap) && /14\s*detections/i.test(afterPeak) && !/Above inventory/i.test(afterPeak));
    await countLowest.press("Enter");
    const low = await sampleTime(page);
    const lowResult = await page.locator("#verifyBody .resultNumber").innerText();
    const startBoundary = await page.locator("#gPrev").isDisabled();
    await page.locator("#gNext").click();
    const steppedFrame = await sampleTime(page);
    check("Count_extreme_jumps_and_step", "extreme buttons seek within the full range, pause playback and break ties at the earliest frame",
      { high, low, steppedFrame, startBoundary }, high === "4 s" && low === "0 s" && steppedFrame === "1 s" && startBoundary &&
      await countVideo.evaluate(el => el.paused) &&
      (await countHighest.innerText()) === "Show peak" && /11\s*detections/i.test(lowResult));
    async function dragBound(targetPage, id, from, to, dispatch) {
      const input = targetPage.locator(id);
      await input.scrollIntoViewIfNeeded();
      const rect = await input.boundingBox();
      const x = second => rect.x + 12 + (rect.width - 24) * second / 14;
      await dispatch(x(from), x(to), rect.y + rect.height / 2);
    }
    for (const [id, from, to] of [[countBounds[0], 0, 4], [countBounds[1], 14, 5]]) {
      await dragBound(page, id, from, to, async (x1, x2, y) => {
        await page.mouse.move(x1, y);
        await page.mouse.down();
        await page.mouse.move(x2, y, { steps: 8 });
        await page.mouse.up();
      });
    }
    const dragged = await rangeSummary();
    const windowBin = dragged.bins[0];
    check("Count_range_mouse_and_mean", "4–5 s, minimum 14, mean 15.5, maximum 17 and one dot per observed count", dragged,
      dragged.start === 4 && dragged.end === 5 && dragged.median === dragged.shown && dragged.bins.length === 1 &&
      windowBin.frames === 2 && windowBin.minimum === 14 && windowBin.mean === 15.5 && windowBin.maximum === 17 &&
      windowBin.whisker && dragged.segments === 0 &&
      dragged.observations.join() === dragged.expectedObservations.join());
    const outsideRange = await page.locator("#gFrameOutside").isVisible();
    await countLowest.click();
    check("Count_extreme_jumps_selected_range", "changing the range updates the low and high buttons and keeps the current frame separate",
      { outsideRange, low: await countLowest.innerText(), high: await countHighest.innerText() }, outsideRange &&
      /14\s*detections/i.test(await page.locator("#verifyBody .resultNumber").innerText()) &&
      await countHighest.getAttribute("data-count-frame") === "4" &&
      await sampleTime(page) === "5 s" && !await page.locator("#gFrameOutside").isVisible());
    await page.locator(countBounds[0]).press("ArrowRight");
    await page.locator(countBounds[0]).press("ArrowRight");
    const equal = await countRange();
    const equalMedian = await page.locator("#gMedian").innerText();
    const equalBins = (await rangeSummary()).bins;
    check("Count_single_frame_jump", "a one-frame range has one jump button", await countHighest.innerText(),
      await countHighest.isVisible() && !await countLowest.isVisible() && await countHighest.getAttribute("data-count-frame") === "5");
    await page.locator(countBounds[1]).press("ArrowRight");
    const even = await rangeSummary();
    check("Count_even_median", "median equals the average of the middle two counts", even, even.shown === even.median);
    await page.locator('#countPlot [data-chart-id="4"]').press("Enter");
    await page.waitForFunction(() => Math.abs(document.querySelector("#griidcVideo").currentTime - 4) < 0.1);
    check("Count_range_keyboard_and_seek", "bounds stop at equality, can separate again, and chart dot seeks video", {
      equal, equalMedian, equalBins, range: await countRange(), time: await page.locator("#griidcVideo").evaluate(el => el.currentTime)
    }, equal.join(",") === "5,5" && equalMedian === "14" && (await countRange()).join(",") === "5,6" &&
      equalBins.length === 1 && equalBins[0].frames === 1 && equalBins[0].mean === 14 && !equalBins[0].whisker &&
      await page.locator('#countPlot [data-chart-id="4"]').getAttribute("aria-pressed") === "true");

    await page.click("#openLedger");
    await page.locator('#ledgerTable tr[data-obs="GRIIDC|unique"]').click();
    const uniqueAudit = await page.locator("#ledgerDrawerBody").innerText();
    check("Count_unique_audit_unavailable", "the unique-count audit explains why no count was calculated", uniqueAudit,
      /Unavailable/.test(uniqueAudit) && /identit|across frames|unique fish/i.test(uniqueAudit));
    const touchContext = await browser.newContext({ viewport: { width: 390, height: 850 }, isMobile: true, hasTouch: true });
    try {
      let touchPage = await touchContext.newPage();
      touchPage.on("pageerror", e => errors.push(e.message));
      await touchPage.goto(base + "index.html");
      await touchPage.locator("#opening button").tap();
      await touchPage.locator("#opening").waitFor({state:"hidden"});
      const jump = touchPage.locator("#fvGuideStart");
      const off = touchPage.locator('#scaleToggle [data-scale="off"]');
      await touchPage.waitForFunction(() => /270\.7 g/.test(document.querySelector("#verifyBody").textContent));
      const jumpBox = await jump.boundingBox();
      await jump.tap();
      await off.tap();
      const scaleFeedback = await touchPage.locator("#verifyBody").innerText();
      const disabledWeight = await touchPage.locator("#fvBatchSummary").innerText();
      await touchPage.locator("#resetTask").tap();
      await touchPage.waitForFunction(() => /270\.7 g/.test(document.querySelector("#verifyBody").textContent));
      check("FishVIS_mobile_scale", "first-screen challenge, retained pixels and baseline reset",
        { jumpBox, scaleFeedback, disabledWeight },
        jumpBox.y + jumpBox.height < 844 && /Calibration missing/.test(scaleFeedback) && /199\.8 px/.test(scaleFeedback) &&
        /0( of |\/)22/.test(disabledWeight) && /12( of |\/)22/.test(await touchPage.locator("#fvBatchSummary").innerText()));
      await touchPage.goto(base + "index.html#fdwe");
      await touchPage.locator('[data-weight-chart="scatter"]').tap();
      await touchPage.waitForFunction(() => window.__fishledger?.state.scenes.fdwe.gallery?.length &&
        !!document.querySelector("#fdwePlot"));
      await touchPage.waitForFunction(() => window.__fishledger.state.scenes.fdwe.dev);
      await touchPage.selectOption("#fdweView", "practice");
      await touchPage.locator("#fdwePractice").evaluate(el => el.scrollIntoView({ block: "center" }));
      await touchPage.getByRole("button", { name: "Increase minimum detection score" }).tap();
      await touchPage.getByRole("button", { name: "Increase minimum species score" }).tap();
      const touchedBlur = touchPage.getByLabel("Exclude blurry photos");
      await touchedBlur.tap();
      const touchedScores = await Promise.all(["#fdweCustomDetection", "#fdweCustomSpecies"].map(sel => touchPage.locator(sel).inputValue()));
      check("FDWE_practice_touch", "both score steppers and the blur checkbox respond to touch",
        { touchedScores, blur: await touchedBlur.isChecked() }, touchedScores.join() === "0.26,0.81" && await touchedBlur.isChecked());
      await touchPage.selectOption("#fdweView", "compare");
      await touchPage.locator('[data-weight-chart="scatter"]').tap();
      const area = touchPage.locator("#fdwePlot .scatterHitArea");
      await area.scrollIntoViewIfNeeded();
      const touch = await touchContext.newCDPSession(touchPage);
      async function dragTouch(from, to) {
        await area.evaluate(el => el.scrollIntoView({ block: "center" }));
        const box = await area.boundingBox();
        const point = (ratio) => ({
          x: Math.round(box.x + (from[0] + (to[0] - from[0]) * ratio) * box.width),
          y: Math.round(box.y + (from[1] + (to[1] - from[1]) * ratio) * box.height)
        });
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
        for (let i = 1; i <= 8; i++) {
          await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(i / 8)] });
        }
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      const touchView = () => touchPage.evaluate(() => window.__fishledger.state.scenes.fdwe.plot);
      await touchPage.locator('[data-plot-mode="group"]').tap();
      await dragTouch([0.13, 0.48], [0.53, 0.96]);
      const touchGroup = await touchPage.evaluate(() => window.__fishledger.state.scenes.fdwe.brush?.size);
      const touchArea = await area.boundingBox();
      await touchPage.touchscreen.tap(touchArea.x + touchArea.width * 0.08, touchArea.y + touchArea.height * 0.08);
      const touchClear = await touchPage.evaluate(() => window.__fishledger.state.scenes.fdwe.brush);
      check("Z09_touch_drag_then_tap_clears_group", "touch drag selects a group and tapping empty plot space clears it",
        { touchGroup, touchClear }, touchGroup > 0 && touchClear === null);
      await touchPage.locator('[data-plot-zoom="in"]').tap();
      const touchZoom = await touchView();
      await dragTouch([0.50, 0.40], [0.35, 0.40]);
      const touchLocked = await touchView();
      // Test the default Pan gesture in a fresh view to isolate the two CDP gestures.
      await touchPage.reload();
      await touchPage.locator('[data-weight-chart="scatter"]').tap();
      await touchPage.waitForFunction(() => window.__fishledger?.state.scenes.fdwe.gallery?.length);
      await touchPage.locator('[data-plot-zoom="in"]').tap();
      const defaultTouchZoom = await touchView();
      await dragTouch([0.50, 0.40], [0.35, 0.40]);
      const touchPan = await touchView();
      check("Z06_touch_zoom_and_pan", "the zoomed view moves by touch in Pan mode and stays fixed in Select area mode",
        { zoom: touchZoom, locked: touchLocked, defaultZoom: defaultTouchZoom, pan: touchPan }, touchZoom.mode === "group" &&
        defaultTouchZoom.mode === "pan" && touchPan.mode === "pan" &&
        JSON.stringify(touchZoom.viewport) === JSON.stringify(touchLocked.viewport) &&
        !!defaultTouchZoom.viewport && !!touchPan.viewport && touchPan.viewport.x[0] > defaultTouchZoom.viewport.x[0]);
      // Keep the previous CDP pan gesture from consuming the next control tap.
      await touchPage.close();
      touchPage = await touchContext.newPage();
      touchPage.on("pageerror", e => errors.push(e.message));
      await touchPage.goto(base + "index.html#griidc");
      await touchPage.waitForFunction(() => !document.querySelector("#gWindow").disabled &&
        document.querySelector("#griidcVideo").readyState >= 2 && document.querySelector("#countPlot"));
      const timeWindow = touchPage.locator('[data-count-view="window"]');
      await timeWindow.evaluate(button => button.scrollIntoView({block: "center", behavior: "instant"}));
      await timeWindow.tap();
      await touchPage.locator("#gWindowControls").waitFor();
      const countTouch = await touchContext.newCDPSession(touchPage);
      for (const [id, from, to] of [[countBounds[0], 0, 3], [countBounds[1], 14, 8]]) {
        await dragBound(touchPage, id, from, to, async (x1, x2, y) => {
          const point = i => ({ x: Math.round(x1 + (x2 - x1) * i / 8), y: Math.round(y) });
          await countTouch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point(0)] });
          for (let i = 1; i <= 8; i++) await countTouch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point(i)] });
          await countTouch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        });
      }
      const touchBounds = await countRange(touchPage);
      check("Count_range_touch", "both native bounds drag by touch and show seconds", touchBounds,
        touchBounds.join(",") === "3,8" && await touchPage.locator("#gStartTime").innerText() === "3 s" &&
        await touchPage.locator("#gEndTime").innerText() === "8 s");
      await touchPage.locator("#gCountHighest").tap();
      const touchedHigh = await sampleTime(touchPage);
      await touchPage.locator("#gNext").tap();
      const touchedNext = await sampleTime(touchPage);
      check("Count_jump_touch", "touch jumps to the selected range's highest count and steps to the next frame",
        { touchedHigh, touchedNext }, touchedHigh === "4 s" && touchedNext === "5 s");
    } finally { await touchContext.close(); }

    section("Playback and scene navigation");
    for (const width of [1600, 750, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [tab, video, play, range, label] of [
        ["fishvis", "#fvVideo", "#fvPlay", "#fvTimeRange", "#fvFrameHint"],
        ["griidc", "#griidcVideo", "#gPlay", "#gFrameRange", "#verifyBody .resultName"]
      ]) {
        await openTab(page, tab);
        await page.waitForFunction(sel => document.querySelector(sel).readyState >= 2, video);
        if (tab === "fishvis") await page.click('[data-layer="evidence"]');
        const speed = tab === "fishvis" ? "#fvSpeed" : "#gSpeed";
        const rates = await page.locator(speed).evaluate(select => [...select.options].map(option => +option.value));
        await page.selectOption(speed, "3");
        const faster = await page.locator(video).evaluate(el => el.playbackRate === 3);
        const position = await page.locator(video).evaluate(el => el.currentTime);
        await page.click(play);
        await page.waitForFunction(([sel, time]) => Math.abs(document.querySelector(sel).currentTime - time) > 0.2, [video, position]);
        await page.click(play);
        await page.waitForFunction(sel => document.querySelector(sel).paused, video);
        await page.locator(range).press(tab === "fishvis" ? "Home" : "End");
        const target = tab === "fishvis" ? 0 : 14;
        await page.waitForFunction(([sel, time]) => Math.abs(document.querySelector(sel).currentTime - time) < 0.1 &&
          !document.querySelector(sel).seeking, [video, target]);
        const result = await page.locator(label).innerText();
        let boxesMatch = false;
        if (tab === "fishvis") {
          await page.waitForFunction(() => window.__fishledger.state.scenes.fishvis.displayBoxes?.length > 0);
          boxesMatch = await page.evaluate(() => {
            const { playback, displayBoxes } = window.__fishledger.state.scenes.fishvis;
            return displayBoxes.length === playback.frames[0].length && displayBoxes.every((box, index) =>
              box === playback.frames[0][index]);
          });
        }
        check(`video_${tab}_${width}`, "decoded, played, paused, and sought with annotation feedback",
          { result, boxesMatch, faster, rates }, faster && rates.join(",") === "0.5,0.75,1,1.25,1.5,2,3" &&
            (tab === "fishvis" ? boxesMatch : /14 s/.test(result) &&
              /11\s*detections/i.test(await page.locator("#verifyBody .resultNumber").innerText())));
        await page.selectOption(speed, "1");
      }
      for (const tab of ["fishvis", "fdwe", "griidc"]) {
        await openTab(page, tab);
        await page.locator("#analyzeOwn").click();
        await page.waitForURL(`**/upload.html?from=${tab}`);
        const back = await page.locator("#uw-return").getAttribute("href");
        await page.locator("#uw-return").click();
        await page.waitForURL(`**/index.html#${tab}`);
        check(`upload_${tab}_${width}`, `return to #${tab}`, back, back.endsWith(`#${tab}`));
      }
    }
    check("X_no_page_errors", 0, errors.length, errors.length === 0);
  } catch (e) {
    check("X_fatal", "no exception", e.message, false);
    console.error(e);
  } finally {
    const passed = results.filter(r => !r.section && r.pass).length;
    const total = results.filter(r => !r.section).length;
    const report = { schemaVersion: "fishledger-ui-acceptance-v2", target: base, checks: results,
      passed, total, allPassed: passed === total, errors };
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed, total, allPassed: report.allPassed, errors: errors.slice(0, 5) }, null, 1));
    await browser.close();
    server.close();
    process.exit(report.allPassed ? 0 : 1);
  }
})().catch(e => { console.error(e); process.exit(2); });
