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
const port = 8031;
const base = `http://127.0.0.1:${port}/fishfish/`;
const results = [];
const serveOnly = process.argv.includes("--serve");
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
async function ledgerState(page) {
  return page.evaluate(() => {
    const s = window.__fishledger.state.ledger.snapshot;
    const by = k => { const o = {}; for (const r of s.records) o[r[k]] = (o[r[k]] || 0) + 1; return o; };
    return { n: s.records.length, status: by("status"), scene: by("scene"), source: by("source"),
      snapshot_id: s.snapshot_id, rows: document.querySelectorAll("#ledgerTable tbody tr").length };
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
    await page.waitForFunction(() => window.__fishledger && window.__fishledger.state.scenes.fdwe.snapshot, null, { timeout: 60000 });

    /* ---------------------------------------------------------------- 01 撤销 */
    section("01 撤销 · scale off");
    await openTab(page, "fishvis");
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
    check("08_reset_defaults", { sample: "2021_02_25_den_helder_1148_rgb.png", policy: "fdwe_baseline", scale: "on", frame: 0, mode: "Precomputed replay" },
      reset, reset.sample === "2021_02_25_den_helder_1148_rgb.png" && reset.policy === "fdwe_baseline" && reset.scale === "on" && reset.frame === 0 && reset.mode === "Precomputed replay");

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
      const domRows = await page.evaluate(() => [...document.querySelectorAll("#ledgerTable tbody tr")].map(tr => [tr.dataset.obs, tr.dataset.status]));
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
    const pairs = page.locator('#fdwePairs [data-chart-action="weight"]');
    await pairs.first().waitFor();
    const pairsMatch = await pairs.evaluateAll(marks => {
      const state = window.__fishledger.state.scenes.fdwe;
      return marks.every(mark => state.candidateRows.get(mark.dataset.chartId)?.imageId === state.sampleId);
    });
    const lastPair = pairs.last();
    await page.waitForFunction(() => !document.querySelector("#fdweLevel").disabled);
    await setPolicy(page, "fdwe_strict");
    check("FDWE_empty_matched_intervals", "enabled target with no accepted pairs in this image",
      await page.locator("#fdweCoverageHint").innerText(),
      await page.locator("#fdweLevel").isEnabled() &&
      /No accepted, matched estimates/.test(await page.locator("#fdweCoverageHint").innerText()));
    await setPolicy(page, "fdwe_baseline");
    await page.click('[data-level="0.95"]');
    check("FDWE_target_and_observed_coverage", "95% target with observed coverage for accepted pairs",
      await page.locator("#verifyBody").innerText(),
      await page.locator("#fdweLevel").inputValue() === "0.95" &&
      /observed in the displayed pairs/.test(await page.locator("#verifyBody").innerText()));
    const pairId = await lastPair.getAttribute("data-chart-id");
    await lastPair.press("Enter");
    await page.waitForFunction(id => window.__fishledger.state.scenes.fdwe.selected === id, pairId);
    check("Z00_paired_default", "current-image data, keyboard selection and visible selected pair",
      { pairsMatch, pairId }, pairsMatch && await lastPair.getAttribute("aria-pressed") === "true");
    await page.click('[data-weight-chart="scatter"]');
    await page.waitForFunction(() => window.__fishledger.state.scenes.fdwe.gallery?.length &&
      !!document.querySelector("#fdwePlot"));
    const plotArea = page.locator("#fdwePlot .scatterHitArea");
    const plotMarks = page.locator('#fdwePlot [data-chart-action="weight"]');
    const originalCount = await plotMarks.count();
    const originalSummary = await page.locator("#chartSummary").innerText();
    await setPolicy(page, "fdwe_strict");
    const rejected = page.locator('#fdwePlot [data-interval-status="rejected"]').first();
    const rejectedLabel = await rejected.getAttribute("aria-label");
    check("FDWE_scatter_rejected_shape", "20 pairs from 12 images with a named rejection marker",
      { originalCount, originalSummary, rejectedLabel }, originalCount === 20 &&
      /12 source images/.test(originalSummary) && /Quality gate rejected/.test(rejectedLabel) &&
      await rejected.locator("path").count() === 1);
    await setPolicy(page, "fdwe_baseline");
    await page.click('[data-level="0.90"]');
    async function dragPlot(from, to) {
      const box = await plotArea.boundingBox();
      await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 9 });
      await page.mouse.up();
    }
    const readView = () => page.evaluate(() => window.__fishledger.state.scenes.fdwe.plot.viewport);
    await page.click('[data-plot-mode="zoom"]');
    await dragPlot([0.13, 0.48], [0.53, 0.96]);
    const zoomed = await readView();
    const zoomedCount = await plotMarks.count();
    const panMode = await page.locator('[data-plot-mode="pan"]').getAttribute("aria-pressed");
    check("Z01_box_zoom", "zoomed subset and active pan mode", { zoomed, zoomedCount, originalCount, panMode },
      !!zoomed && zoomedCount > 0 && zoomedCount < originalCount && panMode === "true" &&
      await page.locator("#chartSummary").innerText() === originalSummary);

    await dragPlot([0.40, 0.35], [0.24, 0.35]);
    const panned = await readView();
    check("Z02_drag_pan", "x range moves without changing its width", panned, !!zoomed && !!panned &&
      panned.x[0] > zoomed.x[0] && Math.abs((panned.x[1] - panned.x[0]) - (zoomed.x[1] - zoomed.x[0])) < 1e-6);
    const point = plotMarks.first();
    const id = await point.getAttribute("data-chart-id");
    await point.press("Enter");
    await page.waitForFunction(id => window.__fishledger.state.scenes.fdwe.selected === id, id);
    const afterSelection = await readView();
    check("Z03_select_in_zoom", panned, afterSelection, !!panned && !!afterSelection &&
      panned.x.every((n, i) => Math.abs(n - afterSelection.x[i]) < 1e-6));

    await page.click('[data-plot-zoom="reset"]');
    const resetView = await readView();
    check("Z04_reset_view", null, resetView, resetView === null && await plotMarks.count() === originalCount);
    await page.click('[data-plot-mode="group"]');
    await dragPlot([0.13, 0.48], [0.53, 0.96]);
    const group = await page.evaluate(() => window.__fishledger.state.scenes.fdwe.brush.size);
    check("Z05_group_selection_preserved", "selected subset without zoom", group,
      group > 0 && group < originalCount && await readView() === null);

    const touchContext = await browser.newContext({ viewport: { width: 390, height: 850 }, isMobile: true, hasTouch: true });
    try {
      const touchPage = await touchContext.newPage();
      touchPage.on("pageerror", e => errors.push(e.message));
      await touchPage.goto(base + "index.html");
      const jump = touchPage.locator("#fvScaleJump");
      const off = touchPage.locator('#scaleToggle [data-scale="off"]');
      await touchPage.waitForFunction(() => /270\.7 g/.test(document.querySelector("#verifyBody").textContent));
      const jumpBox = await jump.boundingBox();
      await jump.press("Enter");
      const focusedOff = await off.evaluate(el => document.activeElement === el);
      await off.press("Enter");
      const scaleFeedback = await touchPage.locator("#fvScaleStatus").innerText();
      const feedbackBox = await touchPage.locator("#fvScaleStatus").boundingBox();
      const unavailable = /Unavailable/.test(await touchPage.locator("#verifyBody").innerText());
      const disabledWeight = await touchPage.locator("#fvCascade .nodeCount").last().innerText();
      await touchPage.click("#resetTask");
      await touchPage.waitForFunction(() => /270\.7 g/.test(document.querySelector("#verifyBody").textContent));
      check("FishVIS_mobile_scale", "first-screen entry, focused control, visible status, and baseline reset",
        { jumpBox, feedbackBox, scaleFeedback, disabledWeight },
        jumpBox.y + jumpBox.height < 844 && focusedOff && feedbackBox.y >= 0 &&
        feedbackBox.y + feedbackBox.height < 844 && /Detections \(13\/13\) and pixel lengths \(13\/13\)/.test(scaleFeedback) &&
        unavailable && disabledWeight === "0/13" && await touchPage.locator("#fvCascade .nodeCount").last().innerText() === "8/13");
      await touchPage.goto(base + "index.html#fdwe");
      await touchPage.locator('[data-weight-chart="scatter"]').tap();
      await touchPage.waitForFunction(() => window.__fishledger?.state.scenes.fdwe.gallery?.length &&
        !!document.querySelector("#fdwePlot"));
      await touchPage.locator('[data-plot-mode="zoom"]').tap();
      const area = touchPage.locator("#fdwePlot .scatterHitArea");
      await area.scrollIntoViewIfNeeded();
      const box = await area.boundingBox();
      const touch = await touchContext.newCDPSession(touchPage);
      async function dragTouch(from, to) {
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
      await dragTouch([0.13, 0.48], [0.53, 0.96]);
      const touchZoom = await touchView();
      await dragTouch([0.50, 0.40], [0.35, 0.40]);
      const touchPan = await touchView();
      check("Z06_touch_zoom_and_pan", "touch zoom switches to pan and the viewport moves",
        { zoom: touchZoom.viewport, pan: touchPan.viewport }, touchZoom.mode === "pan" &&
        !!touchZoom.viewport && !!touchPan.viewport && touchPan.viewport.x[0] > touchZoom.viewport.x[0]);
    } finally { await touchContext.close(); }

    section("Playback and scene navigation");
    for (const width of [1600, 750, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [tab, video, play, range, label] of [
        ["fishvis", "#fvVideo", "#fvPlay", "#fvTimeRange", "#fvFrameHint"],
        ["griidc", "#griidcVideo", "#gPlay", "#gFrameRange", "#gTime"]
      ]) {
        await openTab(page, tab);
        await page.waitForFunction(sel => document.querySelector(sel).readyState >= 2, video);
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
        check(`video_${tab}_${width}`, "decoded, played, paused, and sought with annotation feedback",
          result, tab === "fishvis" ? /no selectable/.test(result) : /video 14/.test(result));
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
    fs.mkdirSync(path.join(root, "validation/fishledger/v2"), { recursive: true });
    fs.writeFileSync(path.join(root, "validation/fishledger/v2/ui-acceptance.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ passed, total, allPassed: report.allPassed, errors: errors.slice(0, 5) }, null, 1));
    await browser.close();
    server.close();
    process.exit(report.allPassed ? 0 : 1);
  }
})().catch(e => { console.error(e); process.exit(2); });
