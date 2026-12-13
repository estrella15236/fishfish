/* FishLedger three-scene application.
 *
 * All audit semantics live in fishledger-contracts.js; this file only builds
 * scene observations, snapshots and the DOM.  The first screen loads the slim
 * manifest, the default FDWE image and its cache; FishVIS and GRIIDC load when
 * their view is opened.  No model is initialised here.
 */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = v => v == null ? "—" : (100 * v).toFixed(1) + "%";
  const num = (v, n = 1) => v == null || !isFinite(v) ? "—" : Number(v).toFixed(n);
  const shaShort = v => v ? String(v).replace(/^sha256:/, "").slice(0, 12) : "—";
  const L = window.FishLedger;
  const C = window.FishLedgerContracts;

  const state = {
    mode: "precomputed",
    entry: null,
    fdweIndex: null,
    fdweEval: null,
    tab: "fdwe",
    toasts: [],
    scenes: {
      fdwe: { sampleId: null, sample: null, policy: "fdwe_baseline", selected: null, snapshot: null, seq: 0, loaded: false, error: null, samples: {} },
      fishvis: { scale: "on", entities: null, config: null, selected: null, snapshot: null, seq: 0, loaded: false, error: null, videoReady: false },
      griidc: { frame: 0, showBoxes: false, scene: null, counts: null, tracks: null, snapshot: null, seq: 0, loaded: false, error: null }
    },
    ledger: { snapshot: null, filters: { scene: "", source: "", type: "", status: "" }, busy: false, error: null }
  };

  function loadJSON(path) {
    // The manifest is always fresh; scene data is versioned by buildId so a
    // warm navigation can reuse the browser cache without serving stale evidence.
    const url = state.entry ? path + (path.includes("?") ? "&" : "?") + "v=" + encodeURIComponent(state.entry.buildId) : path;
    return fetch(url, { cache: "default" }).then(r => {
      if (!r.ok) throw new Error(path + " → HTTP " + r.status);
      return r.json();
    });
  }
  function setMode(mode) {
    state.mode = mode;
    const el = $("#modeBadge");
    if (!el) return;
    const text = mode === "live" ? "Live inference" : mode === "cached" ? "Cached-observation policy evaluation" : "Precomputed replay";
    el.textContent = text;
    el.className = "badge " + (mode === "live" ? "bad" : mode === "cached" ? "warn" : "ok");
  }
  function toast(msg, bad) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "toast on " + (bad ? "bad" : "ok");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.className = "toast"; }, 4200);
  }
  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  /* ---------------------------------------------------------------- images */
  function imageSize(src) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("image failed: " + src));
      im.src = src;
    });
  }
  function contentRect(video, canvas) {
    const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    const scale = Math.min(cw / vw, ch / vh);
    const w = vw * scale, h = vh * scale;
    return { x: (cw - w) / 2, y: (ch - h) / 2, w, h, vw, vh };
  }
  function drawBoxes(canvas, boxes, rect, color) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    g.lineWidth = 2;
    g.font = "600 12px ui-monospace,monospace";
    for (const b of boxes) {
      const [x1, y1, x2, y2] = b.bbox;
      const X = rect.x + x1 * rect.w, Y = rect.y + y1 * rect.h;
      const W = (x2 - x1) * rect.w, H = (y2 - y1) * rect.h;
      g.strokeStyle = color || "rgba(34,211,238,.95)";
      g.strokeRect(X, Y, W, H);
      if (b.label) {
        g.fillStyle = "rgba(8,47,73,.85)";
        const tw = g.measureText(b.label).width + 6;
        g.fillRect(X, Math.max(0, Y - 16), tw, 15);
        g.fillStyle = "#e0f2fe";
        g.fillText(b.label, X + 3, Math.max(11, Y - 5));
      }
    }
  }

  /* ---------------------------------------------------------------- boot */
  async function boot() {
    setMode("precomputed");
    try {
      state.entry = await fetch("validation/fishledger/v2/entry-manifest.json", { cache: "no-store" })
        .then(r => { if (!r.ok) throw new Error("entry-manifest → HTTP " + r.status); return r.json(); });
      $("#buildChips").innerHTML = [
        ["build", state.entry.buildId], ["policy", state.entry.policyVersion],
        ["contract", state.entry.contractVersion], ["evidence", state.entry.evidenceVersion]
      ].map(([k, v]) => `<span class="chip">${k} <b>${esc(v)}</b></span>`).join("");
      const poster = $("#heroPoster");
      poster.src = state.entry.assets.griidcPoster;
      $("#fdwePolicy").innerHTML = C.POLICY_ORDER.filter(id => C.POLICIES[id].family === "FDWE")
        .map(id => `<option value="${esc(id)}">${esc(C.POLICIES[id].label)}</option>`).join("");
      await loadFdweIndex();
      const id = state.fdweIndex.defaultSampleId;
      const sample = await loadFdweSample(id);
      const f = state.scenes.fdwe;
      f.sampleId = id; f.sample = sample; f.loaded = true;
      buildFdweSnapshot();
      $("#loadState").textContent = "evidence loaded";
      $("#loadState").className = "badge ok";
      renderFdwe();
    } catch (e) {
      console.error(e);
      $("#loadState").textContent = "entry unavailable";
      $("#loadState").className = "badge bad";
      sceneError("fdwe", e);
    }
  }

  async function loadFdweIndex() {
    state.fdweIndex = await loadJSON(state.entry.assets.fdweIndex);
    const sel = $("#fdweSample");
    sel.innerHTML = state.fdweIndex.samples.map(s =>
      `<option value="${esc(s.imageId)}">${esc(s.imageId.replace(/\.png$/, ""))}</option>`).join("");
    return state.fdweIndex;
  }
  async function loadFdweEval() {
    if (!state.fdweEval) state.fdweEval = await loadJSON(state.entry.assets.fdweEval);
    return state.fdweEval;
  }
  async function loadFdweSample(imageId) {
    const s = state.scenes.fdwe;
    if (s.samples[imageId]) return s.samples[imageId];
    const meta = state.fdweIndex.samples.find(x => x.imageId === imageId);
    if (!meta) throw new Error("unknown FDWE sample " + imageId);
    const sample = await loadJSON(meta.path);
    s.samples[imageId] = sample;
    return sample;
  }

  /* ---------------------------------------------------------------- FDWE */
  function fdweCtx(sample) {
    const h = (state.entry.assetHashes.fdwe || {})[sample.imageId] || {};
    const stem = sample.imageId.replace(/\.png$/, "");
    return {
      dataset: "FDWE", dataset_version: "FDWE v3",
      dataset_doi: "10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3", split: "test",
      mode: state.mode,
      policy_version: state.entry.policyVersion,
      config_sha256: state.entry.hashes.policy,
      model_ids: ["fishial-det-fp16", "fishial-cls-v9.2-fc", "fdwe-logits-head-v2-2026-12-08"],
      model_hashes: [state.entry.modelHashes["fdwe-detector"], state.entry.modelHashes["fdwe-classifier"], state.entry.modelHashes["fdwe-heads"]],
      asset_id: `images/test/${sample.imageId}`,
      asset_sha256: h.original || null,
      display_asset_sha256: h.display || null,
      calibration_id: null
    };
  }
  function buildFdweSnapshot() {
    const s = state.scenes.fdwe;
    const sample = s.sample;
    const refs = (sample.references || []).map(r => Object.assign({}, r, {
      referenceValue: r.value, referenceUnit: "g",
      referenceProvenance: r.referenceProvenance || { split: "test", file: `labels/test/${sample.imageId.replace('.png', '.txt')}`, line: +String(r.entityId).split(":").pop() }
    }));
    const preds = (sample.observations || []).map(o => {
      const ref = (sample.references || []).find(r => r.entityId === o.entityId);
      return Object.assign({}, o, {
        referenceId: o.meta && o.meta.matched ? o.entityId : null,
        referenceValue: ref ? ref.value : null, referenceUnit: ref ? "g" : null,
        referenceProvenance: ref ? (ref.referenceProvenance || null) : null
      });
    });
    s.snapshot = L.makeSnapshot({
      scene: "FDWE", run_id: `fdwe-selected-${sample.imageId}`, mode: state.mode,
      policy: s.policy, prefix: "fdwe",
      observations: [...refs, ...preds], ctx: fdweCtx(sample)
    });
  }
  function fdweEvalRows() {
    const s = state.scenes.fdwe, ev = s.snapshot.evaluation;
    return ev.observations;
  }
  function renderFdwe() {
    const s = state.scenes.fdwe;
    if (!s.sample) return;
    $("#fdweSample").value = s.sampleId;
    $("#fdwePolicy").value = s.policy;
    const ev = s.snapshot.evaluation;
    const sample = s.sample;
    const refs = sample.references || [];
    const rows = fdweEvalRows();
    const preds = rows.filter(o => o.evidenceSource === "regression");
    const measured = rows.filter(o => o.evidenceSource === "measured");
    const accepted = preds.filter(o => o.status === "accepted");
    const correct = accepted.filter(o => o.meta && o.meta.matched && o.meta.species === o.meta.trueSpecies);
    const m = C.fdweMetrics(rows);
    const acceptedCount = preds.filter(o => o.status === "accepted").length;
    $("#fdweSummary").innerHTML = [
      ["References", refs.length], ["Accepted estimates", acceptedCount],
      ["Correct (K)", m.weightCorrectN], ["K / A", pct(acceptedCount ? m.weightCorrectN / acceptedCount : null)],
      ["Sample MAE (K)", m.weightCorrectMaeG == null ? "—" : num(m.weightCorrectMaeG, 1) + " g"]
    ].map(([l, v]) => `<div class="pill"><div class="lbl">${l}</div><div class="big">${v}</div></div>`).join("");
    $("#fdweStageBadge").textContent = "Selected image";
    $("#fdweImageMeta").textContent = `${sample.imageId} · ${sample.width}×${sample.height} · ${refs.length} references · ${preds.length} estimates`;
    $("#fdweNote").textContent = "Selected image only. Full N=197 numbers are shown separately under “Frozen test replay”; the sample summary is not the official test metric.";
    $("#fdwePolicy").className = "badge info";
    renderFdweReplay();
    renderFdweCanvas();
    renderFdweTable();
    renderFdweDetail();
  }
  function paintFdweReplay(ev) {
    const el = $("#fdweReplay");
    const rows = ev.test.map(x => `<tr><td class="mono">${esc(x.policy.id.replace("fdwe_", ""))}</td><td>${x.accepted}</td><td>${x.acceptedMatched}</td><td><b>${x.acceptedCorrect}</b></td><td>${pct(x.acceptedPrecision)}</td><td>${pct(x.coverageCorrect)}</td><td>${num(x.weightCorrectMaeG, 2)}</td><td>${pct(x.weightCorrectMape)}</td></tr>`).join("");
    el.innerHTML = `<div class="spread"><h3>Frozen test replay · N=197</h3><span class="badge warn">historical replay</span></div>
      <table><thead><tr><th>policy</th><th>A</th><th>M</th><th>K</th><th>K/A</th><th>K/N</th><th>MAE g (K)</th><th>MAPE (K)</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="note">Test was inspected in P1 and deployment heads were refit on train+val; val selected the policies, so this is a frozen historical replay, not a fresh blinded test.</p>`;
  }
  function renderFdweReplay() {
    const el = $("#fdweReplay");
    if (!el) return;
    if (state.fdweEval) { paintFdweReplay(state.fdweEval); return; }
    el.innerHTML = `<div class="spread"><h3>Frozen test replay · N=197</h3><span class="badge warn">historical replay</span></div>
      <p class="note">The full four-policy replay is loaded on demand so the first screen only fetches the selected image and its cache.</p>
      <button class="btn" id="fdweReplayLoad">Load frozen test replay</button>`;
    $("#fdweReplayLoad").onclick = () => loadFdweEval().then(paintFdweReplay).catch(e => { el.innerHTML = `<p class="note bad">Frozen test replay unavailable: ${esc(e.message)}</p>`; });
  }
  async function renderFdweCanvas() {
    const s = state.scenes.fdwe, sample = s.sample;
    const cvs = $("#fdweCanvas");
    try {
      const im = await imageSize(sample.imagePath);
      cvs.width = im.naturalWidth; cvs.height = im.naturalHeight;
      const g = cvs.getContext("2d");
      g.drawImage(im, 0, 0);
      const rows = fdweEvalRows();
      const refs = rows.filter(o => o.evidenceSource === "measured");
      const preds = rows.filter(o => o.evidenceSource === "regression");
      refs.forEach(r => {
        const b = r.meta && r.meta.box; if (!b) return;
        g.strokeStyle = "rgba(16,185,129,.95)"; g.lineWidth = 3;
        g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        g.fillStyle = "rgba(5,150,105,.95)"; g.font = "600 16px ui-monospace";
        g.fillText("ref " + String(r.entityId).split(":").pop(), b[0] + 4, Math.max(16, b[1] - 6));
      });
      preds.forEach(p => {
        const b = p.meta && p.meta.box; if (!b) return;
        const ok = p.status === "accepted";
        g.strokeStyle = ok ? "rgba(37,99,235,.95)" : "rgba(225,29,72,.95)"; g.lineWidth = 3;
        g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        g.font = "600 15px ui-monospace"; g.fillStyle = ok ? "rgba(29,78,216,.95)" : "rgba(190,18,60,.95)";
        const label = (ok ? "est " : "rejected ") + (p.status === "accepted" ? num(p.effectiveValue, 1) : "null") + " g";
        g.fillText(label, b[0] + 4, Math.max(16, b[3] - 6));
      });
      cvs.onclick = e => {
        const rect = cvs.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width * cvs.width;
        const y = (e.clientY - rect.top) / rect.height * cvs.height;
        let best = null, bestArea = Infinity;
        for (const p of preds) {
          const b = p.meta && p.meta.box; if (!b) continue;
          if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) {
            const area = (b[2] - b[0]) * (b[3] - b[1]);
            if (area < bestArea) { best = p; bestArea = area; }
          }
        }
        if (!best) for (const r of refs) {
          const b = r.meta && r.meta.box; if (!b) continue;
          if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) { best = r; break; }
        }
        if (best) { s.selected = best.entityId; renderFdweTable(); renderFdweDetail(); }
      };
    } catch (e) { sceneError("fdwe", e); }
  }
  function renderFdweTable() {
    const s = state.scenes.fdwe;
    const rows = fdweEvalRows();
    const refs = rows.filter(o => o.evidenceSource === "measured");
    const preds = rows.filter(o => o.evidenceSource === "regression");
    const refByEntity = {};
    refs.forEach(r => { refByEntity[r.entityId] = r; });
    const body = [];
    for (const p of preds) {
      const ref = refByEntity[p.meta && p.meta.matched ? p.entityId : ""];
      body.push(`<tr class="click ${s.selected === p.entityId ? "sel" : ""}" data-id="${esc(p.entityId)}">
        <td class="mono">${esc(p.entityId.split(":").pop())}</td><td>${ref ? num(ref.effectiveValue, 1) : "—"}</td>
        <td>${esc(p.meta ? p.meta.trueSpecies || "—" : "—")}</td><td>${esc(p.meta ? p.meta.species : "—")}</td>
        <td>${p.status === "accepted" ? num(p.effectiveValue, 1) : "null"}</td>
        <td class="${p.status === "accepted" ? "okText" : "badText"}">${esc(p.status)}</td>
        <td class="small">${esc((p.reasons || []).map(x => x.code).join("|"))}</td></tr>`);
    }
    for (const r of refs) {
      if (preds.some(p => p.entityId === r.entityId)) continue;
      body.push(`<tr class="click ${s.selected === r.entityId ? "sel" : ""}" data-id="${esc(r.entityId)}">
        <td class="mono">${esc(r.entityId.split(":").pop())}</td><td>${num(r.effectiveValue, 1)}</td>
        <td>${esc((r.meta && r.meta.species) || "—")}</td><td>—</td><td>—</td><td class="warnText">missed</td><td class="small">no_prediction</td></tr>`);
    }
    $("#fdweTable").innerHTML = `<thead><tr><th>id</th><th>ref g</th><th>true</th><th>pred</th><th>effective g</th><th>status</th><th>reasons</th></tr></thead><tbody>${body.join("")}</tbody>`;
    $$("#fdweTable tr[data-id]").forEach(tr => tr.onclick = () => { s.selected = tr.dataset.id; renderFdweTable(); renderFdweDetail(); });
  }
  function renderFdweDetail() {
    const s = state.scenes.fdwe;
    const rows = fdweEvalRows();
    let p = rows.find(o => o.entityId === s.selected && o.evidenceSource === "regression");
    let ref = rows.find(o => o.entityId === s.selected && o.evidenceSource === "measured");
    if (!p && !ref) { p = rows.find(o => o.evidenceSource === "regression"); ref = p ? rows.find(o => o.entityId === p.entityId && o.evidenceSource === "measured") : null; }
    const id = (p && p.entityId) || (ref && ref.entityId);
    const b = (p && p.meta && p.meta.box) || (ref && ref.meta && ref.meta.box);
    const crop = $("#fdweCrop");
    if (b) imageSize(s.sample.imagePath).then(im => {
      crop.width = 300; crop.height = 300;
      crop.getContext("2d").drawImage(im, b[0], b[1], Math.max(1, b[2] - b[0]), Math.max(1, b[3] - b[1]), 0, 0, 300, 300);
    });
    if (!id) { $("#fdweDetail").innerHTML = ""; return; }
    const facts = (p && p.facts) || {};
    const checks = [
      ["detector score", facts.detectorScore], ["species prob", facts.speciesProb],
      ["edge margin", facts.edgeMarginPx == null ? null : num(facts.edgeMarginPx, 2) + " px"],
      ["Laplacian var (whole image)", facts.sharpness == null ? null : num(facts.sharpness, 2)],
      ["Mask completeness", "not evaluated"]
    ];
    $("#fdweDetail").innerHTML = [
      ["entity", `<span class="mono">${esc(id)}</span>`],
      ["reference", ref ? `<b>${num(ref.effectiveValue, 1)} g</b> · measured` : "—"],
      ["estimate", p ? `${p.status === "accepted" ? num(p.effectiveValue, 1) + " g" : "null"} · estimated (regression)` : "—"],
      ["species", p ? `${esc(p.meta.species)} / true ${esc(p.meta.trueSpecies || "—")}` : "—"],
      ["evidence", p ? esc(p.evidenceSource) : "measured"],
      ["reasons", p ? esc((p.reasons || []).map(x => x.code).join(", ") || "none") : "reference is not gated by image quality"],
      ["quality", checks.map(([k, v]) => `<span class="kvmini">${esc(k)} <b>${esc(v == null ? "—" : v)}</b></span>`).join("")],
      ["occlusion", esc((p && p.meta && p.meta.occlusion) || "—") + " · offline grouping only"]
    ].map(([k, v]) => `<div class="k">${k}</div><div>${v}</div>`).join("");
  }

  /* ---------------------------------------------------------------- FishVIS */
  async function loadFishvis() {
    const s = state.scenes.fishvis;
    if (s.loaded) return;
    s.seq++;
    const my = s.seq;
    try {
      const [cfg, cache] = await Promise.all([
        loadJSON(state.entry.assets.fishvisConfig),
        loadJSON(state.entry.assets.fishvisCache)
      ]);
      if (my !== s.seq) return;
      s.config = cfg; s.entities = cache; s.loaded = true; s.error = null;
      if (!s.selected) s.selected = cache.entities[0].objectId;
      buildFishvisSnapshot();
      renderFishvis();
    } catch (e) { if (my === s.seq) { s.error = e; sceneError("fishvis", e); } }
  }
  function fishvisCtx() {
    const hashes = state.entry.assetHashes.fishvis || {};
    return {
      dataset: "FishVIS", dataset_version: "FishVIS v1.02",
      dataset_doi: "10.5281/zenodo.21682300", split: "dev_demo", mode: state.mode,
      policy_version: state.entry.contractPolicyVersion || state.entry.evidenceVersion,
      config_sha256: state.entry.hashes.fishvisConfig,
      model_ids: ["fishvis-det-r5", "fishvis-head-stage2-2026-12-10", "fishvis-length-l0-2026-12-10", "cod-haddock-rechecker-v1-2026-12-10"],
      model_hashes: [state.entry.modelHashes["fishvis-detector"], state.entry.modelHashes["fishvis-head"], state.entry.modelHashes["fishvis-length"], state.entry.modelHashes["fishvis-rechecker"]],
      asset_id: "assets/phase2/fishvis-b04-760-1087.webm",
      asset_sha256: hashes.original || null, display_asset_sha256: hashes.display || null,
      calibration_id: state.scenes.fishvis.config ? state.scenes.fishvis.config.lengthModel.calibrationId : null
    };
  }
  function fishvisObservations() {
    const s = state.scenes.fishvis, cfg = s.config;
    const scale = s.scale === "on";
    const out = [];
    for (const e of s.entities.entities) {
      const detId = `det:${e.entityId}`, pxId = `px:${e.entityId}`, tlId = `tl:${e.entityId}`, wId = `w:${e.entityId}`;
      const base = { split: "dev_demo", frameIndex: e.detection.frameIndex, timeS: e.detection.timeS,
        trackIds: e.trackIds, bbox: e.detection.bbox, evidenceRef: e.evidence.crop || null };
      const refFields = { referenceId: `fishvis:object:${e.objectId}`,
        referenceValue: e.evaluationOnly.truthLengthMm, referenceUnit: "mm",
        referenceProvenance: { dataset: "FishVIS v1.02", objectId: e.objectId, field: "length_information",
          batch: "batch_04", note: "XML reference; evaluation only" } };
      out.push(Object.assign({}, base, {
        id: detId, entityId: e.entityId, observationType: "count", evidenceSource: "detection",
        value: 1, unit: "fish", method: "fishvis-det-r5", methodVersion: "fishvis-det-r5",
        facts: { detectionValid: true }, dedupeKey: `${e.entityId}|count|detection`, dependsOn: []
      }));
      out.push(Object.assign({}, base, {
        id: pxId, entityId: e.entityId, observationType: "length", evidenceSource: "detection",
        value: e.pxLength, unit: "px", method: "fishvis-det-r5", methodVersion: "fishvis-det-r5",
        facts: { detectionValid: true, bboxValid: true, imageValid: true },
        dedupeKey: `${e.entityId}|length|px`, dependsOn: [detId]
      }));
      out.push(Object.assign({}, base, refFields, {
        id: tlId, entityId: e.entityId, observationType: "length", evidenceSource: "regression",
        value: e.lengthMm, unit: "mm", method: "fixed-view-ratio", methodVersion: cfg.lengthModel.id,
        calibrationId: cfg.lengthModel.calibrationId,
        facts: { requiresScale: true, scaleValid: scale, lengthTypeMatch: true, imageValid: true,
          methodKnown: true, calibrationRequired: true },
        dedupeKey: `${e.entityId}|length|mm`, dependsOn: [pxId]
      }));
      const wVal = e.formula.a * Math.pow(e.lengthMm / 10, e.formula.b);
      out.push(Object.assign({}, base, refFields, {
        id: wId, entityId: e.entityId, observationType: "weight", evidenceSource: "LWR",
        value: wVal, unit: "g", method: "LWR-fishvis-v2", methodVersion: "fishvis-v2",
        calibrationId: cfg.lengthModel.calibrationId,
        facts: { scaleValid: scale, lengthValid: true, lengthTypeMatch: true, lengthInRange: e.inRange,
          speciesFormula: true, speciesAccepted: e.speciesAccepted, imageValid: true, methodKnown: true },
        dedupeKey: `${e.entityId}|weight|LWR`, dependsOn: [tlId]
      }));
    }
    return out;
  }
  function buildFishvisSnapshot() {
    const s = state.scenes.fishvis;
    s.snapshot = L.makeSnapshot({
      scene: "FishVIS", run_id: "fishvis-41s-b-cohort", mode: state.mode,
      policy: s.scale === "on" ? "fishvis_v2_scale_on" : "fishvis_v2_scale_off", prefix: "fishvis",
      observations: fishvisObservations(), ctx: fishvisCtx()
    });
  }
  function fvByEntity() {
    const s = state.scenes.fishvis;
    const out = {};
    for (const o of s.snapshot.evaluation.observations) {
      (out[o.entityId] = out[o.entityId] || {})[o.evidenceSource + ":" + o.observationType] = o;
    }
    return out;
  }
  function renderFishvis() {
    const s = state.scenes.fishvis;
    if (!s.loaded) return;
    const ev = s.snapshot.evaluation;
    const acc = ev.observations.filter(o => o.status === "accepted");
    const count = acc.filter(o => o.evidenceSource === "detection" && o.observationType === "count").length;
    const px = acc.filter(o => o.evidenceSource === "detection" && o.observationType === "length").length;
    const tl = acc.filter(o => o.evidenceSource === "regression" && o.observationType === "length").length;
    const lwr = acc.filter(o => o.evidenceSource === "LWR").length;
    $("#fvSummary").innerHTML = [["Detections", count + "/13"], ["Pixel length", px + "/13"], ["TL", tl + "/13"], ["LWR", lwr + "/8"]]
      .map(([l, v]) => `<div class="pill"><div class="lbl">${l}</div><div class="big">${v}</div></div>`).join("");
    $("#fvBanner").innerHTML = s.scale === "on"
      ? '<div class="okbox">✓ Fixed-view calibration active. Pixel lengths become TL estimates and LWR weights.</div>'
      : '<div class="warnbox">⚠ Scale removed. TL and LWR weights are invalidated; the 13 detections and 13 pixel lengths remain.</div>';
    $$("#scaleToggle button").forEach(b => b.classList.toggle("on", b.dataset.scale === s.scale));
    const by = fvByEntity();
    const body = s.entities.entities.map(e => {
      const r = by[e.entityId] || {};
      const pxo = r["detection:length"], tlo = r["regression:length"], w = r["LWR:weight"];
      return `<tr class="click ${s.selected === e.objectId ? "sel" : ""}" data-obj="${esc(e.objectId)}">
        <td class="mono">#${esc(e.objectId)}</td><td>${esc(e.species.split(" ")[0])}</td>
        <td>${pxo && pxo.status === "accepted" ? num(pxo.effectiveValue, 1) : "null"} px</td>
        <td>${tlo && tlo.status === "accepted" ? num(tlo.effectiveValue, 1) : "null"} mm</td>
        <td>${w && w.status === "accepted" ? num(w.effectiveValue, 1) + " g" : "null"}</td>
        <td class="${w ? (w.status === "accepted" ? "okText" : "badText") : ""}">${w ? esc(w.status) : "—"}</td>
        <td class="small">${w ? esc((w.reasons || []).map(x => x.code).join("|")) : ""}</td></tr>`;
    }).join("");
    $("#fvTable").innerHTML = `<thead><tr><th>obj</th><th>species</th><th>px length</th><th>TL</th><th>weight</th><th>status</th><th>reasons</th></tr></thead><tbody>${body}</tbody>`;
    $$("#fvTable tr[data-obj]").forEach(tr => tr.onclick = () => { s.selected = tr.dataset.obj; renderFishvis(); renderFishvisDetail(); seekFishvis(); });
    renderFishvisDetail();
    const cfg = s.config;
    $("#fvCalibration").innerHTML = `<div class="kv">
      <div class="k">Calibration</div><div><b>Fixed-view calibration</b> · ${esc(cfg.lengthModel.calibrationId)}</div>
      <div class="k">Scale model</div><div class="mono">TL_mm = feret_px × ${cfg.lengthModel.mmPerFeretPx}</div>
      <div class="k">Weight</div><div class="mono">${esc(cfg.weightFormula)}</div>
      <div class="k">v2 ranges</div><div>Atlantic cod ${cfg.species["Gadus morhua"].minMm}–${cfg.species["Gadus morhua"].maxMm} mm (n=${cfg.species["Gadus morhua"].n}); Haddock ${cfg.species["Melanogrammus aeglefinus"].minMm}–${cfg.species["Melanogrammus aeglefinus"].maxMm} mm (n=${cfg.species["Melanogrammus aeglefinus"].n})</div>
      <div class="k">Cohort</div><div>21 annotated objects in the 41 s window; the B cohort is the original 13 objects (840–919 window) that remain in it. 22 model entities map to 18 ids, 13 of them B.</div>
      <div class="k">Separate path</div><div>Uploads use their own ArUco / two-point calibration; this fixed-view sample never inherits an upload calibration.</div></div>`;
  }
  function renderFishvisDetail() {
    const s = state.scenes.fishvis;
    if (!s.loaded) return;
    const e = s.entities.entities.find(x => x.objectId === s.selected) || s.entities.entities[0];
    const by = fvByEntity();
    const r = by[e.entityId] || {};
    const pxo = r["detection:length"], tlo = r["regression:length"], w = r["LWR:weight"];
    $("#fvDetail").innerHTML = [
      ["object", `#${esc(e.objectId)} / ${esc(e.entityId)}`],
      ["species", `${esc(e.species)} · ${e.speciesAccepted ? "accepted" : "rejected"}`],
      ["species reason", esc(e.speciesReason)],
      ["pixel length", pxo ? `${pxo.status === "accepted" ? num(pxo.effectiveValue, 1) + " px" : "null"} · ${esc(pxo.status)}` : "—"],
      ["TL", tlo ? `${tlo.status === "accepted" ? num(tlo.effectiveValue, 1) + " mm" : "null"} · ${esc(tlo.status)}` : "—"],
      ["weight", w ? `${w.status === "accepted" ? num(w.effectiveValue, 1) + " g" : "null"} · Estimated from TL · LWR` : "—"],
      ["range", `${num(e.range.minMm, 0)}–${num(e.range.maxMm, 0)} mm · ${e.inRange ? "inside" : "outside"}`],
      ["formula", `W = ${e.formula.a} × (TL/10)^${e.formula.b}`],
      ["reasons", esc((w ? w.reasons.map(x => x.code) : e.reasons).join(", ") || "none")],
      ["frame", `${e.detection.frameIndex} (${num(e.detection.timeS, 2)} s) · track ${esc(e.trackIds.join(", "))}`]
    ].map(([k, v]) => `<div class="k">${k}</div><div>${v}</div>`).join("");
  }
  function seekFishvis() {
    const s = state.scenes.fishvis;
    if (!s.loaded || !s.videoReady) return;
    const e = s.entities.entities.find(x => x.objectId === s.selected);
    const v = $("#fvVideo");
    if (!e || !v) return;
    v.currentTime = Math.max(0, e.detection.timeS);
    setTimeout(() => drawFishvisOverlay(), 120);
  }
  function drawFishvisOverlay() {
    const s = state.scenes.fishvis;
    if (!s.loaded) return;
    const v = $("#fvVideo"), c = $("#fvCanvas");
    if (!v || !c || !v.videoWidth) return;
    const rect = contentRect(v, c);
    const e = s.entities.entities.find(x => x.objectId === s.selected);
    const boxes = e ? [{ bbox: [e.detection.bbox[0] / rect.vw, e.detection.bbox[1] / rect.vh, e.detection.bbox[2] / rect.vw, e.detection.bbox[3] / rect.vh], label: `#${e.objectId}` }] : [];
    drawBoxes(c, boxes, rect, "rgba(251,191,36,.95)");
  }
  async function ensureFishvisVideo() {
    const s = state.scenes.fishvis;
    const v = $("#fvVideo");
    if (!v) return;
    if (!v.src) v.src = state.entry.assets.fishvisVideo;
    s.videoReady = true;
    v.addEventListener("seeked", drawFishvisOverlay);
    v.addEventListener("loadedmetadata", () => { drawFishvisOverlay(); seekFishvis(); });
  }

  /* ---------------------------------------------------------------- GRIIDC */
  async function loadGriidc() {
    const s = state.scenes.griidc;
    if (s.loaded) return;
    s.seq++;
    const my = s.seq;
    try {
      const [scene, counts, tracks] = await Promise.all([
        loadJSON(state.entry.assets.griidcScene),
        loadJSON(state.entry.assets.griidcCounts),
        state.entry.assets.griidcTracks ? loadJSON(state.entry.assets.griidcTracks).catch(() => null) : Promise.resolve(null)
      ]);
      if (my !== s.seq) return;
      s.scene = scene; s.counts = counts; s.tracks = tracks; s.loaded = true; s.error = null;
      const v = $("#griidcVideo");
      if (v && !v.getAttribute("src")) { v.poster = state.entry.assets.griidcPoster; v.src = state.entry.assets.griidcVideo; }
      buildGriidcSnapshot();
      renderGriidc();
    } catch (e) { if (my === s.seq) { s.error = e; sceneError("griidc", e); } }
  }
  function griidcCtx() {
    const h = state.entry.assetHashes.griidc || {};
    return {
      dataset: "GRIIDC", dataset_version: "GRIIDC mahi-mahi sample",
      dataset_doi: "10.7266/P99AAVCN", split: null, mode: state.mode,
      policy_version: state.entry.contractPolicyVersion || state.entry.policyVersion,
      config_sha256: state.entry.hashes.griidcCounts,
      model_ids: ["fishial-det-fp16"],
      model_hashes: [state.entry.modelHashes["griidc-detector"]],
      asset_id: "GOPR0080.MP4", asset_sha256: h.original || null, display_asset_sha256: h.display || null,
      calibration_id: null
    };
  }
  function griidcObservations() {
    const s = state.scenes.griidc, c = s.counts;
    const out = [];
    for (const f of c.frames) {
      out.push({
        id: `frame:${f.analysisFrame}`, entityId: "pool", observationType: "count", evidenceSource: "detection",
        value: f.count, unit: "fish", method: c.runId, methodVersion: "count-v2",
        frameIndex: f.analysisFrame, timeS: f.demoTimeS, trackIds: f.trackIds, bbox: null,
        facts: { detectionValid: true },
        dedupeKey: `${c.runId}|GRIIDC|griidc-mahi-15s|${f.analysisFrame}|${f.count}`,
        evidenceRef: `griidc-counts-v2.json#frames[${f.analysisFrame}]`
      });
    }
    out.push({
      id: "unique", entityId: "pool", observationType: "count", evidenceSource: "detection",
      value: null, unit: "fish", uniqueCount: true, method: c.runId, methodVersion: "count-v2",
      facts: { detectionValid: true, identityResolved: false },
      dedupeKey: `${c.runId}|GRIIDC|griidc-mahi-15s|unique`,
      evidenceRef: "griidc-counts-v2.json#stats.uniqueCount"
    });
    return out;
  }
  function buildGriidcSnapshot() {
    const s = state.scenes.griidc;
    s.snapshot = L.makeSnapshot({
      scene: "GRIIDC", run_id: s.counts.runId, mode: state.mode, policy: "count_only",
      prefix: "griidc", observations: griidcObservations(), ctx: griidcCtx()
    });
  }
  function renderGriidc() {
    const s = state.scenes.griidc;
    if (!s.loaded) return;
    const ev = s.snapshot.evaluation;
    const frames = ev.observations.filter(o => !o.uniqueCount);
    const unique = ev.observations.find(o => o.uniqueCount);
    const acc = frames.filter(o => o.status === "accepted");
    $("#gSummary").innerHTML = [
      ["Inventory", s.counts.inventory.count], ["Median detections", s.counts.stats.median],
      ["Accepted frames", acc.length + "/15"], ["Tracks ≥2", s.counts.stats.tracksAtLeastTwo],
      ["Unique count", unique ? unique.status : "—"]
    ].map(([l, v]) => `<div class="pill"><div class="lbl">${l}</div><div class="big">${esc(v)}</div></div>`).join("");
    $("#gFrame").innerHTML = s.counts.frames.map((f, i) =>
      `<option value="${i}">frame ${i} · ${num(f.demoTimeS, 0)} s · ${f.count} fish</option>`).join("");
    $("#gFrame").value = String(s.frame);
    const body = s.counts.frames.map((f, i) => {
      const o = frames.find(x => x.frameIndex === f.analysisFrame);
      return `<tr class="click ${s.frame === i ? "sel" : ""}" data-frame="${i}">
        <td>${i}</td><td>${num(f.demoTimeS, 0)} s</td><td>${f.analysisFrame}</td>
        <td>${f.count}</td><td class="okText">${o ? esc(o.status) : "—"}</td>
        <td class="small">${esc(f.trackIds.join(","))}</td></tr>`;
    }).join("") + `<tr data-frame="unique"><td>unique</td><td>—</td><td>—</td><td>null</td>
      <td class="badText">${esc(unique ? unique.status : "rejected")}</td><td class="small">${esc(unique ? unique.reasons.map(x => x.code).join("|") : "identity_unresolved")}</td></tr>`;
    $("#gTable").innerHTML = `<thead><tr><th>frame</th><th>demo</th><th>analysis</th><th>count</th><th>status</th><th>track ids</th></tr></thead><tbody>${body}</tbody>`;
    $$("#gTable tr[data-frame]").forEach(tr => tr.onclick = () => {
      if (tr.dataset.frame === "unique") return;
      s.frame = +tr.dataset.frame; renderGriidc(); seekGriidc();
    });
    $("#gNote").innerHTML = `Inventory ${s.counts.inventory.count} (${esc(s.counts.inventory.videoRow)}, tagged ${s.counts.inventory.tagged} + untagged ${s.counts.inventory.untagged}) is not per-frame ground truth; the median is not a 12/16 detection accuracy. ${s.counts.stats.tracksAtLeastTwo} track fragments are not ${s.counts.stats.tracksAtLeastTwo} independent fish. The 4 s frame detects ${s.counts.stats.frame4Example.count}; track #6 appears at frames ${s.counts.stats.samplingGapExample.demoTimeS.join(", ")} s, showing the sampling gap. Unique count requires resolved identity and stays rejected.
      <br><b>Boxes:</b> “Show boxes” uses a separate per-frame visualization cache (${s.tracks ? `${s.tracks.frames} frames @ ${num(s.tracks.fps, 3)} fps` : "not loaded"}) so the boxes follow the fish smoothly. The table, median and audit evidence remain the 15 sampled analysis frames at 1 fps. Leave boxes off to see the video unobstructed.`;
    $("#gBoxes").checked = s.showBoxes;
    $("#gTime").textContent = "nearest analysis frame: —";
    renderGriidcDetail();
    seekGriidc();
  }
  function renderGriidcDetail() {
    const s = state.scenes.griidc;
    if (!s.loaded) return;
    const f = s.counts.frames[s.frame];
    const o = s.snapshot.evaluation.observations.find(x => x.frameIndex === f.analysisFrame);
    $("#gDetail").innerHTML = [
      ["frame", `${s.frame} · demo ${num(f.demoTimeS, 0)} s`],
      ["analysis frame", `${f.analysisFrame} · original frame ${f.originalFrameIndex}`],
      ["count", `${f.count} fish · ${o ? o.status : "—"}`],
      ["track IDs", esc(f.trackIds.join(", "))],
      ["unique count", "rejected · identity_unresolved"],
      ["weight", "not produced"]
    ].map(([k, v]) => `<div class="k">${k}</div><div>${v}</div>`).join("");
  }
  let griidcRaf = null;
  let griidcLabel = "";
  function startGriidcLoop() {
    if (griidcRaf) cancelAnimationFrame(griidcRaf);
    const step = () => {
      if (state.tab !== "griidc" || !state.scenes.griidc.loaded) { griidcRaf = null; return; }
      drawGriidcOverlay();
      const v = $("#griidcVideo");
      if (v && !v.paused && !v.ended) griidcRaf = requestAnimationFrame(step);
      else griidcRaf = null;
    };
    griidcRaf = requestAnimationFrame(step);
  }
  function seekGriidc() {
    const s = state.scenes.griidc;
    if (!s.loaded) return;
    const v = $("#griidcVideo");
    const f = s.counts.frames[s.frame];
    if (!v || !f) return;
    try { v.currentTime = f.demoTimeS; } catch (e) { /* metadata not ready */ }
    const once = () => { v.removeEventListener("loadedmetadata", once); v.currentTime = f.demoTimeS; drawGriidcOverlay(); };
    if (v.readyState === 0) v.addEventListener("loadedmetadata", once);
    requestAnimationFrame(() => drawGriidcOverlay());
  }
  function drawGriidcOverlay() {
    const s = state.scenes.griidc;
    if (!s.loaded) return;
    const v = $("#griidcVideo"), c = $("#griidcCanvas");
    if (!v || !c || !v.videoWidth) return;
    const rect = contentRect(v, c);
    const t = v.currentTime || 0;
    // Count evidence: nearest 1 fps sampled analysis frame.
    let f = s.counts.frames[0];
    for (const x of s.counts.frames) if (Math.abs(x.demoTimeS - t) < Math.abs(f.demoTimeS - t)) f = x;
    let boxes = [];
    let boxLabel = "";
    if (s.showBoxes) {
      if (s.tracks && s.tracks.framesData && s.tracks.framesData.length) {
        const idx = Math.max(0, Math.min(s.tracks.framesData.length - 1, Math.round(t * s.tracks.fps)));
        const tf = s.tracks.framesData[idx];
        boxes = (tf.boxes || []).map(b => ({ bbox: b.bbox }));
        boxLabel = ` · box frame ${idx}/${s.tracks.framesData.length - 1} @ ${num(s.tracks.fps, 3)} fps`;
      } else {
        // Fallback for an old cache: use the sampled frame boxes.
        boxes = (f.boxes || []).map(b => ({ bbox: b.bbox, label: "T" + b.trackId }));
        boxLabel = " · sampled-frame boxes";
      }
    }
    drawBoxes(c, boxes, rect, "rgba(34,211,238,.95)");
    const label = `nearest count frame: ${num(f.demoTimeS, 0)} s (analysis ${f.analysisFrame}, ${f.count} fish) · video ${num(t, 1)} s${boxLabel}`;
    if (label !== griidcLabel) { griidcLabel = label; $("#gTime").textContent = label; }
  }

  /* ---------------------------------------------------------------- ledger */
  async function ensureLedgerData() {
    const jobs = [];
    if (!state.scenes.fdwe.snapshot) jobs.push(loadFdweSample(state.scenes.fdwe.sampleId || state.fdweIndex.defaultSampleId).then(sample => {
      const f = state.scenes.fdwe;
      f.sampleId = f.sampleId || state.fdweIndex.defaultSampleId;
      f.sample = sample; f.loaded = true;
      buildFdweSnapshot();
    }));
    if (!state.scenes.fishvis.loaded) jobs.push(loadFishvis());
    if (!state.scenes.griidc.loaded) jobs.push(loadGriidc());
    if (jobs.length) await Promise.all(jobs);
  }
  async function renderLedger(force) {
    const s = state.ledger;
    if (s.busy && !force) return;
    s.busy = true;
    try {
      await ensureLedgerData();
      s.snapshot = L.combine([state.scenes.fdwe.snapshot, state.scenes.fishvis.snapshot, state.scenes.griidc.snapshot], { policy_version: state.entry.policyVersion });
      s.error = null;
      paintLedger();
    } catch (e) { s.error = e; ledgerError(e); }
    finally { s.busy = false; }
  }
  function paintLedger() {
    const s = state.ledger;
    const filters = s.filters;
    const rows = L.visibleRows(s.snapshot, filters);
    const sum = L.summarize(rows);
    $("#ledgerSummary").innerHTML = [
      ["records", sum.total], ["accepted", sum.byStatus.accepted || 0], ["rejected", sum.byStatus.rejected || 0],
      ["FDWE", sum.byScene.FDWE || 0], ["FishVIS", sum.byScene.FishVIS || 0], ["GRIIDC", sum.byScene.GRIIDC || 0]
    ].map(([l, v]) => `<div class="pill"><div class="lbl">${l}</div><div class="big">${v}</div></div>`).join("");
    const body = rows.map(r => `<tr data-obs="${esc(r.scene + "|" + r.observation_id)}" data-status="${esc(r.status)}">
      <td>${esc(r.scene)}</td><td class="mono">${esc(r.observation_id)}</td><td>${esc(r.type)}</td>
      <td>${esc(r.source)}</td><td class="${r.status === "accepted" ? "okText" : "badText"}">${esc(r.status)}</td>
      <td>${r.value == null ? "null" : num(r.value, 2)} ${esc(r.unit || "")}</td>
      <td class="small">${esc(r.reasons.join("|"))}</td>
      <td class="small mono">${esc(r.depends_on.join(","))}</td></tr>`).join("");
    $("#ledgerTable").innerHTML = `<thead><tr><th>scene</th><th>observation</th><th>type</th><th>source</th><th>status</th><th>value</th><th>reasons</th><th>depends_on</th></tr></thead><tbody>${body}</tbody>`;
    $("#ledgerNote").textContent = `snapshot ${s.snapshot.snapshot_id} · ${rows.length} visible records · filters ${JSON.stringify(filters)} · both downloads use this snapshot.`;
    $("#ledgerJson").disabled = false; $("#ledgerCsv").disabled = false;
  }
  function ledgerError(e) {
    $("#ledgerTable").innerHTML = `<tbody><tr><td class="badText">ledger unavailable: ${esc(e.message)}</td></tr></tbody>`;
    $("#ledgerJson").disabled = true; $("#ledgerCsv").disabled = true;
  }
  function ledgerDownload(kind) {
    const s = state.ledger;
    if (!s.snapshot) return;
    if (kind === "json") download(`fishledger-ledger-${s.snapshot.snapshot_id}.json`, JSON.stringify(L.exportJSON(s.snapshot, s.filters), null, 2), "application/json");
    else download(`fishledger-ledger-${s.snapshot.snapshot_id}.csv`, L.exportCSV(s.snapshot, s.filters), "text/csv");
  }

  /* ---------------------------------------------------------------- errors */
  function sceneError(scene, e) {
    const map = { fdwe: "#fdweError", fishvis: "#fvError", griidc: "#gError" };
    const el = $(map[scene]);
    if (!el) return;
    el.innerHTML = `<div class="warnbox"><b>${esc(scene.toUpperCase())} could not load.</b> ${esc(e.message)}
      <div class="row" style="margin-top:6px"><button class="btn" data-retry="${scene}">Retry</button>
      <button class="btn" data-back="${scene}">Return to cached demo</button></div></div>`;
    el.style.display = "block";
    $$(`[data-retry="${scene}"]`).forEach(b => b.onclick = () => { el.style.display = "none"; if (scene === "fdwe") boot(); else if (scene === "fishvis") { state.scenes.fishvis.loaded = false; loadFishvis(); } else { state.scenes.griidc.loaded = false; loadGriidc(); } });
    $$(`[data-back="${scene}"]`).forEach(b => b.onclick = () => { el.style.display = "none"; resetDemo(); });
  }

  /* ---------------------------------------------------------------- tabs */
  function switchTab(tab) {
    state.tab = tab;
    $$("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === tab));
    $$(".panel").forEach(p => p.classList.toggle("on", p.id === "p-" + tab));
    if (tab === "fishvis") { loadFishvis().then(() => { ensureFishvisVideo().then(() => { renderFishvis(); seekFishvis(); }); }); }
    if (tab === "griidc") { loadGriidc().then(() => { renderGriidc(); startGriidcLoop(); }); }
    if (tab === "ledger") renderLedger();
  }

  /* ---------------------------------------------------------------- reset */
  async function resetDemo() {
    const f = state.scenes.fdwe;
    f.sampleId = state.entry.assets ? (state.fdweIndex.defaultSampleId) : f.sampleId;
    f.policy = "fdwe_baseline"; f.selected = null;
    state.scenes.fishvis.scale = "on"; state.scenes.fishvis.selected = null;
    state.scenes.griidc.frame = 0;
    state.ledger.filters = { scene: "", source: "", type: "", status: "" };
    $$("#ledgerScene,#ledgerSource,#ledgerType,#ledgerStatus").forEach(x => x.value = "");
    setMode("precomputed");
    try {
      f.sample = await loadFdweSample(f.sampleId);
      f.loaded = true;
      buildFdweSnapshot();
      if (state.scenes.fishvis.loaded) buildFishvisSnapshot();
      if (state.scenes.griidc.loaded) buildGriidcSnapshot();
      renderFdwe();
      if (state.scenes.fishvis.loaded) renderFishvis();
      if (state.scenes.griidc.loaded) renderGriidc();
      if (state.tab === "ledger") renderLedger(true);
    } catch (e) { sceneError("fdwe", e); }
  }

  /* ---------------------------------------------------------------- bind */
  function bind() {
    $$("#tabs button").forEach(b => b.onclick = () => switchTab(b.dataset.tab));
    $("#hero").onclick = () => { switchTab("griidc"); const v = $("#griidcVideo"); v.play().catch(() => {}); };
    $("#resetDemo").onclick = resetDemo;
    $("#analyzeOwn").href = "./upload.html";

    $("#fdweSample").onchange = async e => {
      const s = state.scenes.fdwe, my = ++s.seq;
      try {
        s.sampleId = e.target.value;
        const sample = await loadFdweSample(s.sampleId);
        if (my !== s.seq) return;
        s.sample = sample; s.selected = null; s.loaded = true;
        buildFdweSnapshot(); renderFdwe();
      } catch (err) { sceneError("fdwe", err); }
    };
    $("#fdwePolicy").onchange = e => {
      const s = state.scenes.fdwe;
      s.policy = e.target.value; setMode("cached");
      buildFdweSnapshot(); renderFdwe();
    };
    $("#fdweExportJson").onclick = () => {
      const s = state.scenes.fdwe;
      download(`fishledger-fdwe-${s.sampleId.replace('.png', '')}-${s.snapshot.snapshot_id}.json`, JSON.stringify(L.exportJSON(s.snapshot, {}), null, 2), "application/json");
    };
    $("#fdweExportCsv").onclick = () => {
      const s = state.scenes.fdwe;
      download(`fishledger-fdwe-${s.sampleId.replace('.png', '')}-${s.snapshot.snapshot_id}.csv`, L.exportCSV(s.snapshot, {}), "text/csv");
    };

    $$("#scaleToggle button").forEach(b => b.onclick = () => {
      const s = state.scenes.fishvis;
      s.scale = b.dataset.scale; setMode("cached");
      if (s.loaded) { buildFishvisSnapshot(); renderFishvis(); seekFishvis(); }
    });

    $("#gFrame").onchange = e => { state.scenes.griidc.frame = +e.target.value; renderGriidc(); };
    $("#gBoxes").onchange = e => { state.scenes.griidc.showBoxes = e.target.checked; drawGriidcOverlay(); };
    $("#griidcVideo").addEventListener("timeupdate", drawGriidcOverlay);
    $("#griidcVideo").addEventListener("seeked", drawGriidcOverlay);
    $("#griidcVideo").addEventListener("play", startGriidcLoop);
    $("#griidcVideo").addEventListener("pause", drawGriidcOverlay);
    window.addEventListener("resize", () => { drawGriidcOverlay(); drawFishvisOverlay(); });

    $("#ledgerScene").onchange = e => { state.ledger.filters.scene = e.target.value; paintLedger(); };
    $("#ledgerSource").onchange = e => { state.ledger.filters.source = e.target.value; paintLedger(); };
    $("#ledgerType").onchange = e => { state.ledger.filters.type = e.target.value; paintLedger(); };
    $("#ledgerStatus").onchange = e => { state.ledger.filters.status = e.target.value; paintLedger(); };
    $("#ledgerJson").onclick = () => ledgerDownload("json");
    $("#ledgerCsv").onclick = () => ledgerDownload("csv");
    $("#ledgerRefresh").onclick = () => renderLedger(true);
  }

  document.addEventListener("DOMContentLoaded", () => {
    bind();
    boot();
    // Public test hook: exposes state and the exact visible rows.
    window.__fishledger = {
      state, L, C,
      visibleRows: (filters) => state.ledger.snapshot ? L.visibleRows(state.ledger.snapshot, filters) : [],
      exportJSON: (filters) => state.ledger.snapshot ? L.exportJSON(state.ledger.snapshot, filters) : null,
      exportCSV: (filters) => state.ledger.snapshot ? L.exportCSV(state.ledger.snapshot, filters) : null,
      rebuildFdwe: () => { buildFdweSnapshot(); renderFdwe(); },
      rebuildFishvis: () => { buildFishvisSnapshot(); renderFishvis(); },
      rebuildGriidc: () => { buildGriidcSnapshot(); renderGriidc(); },
      fishvisObservations,
      griidcObservations
    };
  });
})();
