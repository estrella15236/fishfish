// Run with a local preview from tools/fishledger-ui.test.cjs --serve.
// Check the visible demo script, then independently inspect downloaded evidence.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "../../notes/test-tools/node_modules/playwright");
const root = process.argv[2] || "http://127.0.0.1:8031/fishfish/";
const output = process.env.FISHLEDGER_REVIEW_DIR;
const errors = [];
const views = [[1366, 768], [1536, 776], [1920, 1080], [390, 844], [320, 710]];
const url = tab => new URL("index.html#" + tab, root).href;

function csv(text) {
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

async function downloads(page, expected) {
  const read = async id => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.click(id)]);
    return fs.readFile(await file.path(), "utf8");
  };
  const json = JSON.parse(await read("#ledgerJson"));
  const rows = csv(await read("#ledgerCsv"));
  const ids = await page.locator("#ledgerTable tbody tr[data-obs]").evaluateAll(trs => trs.map(tr => tr.dataset.obs));
  assert.equal(json.records.length, expected);
  assert.equal(rows.length, expected);
  assert.deepEqual(ids, json.records.map(record => record.scene + "|" + record.observation_id));
  for (const [i, record] of json.records.entries()) {
    const row = rows[i];
    for (const field of ["snapshot_id", "observation_id", "entity_id", "scene", "source", "status", "value", "unit", "frame_index"]) {
      assert.equal(row[field], String(record[field]), field);
    }
    assert.deepEqual(JSON.parse(row.reasons), record.reasons);
    if (record.status !== "accepted") {
      assert.equal(record.value, null);
      assert(record.reasons.length > 0);
    }
  }
  return json.records;
}

async function walkthrough(browser, [width, height]) {
  const mobile = width < 800;
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
    reducedMotion: width === 1366 || width === 320 ? "reduce" : "no-preference" });
  page.on("pageerror", e => errors.push(String(e)));
  page.on("response", r => { if (r.status() >= 400) errors.push([r.status(), r.url()]); });
  page.setDefaultTimeout(8000);
  const text = selector => page.locator(selector).innerText();
  const verify = () => text("#verifyBody");
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const activate = async selector => {
    const target = page.locator(selector);
    await target.waitFor();
    if (width === 1366) await target.press("Enter");
    else if (mobile) await target.tap();
    else await target.click();
    await settle();
  };
  const screen = async name => {
    await settle();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.equal(overflow, 0, name + " horizontal overflow");
    if (output) await page.screenshot({ path: path.join(output, width + "-" + name + ".jpg"), fullPage: mobile, quality: 84 });
    console.log(width, name, (await verify()).replace(/\s+/g, " ").slice(0, 215));
  };
  const fit = async selectors => {
    if (mobile) return;
    for (const selector of selectors) {
      const box = await page.locator(selector).boundingBox();
      if (!box || box.y < -1 || box.y + box.height > height + 1) {
        errors.push({ width, selector, outsideViewport: box });
      }
    }
  };
  const frame = async (video, t) => page.waitForFunction(([selector, time]) => {
    const v = document.querySelector(selector);
    return v.readyState >= 2 && v.paused && !v.seeking && Math.abs(v.currentTime - time) < .04;
  }, [video, t]);
  try {
    await page.goto(url("fishvis"));
    await page.waitForFunction(() => document.querySelector("#verifyBody").textContent.includes("270.7 g"));
    await frame("#fvVideo", 1.75);
    await screen("start");
    await fit(["#workspaceHeading", "#fvGuideStart", "[data-step=frame]", "#verifyBody", "#fvOffset", "#scaleToggle", "#fvBatchSummary"]);
    const evaluationSet = async () => {
      await activate("#fvBatchView");
      assert.equal(await page.inputValue("#fvCoverageScope"), "all");
      assert.equal(await page.locator("#fvFish option").count(), 22);
      await page.selectOption("#fvCoverageScope", "evaluation");
      assert.equal(await page.locator("#fvFish option").count(), 13);
      assert.match(await text("#fvBatchSummary"), /8 of 13 weight estimates available/);
      await page.selectOption("#fvCoverageScope", "all");
      await activate("#fvBatchView");
    };
    await evaluationSet();
    const stage = () => page.locator("#fvVideo").evaluate(v => {
      const { left, top, width, height } = v.getBoundingClientRect();
      return [left + scrollX, top + scrollY, width, height];
    });
    const origin = await stage();
    const stable = async () => {
      if (!mobile) {
        const rect = await stage();
        assert(rect.every((v, i) => Math.abs(v - origin[i]) < (i === 1 ? 5 : 1)), JSON.stringify({ origin, rect }));
      }
    };
    const report = async (count, patterns) => {
      const summary = await text("#fvBatchSummary");
      assert.match(summary, new RegExp("\\b" + count + "(?: of |/)22\\b"));
      const result = await verify();
      assert.match(result, /Fish #21/);
      assert.match(result, /199\.8 px/);
      for (const pattern of patterns) assert.match(result, pattern);
      await stable();
    };
    const baseline = [/314\.4 mm/, /270\.7 g/];
    await report(12, baseline);
    await activate("#fvGuideStart");
    await stable();
    assert(await page.locator("#fvGuideNext").isDisabled());
    await activate("[data-step=frame]");
    await frame("#fvVideo", 1.75);
    await page.waitForSelector("#fvGuideNext:enabled");
    await activate("#fvGuideNext");
    await activate("[data-scale=off]");
    assert(await page.locator("#fvGuideNext").isEnabled());
    await screen("off");
    await report(0, [/Calibration missing/]);
    assert.doesNotMatch(await verify(), /270\.7 g|314\.4 mm/);
    assert(await page.locator("#fvOffset").isDisabled());
    await activate("[data-audit=FishVIS]");
    await screen("measurement-ledger");
    const measured = await downloads(page, 4);
    assert(measured.every(r => r.entity_id === "E2" && r.frame_index === 774));
    assert.deepEqual(measured.filter(r => r.value == null).map(r => r.unit).sort(), ["g", "mm"]);
    assert.equal(measured.find(r => r.unit === "px").value.toFixed(1), "199.8");
    for (const [id, label] of [["tl:E2", "Length"], ["px:E2", "Pixels"]]) {
      const dep = '[data-dep="' + id + '"]';
      assert.equal(await text(dep), label);
      await activate(dep);
    }
    await activate("#ledgerSourceButton");
    await frame("#fvVideo", 1.75);
    await report(0, [/Calibration missing/]);
    await activate("#fvGuideNext");
    await activate("[data-scale=on]");
    assert(await page.locator("#fvGuideNext").isDisabled());
    await report(12, baseline);
    await activate('[data-offset="5"]');
    await screen("simulated");
    assert(await page.locator("#fvGuideNext").isEnabled());
    await fit(["#workspaceHeading", "#fvGuideNext", "#fvBatchSummary"]);
    await report(10, [/Simulated length/i, /330\.1 mm/, /Above the 325 mm limit/]);
    assert.match(await text("#fvBatchSummary"), /2 withheld.*10 updated/i);
    await activate("#fvGuideNext");
    await activate('[data-offset="0"]');
    assert(await page.locator("#fvGuideNext").isEnabled());
    await report(12, baseline);
    await activate("#fvGuideNext");
    assert.match(await text("#fvGuideMessage"), /image.*evidence/i);
    assert.match(await text("#workspaceHeading"), /restored.*270\.7 g/i);
    await activate("#fvBatchView");
    await page.selectOption("#fvFish", "25");
    assert.match(await verify(), /342\.4 mm/);
    assert.doesNotMatch(await verify(), /270\.7 g/);
    await activate("#resetTask");
    await activate("[data-tab=fdwe]");
    await page.locator("#fdwePairs").waitFor();
    await page.waitForFunction(() => window.__fishledger.state.scenes.fdwe.gallery?.length === 12);
    assert.match(await text("#fdwePolicyGuide"), /Species \+ edge/);
    await fit(["#workspaceHeading", "#fdwePolicyButtons", "#verifyBody", "#fdwePairs"]);
    const fish = id => '#fdwePairs [data-chart-id$=":' + id + '"]';
    await activate(fish(0));
    assert.match(await verify(), /#4.*136\.0 g.*93\.9 g.*[−-]42\.1 g/s);
    await activate(fish(1));
    assert.match(await verify(), /#3.*116\.0 g.*112\.9 g.*[−-]3\.1 g/s);
    await screen("photo");
    await fit(["#workspaceHeading", "#fdwePolicyButtons", "#verifyBody", "#fdwePairs"]);
    await activate("[data-policy=fdwe_strict]");
    await screen("strict");
    assert.match(await text("#fdwePolicyGuide"), /different reasons.*measured weights remain/i);
    await fit(["#workspaceHeading", "#fdwePairs"]);
    assert.match(await text(fish(0)), /Low species score/);
    assert.match(await text(fish(1)), /Near image edge/);
    assert.doesNotMatch(await verify(), /112\.9 g|3\.1 g/);
    await activate("[data-audit=FDWE]");
    const refs = await downloads(page, 2);
    assert.equal(refs.find(r => r.source === "measured").value, 116);
    assert.equal(refs.find(r => r.source === "regression").value, null);
    await activate("#ledgerSourceButton");
    await page.locator("#fdwePairs").waitFor();
    assert.match(await verify(), /#3.*116\.0 g.*Near image edge/s);
    await activate("[data-weight-chart=scatter]");
    const affected = "[data-weight-action=toggle-changed]";
    assert.match(await text(affected), /Show affected \(13\)/);
    await activate(affected);
    await screen("affected");
    const marks = page.locator("#fdwePlot [data-chart-action=weight]");
    assert.equal(await marks.count(), 13);
    const point = page.locator('#fdwePlot [data-chart-action=weight]:not([data-chart-id*="1148_rgb"])').first();
    const markId = await point.getAttribute("data-chart-id");
    await point.press("Enter");
    await page.waitForFunction(id => window.__fishledger.state.scenes.fdwe.selected === id, markId);
    assert.doesNotMatch(await verify(), /Photo 1 ·/);
    await activate(affected);
    assert.equal(await marks.count(), 20);
    await activate("[data-tab=griidc]");
    await activate('#countPlot [data-chart-id="4"]');
    for (const [action, t, n] of [[null, 4, 17], ["#gPrev", 3, 13], ["#gNext", 4, 17], ["#gNext", 5, 14], ["#gPrev", 4, 17]]) {
      if (action) await activate(action);
      await frame("#griidcVideo", t);
      const result = await verify();
      assert.match(result, new RegExp(t + " s.*Selected sample\\s*" + n + "\\s+detections", "s"));
      assert.match(result, /Pool inventory\s*16/);
      assert.match(result, /Unique fish\s*Unknown/);
      assert.doesNotMatch(result, /Above inventory/);
    }
    await activate("#gCountHighest");
    await frame("#griidcVideo", 4);
    assert.match(await verify(), /Above inventory/);
    await screen("count");
    await fit(["#workspaceHeading", "#verifyBody", "#gNext", "#countPlot"]);
    await activate('[data-audit=GRIIDC][data-record="frame:20"]');
    assert.match(await text("#ledgerHeading"), /Count fish.*4 s.*Sample record/);
    assert.match(await text("#ledgerDrawerBody"), /17 detections.*Available.*inventory of 16 fish.*distinct fish is unknown/is);
    const records = await downloads(page, 1);
    assert.equal(records[0].frame_index, 20);
    assert.equal(records[0].value, 17);
    await activate("#ledgerSourceButton");
    await frame("#griidcVideo", 4);
    await activate("#openLedger");
    await screen("all-ledger");
    assert.equal(await text("#ledgerScope"), "All loaded examples");
    await activate("#backWorkspace");
    await frame("#griidcVideo", 4);
    await activate("#resetDemo");
    await page.waitForFunction(() => window.__fishledger.state.tab === "fishvis" && scrollY === 0);
    await frame("#fvVideo", 1.75);
    await evaluationSet();
    await report(12, baseline);
  } catch (err) {
    if (output) await page.screenshot({path: path.join(output, width + "-failure.jpg"), fullPage: true});
    throw err;
  } finally { await page.close(); }
}

async function retry(browser) {
  const page = await browser.newPage();
  page.on("pageerror", e => errors.push(String(e)));
  let fail = true;
  await page.route("**/fdwe/2021_02_25_den_helder_1006_rgb.json*", route =>
    fail ? route.fulfill({status: 503, body: "offline"}) : route.continue());
  try {
    await page.goto(url("fdwe"));
    await page.locator("#fdwePairs").waitFor();
    await page.selectOption("#fdweSample", { label: "Photo 2" });
    await page.locator("[data-retry=fdwe]").waitFor();
    assert.doesNotMatch(await page.locator("#verifyBody").innerText(), /112\.9 g|116\.0 g|Photo 1/);
    fail = false;
    await page.click("[data-retry=fdwe]");
    await page.waitForFunction(() => document.querySelector("#verifyBody").innerText.includes("Photo 2"));
    console.log("PASS photo load failure cleared the previous readings and retry restored Photo 2");
  } finally { await page.close(); }
}

(async () => {
  if (output) await fs.mkdir(output, {recursive: true});
  const browser = await chromium.launch({channel: "chrome", headless: true});
  try {
    console.log("Chrome " + browser.version());
    for (const view of views) await walkthrough(browser, view);
    await retry(browser);
    assert.deepEqual(errors, []);
    console.log("PASS three tasks, scoped exports, source navigation and recovery at five sizes");
  } finally { await browser.close(); }
})().catch(err => { console.error(err, errors); process.exitCode = 1; });
