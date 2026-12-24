/* FishLedger three-scene application.
 *
 * All audit semantics live in fishledger-contracts.js; this file only builds
 * scene observations, snapshots and the DOM. The three workspaces share
 * observed evidence, adjustable assumptions, and a result inspector.
 * No model is initialised here.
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
  const charts = window.FishLedgerCharts;
  const chartSpecies = "whiting";
  let weightPlotControls;
  const modes = {
    precomputed: "Saved example results",
    cached: "Saved results with new checks",
    simulation: "Trying a different scale"
  };
  const copy = {
    fishvis: ["FishVIS · Fixed-view video", "Measure fish from video", "Select a fish, then change the camera scale to see what happens to its length and weight.", "Measurement video", "Selected fish"],
    fdwe: ["FDWE · Photos with recorded weights", "Compare fish weights", "Select a fish to compare its estimated weight with its scale reading.", "Fish photo", "Selected fish"],
    griidc: ["GRIIDC · Underwater video", "Count fish in video", "Select a frame to see how many fish the model found.", "Underwater video", "Selected frame"]
  };
  const quantile = (sorted, level) => {
    const rank = Math.ceil((sorted.length + 1) * level);
    return { rank, q: sorted[rank - 1] };
  };
  const human = value => String(value || "").replace(/_/g, " ");
  const resultReason = code => ({
    dependency_rejected: "Required result withheld",
    detector_below_threshold: "Detection score too low",
    edge_margin_below_threshold: "Too close to the photo edge",
    identity_resolved_missing: "Fish identities could not be confirmed",
    identity_unresolved: "Fish identities could not be confirmed",
    length_missing: "Length unavailable",
    length_out_of_range: "Length outside the supported range",
    scale_missing: "Camera scale unavailable",
    sharpness_below_threshold: "Photo too blurry",
    species_below_threshold: "Species score too low",
    species_not_accepted: "Species identification uncertain"
  })[code] || human(code);
  const photoNames = new Map();

  const overlayStyle = getComputedStyle(document.documentElement);
  const COLORS = {
    measured: overlayStyle.getPropertyValue("--overlay-measured").trim() || "#ace0ae",
    available: overlayStyle.getPropertyValue("--overlay-available").trim() || "#86e09e",
    withheld: overlayStyle.getPropertyValue("--overlay-withheld").trim() || "#ffb15c",
    detected: overlayStyle.getPropertyValue("--overlay-detected").trim() || "#72c9f4"
  };

  const state = {
    entry: null,
    fdweIndex: null,
    fdweEval: null,
    tab: "fishvis",
    scenes: {
      fdwe: { sampleId: null, sample: null, policy: "fdwe_baseline", mode: "precomputed", selected: null, snapshot: null, seq: 0, loaded: false, samples: {},
        gallery: null, dev: null, scores: [], galleryRows: [], candidateRows: new Map(), species: "", level: 0.9, tolerance: 50, brush: null,
        plot: { mode: "pan", viewport: null }, weightChart: "scatter", changed: new Set(), onlyChanged: false, reason: "" },
      fishvis: { scale: "on", offset: 0, mode: "precomputed", entities: null, config: null, selected: "21", snapshot: null,
        loaded: false, error: null, videoReady: false, step: "weight", layer: "evidence", guide: -1, previous: null, playback: null },
      griidc: { frame: 0, start: 0, end: 14, showBoxes: true, highlightTrack: null, scene: null, counts: null, tracks: null,
        mode: "precomputed", snapshot: null, loaded: false, error: null }
    },
    ledger: { snapshot: null, filters: { scene: "", source: "", type: "", status: "" }, busy: false, error: null, selected: null }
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
  function paintMode() {
    $("#modeBadge").textContent = modes[state.scenes[state.tab].mode];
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
  function drawBoxes(canvas, boxes, rect, style) {
    style = style || {};
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    g.lineWidth = 2;
    g.font = "700 11px ui-monospace,monospace";
    for (const b of boxes) {
      const [x1, y1, x2, y2] = b.bbox;
      const X = rect.x + x1 * rect.w, Y = rect.y + y1 * rect.h;
      const W = (x2 - x1) * rect.w, H = (y2 - y1) * rect.h;
      g.save();
      g.strokeStyle = b.color || style.color || COLORS.detected;
      g.setLineDash(b.dash === undefined ? (style.dash ? [6, 4] : []) : (b.dash ? [6, 4] : []));
      if (b.outline) {
        g.strokeStyle = "#081520";
        g.lineWidth = b.selected ? 7 : 5;
        g.strokeRect(X, Y, W, H);
        g.strokeStyle = b.color;
        g.lineWidth = b.selected ? 4 : 2.5;
      }
      if (b.fill) { g.fillStyle = b.fill; g.fillRect(X, Y, W, H); }
      g.strokeRect(X, Y, W, H);
      if (b.label) {
        g.font = "700 11px ui-monospace,monospace";
        const tw = g.measureText(b.label).width + 8;
        const bh = 16;
        const lx = Math.max(1, Math.min(X, canvas.clientWidth - tw - 1));
        g.fillStyle = b.labelBg || "rgba(8,24,44,.86)";
        g.fillRect(lx, Math.max(0, Y - bh), tw, bh);
        g.fillStyle = b.labelColor || "#f1f5f9";
        g.fillText(b.label, lx + 4, Math.max(11, Y - 4));
      }
      g.restore();
    }
  }

  /* ---------------------------------------------------------------- boot */
  async function boot() {
    if (location.protocol === "file:") {
      paintVerify('<p>Open this workspace over HTTP to load its videos and evidence. <a href="https://estrella15236.github.io/fishfish/">Open the hosted demo</a>.</p>');
      return;
    }
    try {
      state.entry = await fetch("validation/fishledger/v2/entry-manifest.json", { cache: "no-store" })
        .then(r => { if (!r.ok) throw new Error("entry-manifest → HTTP " + r.status); return r.json(); });
    } catch (e) {
      console.error(e);
      sceneError(state.tab, e);
      return;
    }
    const tab = tabFromHash();
    switchTab(tab);
    if (location.hash === "#ledger") requestAnimationFrame(showLedger);

    const policySel = $("#fdwePolicy");
    if (policySel) policySel.innerHTML = C.POLICY_ORDER.filter(id => C.POLICIES[id].family === "FDWE")
      .map(id => `<option value="${esc(id)}">${esc(C.POLICIES[id].label)}</option>`).join("");

    // The other records fill the ledger after the requested workspace starts loading.
    await Promise.allSettled([ensureFdwe(), loadFishvis(), loadGriidc()]);
    refreshLedger();
  }

  async function ensureFdwe() {
    const s = state.scenes.fdwe;
    if (!s.init) s.init = loadFdweIndex().then(async index => {
      await changeFdweSample(index.defaultSampleId);
    }).catch(error => { s.init = null; sceneError("fdwe", error); });
    loadFdweEval().then(() => renderFdweEvalCard())
      .catch(e => {
        console.warn("FDWE test results could not load", e);
        const el = $("#fdweEvalCard");
        if (el) el.textContent = "The test results could not load. Reload the page to try again.";
      });
    return s.init;
  }

  async function loadFdweIndex() {
    state.fdweIndex = await loadJSON(state.entry.assets.fdweIndex);
    const photos = state.fdweIndex.samples;
    photos.forEach((s, i) => photoNames.set(s.imageId, `Photo ${i + 1}`));
    $("#fdweSample").innerHTML = photos.map(s =>
      `<option value="${esc(s.imageId)}">${photoName(s.imageId)}</option>`).join("");
    $("#fdwePhotoCount").textContent = `${photos.length} photos`;
    return state.fdweIndex;
  }
  async function loadFdweEval() {
    if (!state.fdweEvalJob) state.fdweEvalJob = loadJSON(state.entry.assets.fdweEval)
      .then(data => { state.fdweEval = data; return data; })
      .catch(error => { state.fdweEvalJob = null; throw error; });
    return state.fdweEvalJob;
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
  function photoName(id) { return photoNames.get(id) || "Fish photo"; }

  /* ---------------------------------------------------------------- FDWE */
  function fdweCtx(sample) {
    const h = (state.entry.assetHashes.fdwe || {})[sample.imageId] || {};
    return {
      dataset: "FDWE", dataset_version: "FDWE v3",
      dataset_doi: "10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3", split: "test",
      mode: state.scenes.fdwe.mode,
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
  function fdweObservations(sample) {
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
    return [...refs, ...preds];
  }
  function buildFdweSnapshot() {
    const s = state.scenes.fdwe;
    const sample = s.sample;
    s.snapshot = L.makeSnapshot({
      scene: "FDWE", run_id: `fdwe-selected-${sample.imageId}`, mode: s.mode,
      policy: s.policy, prefix: "fdwe",
      observations: fdweObservations(sample), ctx: fdweCtx(sample)
    });
  }
  function fdweEvalRows() {
    const s = state.scenes.fdwe;
    return s.snapshot ? s.snapshot.evaluation.observations : [];
  }
  function predStats(rows) {
    const preds = rows.filter(o => o.evidenceSource === "regression");
    const accepted = preds.filter(o => o.status === "accepted");
    const K = accepted.filter(o => o.meta && o.meta.matched && o.meta.species === o.meta.trueSpecies);
    const blockedWrong = preds.filter(o => o.status !== "accepted" && !(o.meta && o.meta.matched && o.meta.species === o.meta.trueSpecies));
    return { preds, accepted, K, blockedWrong };
  }
  function renderFdwe() {
    const s = state.scenes.fdwe;
    if (!s.sample || !s.snapshot) return;
    const sel = $("#fdweSample");
    if (sel) sel.value = s.sampleId;
    const hidden = $("#fdwePolicy");
    if (hidden) hidden.value = s.policy;
    syncPhotoLabel();
    syncPolicyButtons();
    renderFdweImpact();
    renderFdweEvalCard();
    renderFdweCanvas();
    if (state.tab === "fdwe") renderWeightWorkspace();
    updateCtrlTag();
  }
  function syncPhotoLabel() {
    const s = state.scenes.fdwe;
    if (state.tab === "fdwe") $("#mediaLabel").textContent = photoName(s.sampleId);
  }
  function syncPolicyButtons() {
    const s = state.scenes.fdwe;
    $$("#fdwePolicyButtons button").forEach(b => {
      const active = b.dataset.policy === s.policy;
      b.classList.toggle("on", active);
      b.setAttribute("aria-pressed", active);
    });
    $("#gateExplanation").textContent = ({
      fdwe_baseline: "Checks detection and species confidence.",
      fdwe_lenient: "Raises both confidence cutoffs and checks photo sharpness.",
      fdwe_moderate: "Requires a sharper photo and space from the edge.",
      fdwe_strict: "Requires higher species confidence and more space from the edge. Allows slightly softer images."
    })[s.policy];
  }
  function renderFdweImpact() {
    const s = state.scenes.fdwe;
    if (!s.sample || !s.snapshot) return;
    const rows = fdweEvalRows();
    const now = predStats(rows);
    const base = predStats(C.evaluateContracts(fdweObservations(s.sample), "fdwe_baseline").observations);
    const set = (id, value, baseValue) => {
      const el = $(id);
      if (!el) return;
      el.textContent = String(value);
      el.className = value < baseValue ? "down" : value > baseValue ? "up" : "";
    };
    const baseA = $("#cmpAcceptedBase"); if (baseA) baseA.textContent = String(base.accepted.length);
    const baseK = $("#cmpKBase"); if (baseK) baseK.textContent = String(base.K.length);
    set("#cmpAcceptedNow", now.accepted.length, base.accepted.length);
    set("#cmpKNow", now.K.length, base.K.length);
    const blocked = $("#cmpBlocked"); if (blocked) blocked.textContent = String(now.blockedWrong.length);
    const label = $("#fdweImpactSample"); if (label) label.textContent = photoName(s.sampleId);
  }
  function renderFdweEvalCard() {
    const el = $("#fdweEvalCard");
    if (!el) return;
    if (!state.fdweEval) return;
    const pid = state.scenes.fdwe.policy;
    const row = state.fdweEval.test.find(x => x.policy.id === pid);
    if (!row) { el.textContent = "Test results are unavailable for these checks."; return; }
    const base = pid === "fdwe_baseline" ? null : state.fdweEval.test.find(x => x.policy.id === "fdwe_baseline");
    const plot = charts.qualityTradeoff(state.fdweEval.test.map(item => ({ id: item.policy.id, action: item.policy.id,
      label: shortPolicy(item.policy.id), x: item.coverageCorrect, y: item.acceptedPrecision })), pid);
    el.innerHTML = plot + fdweMetricsMarkup(row.acceptedCorrect, row.accepted, row.N, row.weightCorrectMaeG, row.weightCorrectN, base?.weightCorrectMaeG);
  }
  function fdweMetricsMarkup(correct, kept, annotated, mae, weightN, baselineMae) {
    return `<dl class="fdweMetrics">
      <div><dt>Precision</dt><dd><b>${pct(kept ? correct / kept : null)}</b><span>${kept ? correct + " / " : ""}${kept} kept estimates</span></dd></div>
      <div><dt>Recall</dt><dd><b>${pct(correct / annotated)}</b><span>${correct} / ${annotated} annotated fish</span></dd></div>
      <div><dt>Weight MAE</dt><dd><b>${mae == null ? "—" : num(mae, 2) + " g"}</b><span>n = ${weightN} correct matches</span>
        ${baselineMae == null ? "" : `<span class="fdweMetricBaseline">Basic checks ${num(baselineMae, 2)} g</span>`}</dd></div>
      </dl><p class="hint fdweMetricKey">A correct match is kept and linked one-to-one to an annotated fish of the right species. MAE is mean absolute error.</p>`;
  }
  function shortPolicy(id) {
    return ({ fdwe_baseline: "Basic checks", fdwe_lenient: "Clear photo", fdwe_moderate: "Clear photo + edge", fdwe_strict: "Species + edge" })[id] || id;
  }
  // Unmatched predictions have their own numbering, independent of scale records.
  function photoFishLabel(row) {
    const unpaired = row.evidenceSource === "regression" && !row.meta?.matched;
    return (unpaired ? "P" : "#") + String(row.entityId).split(":").pop();
  }
  function renderFdweCanvas() {
    const s = state.scenes.fdwe, sample = s.sample;
    if (!sample || !s.snapshot) return;
    const cvs = $("#fdweCanvas");
    if (!cvs) return;
    const my = s.seq;
    imageSize(sample.imagePath).then(im => {
      if (my !== s.seq || state.scenes.fdwe.sample !== sample) return;
      const rotate = im.naturalHeight >= im.naturalWidth;
      const width = rotate ? im.naturalHeight : im.naturalWidth;
      const height = rotate ? im.naturalWidth : im.naturalHeight;
      const rows = fdweEvalRows();
      const rotateBox = ([left, top, right, bottom]) => rotate
        ? [im.naturalHeight - bottom, left, im.naturalHeight - top, right]
        : [left, top, right, bottom];
      // Trim empty belt above and below the fish, keeping every annotated box.
      const allBoxes = rows.filter(row => row.meta?.box).map(row => rotateBox(row.meta.box));
      const top = allBoxes.length ? Math.max(0, Math.min(...allBoxes.map(box => box[1])) - 74) : 0;
      const bottom = allBoxes.length ? Math.min(height, Math.max(...allBoxes.map(box => box[3])) + 55) : height;
      const cropHeight = Math.min(height, Math.ceil(Math.max(width * 0.62, bottom - top)));
      const cropY = Math.round(Math.max(0, Math.min(height - cropHeight, (top + bottom - cropHeight) / 2)));
      cvs.width = width;
      cvs.height = cropHeight;
      cvs.dataset.cropY = cropY;
      cvs.dataset.rotated = String(rotate);
      const g = cvs.getContext("2d");
      g.save();
      g.translate(0, -cropY);
      if (rotate) { g.translate(width, 0); g.rotate(Math.PI / 2); }
      g.drawImage(im, 0, 0);
      g.restore();
      // Keep labels horizontal and use the same rotated boxes for drawing and clicking.
      const displayBox = box => rotateBox(box).map((value, i) => i % 2 ? value - cropY : value);
      const disp = cvs.clientWidth || 640;
      const k = Math.max(1, cvs.width / disp);
      const lw = 2 * k;
      const font = (disp < 480 ? 10 : 11) * k;
      const refs = rows.filter(o => o.evidenceSource === "measured");
      const preds = rows.filter(o => o.evidenceSource === "regression");

      const labels = [];

      refs.forEach(r => {
        if (!r.meta?.box) return;
        const b = displayBox(r.meta.box);
        g.strokeStyle = COLORS.measured; g.lineWidth = r.id === s.selected ? lw * 2 : lw; g.setLineDash([]);
        g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        labels.push({row:r, box:b, below:true, text:`Scale ${photoFishLabel(r)} · ${num(r.effectiveValue, 0)} g`, bg:"#183c35"});
      });
      preds.forEach(p => {
        if (!p.meta?.box) return;
        const b = displayBox(p.meta.box);
        const idx = photoFishLabel(p);
        if (p.status === "accepted") {
          g.strokeStyle = COLORS.available; g.lineWidth = p.id === s.selected ? lw * 2 : lw; g.setLineDash([]);
          g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
          labels.push({row:p, box:b, text:`Est. ${idx} · ${num(p.effectiveValue, 0)} g`, bg:"#14673e"});
        } else {
          g.strokeStyle = COLORS.withheld; g.lineWidth = p.id === s.selected ? lw * 2 : lw; g.setLineDash([6 * k, 4 * k]);
          g.fillStyle = "rgba(234,88,12,0.08)";
          g.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
          g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
          g.setLineDash([]);
          labels.push({row:p, box:b, text:`Est. ${idx} withheld`, bg:"#923410"});
        }
      });

      // Reference and prediction IDs are independent. Paint captions last so
      // another fish's outline cannot cut through the reading.
      g.font = `600 ${font}px "Segoe UI", sans-serif`;
      const placed = [], labelHeight = font + 5 * k;
      const centres = labels.filter(label => !label.below).map(({box:[l,t,r,b]}) => [(l+r)/2, (t+b)/2]);
      for (const {row, box:[left,top,right,bottom], below, text, bg} of labels) {
        const width = g.measureText(text).width + 8 * k;
        const clampX = x => Math.max(0, Math.min(x, cvs.width - width));
        // On small screens the usual left, right and centred positions can
        // all cover another fish. Slide along the box edge to clear it.
        const xs = [...new Set([left, right - width, (left + right - width) / 2,
          ...centres.flatMap(([cx]) => [cx - width - 4*k, cx + 4*k]),
          ...placed.flatMap(p => [p.x - width - 2*k, p.right + 2*k])
        ].map(clampX).filter(x => x + width >= left + 4*k && x <= right - 4*k))];
        if (!xs.length) xs.push(clampX(left));
        const edge = below ? bottom : top - labelHeight, direction = below ? 1 : -1;
        const rows = [edge, edge + direction * (labelHeight + k), below ? bottom - labelHeight : top,
          below ? top - labelHeight : bottom, below ? top : bottom - labelHeight,
          edge + 2 * direction * (labelHeight + k), bottom + labelHeight + k,
          ...centres.flatMap(([,cy]) => [cy - labelHeight - 4*k, cy + 4*k])
            .filter(y => y >= top - labelHeight && y <= bottom)];
        let best = null;
        for (const y of rows) {
          if (y < 0 || y + labelHeight > cvs.height) continue;
          for (const x of xs) {
            const coversFish = centres.some(([cx,cy]) =>
              cx > x - 3*k && cx < x + width + 3*k && cy > y - 3*k && cy < y + labelHeight + 3*k);
            const overlap = placed.reduce((sum, p) => sum +
              Math.max(0, Math.min(p.right, x + width + k) - Math.max(p.x, x - k)) *
              Math.max(0, Math.min(p.bottom, y + labelHeight + k) - Math.max(p.y, y - k)), coversFish ? k*k : 0);
            if (!best || overlap < best.overlap) best = {x, y, overlap};
          }
          if (best?.overlap === 0) break;
        }
        const {x, y} = best || {x:xs[0], y:Math.max(0, Math.min(edge, cvs.height - labelHeight))};
        placed.push({row, x, y, right:x + width, bottom:y + labelHeight});
        g.fillStyle = bg;
        g.fillRect(x, y, width, labelHeight);
        g.fillStyle = "#f8fafc";
        g.fillText(text, x + 4 * k, y + labelHeight - 4 * k);
      }

      cvs.onclick = e => {
        const rect = cvs.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width * cvs.width;
        const y = (e.clientY - rect.top) / rect.height * cvs.height;
        const caption = placed.find(p => x >= p.x && x < p.right && y >= p.y && y < p.bottom);
        // A direct label hit identifies the exact record. In overlapping boxes
        // prefer the closest detection centre, then fall back to scale records.
        const nearest = measured => {
          let closest, distance = Infinity;
          for (const {row, box:[l,t,r,b], below} of labels) {
            if (Boolean(below) !== measured || x < l || x > r || y < t || y > b) continue;
            const d = Math.hypot(x - (l + r) / 2, y - (t + b) / 2);
            if (d < distance) { closest = row; distance = d; }
          }
          return closest;
        };
        const best = caption?.row || nearest(false) || nearest(true);
        if (best) {
          s.selected = best.id;
          renderFdweCanvas();
          if (state.tab === "fdwe") renderWeightWorkspace();
        }
      };
    }).catch(e => { if (my === s.seq) sceneError("fdwe", e); });
  }

  function loadWeightGallery() {
    const s = state.scenes.fdwe;
    if (s.galleryJob) return;
    s.galleryJob = Promise.allSettled(state.fdweIndex.samples.map(entry => loadFdweSample(entry.imageId))).then(results => {
      s.gallery = results.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
      s.galleryMissing = results.length - s.gallery.length;
      buildGallery();
      $("#fdweSpecies").disabled = !s.galleryRows.some(({ row }) => row.meta.trueSpecies === chartSpecies);
      if (state.tab === "fdwe") renderWeightWorkspace();
    });
  }
  function paired(o) {
    return o.evidenceSource === "regression" && o.meta?.matched && o.meta.species === o.meta.trueSpecies && o.meta.trueW > 0;
  }
  function loadFdweDevelopment() {
    const s = state.scenes.fdwe;
    if (s.devJob) return;
    s.devError = null;
    $("#fdweCustomResult").textContent = "Loading practice results…";
    $("#fdweCustomRetry").hidden = true;
    s.devJob = loadJSON("validation/fishledger/fdwe-observations-val.json").then(cache => {
      s.dev = cache;
      const rows = C.evaluateContracts(cache.observations, "fdwe_baseline").observations;
      s.scores = rows.filter(o => paired(o) && o.status === "accepted" && o.effectiveValue > 0)
        .map(o => Math.abs(Math.log(o.effectiveValue / o.meta.trueW))).sort((a, b) => a - b);
      if (state.tab === "fdwe") renderWeightWorkspace();
      renderDevelopmentGate();
    }).catch(error => {
      s.devJob = null;
      s.devError = error;
      $("#fdweCustomResult").textContent = "The practice results could not load.";
      $("#fdweCustomRetry").hidden = false;
      if (state.tab === "fdwe") renderWeightWorkspace();
    });
    if (state.tab === "fdwe") renderWeightWorkspace();
  }
  function buildGallery() {
    const s = state.scenes.fdwe;
    s.candidateRows = new Map();
    const samples = s.gallery || (s.sample ? [s.sample] : []);
    s.galleryRows = samples.flatMap(sample => {
      const rows = C.evaluateContracts(fdweObservations(sample), s.policy).observations;
      rows.forEach(row => s.candidateRows.set(row.id, { row, imageId: sample.imageId }));
      return rows.filter(paired).map(row => ({ row, imageId: sample.imageId }));
    });
  }
  function predictionInterval(estimate, q, level) {
    return q == null ? null : window.FishPredictionInterval.splitConformal(estimate, q, { nominalCoverage: level });
  }
  function weightPoints() {
    const s = state.scenes.fdwe, { q } = quantile(s.scores, s.level);
    return s.galleryRows.map(({ row, imageId }) => {
      const accepted = row.status === "accepted", estimate = row.value, actual = row.meta.trueW;
      const interval = accepted ? predictionInterval(estimate, q, s.level) : null;
      return {
        id: row.id, imageId, label: photoName(imageId) + " · " + human(row.meta.trueSpecies), species: row.meta.species,
        fishId: String(row.entityId).split(":").pop(), actual, estimate, accepted, interval,
        within: !!interval && interval.lower <= actual && actual <= interval.upper,
        fits: !!interval && interval.lower >= estimate - s.tolerance && interval.upper <= estimate + s.tolerance
      };
    });
  }
  function statusSignature(p) { return [p.accepted, p.within, p.fits].join("|"); }
  function compareWeightPoints(before, reason) {
    const s = state.scenes.fdwe, after = new Map(weightPoints().map(p => [p.id, p]));
    s.changed = new Set(before.filter(p => after.has(p.id) && statusSignature(p) !== statusSignature(after.get(p.id))).map(p => p.id));
    s.previous = new Map(before.map(p => [p.id, p]));
    s.reason = reason;
  }
  function renderWeightWorkspace() {
    const s = state.scenes.fdwe;
    if (!s.snapshot) return;
    const level = $("#fdweLevel");
    const maxLevel = Math.min(0.99, Math.floor(100 * s.scores.length / (s.scores.length + 1)) / 100);
    const calibrationAvailable = maxLevel >= Number(level.min);
    level.disabled = !calibrationAvailable;
    level.max = calibrationAvailable ? String(maxLevel) : "0.99";
    if (calibrationAvailable) s.level = Math.min(s.level, maxLevel);
    level.value = String(s.level);
    $("#fdweLevelValue").textContent = num(s.level, 2);
    $("#fdweTolerance").value = String(s.tolerance);
    $("#fdweToleranceValue").textContent = `±${s.tolerance} g`;
    $$("[data-level]").forEach(b => { b.disabled = !calibrationAvailable || Number(b.dataset.level) > maxLevel; });
    const points = weightPoints().filter(p => !s.species || p.species === s.species);
    const visible = s.onlyChanged ? points.filter(p => s.changed.has(p.id)) : points;
    const brushed = s.brush ? new Set(s.brush) : null;
    const paired = s.weightChart === "paired";
    const displayed = visible.filter(p => (!paired || p.imageId === s.sampleId) && (!brushed || brushed.has(p.id)));
    const eligible = displayed.filter(p => p.interval);
    const covered = eligible.filter(p => p.within).length;
    const usable = eligible.filter(p => p.fits).length;
    const accepted = displayed.filter(p => p.accepted).length;
    const calibrationMessage = s.devError ? "The weight ranges could not load. Use Retry loading practice photos below the chart." :
      s.dev ? "Weight ranges are unavailable with the data we have." : "Loading data for the weight ranges…";
    const observedMessage = !calibrationAvailable ? calibrationMessage : eligible.length ?
      `${pct(covered / eligible.length)} observed in the displayed pairs.` :
      paired ? "No matching estimates with a weight range passed the checks in this photo. Try another photo or set of checks." :
      "No matching estimates with a weight range passed the checks in this view. Try changing the filters or checks.";
    const coverageHint = $("#fdweCoverageHint");
    const hintText = calibrationAvailable && eligible.length ? "Sets how wide the prediction intervals are." : observedMessage;
    if (coverageHint.textContent !== hintText) coverageHint.textContent = hintText;
    const selection = s.selected || displayed[0]?.id || predStats(fdweEvalRows()).preds[0]?.id;
    const scope = s.species ? "Whiting" : "All species";
    const photosShown = new Set(displayed.map(p => p.imageId)).size;
    const photosLoaded = s.gallery?.length ?? 1;
    const pairCount = `${displayed.length} matched ${displayed.length === 1 ? "pair" : "pairs"}`;
    const summary = paired
      ? `${scope} · ${pairCount} · ${photoName(s.sampleId)}`
      : `${scope} · ${pairCount} · ${photosShown} of ${photosLoaded} photos`;
    const legend = paired
      ? '<span><i class="chartMeasured">■</i>Scale reading</span><span><i class="chartEstimate">■</i>Estimate</span><span><i class="chartWarning">┆</i>Prediction interval</span><span><i class="chartWithheld">×</i>Estimate withheld</span>'
      : charts.weightScatterLegend();
    const views = `<div class="plotModes weightChartModes" role="group" aria-label="Weight chart view">
        <button class="miniBtn" data-weight-chart="scatter" aria-pressed="${!paired}">Across photos</button>
        <button class="miniBtn" data-weight-chart="paired" aria-pressed="${paired}">This photo</button></div>`;
    paintChart(paired ? "Weighed and estimated by fish" : "Weighed vs. estimated", summary,
      paired ? charts.weightPairs(displayed, selection) : "",
      `<div class="chartLegend">${legend}</div>
        <div class="chartButtons"><span class="chartHint" id="weightPlotHint">${paired ? "Select a pair to inspect the fish." : ""}</span>
        ${brushed ? '<button class="miniBtn" data-weight-action="clear-group">Clear group</button>' : ""}
        ${s.reason ? `<button class="miniBtn ${s.onlyChanged ? "on" : ""}" data-weight-action="toggle-changed" aria-pressed="${s.onlyChanged}">${s.onlyChanged ? "Show all fish" : `Show fish affected by last change (${visible.filter(p => (!paired || p.imageId === s.sampleId) && s.changed.has(p.id)).length})`}</button>` : ""}</div>`,
      views + (paired ? "" : `<div class="plotMagnification" role="group" aria-label="Scatter plot zoom">
        <button class="miniBtn" data-plot-zoom="in" aria-label="Zoom in">+</button>
        <button class="miniBtn" data-plot-zoom="out" aria-label="Zoom out">−</button>
        <button class="miniBtn" data-plot-zoom="reset">Reset view</button></div>
        <div class="plotModes" role="group" aria-label="Scatter plot drag mode">
          <button class="miniBtn" data-plot-mode="pan" aria-pressed="${s.plot.mode === "pan"}">Pan</button>
          <button class="miniBtn" data-plot-mode="group" aria-pressed="${s.plot.mode === "group"}">Select area</button>
        </div>`));
    let controlsState;
    weightPlotControls = paired ? null : charts.mountWeightScatter($("#chartSurface"), visible, {
      selected: selection, brushed, viewState: s.plot,
      onPoint: selectWeightPoint,
      onGroup: ids => { if (ids.length) { s.brush = new Set(ids); renderWeightWorkspace(); } },
      onClearGroup: () => { s.brush = null; renderWeightWorkspace(); },
      onView: atHome => {
        const key = s.plot.mode + atHome;
        if (key === controlsState) return;
        controlsState = key;
        $$('[data-plot-mode]').forEach(button => button.setAttribute("aria-pressed", button.dataset.plotMode === s.plot.mode));
        $$('[data-plot-zoom="out"], [data-plot-zoom="reset"]').forEach(button => { button.disabled = atHome; });
        const hint = s.plot.mode === "group" ? "Drag to select fish in an area. Select a point to inspect one fish." :
          atHome ? "Zoom in to pan. Select a point to inspect a fish." : "Drag to pan. Select a point to inspect a fish.";
        $("#weightPlotHint").textContent = (s.galleryMissing ? s.galleryMissing + " images unavailable. " : "") +
          hint + (brushed ? " Click empty space to clear the group." : "");
      }
    });
    const info = s.candidateRows.get(selection);
    const candidate = info?.row || fdweEvalRows().find(o => o.id === selection);
    const { q } = quantile(s.scores, s.level);
    const pairedPoint = points.find(p => p.id === selection);
    const before = s.previous?.get(selection);
    const interval = candidate?.evidenceSource === "regression" && candidate.status === "accepted" ? predictionInterval(candidate.value, q, s.level) : null;
    const measured = candidate?.evidenceSource === "measured" ? candidate.effectiveValue : candidate?.referenceValue ?? candidate?.meta?.trueW;
    const estimate = candidate?.evidenceSource === "regression" ? candidate.effectiveValue : null;
    const difference = estimate == null || measured == null ? "Unavailable" : `${estimate >= measured ? "+" : "−"}${weightText(Math.abs(estimate - measured))}`;
    const limits = interval ? `${num(interval.lower)}–${num(interval.upper)} g` : "—";
    const facts = candidate?.facts || {};
    const gateChecks = [
      ["Detector score", "detectorScore", "minDetectorScore", 3], ["Fish species score", "speciesProb", "minSpeciesProb", 3],
      ["Margin to nearest edge", "edgeMarginPx", "minEdgeMarginPx", 1], ["Whole-image sharpness", "sharpness", "minSharpness", 1]
    ];
    const policy = C.POLICIES[s.policy];
    const developmentNote = s.scores.length ?
      "Practice photos helped train the model and set these intervals. Coverage on new fish may differ." :
      s.devError ? "The development residuals could not be loaded." : "Loading development residuals…";
    const speciesMismatch = candidate?.meta?.matched && candidate.meta.species !== candidate.meta.trueSpecies
      ? `Predicted ${human(candidate.meta.species)}, labelled ${human(candidate.meta.trueSpecies)}. Excluded from chart pairs.` : "";
    const evidenceNote = candidate?.evidenceSource === "measured" ? "Recorded scale reading." :
      !candidate ? "Select a matching point or a fish in the source image." :
      candidate.status !== "accepted" ? `Estimate withheld. ${reasonText(candidate)}.${speciesMismatch ? " " + speciesMismatch : ""}` :
      speciesMismatch || (
      pairedPoint?.within ? "The reference weight is inside the current interval." :
      pairedPoint?.interval ? "The reference weight is outside the current interval." :
      pairedPoint ? "This matched estimate has no prediction interval." :
      "This estimate has no paired scale reading.");
    const selectedSpecies = candidate?.meta?.trueSpecies || (candidate?.meta?.species &&
      candidate.meta.species + (candidate.evidenceSource === "measured" ? "" : " (predicted)"));
    paintVerify(`
      <div class="resultName">${photoName(s.sampleId)}${candidate ? (candidate.evidenceSource === "regression" && !candidate.meta?.matched ? " · Unmatched " : " · Fish ") + esc(photoFishLabel(candidate)) : ""}${selectedSpecies ? " · " + esc(human(selectedSpecies)) : ""}</div>
      <dl class="resultGrid"><div><dt>Scale reading</dt><dd>${measured == null ? "Unavailable" : weightText(measured)}</dd></div>
        <div><dt>Estimated weight</dt><dd>${estimate == null ? "Unavailable" : weightText(estimate)}</dd></div>
        <div><dt>Estimate minus scale reading</dt><dd>${difference}</dd></div>
        <div><dt>Prediction interval</dt><dd>${interval ? limits : "Unavailable"}</dd></div></dl>
      <p class="hint">${esc(evidenceNote)}</p>
      <div class="resultHeader"><div><div class="resultName">Observed interval coverage · ${scope} · ${paired ? photoName(s.sampleId) : "Across photos"}</div>
        <div class="resultNumber">${eligible.length ? covered + "/" + eligible.length : "—"}</div></div>
        <button class="miniBtn" data-explain="mainWhy" aria-controls="mainWhy" data-focus="why">Why?</button></div>
      <p class="${eligible.length ? "statusText" : "hint"}">${observedMessage}</p>
      <dl class="resultGrid"><div><dt>Displayed estimates kept</dt><dd>${accepted}/${displayed.length}</dd></div>
        <div><dt>Intervals within ±${s.tolerance} g</dt><dd>${eligible.length ? usable + "/" + eligible.length : "Unavailable"}</dd></div></dl>
      <section class="resultExplanation" tabindex="-1" id="mainWhy"><h3>How was it calculated?</h3>
        ${pairedPoint?.interval ? `<p>This interval ${pairedPoint.fits ? "fits" : "exceeds"} the tolerance.</p>` : ""}
        <div class="mathFormula weightMath"><math display="block"><mrow><mtext>Error</mtext><mo>=</mo><mrow><mo stretchy="true" symmetric="true" form="prefix">|</mo><mrow><mi>ln</mi><mo>(</mo><mfrac><mi>E</mi><mi>S</mi></mfrac><mo>)</mo></mrow><mo stretchy="true" symmetric="true" form="postfix">|</mo></mrow></mrow></math><math display="block"><mrow><mtext>Range</mtext><mo>=</mo><mi>E</mi><mo>×</mo><mo>[</mo><msup><mi>e</mi><mrow><mo>−</mo><mi>q</mi></mrow></msup><mo>,</mo><msup><mi>e</mi><mi>q</mi></msup><mo>]</mo></mrow></math></div><p class="hint"><i>E</i> = estimate · <i>S</i> = scale reading · <i>q</i>${q != null ? " = " + num(q, 3) + " (interval cutoff)" : " = interval cutoff"}</p>
        <p class="hint">${esc(developmentNote)} Observed coverage applies to the displayed pairs.</p>
        ${candidate?.evidenceSource === "regression" ? `<div class="measureChain">${gateChecks.map(([label, key, rule, digits]) =>
          `<div class="metricRow"><span>${label}</span><b>${facts[key] >= policy[rule] ? "✓" : "×"} ${num(facts[key], digits)} / ≥ ${num(policy[rule], digits)}</b></div>`).join("")}</div>` : ""}
      </section>
      <section class="resultExplanation" id="weightChanges"><h3>What changed?</h3>
        <p>${esc(s.reason || "Change a check to see which weight estimates are kept.")}${s.reason ? ` ${s.changed.size} of ${weightPoints().length} comparable fish across all photos changed status.` : ""}${before?.interval && interval && (before.interval.lower !== interval.lower || before.interval.upper !== interval.upper) ? ` This fish’s range was ${num(before.interval.lower)}–${num(before.interval.upper)} g. It is now ${limits}.` : ""}</p>
      </section>
      <div class="inlineActions"><button class="miniBtn" data-what-if="fdweLevel">What if?</button>${candidate ? `<button class="miniBtn" data-audit="FDWE" data-record="${esc(candidate.id)}">Audit record</button>` : ""}</div>`);
  }
  function renderDevelopmentGate() {
    const s = state.scenes.fdwe;
    const scores = $$("#fdwePractice input[type=number]");
    const invalid = scores.filter(input => {
      input.setAttribute("aria-invalid", String(!input.validity.valid));
      input.parentElement.querySelectorAll("[data-score-step]").forEach(btn => {
        const bound = btn.dataset.scoreStep === "1" ? input.max : input.min;
        btn.setAttribute("aria-disabled", String(input.validity.valid && input.valueAsNumber === Number(bound)));
      });
      return !input.validity.valid;
    });
    if (!s.dev) return;
    if (invalid.length) {
      $("#fdweCustomPlot").replaceChildren();
      $("#fdweCustomResult").textContent = invalid.map(input =>
        `Enter a ${input.id === "fdweCustomDetection" ? "detection" : "species"} score from ${input.min} to ${input.max}.`
      ).join(" ");
      return;
    }
    const overrides = Object.fromEntries($$("[data-custom-gate]").map(input => [
      input.dataset.customGate, input.type === "checkbox" && !input.checked ? 0 : Number(input.value)
    ]));
    const result = C.evaluateFdweDevelopment(s.dev.observations, overrides);
    const m = C.fdweMetrics(result.observations.filter(row => row.evidenceSource === "regression"));
    const selected = C.fdweMetrics(C.evaluateContracts(s.dev.observations, s.policy).observations.filter(row => row.evidenceSource === "regression"));
    const samePoint = m.acceptedN && selected.acceptedN && m.K === selected.K && m.K / m.acceptedN === selected.K / selected.acceptedN;
    const legend = samePoint ? `Same point as ${shortPolicy(s.policy)}.` :
      [m.acceptedN && "Filled dot · your checks", selected.acceptedN && `Open dot · ${shortPolicy(s.policy)}`].filter(Boolean).join(" / ");
    $("#fdweCustomPlot").innerHTML = charts.qualityTradeoff([
      { id: "preset", label: shortPolicy(s.policy), x: selected.K / s.dev.denominator, y: selected.acceptedN ? selected.K / selected.acceptedN : null },
      { id: "custom", label: "Custom", x: m.K / s.dev.denominator, y: m.acceptedN ? m.K / m.acceptedN : null }
    ], "custom") + (legend ? `<p class="hint">${esc(legend)}</p>` : "");
    $("#fdweCustomResult").innerHTML = (m.acceptedN ? "" : '<p class="hint">No estimates passed.</p>') +
      fdweMetricsMarkup(m.K, m.acceptedN, s.dev.denominator, m.weightCorrectMaeG, m.weightCorrectN);
  }

  /* ---------------------------------------------------------------- FishVIS */
  function loadFishvis() {
    const s = state.scenes.fishvis;
    if (s.loaded) return;
    if (!s.playbackLoading) {
      s.playbackLoading = loadJSON(state.entry.assets.fishvisPlaybackBoxes || "validation/fishledger/v2/fishvis-playback-boxes.json").then(cache => {
        if (Array.isArray(cache.frames) && cache.fps > 0 && cache.width > 0 && cache.height > 0) {
          s.playback = cache;
          drawFishvisOverlay();
        }
      }).catch(() => {
        s.playbackUnavailable = true;
        drawFishvisOverlay();
      });
    }
    if (!s.init) s.init = Promise.all([
        loadJSON(state.entry.assets.fishvisConfig),
        loadJSON(state.entry.assets.fishvisCache)
    ]).then(([cfg, cache]) => {
      s.config = cfg; s.entities = cache; s.loaded = true; s.error = null;
      $("#fvFish").innerHTML = cache.entities.map(e =>
        `<option value="${esc(e.objectId)}">#${esc(e.objectId)} · ${esc(cfg.species[e.species]?.commonName || e.species)}</option>`).join("");
      buildFishvisSnapshot();
      renderCompatFishvisTable();
      renderFishvis();
    }).catch(e => { s.init = null; s.error = e; sceneError("fishvis", e); });
    return s.init;
  }
  function fishvisScale(s) {
    const model = s.config.lengthModel;
    const ratio = model.mmPerFeretPx * (1 + s.offset / 100);
    return { ratio, id: s.offset ? `${model.calibrationId} (simulated ${s.offset}%)` : model.calibrationId };
  }
  function fishvisCtx() {
    const hashes = state.entry.assetHashes.fishvis || {};
    return {
      dataset: "FishVIS", dataset_version: "FishVIS v1.02",
      dataset_doi: "10.5281/zenodo.21682300", split: "dev_demo", mode: state.scenes.fishvis.mode,
      policy_version: state.scenes.fishvis.config.schemaVersion,
      config_sha256: state.entry.hashes.fishvisConfig,
      model_ids: ["fishvis-det-r5", "fishvis-head-stage2-2026-12-10", "fishvis-length-l0-2026-12-10", "cod-haddock-rechecker-v1-2026-12-10"],
      model_hashes: [state.entry.modelHashes["fishvis-detector"], state.entry.modelHashes["fishvis-head"], state.entry.modelHashes["fishvis-length"], state.entry.modelHashes["fishvis-rechecker"]],
      asset_id: "assets/phase2/fishvis-b04-760-1087.webm",
      asset_sha256: hashes.original || null, display_asset_sha256: hashes.display || null,
      calibration_id: state.scenes.fishvis.scale === "on" ? fishvisScale(state.scenes.fishvis).id : state.scenes.fishvis.config.lengthModel.calibrationId
    };
  }
  function fishvisObservations() {
    const s = state.scenes.fishvis, cfg = s.config;
    const scale = s.scale === "on", calibration = fishvisScale(s);
    const out = [];
    for (const e of s.entities.entities) {
      const detId = `det:${e.entityId}`, pxId = `px:${e.entityId}`, tlId = `tl:${e.entityId}`, wId = `w:${e.entityId}`;
      const length = e.pxLength * calibration.ratio;
      const inRange = length >= e.range.minMm && length <= e.range.maxMm;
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
        value: length, unit: "mm", method: "fixed-view-ratio", methodVersion: cfg.lengthModel.id,
        calibrationId: scale ? calibration.id : cfg.lengthModel.calibrationId,
        facts: { requiresScale: true, scaleValid: scale, lengthTypeMatch: true, imageValid: true,
          methodKnown: true, calibrationRequired: true },
        dedupeKey: `${e.entityId}|length|mm`, dependsOn: [pxId]
      }));
      const wVal = e.formula.a * Math.pow(length / 10, e.formula.b);
      out.push(Object.assign({}, base, refFields, {
        id: wId, entityId: e.entityId, observationType: "weight", evidenceSource: "LWR",
        value: wVal, unit: "g", method: "LWR-fishvis-v2", methodVersion: "fishvis-v2",
        calibrationId: scale ? calibration.id : cfg.lengthModel.calibrationId,
        facts: { scaleValid: scale, lengthValid: scale, lengthTypeMatch: true, lengthInRange: inRange,
          speciesFormula: true, speciesAccepted: e.speciesAccepted, imageValid: true, methodKnown: true },
        dedupeKey: `${e.entityId}|weight|LWR`, dependsOn: [tlId]
      }));
    }
    return out;
  }
  function buildFishvisSnapshot() {
    const s = state.scenes.fishvis;
    s.snapshot = L.makeSnapshot({
      scene: "FishVIS", run_id: "fishvis-41s-b-cohort", mode: s.mode,
      policy: s.scale === "on" ? "fishvis_v2_scale_on" : "fishvis_v2_scale_off", prefix: "fishvis",
      observations: fishvisObservations(), ctx: fishvisCtx()
    });
  }
  function fvByEntity() {
    const s = state.scenes.fishvis;
    const out = {};
    if (!s.snapshot) return out;
    for (const o of s.snapshot.evaluation.observations) {
      (out[o.entityId] = out[o.entityId] || {})[o.evidenceSource + ":" + o.observationType] = o;
    }
    return out;
  }
  function renderCompatFishvisTable() {
    const body = $("#fvTable tbody");
    const s = state.scenes.fishvis;
    if (!body || !s.entities) return;
    body.innerHTML = s.entities.entities.map((e, i) =>
      `<tr data-obj="${esc(e.objectId)}" style="top:${i * 3}px"><td>${esc(e.objectId)}</td></tr>`).join("");
    $$("#fvTable tr[data-obj]").forEach(tr => tr.onclick = () => selectFishvisEntity(tr.dataset.obj));
  }
  function renderFishvis() {
    const s = state.scenes.fishvis;
    if (!s.loaded || !s.snapshot) return;
    $$("#scaleToggle button").forEach(b => {
      b.classList.toggle("on", b.dataset.scale === s.scale);
      b.setAttribute("aria-pressed", b.dataset.scale === s.scale);
    });
    $("#fvFish").value = s.selected;
    $("#fvOffset").value = String(s.offset);
    $("#fvOffset").disabled = s.scale === "off";
    $("#fvScaleHint").textContent = s.scale === "off"
      ? "Turn the scale on to adjust the pixel-to-millimetre conversion."
      : "Change how much distance a pixel represents to see which weights change.";
    $$("[data-offset]").forEach(b => { b.disabled = s.scale === "off"; });
    $("#fvOffsetValue").textContent = (s.offset > 0 ? "+" : "") + s.offset + "%";
    renderCascade();
    drawFishvisOverlay();
    updateCtrlTag();
    renderGuide();
    if (state.tab === "fishvis") renderMeasurementWorkspace();
  }
  function renderCascade() {
    const el = $("#fvCascade");
    if (!el) return;
    const s = state.scenes.fishvis;
    if (!s.snapshot) { el.innerHTML = ""; return; }
    const ev = s.snapshot.evaluation.observations;
    const acc = f => ev.filter(o => o.status === "accepted" && f(o)).length;
    const det = acc(o => o.evidenceSource === "detection" && o.observationType === "count");
    const px = acc(o => o.evidenceSource === "detection" && o.observationType === "length");
    const tl = acc(o => o.evidenceSource === "regression" && o.observationType === "length");
    const lwr = acc(o => o.evidenceSource === "LWR");
    const total = s.entities.entities.length;
    const status = $("#fvScaleStatus");
    const fish = s.entities.entities.find(e => e.objectId === s.selected);
    const length = ev.find(o => o.entityId === fish?.entityId && o.evidenceSource === "regression");
    const weight = ev.find(o => o.entityId === fish?.entityId && o.evidenceSource === "LWR");
    const feedback = s.scale === "off"
      ? `${fish && !s.inspectedDetection ? `Fish #${fish.objectId} is still detected and measures ${num(fish.pxLength)} px. ` : ""}Without scale, total length and weight are unavailable. The weight formula needs a real-world length. Detections (${det}/${total}) and pixel lengths (${px}/${total}) remain available.`
      : fish && !s.inspectedDetection && length?.effectiveValue != null
        ? `Fish #${fish.objectId} measures ${num(fish.pxLength)} px in the image and ${lengthText(length.effectiveValue)} with the camera scale. ${weight?.effectiveValue != null ? `Estimated weight is ${weightText(weight.effectiveValue)}.` : "A weight estimate also needs a supported species and length."}`
        : "The camera scale converts pixel length to millimetres. The weight formula uses that real-world length.";
    if (status.textContent !== feedback) status.textContent = feedback;
    el.innerHTML = [["Detections", det], ["Pixel lengths", px], ["Total lengths", tl], ["Weight estimates", lwr]]
      .map(([label, count]) => `<div class="node ${count ? "valid" : "revoked"}"><span>${label}</span><strong class="nodeCount">${count}/${total}</strong></div>`).join("");
  }
  function seekFishvis() {
    const s = state.scenes.fishvis;
    if (!s.loaded || !s.videoReady) return;
    const e = s.entities.entities.find(x => x.objectId === s.selected);
    const v = $("#fvVideo");
    if (!e || !v) return;
    v.pause();
    try { v.currentTime = Math.max(0, e.detection.timeS); } catch (err) { /* metadata not ready */ }
    setTimeout(() => drawFishvisOverlay(), 120);
  }
  function fishvisBoxes(time, paused) {
    const s = state.scenes.fishvis, cache = s.playback;
    const sampled = cache?.frames[Math.max(0, Math.min(cache.frames.length - 1, Math.floor((time + .0001) * cache.fps)))] || [];
    const measured = paused ? fishvisFrameEntities(time) : [];
    const measuredIds = new Set(measured.map(e => e.objectId));
    return [
      ...sampled.filter(box => !measuredIds.has(box.objectId)),
      ...measured.map(e => ({ objectId: e.objectId, bbox: e.detection.bbox, measurement: true }))
    ];
  }
  function drawFishvisOverlay(mediaTime) {
    const s = state.scenes.fishvis;
    if (!s.loaded || !s.snapshot) return;
    const v = $("#fvVideo"), c = $("#fvCanvas");
    if (!v || !c || !v.videoWidth || !c.clientWidth) return;
    const rect = contentRect(v, c);
    const time = typeof mediaTime === "number" ? mediaTime : v.currentTime;
    const near = v.seeking ? [] : fishvisBoxes(time, v.paused);
    if (!s.inspectedDetection) {
      const hint = s.playbackUnavailable ? "Detections could not load. Use Previous fish or Next fish for saved measurements." :
        "Click a fish to inspect it. Use Previous fish and Next fish to step through saved measurements.";
      const frameHint = $("#fvFrameHint");
      if (frameHint.textContent !== hint) frameHint.textContent = hint;
    }
    const weights = s.snapshot.evaluation.observations;
    const visible = s.layer === "evidence" ? near : s.layer === "selected" ? near.filter(e =>
      s.inspectedDetection ? e === s.inspectedDetection : e.measurement && e.objectId === s.selected) : [];
    s.displayBoxes = visible;
    const boxes = visible.map(e => {
      const inspected = e === s.inspectedDetection;
      const hot = !s.inspectedDetection && e.objectId === s.selected;
      const entry = s.entities.entities.find(fish => fish.objectId === e.objectId);
      const weight = entry && weights.find(row => row.evidenceSource === "LWR" && row.entityId === entry.entityId);
      const status = weight ? (weight.status === "accepted" ? "available" : "withheld") : "detected";
      return {
        bbox: e.bbox.map((value, i) => value / (i % 2 ? rect.vh : rect.vw)),
        label: hot && entry ? `Fish #${e.objectId}${e.measurement ? ` · ${num(entry.pxLength)} px` : ""}` : inspected ? "Detection only" : "",
        color: COLORS[status],
        outline: true,
        selected: hot || inspected,
        dash: status === "withheld"
      };
    }).sort((a, b) => Number(a.selected) - Number(b.selected));
    drawBoxes(c, boxes, rect);
  }
  function fishvisFrameEntities(time) {
    const s = state.scenes.fishvis;
    return s.entities.entities.filter(e => Math.abs(e.detection.timeS - time) <= 0.0625);
  }
  function ensureFishvisVideo() {
    const s = state.scenes.fishvis;
    const v = $("#fvVideo");
    if (!v || s.videoReady) return;
    s.videoReady = true;
    v.addEventListener("seeked", drawFishvisOverlay);
    const clearDetection = () => {
      if (s.inspectedDetection) {
        s.inspectedDetection = null;
        if (state.tab === "fishvis") renderMeasurementWorkspace();
      }
      drawFishvisOverlay();
    };
    v.addEventListener("seeking", clearDetection);
    v.addEventListener("play", clearDetection);
    v.addEventListener("pause", drawFishvisOverlay);
    if (typeof v.requestVideoFrameCallback === "function") {
      const onFrame = (_now, frame) => {
        if (state.tab === "fishvis") drawFishvisOverlay(frame.mediaTime);
        v.requestVideoFrameCallback(onFrame);
      };
      v.requestVideoFrameCallback(onFrame);
    }
    v.addEventListener("timeupdate", () => {
      const r = $("#fvTimeRange");
      if (r && document.activeElement !== r) r.value = String(v.currentTime || 0);
      if (v.paused || !v.requestVideoFrameCallback) drawFishvisOverlay();
    });
    v.addEventListener("loadedmetadata", () => {
      const r = $("#fvTimeRange");
      if (r) r.max = String(v.duration || 0);
      drawFishvisOverlay(); seekFishvis();
    });
    v.addEventListener("play", () => { const b = $("#fvPlay"); if (b) b.textContent = "❚❚"; });
    v.addEventListener("pause", () => { const b = $("#fvPlay"); if (b) b.textContent = "▶"; });
    bindVideoStatus(v, $("#fvPlay"), $("#fvTimeRange"));
    v.src = state.entry.assets.fishvisPlayback && v.canPlayType("video/mp4") ? state.entry.assets.fishvisPlayback : state.entry.assets.fishvisVideo;
  }
  function bindVideoStatus(video, play, timeline) {
    const stage = video.closest(".canvasStage");
    const status = document.createElement("p");
    status.className = "mediaStatus";
    status.setAttribute("role", "status");
    stage.after(status);
    status.hidden = true;
    const syncVisibility = () => {
      status.hidden = !status.textContent || !video.closest(".stageView").classList.contains("on");
    };
    new MutationObserver(syncVisibility).observe(video.closest(".stageView"), { attributes: true, attributeFilter: ["class"] });
    const report = (message, retry = false) => {
      status.textContent = message;
      if (retry) {
        const button = document.createElement("button");
        button.className = "miniBtn";
        button.textContent = "Retry video";
        button.onclick = () => {
          video.load();
          play.focus();
        };
        status.append(button);
      }
      syncVisibility();
    };
    const fail = () => {
      const overlay = video.parentElement.querySelector("canvas");
      overlay?.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);
      report("Video could not play. Retry to load this clip again.", true);
    };
    video.addEventListener("loadstart", () => report("Loading video…"));
    video.addEventListener("waiting", () => report("Buffering video…"));
    video.addEventListener("canplay", () => report("Video ready."));
    video.addEventListener("playing", () => report(""));
    video.addEventListener("error", fail);
    play.onclick = () => {
      if (!video.getAttribute("src")) { report("Loading video…"); return; }
      if (video.error) { video.load(); return; }
      if (!video.paused) { video.pause(); return; }
      report("Starting video…");
      video.play().catch(error => { if (error.name !== "AbortError") fail(); });
    };
    if (timeline) timeline.setAttribute("aria-label", "Video timeline");
  }
  function selectFishvisEntity(objectId) {
    const s = state.scenes.fishvis;
    if (!s.loaded || !s.entities.entities.some(x => x.objectId === String(objectId))) return;
    s.selected = String(objectId);
    s.inspectedDetection = null;
    if (s.layer !== "evidence") s.layer = "selected";
    if (s.loaded) { renderFishvis(); seekFishvis(); }
  }

  /* ---------------------------------------------------------------- workspace explanations */
  function paintChart(title, summary, markup, actions = "", tools = "") {
    $("#chartTitle").textContent = title;
    $("#chartSummary").textContent = summary;
    $("#chartSurface").innerHTML = markup;
    $("#chartActions").innerHTML = actions;
    $("#chartTools").innerHTML = tools;
    $("#chartTools").hidden = !tools;
  }
  function paintVerify(html) {
    const body = $("#verifyBody");
    const open = body.dataset.scene === state.tab ? [...body.querySelectorAll("details[open]")].map(e => e.id) : [];
    const focused = body.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    body.dataset.scene = state.tab;
    body.innerHTML = html;
    for (const id of open) if (document.getElementById(id)) document.getElementById(id).open = true;
    if (focused) [...body.querySelectorAll("[data-focus]")].find(e => e.dataset.focus === focused)?.focus({ preventScroll: true });
  }
  function weightText(value) { return value == null ? "—" : num(value, 1) + " g"; }
  function lengthText(value) { return value == null ? "—" : num(value, 1) + " mm"; }
  function reasonText(row) {
    return [...new Set((row?.reasons || []).filter(x => x.code !== "dependency_rejected").map(x => resultReason(x.code)))].join(", ") || "Required evidence is unavailable";
  }
  function renderMeasurementWorkspace() {
    const chart = $("#workChart");
    const chartDestination = compactWorkspace.matches ? $("#fvOutputs") : $("#fvExploreChart");
    if (chart.parentElement !== chartDestination) chartDestination.append(chart);
    const s = state.scenes.fishvis, e = s.entities.entities.find(x => x.objectId === s.selected);
    if (!e) return;
    $$("[data-layer]").forEach(b => {
      b.classList.toggle("on", b.dataset.layer === s.layer);
      b.setAttribute("aria-pressed", b.dataset.layer === s.layer);
    });
    if (s.inspectedDetection) {
      paintVerify('<div class="resultName">Selected fish</div><h3>Detection only</h3><p>This fish has no saved length or weight. Use Previous fish or Next fish to see a recorded measurement.</p>');
      paintChart("Length and weight", "", '<p class="chartHint">Select a recorded measurement to see its length and weight.</p>');
      return;
    }
    const by = fvByEntity();
    const rows = by[e.entityId], tl = rows["regression:length"], w = rows["LWR:weight"];
    const model = s.config.species[e.species];
    const old = s.previous?.get(w.id);
    const valid = w.effectiveValue != null;
    const { ratio } = fishvisScale(s);
    const description = s.scale === "off" ? "The weight formula needs a length in millimetres. Turn on the camera scale to convert pixels." : !e.speciesAccepted ? "The species identification is too uncertain for this formula." :
      !w.facts.lengthInRange ? `Length is outside the supported range of ${e.range.minMm}–${e.range.maxMm} mm.` : "Scale, species and length checks passed.";
    const records = s.entities.entities.filter(other => other.species === e.species && other !== e).map(other => ({
      id: other.objectId, length: by[other.entityId]["regression:length"].effectiveValue,
      weight: by[other.entityId]["LWR:weight"].effectiveValue
    })).filter(other => other.weight != null);
    const active = { id: e.objectId, baseline: e.lengthMm, baselineWeight: e.weightG, length: tl.effectiveValue, weight: w.effectiveValue };
    paintChart("Length–weight relationship", `${model.commonName} · ${e.range.minMm}–${e.range.maxMm} mm`, charts.lengthWeight(model, active, records),
      '<div class="chartLegend"><span><i class="chartAccent">■</i>Supported length range</span><span>○ Other estimates or baseline</span><span><i class="chartWarning">┆</i>Length with no valid weight</span></div>');
    const steps = [
      ["frame", "Frame", "Frame where this fish was detected", `This fish was measured in frame ${e.detection.frameIndex} at ${num(e.detection.timeS, 2)} s. The boxes show saved detections.`],
      ["pixel", "Pixels", "Pixels measured across the fish’s outline", "This is the longest distance across the fish’s outline, measured in pixels."],
      ["length", "Length", "Length in millimetres", s.scale === "on" ? `${num(e.pxLength)} px × ${num(ratio, 4)} mm/px = ${lengthText(tl.effectiveValue)}. The default scale compares pixel and recorded lengths from this camera.` : "Turn on the camera scale to convert pixels to millimetres."],
      ["weight", "Weight", "Weight estimated from the fish’s length", "The formula uses the fish’s length and species to estimate its weight."]
    ];
    const step = steps.find(x => x[0] === s.step);
    const allWeights = s.snapshot.evaluation.observations.filter(o => o.evidenceSource === "LWR");
    const changes = allWeights.map(o => {
      const before = s.previous?.get(o.id);
      if (before && before.status !== o.status) return { row: o, label: o.status === "accepted" ? "Restored" : "Newly unavailable" };
      if (!before || before.status === o.status) return { row: o, label: o.status === "accepted" ?
        before && Math.abs(before.value - o.effectiveValue) > 0.0001 ? "Changed" : "Still usable" : "Already unavailable" };
    });
    const impacted = changes.filter(x => ["Restored", "Newly unavailable", "Changed"].includes(x.label));
    const keptWeight = impacted.filter(change => change.label === "Changed").length;
    const lostWeight = impacted.filter(change => change.label === "Newly unavailable").length;
    const restoredWeight = impacted.filter(change => change.label === "Restored").length;
    const impactSummary = [lostWeight && `${lostWeight} became unavailable`, restoredWeight && `${restoredWeight} restored`, keptWeight && `${keptWeight} changed value`].filter(Boolean).join(" · ");
    const selectedChange = old?.value == null && !valid ? "This fish’s weight was already unavailable." :
      `Selected estimate: ${old?.value == null ? "Unavailable" : weightText(old.value)} → ${valid ? weightText(w.effectiveValue) : "Unavailable"}.`;
    paintVerify(`
      <div class="resultHeader"><div><div class="resultName">#${esc(e.objectId)} · ${esc(model.commonName)} · estimated weight at ${num(e.detection.timeS, 2)} s</div>
        <div class="resultNumber ${valid ? "" : "badResult"}">${valid ? weightText(w.effectiveValue) : "Unavailable"}</div></div></div>
      <p class="statusText ${valid ? "" : "changed"}">${esc(description)}</p>
      <dl class="resultGrid"><div><dt>Length in the image</dt><dd>${num(e.pxLength)} px</dd></div><div><dt>${s.offset ? "Simulated length" : "Total length"}</dt><dd>${tl.effectiveValue == null ? "Unavailable" : lengthText(tl.effectiveValue)}</dd></div></dl>
      <section class="resultExplanation" aria-labelledby="mainWhy"><h3 id="mainWhy">How was it calculated?</h3>
        <div class="measureChain measureSteps" role="group" aria-label="Measurement steps">${steps.map(([id, name, label]) =>
          `<button class="miniBtn ${id === s.step ? "on" : ""}" data-step="${id}" data-focus="step-${id}" aria-label="${label}" aria-pressed="${id === s.step}">${name}</button>`).join("")}</div>
        <p class="stepText">${esc(step[3])}</p>
        ${s.step === "weight" ? `<div class="mathFormula" role="math" aria-label="Estimated weight in grams equals ${e.formula.a} multiplied by total length in centimetres to the power of ${e.formula.b}"><span class="formulaWeight">W</span><span class="formulaEquals">=</span><span class="formulaCoefficient">${e.formula.a}</span><span class="formulaTimes">×</span><span class="formulaLength"><span>Total length (cm)</span><sup>${e.formula.b}</sup></span>${valid ? `<span class="formulaResult">${weightText(w.effectiveValue)}</span>` : ""}</div><p class="hint">FishBase estimates weight in grams from length in centimetres. The shaded band spans ${model.n} FishVIS length observations for this species. The clip has no scale weights.</p>` : ""}
        <div class="inlineActions"><button class="miniBtn" data-fish="${esc(e.objectId)}" data-focus="frame">Go to measurement frame</button>
          <a href="${esc(e.evidence.full)}" target="_blank" rel="noopener">View saved frame</a></div>
      </section>
      <section class="resultExplanation" aria-labelledby="fishChanges"><h3 id="fishChanges">Why did it change?</h3>
        ${s.previous ? `<p>${selectedChange}</p>
          <p>${impactSummary || "No weights changed."} ${s.scale === "off" ? "Detections and pixel lengths remain available." : ""}</p>` :
          "<p>Try changing or withdrawing the scale to compare results.</p>"}
      </section>
      <div class="inlineActions"><button class="miniBtn" data-what-if="fvOffset">What if?</button><button class="miniBtn" data-audit="FishVIS" data-record="${esc(w.id)}">Audit record</button></div>`);
  }
  function changeFishvisScale(scale, offset, dragging = false) {
    const s = state.scenes.fishvis;
    if (!s.loaded || (s.scale === scale && s.offset === offset)) return;
    const before = s.scrubOrigin || new Map(s.snapshot.evaluation.observations.map(row => [row.id, { status: row.status, value: row.effectiveValue }]));
    s.previous = before;
    s.scrubOrigin = dragging ? before : null;
    s.scale = scale;
    s.offset = offset;
    s.mode = scale === "on" && offset !== 0 ? "simulation" : "cached";
    buildFishvisSnapshot();
    renderFishvis();
    refreshLedger();
    paintMode();
  }
  const challenge = [
    "Find fish #21’s 270.7 g estimate. It needs a camera scale, a supported species and a length within the formula’s range.",
    "Set the scale adjustment to +5%. Read the message below the scale switch to see why the estimate is withheld.",
    "Reset the adjustment to 0%, then switch the camera scale off. Check the message below the switch for what the camera still measures.",
    "Switch the scale back on and select fish #25. Check why its weight is still unavailable. For a different dataset with measured weights, compare estimates with scale readings."
  ];
  function renderGuide() {
    const { guide } = state.scenes.fishvis;
    $("#fvGuideStart").textContent = guide < 0 ? "Start challenge" : "Exit challenge";
    const prompt = $("#fvGuidePrompt");
    const message = guide < 0 ? "What would make this fish’s estimate unusable?" : challenge[guide];
    if (prompt.textContent !== message) prompt.textContent = message;
    $("#fvGuideNav").hidden = guide < 0;
    $("#fvGuideProgress").textContent = `${guide + 1} of ${challenge.length}`;
    $("#fvGuideBack").disabled = guide <= 0;
    $("#fvGuideNext").textContent = guide === challenge.length - 1 ? "Finish" : "Next";
  }

  /* ---------------------------------------------------------------- GRIIDC */
  function loadGriidc() {
    const s = state.scenes.griidc;
    if (s.loaded) return;
    if (!s.init) s.init = Promise.all([
        loadJSON(state.entry.assets.griidcScene),
        loadJSON(state.entry.assets.griidcCounts),
        state.entry.assets.griidcTracks ? loadJSON(state.entry.assets.griidcTracks).catch(() => null) : Promise.resolve(null)
    ]).then(([scene, counts, tracks]) => {
      s.scene = scene; s.counts = counts; s.tracks = tracks; s.loaded = true; s.error = null;
      s.end = counts.frames.length - 1;
      $("#gWindow").disabled = false;
      $("#gTrackSelect").innerHTML = '<option value="">No track selected</option>' +
        counts.tracks.map(track => `<option value="${esc(track.trackId)}">Track #${esc(track.trackId)} · ${track.times.length} sampled frames</option>`).join("");
      buildGriidcSnapshot();
      renderGriidc();
    }).catch(e => { s.init = null; s.error = e; sceneError("griidc", e); });
    return s.init;
  }
  function ensureCountVideo() {
    const v = $("#griidcVideo");
    if (!v.getAttribute("src")) {
      v.poster = state.entry.assets.griidcPoster;
      v.src = state.entry.assets.griidcPlayback || state.entry.assets.griidcVideo;
    }
  }
  function griidcCtx() {
    const h = state.entry.assetHashes.griidc || {};
    return {
      dataset: "GRIIDC", dataset_version: "GRIIDC mahi-mahi sample",
      dataset_doi: "10.7266/P99AAVCN", split: null, mode: state.scenes.griidc.mode,
      policy_version: state.entry.contractPolicyVersion,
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
    for (const [index, f] of c.frames.entries()) {
      out.push({
        id: `frame:${f.analysisFrame}`, entityId: "pool", observationType: "count", evidenceSource: "detection",
        value: f.count, unit: "fish", method: c.runId, methodVersion: "count-v2",
        frameIndex: f.analysisFrame, timeS: f.demoTimeS, trackIds: f.trackIds, bbox: null,
        facts: { detectionValid: true },
        dedupeKey: `${c.runId}|GRIIDC|griidc-mahi-15s|${f.analysisFrame}|${f.count}`,
        evidenceRef: `${state.entry.assets.griidcCounts}#frames[${index}]`
      });
    }
    out.push({
      id: "unique", entityId: "pool", observationType: "count", evidenceSource: "detection",
      value: null, unit: "fish", uniqueCount: true, method: c.runId, methodVersion: "count-v2",
      facts: { detectionValid: true, identityResolved: false },
      dedupeKey: `${c.runId}|GRIIDC|griidc-mahi-15s|unique`,
      evidenceRef: `${state.entry.assets.griidcCounts}#stats.uniqueCount`
    });
    return out;
  }
  function buildGriidcSnapshot() {
    const s = state.scenes.griidc;
    s.snapshot = L.makeSnapshot({
      scene: "GRIIDC", run_id: s.counts.runId, mode: s.mode, policy: "count_only",
      prefix: "griidc", observations: griidcObservations(), ctx: griidcCtx()
    });
  }
  function renderGriidc(seek = true) {
    const s = state.scenes.griidc;
    if (!s.loaded || !s.snapshot) return;
    const frames = s.counts.frames;
    const select = $("#gFrame");
    if (select) {
      select.innerHTML = frames.map((f, i) =>
        `<option value="${i}">frame ${i} · ${num(f.demoTimeS, 0)} s · ${f.count} fish</option>`).join("");
      select.value = String(s.frame);
    }
    const range = $("#gFrameRange");
    if (range) { range.max = String(frames.length - 1); range.value = String(s.frame); }
    const frameLabel = $("#gFrameLabel");
    if (frameLabel) frameLabel.textContent = "Frame " + s.frame;
    const last = frames.length - 1;
    $("#gFrameValue").textContent = frames[s.frame].demoTimeS + " s";
    $("#gFrameCount").textContent = String(frames[s.frame].count);
    $("#gFramePrev").setAttribute("aria-disabled", String(s.frame === 0));
    $("#gFrameNext").setAttribute("aria-disabled", String(s.frame === last));
    $("#gFrameOutside").hidden = s.frame >= s.start && s.frame <= s.end;
    $$("[data-gframe]").forEach(b => b.classList.toggle("on", s.frame === +b.dataset.gframe));
    const gb = $("#gBoxes"); if (gb) gb.checked = s.showBoxes;
    for (const [kind, index] of [["Start", s.start], ["End", s.end]]) {
      const input = $("#gWindow" + kind), seconds = frames[index].demoTimeS;
      input.max = String(last);
      input.value = String(index);
      input.setAttribute("aria-valuetext", `${seconds} ${seconds === 1 ? "second" : "seconds"}`);
      $("#g" + kind + "Time").textContent = seconds + " s";
      input.parentElement.style.setProperty("--" + kind.toLowerCase(), (last ? 100 * index / last : 0) + "%");
    }
    $("#gTrackSelect").value = s.highlightTrack == null ? "" : String(s.highlightTrack);
    if (state.tab === "griidc") {
      if (seek) seekGriidc();
      renderCountWorkspace();
    }
    updateCtrlTag();
  }
  let griidcRaf = null;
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
    if (!v || !c || !v.videoWidth || !c.clientWidth) return;
    const rect = contentRect(v, c);
    const t = v.currentTime || 0;
    const audited = s.counts.frames.find(f => Math.abs(f.demoTimeS - t) < 0.025);
    let boxes = [];
    if (s.showBoxes) {
      if (audited) boxes = audited.boxes || [];
      else if (s.tracks && s.tracks.framesData && s.tracks.framesData.length) {
        const idx = Math.max(0, Math.min(s.tracks.framesData.length - 1, Math.round(t * s.tracks.fps)));
        const tf = s.tracks.framesData[idx];
        boxes = (tf.boxes || []).map(b => ({ bbox: b.bbox, trackId: b.trackId }));
      }
    }
    const timeEl = $("#gTime");
    if (timeEl) {
      let f = s.counts.frames[0];
      for (const x of s.counts.frames) if (Math.abs(x.demoTimeS - t) < Math.abs(f.demoTimeS - t)) f = x;
      timeEl.textContent = `nearest count frame: ${num(f.demoTimeS, 0)} s (analysis ${f.analysisFrame}, ${f.count} fish) · video ${num(t, 1)} s`;
    }
    const styled = boxes.map(b => {
      const hot = s.highlightTrack != null && b.trackId === s.highlightTrack;
      return {
        bbox: b.bbox,
        label: hot ? "T" + b.trackId : null,
        color: COLORS.detected,
        outline: hot,
        selected: hot
      };
    }).sort((a, b) => Number(a.selected) - Number(b.selected));
    drawBoxes(c, styled, rect, { color: COLORS.detected });
  }
  function setGriidcFrame(value) {
    const s = state.scenes.griidc;
    const n = s.counts ? s.counts.frames.length : 15;
    s.frame = Math.max(0, Math.min(n - 1, Math.round(Number(value) || 0)));
    if (s.loaded) {
      $("#griidcVideo").pause();
      renderGriidc();
    }
  }
  function setCountBound(bound, value) {
    const s = state.scenes.griidc;
    if (!s.loaded) return;
    const next = bound === "start" ? Math.min(value, s.end) : Math.max(value, s.start);
    // Restore the thumb if a drag or key press tried to cross the other bound.
    if (s[bound] === next) {
      $("#gWindow" + (bound === "start" ? "Start" : "End")).value = String(next);
      return;
    }
    s[bound] = next;
    renderGriidc(false);
  }
  function setGriidcTrack(track) {
    const s = state.scenes.griidc;
    s.highlightTrack = track !== "" && track != null && s.counts?.tracks.some(item => item.trackId === Number(track)) ? Number(track) : null;
    if (s.loaded) { renderGriidc(false); drawGriidcOverlay(); }
  }
  function renderCountFrequency(s, selectedFrames) {
    const list = $("#gFrequency");
    const range = s.start + "-" + s.end;
    // Keep the focused button and the pointer target stable while stepping or playing.
    if (list.dataset.range !== range) {
      const groups = new Map();
      selectedFrames.forEach(({count}, i) => {
        if (!groups.has(count)) groups.set(count, []);
        groups.get(count).push(s.start + i);
      });
      const peak = Math.max(...Array.from(groups.values(), indices => indices.length));
      list.replaceChildren(...Array.from(groups.keys()).sort((a, b) => a - b).map(count => {
        const indices = groups.get(count);
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.frequency = count;
        button.style.setProperty("--frequency", (indices.length / peak * 100) + "%");
        button.innerHTML = `<span>${count} fish</span><i aria-hidden="true"></i><span>${indices.length} ${indices.length === 1 ? "frame" : "frames"}</span>`;
        button.onclick = () => setGriidcFrame(indices.find(i => i > s.frame) ?? indices[0]);
        return button;
      }));
      list.dataset.range = range;
    }
    const current = selectedFrames[s.frame - s.start]?.count;
    for (const button of list.children) {
      button.setAttribute("aria-current", String(+button.dataset.frequency === current));
    }
  }
  function renderCountWorkspace() {
    const s = state.scenes.griidc, frames = s.counts.frames;
    const selected = frames[s.frame];
    const selectedFrames = frames.slice(s.start, s.end + 1);
    renderCountFrequency(s, selectedFrames);
    const values = selectedFrames.map(f => f.count).sort((a, b) => a - b);
    const center = (values.length - 1) / 2;
    const median = (values[Math.floor(center)] + values[Math.ceil(center)]) / 2;
    const lowest = values[0], highest = values.at(-1);
    const singleCount = lowest === highest;
    $("#gSampleCount").textContent = `${values.length} sampled ${values.length === 1 ? "frame" : "frames"}`;
    $("#gMedian").textContent = String(median);
    $("#gCountLowestLabel").textContent = values.length === 1 ? "Only sampled frame" : singleCount ? "First of tied frames" : "Fewest fish";
    $("#gCountHighest").hidden = singleCount;
    $("#gCountJumpHint").hidden = singleCount || (lowest !== values[1] && highest !== values.at(-2));
    for (const [buttonId, count] of [["#gCountLowest", lowest], ["#gCountHighest", highest]]) {
      const frame = selectedFrames.findIndex(f => f.count === count) + s.start;
      const button = $(buttonId);
      button.dataset.countFrame = String(frame);
      button.querySelector("strong").textContent = `${count} fish · ${frames[frame].demoTimeS} s`;
    }
    const samples = s.highlightTrack == null ? [] : frames.flatMap((f, i) => f.trackIds.includes(s.highlightTrack) ? [i] : []);
    const duration = frames.at(-1).demoTimeS + 1;
    paintChart("Fish detections in sampled frames", `${frames[s.start].demoTimeS}–${frames[s.end].demoTimeS} s · ${values.length} selected ${values.length === 1 ? "frame" : "frames"}`,
      charts.countScatter(frames, s.frame, s.start, s.end, s.highlightTrack, { duration, windows: Math.ceil(duration / 3) }),
      `<div class="chartLegend">${charts.countScatterLegend(s.highlightTrack)}</div>
      <p class="chartHint" id="countPlotHint">Select a dot to jump to its frame. The line joins 3-second means and whiskers show the count range.${s.highlightTrack != null ? ` Track #${s.highlightTrack} appears in ${samples.length} of ${frames.length} sampled frames.` : ""}</p>`);
    paintVerify(`
      <div class="resultHeader"><div><div class="resultName">Video frame at ${selected.demoTimeS} s</div><div class="resultNumber">${selected.count} <span>detections</span></div></div>
        <button class="miniBtn" data-explain="mainWhy" aria-controls="mainWhy" data-focus="why">Why?</button></div>
      <dl class="resultGrid"><div><dt>Window median (${values.length} ${values.length === 1 ? "sample" : "samples"})</dt><dd>${median}</dd></div><div><dt>Pool inventory</dt><dd>${s.counts.inventory.count} fish</dd></div></dl>
      <p class="hint">One fish can appear in several frames.</p>
      <section class="resultExplanation" tabindex="-1" id="mainWhy"><h3>How were they counted?</h3>
        <p>Each dot counts detections in one frame, sampled once per second. The pool inventory is for the whole clip.</p>
        <p><strong>Median · ${median}</strong> — ${values.length === 1 ? "The range contains just one count." : values.length % 2 ? "This is the middle count after sorting." : `The two middle counts are ${values[Math.floor(center)]} and ${values[Math.ceil(center)]}. Their average is ${median}.`}</p>
        <button class="miniBtn" data-audit="GRIIDC" data-record="frame:${selected.analysisFrame}">Audit frame count</button>
      </section>
      <section class="resultExplanation" tabindex="-1" id="countIdentity"><h3>Unique fish count · unavailable</h3>
        <p>We can’t always match fish that disappear and reappear.</p>
        ${samples.length ? `<p>Track #${s.highlightTrack} appears at ${samples.map(i => frames[i].demoTimeS + " s").join(", ")}.</p>` : ""}
        <button class="miniBtn" data-audit="GRIIDC" data-record="unique">Audit unique count</button>
      </section>`);
  }

  /* ---------------------------------------------------------------- ledger */
  function refreshLedger() {
    const snaps = [state.scenes.fdwe.snapshot, state.scenes.fishvis.snapshot, state.scenes.griidc.snapshot].filter(Boolean);
    if (!snaps.length) return;
    state.ledger.snapshot = L.combine(snaps);
    if (state.ledger.selected && !findRecordByKey(state.ledger.selected)) state.ledger.selected = null;
    paintLedger();
  }
  function recordKey(record) {
    return record.scene + "|" + record.observation_id;
  }
  function findRecordByKey(key) {
    return state.ledger.snapshot?.records.find(record => recordKey(record) === key);
  }
  function effectiveLedgerFilters() {
    return { ...state.ledger.filters, ...state.ledger.scope };
  }
  function syncLedgerFilterInputs() {
    const f = state.ledger.filters;
    const map = [["#ledgerScene", "scene"], ["#ledgerSource", "source"], ["#ledgerType", "type"], ["#ledgerStatus", "status"]];
    map.forEach(([selector, key]) => { $(selector).value = f[key] || ""; });
  }
  function setLedgerFilters(next) {
    state.ledger.filters = Object.assign({ scene: "", source: "", type: "", status: "" }, next || {});
    syncLedgerFilterInputs();
    paintLedger();
  }
  function ledgerObject(r) {
    if (r.scene === "FDWE") {
      const photo = photoName(r.asset_id.split("/").pop());
      const matchedId = r.source === "measured" ? r.entity_id : r.reference_id;
      return `${photo} · ${matchedId ? "Fish #" + matchedId.split(":").pop() : "Unmatched prediction P" + r.observation_id.split(":").pop()}`;
    }
    if (r.scene === "FishVIS") {
      const ent = state.scenes.fishvis.entities?.entities.find(e => e.entityId === r.entity_id);
      return ent ? `Fish #${ent.objectId}` : "Fish measurement";
    }
    if (r.scene === "GRIIDC") return r.time_s == null ? "Underwater clip" : `${num(r.time_s, 0)} s`;
    return r.dataset;
  }
  function ledgerField(r) {
    if (r.scene === "FDWE") return r.source === "measured" ? "Weighed" : "Estimated";
    if (r.scene === "GRIIDC") return r.observation_id === "unique" ? "Unique fish" : "Detections";
    if (r.scene === "FishVIS") return ({ det: "Detection", px: "Pixels", tl: "Length", w: "Estimated weight" })[r.observation_id.split(":")[0]] || human(r.type);
    return human(r.type);
  }
  function ledgerStatus(r) {
    if (r.status === "accepted") {
      if (r.mode === "scale_simulation" && (r.source === "regression" || r.source === "LWR")) return "Simulated";
      return "Available";
    }
    const missing = r.reasons.some(code => /_missing$|^dependency_rejected$|^identity_unresolved$/.test(code));
    if (missing || r.status === "unavailable") return "Unavailable";
    return "Withheld";
  }
  function reasonOf(r) {
    if (r.status !== "accepted") {
      if (r.scene === "FishVIS" && r.type === "weight" && r.reasons.includes("dependency_rejected")) return "Needs a physical length";
      if (r.reasons.includes("scale_missing")) return "Calibration missing";
      if (r.scene === "FishVIS" && r.reasons.includes("length_out_of_range")) {
        const fish = state.scenes.fishvis.entities?.entities.find(entity => entity.entityId === r.entity_id);
        const length = state.scenes.fishvis.snapshot?.records.find(row => row.entity_id === r.entity_id && row.unit === "mm")?.value;
        if (fish && length != null) return length > fish.range.maxMm ? `Above the ${fish.range.maxMm} mm limit` : `Below the ${fish.range.minMm} mm limit`;
      }
      return [...new Set(r.reasons.map(code => code === "edge_margin_below_threshold" ? "Too close to the edge" : resultReason(code)))].join(" · ") ||
        "Required evidence is unavailable";
    }
    if (r.source === "measured") return "Recorded scale reading";
    if (r.source === "LWR") return "FishBase length–weight formula";
    if (r.source === "regression") return r.type === "length" ? "Pixels converted using calibration" : "Direct estimate from the photo";
    if (r.unit === "px") return "Measured from the image outline";
    return r.scene === "GRIIDC" ? "Detections in one sampled frame" : "Recorded detection frame";
  }
  function ledgerValue(r) {
    if (r.value == null) return "—";
    if (r.scene === "FishVIS" && r.type === "count") return `Frame ${r.frame_index}`;
    if (r.scene === "GRIIDC") return num(r.value, 0) + (r.observation_id === "unique" ? " fish" : " detections");
    return num(r.value) + (r.unit ? " " + r.unit : "");
  }
  function ledgerScopeLabel() {
    const s = state.ledger;
    if (s.scope) return s.scopeLabel;
    const photo = state.scenes.fdwe.sample;
    return "Current records from loaded examples" + (photo ? ` · FDWE ${photoName(photo.imageId)}` : "");
  }
  function paintLedger() {
    const s = state.ledger;
    const table = $("#ledgerTable");
    const filters = effectiveLedgerFilters();
    $("#ledgerHeading").textContent = s.scope ? ledgerScopeLabel() : "Ledger";
    $("#ledgerScope").textContent = s.scope ? "" : ledgerScopeLabel();
    $("#ledgerScope").hidden = Boolean(s.scope);
    $("#ledgerAllRecords").hidden = !s.scope;
    $("#ledgerFilters").hidden = Boolean(s.scope);

    const rows = s.snapshot ? L.visibleRows(s.snapshot, filters) : [];
    const all = s.snapshot ? L.visibleRows(s.snapshot, { ...filters, status: "" }) : [];
    $("#pillAll").textContent = all.length;
    $("#pillValid").textContent = all.filter(r => r.status === "accepted").length;
    $("#pillRevoked").textContent = all.filter(r => r.status === "rejected").length;
    $$("#ledgerPills button").forEach(b => {
      const active = b.dataset.status === s.filters.status;
      b.classList.toggle("on", active);
      b.setAttribute("aria-pressed", active);
    });

    const body = rows.map(r => {
      const key = recordKey(r);
      const valid = r.status === "accepted";
      const label = s.scope ? ledgerField(r) : ledgerObject(r) + " · " + ledgerField(r);
      return `<tr class="row${key === s.selected ? " sel" : ""}" data-obs="${esc(key)}" data-status="${esc(r.status)}">
        <th scope="row" class="idCell"><button type="button" class="ledgerRowButton" aria-pressed="${key === s.selected}">${esc(label)}</button></th>
        <td class="valCell">${esc(ledgerValue(r))}</td>
        <td><span class="statusBadge ${valid ? "valid" : "revoked"}">${ledgerStatus(r)}</span></td>
        <td class="reasonCell ${valid ? "" : "revoked"}">${esc(reasonOf(r))}</td>
      </tr>`;
    }).join("");
    table.innerHTML = `<colgroup><col class="c1"><col class="c2"><col class="c3"><col class="c4"></colgroup>
      <thead><tr><th scope="col">Record</th><th scope="col">Current value</th><th scope="col">Status</th><th scope="col">Source or reason</th></tr></thead>
      <tbody>${body || '<tr><td colspan="4">No records in this view.</td></tr>'}</tbody>`;
    $$("#ledgerTable tr[data-obs]").forEach(tr => {
      tr.onclick = () => selectLedgerRecord(tr.dataset.obs, ".ledgerRowButton");
    });
    $("#ledgerNote").textContent = `${rows.length} of ${all.length} records shown · Export uses this view`;
    $("#ledgerJson").disabled = $("#ledgerCsv").disabled = !s.snapshot;
    renderLedgerDrawer(rows.find(r => recordKey(r) === s.selected));
  }
  function normalizeChecks(c) {
    if (!c) return [];
    if (Array.isArray(c)) return c.map(x => ({ key: x.key || x.id || x.name || "check", ok: x.ok !== false, value: x.value }));
    return Object.entries(c).map(([k, v]) => {
      if (v && typeof v === "object") return { key: k, ok: v.ok !== false && v.value !== false, value: v.value };
      return { key: k, ok: !!v, value: v };
    });
  }
  function fmtMeta(v) {
    if (v == null) return "<em>null</em>";
    if (typeof v === "object") return esc(JSON.stringify(v));
    return esc(String(v));
  }
  function technicalLedgerDetails(rec) {
    const scene = state.scenes[rec.scene.toLowerCase()];
    const raw = scene?.snapshot?.evaluation.observations.find(row => row.id === rec.observation_id);
    const checks = normalizeChecks(rec.checks).filter(check => check.key !== "value");
    const fdweChecks = {
      detectorScore: ["Detection score", "minDetectorScore"], speciesProb: ["Species score", "minSpeciesProb"],
      edgeMarginPx: ["Distance to the edge (px)", "minEdgeMarginPx"], sharpness: ["Whole-image sharpness", "minSharpness"]
    };
    const checksMarkup = checks.map(check => {
      const rule = rec.scene === "FDWE" ? fdweChecks[check.key] : null;
      const limit = rule ? C.POLICIES[rec.policy_id]?.[rule[1]] : null;
      const ok = limit != null ? check.value >= limit : check.ok;
      const label = rule?.[0] || check.key.replace(/([a-z])([A-Z])/g, "$1 $2");
      const details = limit != null ? ` (minimum ${num(limit, 3)})` : "";
      const value = check.value == null ? "" : " · " + (typeof check.value === "number" ? num(check.value, 3) : check.value);
      return `<span class="check ${ok ? "ok" : "fail"}">${ok ? "Pass" : "Fail"} · ${esc(label + value + details)}</span>`;
    }).join("");
    const candidate = rec.status !== "accepted" && rec.scene === "FDWE" && rec.source === "regression" ? raw?.value : null;
    const meta = L.FIELDS.filter(f => f !== "depends_on" && f !== "checks")
      .map(f => `<div class="k">${esc(f)}</div><div class="v">${fmtMeta(rec[f])}</div>`).join("");
    return `${candidate == null ? "" : `<p class="hint">Candidate estimate for review · ${weightText(candidate)}</p>`}
      ${rec.reasons.length ? `<p class="hint">${esc(rec.reasons.join(" · "))}</p>` : ""}
      <div class="checkList">${checksMarkup}</div><div class="metaGrid">${meta}</div>`;
  }
  function renderLedgerDrawer(rec) {
    const body = $("#ledgerDrawerBody");
    if (!rec) {
      body.innerHTML = '<div class="drawerEmpty">Select a record to check its source.</div>';
      return;
    }
    const technical = state.ledger.technical;
    const deps = rec.depends_on.map(id => findRecordByKey(rec.scene + "|" + id)).filter(Boolean);
    const fdweReference = rec.scene === "FDWE" && rec.reference_id && state.ledger.snapshot.records.find(row =>
      row.scene === rec.scene && row.asset_id === rec.asset_id && row.source === "measured" && row.entity_id === rec.reference_id);
    const original = rec.scene === "FishVIS" && state.scenes.fishvis.entities?.entities.find(fish => fish.entityId === rec.entity_id)?.evidence.full;
    const detail = rec.scene === "GRIIDC" && rec.observation_id === "unique" ? "No unique count was calculated. Fish identities could not be confirmed across frames." :
      rec.scene === "FDWE" && rec.source === "regression" ? `${reasonOf(rec)}. Checks use the photo and prediction scores. Difference is estimated minus weighed.` : reasonOf(rec);
    body.innerHTML = `
      <div class="drawerTop"><strong>${esc(ledgerField(rec))}</strong><span class="statusBadge ${rec.status === "accepted" ? "valid" : "revoked"}">${ledgerStatus(rec)}</span></div>
      <div class="chartButtons ledgerDetailTabs" role="group" aria-label="Record detail view">
        <button class="miniBtn" data-ledger-detail="record" aria-pressed="${!technical}">Record</button>
        <button class="miniBtn" data-ledger-detail="technical" aria-pressed="${Boolean(technical)}">Technical details</button>
      </div>
      ${technical ? technicalLedgerDetails(rec) : `
        <p class="hint">${esc(detail)}</p>
        <p class="hint">${esc(rec.dataset_version)} · ${esc(ledgerObject(rec))}</p>
        <div class="chartButtons"><button class="miniBtn" id="ledgerSourceButton">View source</button>
          ${original ? `<a href="${esc(original)}" target="_blank" rel="noopener">Original frame</a>` : ""}</div>
        ${deps.length ? `<div class="dsTitle">Uses</div><div class="depRow">${deps.map(dep =>
          `<button class="depChip" data-dep="${esc(dep.observation_id)}">${esc(ledgerField(dep))}</button>`).join("")}</div>` : ""}
        ${fdweReference ? `<div class="dsTitle">Independent reference</div><button class="depChip" data-dep="${esc(fdweReference.observation_id)}">Weighed</button>` : ""}`}`;
    $("#ledgerSourceButton")?.addEventListener("click", () => sourceFromRecord(rec));
    $$("[data-ledger-detail]").forEach(button => button.onclick = () => {
      state.ledger.technical = button.dataset.ledgerDetail === "technical";
      renderLedgerDrawer(rec);
      $(`[data-ledger-detail="${button.dataset.ledgerDetail}"]`).focus({ preventScroll: true });
    });
    $$("#ledgerDrawerBody [data-dep]").forEach(button => button.onclick = () => {
      const key = rec.scene + "|" + button.dataset.dep;
      const target = findRecordByKey(key);
      if (!target) return;
      if (!L.visibleRows(state.ledger.snapshot, effectiveLedgerFilters()).includes(target)) {
        state.ledger.filters = { scene: "", source: "", type: "", status: "" };
        syncLedgerFilterInputs();
      }
      selectLedgerRecord(key, ".ledgerRowButton");
    });
  }
  function selectLedgerRecord(key, selector) {
    state.ledger.selected = key;
    state.ledger.technical = false;
    const wrap = $("#ledgerTableWrap");
    const top = wrap.scrollTop;
    paintLedger();
    wrap.scrollTop = top;
    if (!selector) return;
    const button = $$("#ledgerTable tr[data-obs]").find(row => row.dataset.obs === key)?.querySelector(selector);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function showLedger() {
    $("#ledger").scrollIntoView({ block: "start" });
    $("#ledgerHeading").focus({ preventScroll: true });
  }
  function openLedger(scene, observationId) {
    const s = state.ledger;
    const rec = scene && findRecordByKey(scene + "|" + observationId);
    s.returnTab = state.tab;
    s.scope = null;
    s.scopeLabel = "";
    s.selected = null;
    s.technical = false;
    $("#fvVideo").pause();
    $("#griidcVideo").pause();
    if (rec) {
      s.scope = rec.scene === "GRIIDC" ? { scene, asset_id: rec.asset_id, ...(rec.frame_index == null
        ? { observation_id: rec.observation_id } : { frame_index: rec.frame_index }) } :
        { scene, asset_id: rec.asset_id, entity_id: rec.entity_id };
      s.scopeLabel = ledgerObject(rec) + (scene === "FishVIS" ? " · Measurement record" : scene === "FDWE" ? " · Weight record" : " · Count record");
      s.selected = recordKey(rec);
    }
    setLedgerFilters();
    $("#ledgerTableWrap").scrollTop = 0;
    if (location.hash !== "#ledger") history.pushState(null, "", "#ledger");
    showLedger();
  }
  async function sourceFromRecord(record) {
    const scene = record.scene.toLowerCase();
    state.ledger.scope = null;
    state.ledger.selected = null;
    state.ledger.technical = false;
    setLedgerFilters();
    await navigateTo(scene);
    if (scene === "fishvis") {
      const s = state.scenes.fishvis;
      const entity = s.entities?.entities.find(e => e.entityId === record.entity_id);
      if (entity) {
        s.step = { det: "frame", px: "pixel", tl: "length", w: "weight" }[record.observation_id.split(":")[0]] || "frame";
        selectFishvisEntity(entity.objectId);
      }
    } else if (scene === "griidc") {
      const index = state.scenes.griidc.counts?.frames.findIndex(x => x.analysisFrame === record.frame_index);
      if (index >= 0) setGriidcFrame(index);
    } else {
      const photo = record.asset_id.split("/").pop();
      if (state.scenes.fdwe.sample?.imageId === photo) selectWeightPoint(record.observation_id);
      else await changeFdweSample(photo, record.observation_id);
    }
    if (compactWorkspace.matches) $("#observe").scrollIntoView({ block: "start" });
    else window.scrollTo({ top: 0 });
    $({ fishvis: "#fvTimeRange", griidc: "#gFrameRange", fdwe: "#fdweSample" }[scene]).focus({ preventScroll: true });
  }
  function ledgerError(e) {
    const table = $("#ledgerTable");
    if (table) table.innerHTML = `<tbody><tr><td class="reasonBad">ledger unavailable: ${esc(e.message)}</td></tr></tbody>`;
    const jb = $("#ledgerJson"), cb = $("#ledgerCsv");
    if (jb) jb.disabled = true;
    if (cb) cb.disabled = true;
  }
  function ledgerDownload(kind) {
    const s = state.ledger;
    if (!s.snapshot) return;
    const filters = effectiveLedgerFilters();
    if (kind === "json") download(`fishledger-ledger-${s.snapshot.snapshot_id}.json`, JSON.stringify(L.exportJSON(s.snapshot, filters), null, 2), "application/json");
    else download(`fishledger-ledger-${s.snapshot.snapshot_id}.csv`, L.exportCSV(s.snapshot, filters), "text/csv");
  }

  /* ---------------------------------------------------------------- errors */
  function sceneError(scene, e) {
    const map = { fdwe: "#fdweError", fishvis: "#fvError", griidc: "#gError" };
    const el = $(map[scene]);
    if (!el) return;
    el.innerHTML = `<div class="errCard"><b>${esc(scene.toUpperCase())} could not load.</b> ${esc(e.message)}
      <div style="display:flex;gap:6px;margin-top:6px"><button class="miniBtn" data-retry="${scene}">Retry</button>
      <button class="miniBtn" data-back="${scene}">Return to the example</button></div></div>`;
    el.classList.add("show");
    $$(`[data-retry="${scene}"]`).forEach(b => b.onclick = () => { el.classList.remove("show"); retryScene(scene); });
    $$(`[data-back="${scene}"]`).forEach(b => b.onclick = () => { el.classList.remove("show"); resetDemo(); });
  }
  function retryScene(scene) {
    if (!state.entry) { boot(); return; }
    if (scene === "fdwe") {
      ensureFdwe().then(() => {
        const selected = state.scenes.fdwe.sampleId;
        if (selected) changeFdweSample(selected);
      });
      return;
    }
    if (scene === "fishvis") {
      Promise.resolve(loadFishvis()).then(() => {
        ensureFishvisVideo();
        if ($("#fvVideo").error) $("#fvVideo").load();
        renderFishvis(); seekFishvis(); refreshLedger();
      });
      return;
    }
    Promise.resolve(loadGriidc()).then(() => {
      ensureCountVideo();
      if ($("#griidcVideo").error) $("#griidcVideo").load();
      renderGriidc(); startGriidcLoop(); refreshLedger();
    });
  }

  /* ---------------------------------------------------------------- tabs */
  function updateCtrlTag() {
    const tag = $("#ctrlPolicyTag");
    if (!tag) return;
    const tab = state.tab;
    if (tab === "fdwe") tag.textContent = shortPolicy(state.scenes.fdwe.policy);
    else if (tab === "fishvis") tag.textContent = state.scenes.fishvis.scale === "on" ? "Scale on" : "Scale off";
    else tag.textContent = "Checked video frames";
  }
  function tabFromHash() {
    const hash = location.hash.slice(1);
    return Object.hasOwn(copy, hash) ? hash : hash === "ledger" ? state.tab : "fishvis";
  }
  function navigateTo(tab) {
    if (location.hash !== "#" + tab) history.pushState(null, "", "#" + tab);
    window.scrollTo({ top: 0 });
    return switchTab(tab);
  }
  const compactWorkspace = matchMedia("(max-width: 900px)");
  function placeResponsiveEvidence() {
    const isMeasurement = state.tab === "fishvis";
    if (!isMeasurement && state.tab !== "fdwe") return;
    const content = $(isMeasurement ? "#workChart" : "#fdwePractice");
    const destinations = isMeasurement ? ["#fvOutputs", "#fvExploreChart"] : ["#fdweChecks", "#ctrl-fdwe"];
    const destination = $(destinations[compactWorkspace.matches ? 0 : 1]);
    if (content.parentElement === destination) return;
    const focused = document.activeElement;
    destination.append(content);
    if (content.contains(focused)) focused.focus({ preventScroll: true });
  }

  async function switchTab(tab) {
    if (!Object.hasOwn(copy, tab)) return;
    const previous = state.tab;
    if (previous !== tab) {
      if (previous === "griidc") $("#griidcVideo").pause();
      if (previous === "fishvis") $("#fvVideo").pause();
      if (state.ledger.scope) {
        state.ledger.scope = null;
        state.ledger.selected = null;
        state.ledger.technical = false;
        setLedgerFilters();
      }
    }
    state.tab = tab;
    document.body.dataset.task = tab;
    const boxLegends = {
      available: ["overlayAvailable", tab === "fdwe" ? "Estimate" : "Weight estimate available"],
      withheld: ["overlayWithheld", tab === "fdwe" ? "Withheld" : "Weight estimate withheld"],
      detected: ["overlayDetected", "Detection only"],
      measured: ["overlayMeasured", "Scale reading"]
    };
    const legendKeys = { fishvis: ["available", "withheld", "detected"], fdwe: ["available", "withheld", "measured"], griidc: ["detected"] };
    $("#legend").innerHTML = legendKeys[tab].map(key => {
      const [swatch, label] = boxLegends[key];
      return `<span class="legendItem"><i class="legendSwatch ${swatch}"></i>${label}</span>`;
    }).join("") + (tab === "fdwe" ? '<span class="legendItem">P = unmatched prediction</span>' : "");
    $$("#tabs button").forEach(b => {
      b.classList.toggle("on", b.dataset.tab === tab);
      b.setAttribute("aria-pressed", b.dataset.tab === tab);
    });
    $$(".stageView").forEach(p => p.classList.toggle("on", p.id === "stage-" + tab));
    $("#fvOutputs").hidden = tab !== "fishvis";
    $("#fdweChecks").hidden = tab !== "fdwe";
    $("#fdweSpeciesFilter").hidden = tab !== "fdwe";
    if (tab !== "fishvis") $("#fdweChecks").before($("#workChart"));
    placeResponsiveEvidence();
    $$(".toolSet").forEach(p => p.classList.toggle("on", p.id === "tools-" + tab));
    $$(".ctrlView").forEach(p => p.classList.toggle("on", p.id === "ctrl-" + tab));
    ["#workspaceDataset", "#workspaceHeading", "#workspaceDescription", "#mediaLabel", "#verifyLabel"].forEach((selector, i) => {
      $(selector).textContent = copy[tab][i];
    });
    $("#analyzeOwn").href = `./upload.html?from=${tab}`;
    updateCtrlTag();
    paintMode();
    if (!state.entry) return;
    if (!state.scenes[tab].loaded) {
      paintChart("Loading results", "", '<p class="chartHint">Loading saved measurements…</p>');
      paintVerify("<p>Loading evidence…</p>");
    }
    if (tab === "fdwe") {
      await ensureFdwe();
      if (tab !== state.tab || !state.fdweIndex) return;
      renderFdwe();
      loadWeightGallery();
      loadFdweDevelopment();
    } else if (tab === "fishvis") {
      await loadFishvis();
      if (tab !== state.tab) return;
      ensureFishvisVideo();
      renderFishvis();
      if (previous === tab && !$("#fvVideo").currentTime) seekFishvis();
    } else {
      await loadGriidc();
      if (tab !== state.tab) return;
      ensureCountVideo();
      renderGriidc();
    }
  }

  /* ---------------------------------------------------------------- reset */
  async function resetTask(tab) {
    const s = state.scenes[tab];
    s.mode = "precomputed";
    if (tab === "fdwe" && state.fdweIndex) {
      Object.assign(s, { policy: "fdwe_baseline", selected: null, species: "", level: 0.9, tolerance: 50, brush: null,
        plot: { mode: "pan", viewport: null }, weightChart: "scatter", changed: new Set(), onlyChanged: false, reason: "", previous: null, ruleOrigin: null });
      setWeightSpecies("");
      resetDevelopmentGate();
      buildGallery();
      await changeFdweSample(state.fdweIndex.defaultSampleId);
    } else if (tab === "fishvis" && s.loaded) {
      Object.assign(s, { scale: "on", offset: 0, selected: "21", layer: "evidence", step: "weight", previous: null, guide: -1, scrubOrigin: null, inspectedDetection: null });
      buildFishvisSnapshot(); renderFishvis(); seekFishvis();
    } else if (tab === "griidc" && s.loaded) {
      Object.assign(s, { frame: 0, start: 0, end: s.counts.frames.length - 1, highlightTrack: null, showBoxes: true });
      $("#griidcVideo").pause();
      renderGriidc();
    }
    paintMode();
    refreshLedger();
  }
  async function resetDemo() {
    state.ledger.selected = null;
    state.ledger.scope = null;
    state.ledger.technical = false;
    setLedgerFilters();
    await Promise.all(Object.keys(state.scenes).map(resetTask));
  }

  /* ---------------------------------------------------------------- bind */
  function setFdwePolicy(id) {
    const s = state.scenes.fdwe;
    if (!id || !C.POLICIES[id] || C.POLICIES[id].family !== "FDWE") return;
    const before = weightPoints(), old = s.policy;
    s.policy = id;
    s.mode = "cached";
    if (!s.sample) { syncPolicyButtons(); renderFdweEvalCard(); updateCtrlTag(); }
    if (s.sample) {
      buildFdweSnapshot();
      buildGallery();
      compareWeightPoints(before, `Switched from ${shortPolicy(old)} to ${shortPolicy(id)}. The checks change which estimates are kept.`);
      renderFdwe();
      refreshLedger();
      paintMode();
      renderDevelopmentGate();
    }
  }
  function setWeightSpecies(species, notice = "") {
    const s = state.scenes.fdwe;
    s.species = species;
    s.brush = null;
    s.onlyChanged = false;
    s.plot.viewport = null;
    $("#fdweSpecies").setAttribute("aria-pressed", String(Boolean(species)));
    $("#fdweSpeciesNotice").textContent = notice;
  }
  async function changeFdweSample(value, selected = null) {
    const s = state.scenes.fdwe, my = ++s.seq;
    s.sampleId = value;
    s.snapshot = null;
    s.sample = null;
    const canvas = $("#fdweCanvas");
    canvas.width = canvas.width;
    canvas.onclick = null;
    $("#fdweError").classList.remove("show");
    canvas.setAttribute("aria-label", "Loading fish photo");
    if (state.tab === "fdwe") {
      paintChart("Loading photo", "", '<p class="chartHint">Loading the selected photo and results…</p>');
      paintVerify("<p>Loading the selected photo and results…</p>");
    }
    const sel = $("#fdweSample"); if (sel) sel.value = value;
    syncPhotoLabel();
    try {
      const sample = await loadFdweSample(value);
      if (my !== s.seq) return;
      s.sample = sample; s.loaded = true;
      canvas.setAttribute("aria-label", "Fish photo with weight annotations");
      buildFdweSnapshot();
      const rows = fdweEvalRows();
      const speciesPair = s.species && rows.find(row => paired(row) && row.meta.trueSpecies === s.species);
      if (s.species && !speciesPair) setWeightSpecies("", `${photoName(value)} has no matched whiting. Showing all species.`);
      else $("#fdweSpeciesNotice").textContent = "";
      const { preds, K } = predStats(rows);
      s.selected = selected || speciesPair?.id || K[0]?.id || preds[0]?.id || rows[0]?.id;
      if (!s.gallery) buildGallery();
      renderFdwe();
      refreshLedger();
    } catch (err) {
      if (my !== s.seq) return;
      canvas.setAttribute("aria-label", "Fish photo unavailable");
      if (state.tab === "fdwe") {
        paintChart("Photo unavailable", "", '<p class="chartHint">Retry or choose another photo.</p>');
        paintVerify("<p>Results are unavailable for this photo.</p>");
      }
      sceneError("fdwe", err);
    }
  }
  function resetDevelopmentGate() {
    const policy = C.POLICIES[state.scenes.fdwe.policy];
    $$("#fdwePractice input[type=number]").forEach(input => { input.value = String(policy[input.dataset.customGate]); });
    const checkSources = [
      ["minEdgeMarginPx", "fdwe_moderate"],
      ["minSharpness", "fdwe_lenient"]
    ].map(([key, fallback]) => {
      const input = $(`[data-custom-gate="${key}"]`);
      input.checked = policy[key] > 0;
      const source = input.checked ? policy.id : fallback;
      input.value = String(C.POLICIES[source][key]);
      return shortPolicy(source);
    });
    $("#fdwePracticeCheckHint").textContent = `Edge uses ${checkSources[0]}. Blur uses ${checkSources[1]}.`;
    renderDevelopmentGate();
  }
  function stepPracticeScore(input, direction) {
    const preset = C.POLICIES[state.scenes.fdwe.policy][input.dataset.customGate];
    const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : preset;
    // Native stepping cannot preserve these presets' off-grid threshold values.
    const decimalPlaces = String(current).split(".")[1]?.length ?? 0;
    const next = Number((current + direction * 0.01).toFixed(Math.max(2, decimalPlaces)));
    input.valueAsNumber = Math.max(Number(input.min), Math.min(Number(input.max), next));
    renderDevelopmentGate();
  }
  function changeWeightOptions({ level, tolerance, dragging = false }) {
    const s = state.scenes.fdwe;
    const origin = s.ruleOrigin || { points: weightPoints(), level: s.level, tolerance: s.tolerance };
    s.ruleOrigin = dragging ? origin : null;
    if (level != null) s.level = level;
    if (tolerance != null) s.tolerance = tolerance;
    s.mode = "cached";
    compareWeightPoints(origin.points, level == null ? `Tolerable error changed from ±${origin.tolerance} to ±${s.tolerance} g.` :
      `Target coverage changed from ${pct(origin.level)} to ${pct(s.level)}. This changes the width of the estimated ranges.`);
    if (s.sample && s.snapshot?.mode !== s.mode) { buildFdweSnapshot(); refreshLedger(); }
    paintMode();
    renderWeightWorkspace();
  }
  function activateChart(button) {
    const id = button.dataset.chartId;
    if (button.dataset.chartAction === "policy") setFdwePolicy(id);
    else if (button.dataset.chartAction === "fish") selectFishvisEntity(id);
    else if (button.dataset.chartAction === "frame") setGriidcFrame(id);
    else selectWeightPoint(id);
  }
  function selectWeightPoint(id) {
    const s = state.scenes.fdwe, pair = s.candidateRows.get(id);
    if (!pair) return;
    if (s.sampleId === pair.imageId) { s.selected = id; renderFdwe(); }
    else changeFdweSample(pair.imageId, id);
  }
  function bind() {
    compactWorkspace.addEventListener("change", placeResponsiveEvidence);
    $("#fvScaleJump").onclick = () => {
      const scale = state.scenes.fishvis.scale === "off" ? "on" : "off";
      const control = $(`#scaleToggle [data-scale="${scale}"]`);
      $("#scaleToggle").scrollIntoView({ block: "center" });
      control.focus({ preventScroll: true });
    };
    $("#fvCompareReference").onclick = event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      $("#tabs [data-tab=fdwe]").focus({ preventScroll: true });
      navigateTo("fdwe");
    };
    $$("#tabs button").forEach(b => b.onclick = () => navigateTo(b.dataset.tab));
    const handleHash = () => {
      if (location.hash === "#ledger") showLedger();
      else {
        if (tabFromHash() !== state.tab) switchTab(tabFromHash());
        window.scrollTo({ top: 0 });
      }
    };
    window.addEventListener("popstate", handleHash);
    window.addEventListener("hashchange", handleHash);
    $("#resetDemo").onclick = resetDemo;
    $("#resetTask").onclick = () => resetTask(state.tab);
    $("#openLedger").onclick = event => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      openLedger();
    };
    $("#backWorkspace").onclick = async () => {
      const target = state.ledger.returnTab || state.tab;
      if (target !== state.tab) await navigateTo(target);
      else {
        if (location.hash !== "#" + target) history.pushState(null, "", "#" + target);
        window.scrollTo({ top: 0 });
      }
      const origin = state.ledger.scope ? $("#verifyBody [data-audit]") : $("#openLedger");
      origin?.focus({ preventScroll: true });
    };
    $("#ledgerAllRecords").onclick = () => {
      state.ledger.scope = null;
      setLedgerFilters();
      $("#ledgerHeading").focus({ preventScroll: true });
    };

    const clickChart = event => {
      const node = event.target.closest("[data-chart-action]");
      if (node) activateChart(node);
    };
    const keyChart = event => {
      const node = event.target.closest("[data-chart-action]");
      if (!node || !["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      const id = node.dataset.chartId;
      const act = node.dataset.chartAction;
      activateChart(node);
      const restore = () => [...$$("[data-chart-action]")].find(el => el.dataset.chartId === id && el.dataset.chartAction === act)?.focus({ preventScroll: true });
      restore();
      requestAnimationFrame(() => { if (document.activeElement === document.body) restore(); });
    };
    for (const surface of ["#chartSurface", "#fdweEvalCard"]) {
      $(surface).addEventListener("click", clickChart);
      $(surface).addEventListener("keydown", keyChart);
    }
    $("#chartTools").onclick = event => {
      const button = event.target.closest("button");
      if (!button || state.tab !== "fdwe") return;
      if (button.dataset.weightChart) {
        const mode = button.dataset.weightChart;
        if (state.scenes.fdwe.weightChart === mode) return;
        state.scenes.fdwe.weightChart = mode;
        renderWeightWorkspace();
        $(`[data-weight-chart="${mode}"]`).focus({ preventScroll: true });
      } else if (!weightPlotControls) return;
      else if (button.dataset.plotMode) weightPlotControls.setMode(button.dataset.plotMode);
      else if (button.dataset.plotZoom === "reset") weightPlotControls.reset();
      else weightPlotControls.zoom(button.dataset.plotZoom === "in" ? 0.65 : 1 / 0.65);
    };
    $("#chartActions").onclick = event => {
      const button = event.target.closest("button");
      if (!button) return;
      const s = state.scenes.fdwe;
      if (button.dataset.weightAction === "clear-group") { s.brush = null; renderWeightWorkspace(); }
      if (button.dataset.weightAction === "toggle-changed") { s.onlyChanged = !s.onlyChanged; s.brush = null; renderWeightWorkspace(); }
      if (button.dataset.gframe) setGriidcFrame(button.dataset.gframe);
    };
    $("#fvVideoLayers").onclick = event => {
      const button = event.target.closest("[data-layer]");
      if (!button || !state.scenes.fishvis.loaded) return;
      state.scenes.fishvis.layer = button.dataset.layer;
      renderFishvis();
    };
    $("#verifyBody").onclick = event => {
      const b = event.target.closest("button");
      if (!b) return;
      if (b.dataset.explain) {
        if (state.tab === "griidc") $("#griidcVideo").pause();
        const explanation = document.getElementById(b.dataset.explain);
        explanation.focus({ preventScroll: true });
        explanation.scrollIntoView({ block: "nearest" });
        explanation.classList.add("showExplanation");
        setTimeout(() => explanation.classList.remove("showExplanation"), 1500);
      } else if (b.dataset.open) {
        const details = document.getElementById(b.dataset.open);
        details.open = !details.open;
      } else if (b.dataset.step) {
        const s = state.scenes.fishvis;
        s.step = b.dataset.step;
        if (s.layer !== "evidence") s.layer = "selected";
        renderFishvis();
        if (s.step === "frame" || s.step === "pixel") seekFishvis();
      } else if (b.dataset.fish) {
        selectFishvisEntity(b.dataset.fish);
        if (b.dataset.focus === "frame") $("#observe").scrollIntoView({ block: "start" });
      } else if (b.dataset.whatIf) {
        $("#explore").scrollIntoView({ block: "nearest" });
        const control = document.getElementById(b.dataset.whatIf);
        const fallback = control.id === "fdweLevel" ? $("#fdwePolicyButtons .on") : $("#scaleToggle button[data-scale=on]");
        (control.disabled ? fallback : control).focus();
      } else if (b.dataset.audit) {
        openLedger(b.dataset.audit, b.dataset.record);
      } else if (b.dataset.countTrack) setGriidcTrack(b.dataset.countTrack);
    };

    const sample = $("#fdweSample");
    if (sample) sample.onchange = e => changeFdweSample(e.target.value);
    $$("#fdwePolicyButtons button").forEach(b => b.onclick = () => setFdwePolicy(b.dataset.policy));
    const hiddenPolicy = $("#fdwePolicy");
    if (hiddenPolicy) hiddenPolicy.onchange = e => setFdwePolicy(e.target.value);
    $("#fdweSpecies").onclick = () => {
      const s = state.scenes.fdwe;
      if (s.species) {
        setWeightSpecies("");
        renderWeightWorkspace();
        return;
      }
      const points = weightPoints().filter(point => point.species === chartSpecies);
      const match = points.find(point => point.id === s.selected) ||
        points.find(point => point.imageId === s.sampleId) || points[0];
      if (!match) return;
      setWeightSpecies(chartSpecies);
      selectWeightPoint(match.id);
    };
    $("#fdweLevel").oninput = e => changeWeightOptions({ level: Number(e.target.value), dragging: true });
    $("#fdweTolerance").oninput = e => changeWeightOptions({ tolerance: Number(e.target.value), dragging: true });
    $("#fdweLevel").onchange = $("#fdweTolerance").onchange = () => { state.scenes.fdwe.ruleOrigin = null; };
    $$("[data-level]").forEach(b => { b.onclick = () => changeWeightOptions({ level: Number(b.dataset.level) }); });
    $$("[data-custom-gate]").forEach(input => {
      input.oninput = renderDevelopmentGate;
      if (input.type !== "number") return;
      input.onkeydown = event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        stepPracticeScore(input, event.key === "ArrowUp" ? 1 : -1);
      };
      input.parentElement.querySelectorAll("[data-score-step]").forEach(button => {
        button.onclick = () => {
          if (button.getAttribute("aria-disabled") !== "true") stepPracticeScore(input, Number(button.dataset.scoreStep));
        };
      });
    });
    $("#fdweCustomReset").onclick = resetDevelopmentGate;
    $("#fdweCustomRetry").onclick = loadFdweDevelopment;
    resetDevelopmentGate();

    const fj = $("#fdweExportJson"); if (fj) fj.onclick = () => {
      const s = state.scenes.fdwe;
      if (!s.snapshot) return;
      download(`fishledger-fdwe-${s.sampleId.replace('.png', '')}-${s.snapshot.snapshot_id}.json`, JSON.stringify(L.exportJSON(s.snapshot, {}), null, 2), "application/json");
    };
    const fc = $("#fdweExportCsv"); if (fc) fc.onclick = () => {
      const s = state.scenes.fdwe;
      if (!s.snapshot) return;
      download(`fishledger-fdwe-${s.sampleId.replace('.png', '')}-${s.snapshot.snapshot_id}.csv`, L.exportCSV(s.snapshot, {}), "text/csv");
    };

    $$("#scaleToggle button").forEach(b => b.onclick = () => {
      const s = state.scenes.fishvis;
      changeFishvisScale(b.dataset.scale, s.offset);
    });
    $("#fvFish").onchange = e => selectFishvisEntity(e.target.value);
    const offsetSlider = $("#fvOffset");
    const offsetKeys = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, End: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1, Home: -1 };
    let keyboardDirection = 0;
    const endScaleAdjustment = () => {
      keyboardDirection = 0;
      state.scenes.fishvis.scrubOrigin = null;
    };
    offsetSlider.onpointerdown = offsetSlider.onblur = endScaleAdjustment;
    offsetSlider.onkeydown = event => {
      const direction = offsetKeys[event.key];
      if (!direction) return;
      // Repeated steps in the same direction are one adjustment. Reversing
      // starts a new comparison so the previous result can be restored.
      if (direction !== keyboardDirection) endScaleAdjustment();
      keyboardDirection = direction;
    };
    offsetSlider.oninput = e => changeFishvisScale("on", Number(e.target.value), true);
    offsetSlider.onchange = () => { if (!keyboardDirection) endScaleAdjustment(); };
    $$("[data-offset]").forEach(b => { b.onclick = () => changeFishvisScale("on", Number(b.dataset.offset)); });
    $("#fvGuideStart").onclick = () => {
      const s = state.scenes.fishvis;
      if (!s.loaded) return;
      if (s.guide < 0) {
        changeFishvisScale("on", 0);
        selectFishvisEntity("21");
        s.guide = 0;
      } else s.guide = -1;
      renderGuide();
    };
    $("#fvGuideBack").onclick = () => {
      const s = state.scenes.fishvis;
      s.guide = Math.max(0, s.guide - 1);
      renderGuide();
      $("#fvGuideNext").focus();
    };
    $("#fvGuideNext").onclick = () => {
      const s = state.scenes.fishvis;
      s.guide = s.guide === challenge.length - 1 ? -1 : s.guide + 1;
      renderGuide();
      if (s.guide < 0) $("#fvGuideStart").focus();
      else $("#fvGuideNext").focus();
    };
    $("#fvVideo").onclick = e => {
      const s = state.scenes.fishvis, video = e.currentTarget, canvas = $("#fvCanvas");
      if (!s.loaded || video.seeking || !video.videoWidth) return;
      if (s.layer === "original") return;
      const rect = contentRect(video, canvas), frame = canvas.getBoundingClientRect();
      const x = (e.clientX - frame.left - rect.x) * rect.vw / rect.w;
      const y = (e.clientY - frame.top - rect.y) * rect.vh / rect.h;
      if (x < 0 || y < 0 || x > rect.vw || y > rect.vh) return;
      // FishVIS supplies detections as rectangles. Use an oval inside each
      // detection to favor the visible fish body over an overlapping corner.
      const hits = (s.displayBoxes || []).map(f => {
        const [a, b, c, d] = f.bbox;
        const dx = (x - (a + c) / 2) / Math.max(1, (c - a) / 2);
        const dy = (y - (b + d) / 2) / Math.max(1, (d - b) / 2);
        return { fish: f, distance: dx * dx + dy * dy };
      }).filter(hit => hit.distance <= 1).sort((a, b) => a.distance - b.distance);
      if (!hits.length) return;
      const hit = hits[0].fish;
      if (s.entities.entities.some(fish => fish.objectId === hit.objectId)) {
        selectFishvisEntity(hit.objectId);
      } else {
        video.pause();
        if (s.layer !== "evidence") s.layer = "selected";
        s.inspectedDetection = hit;
        $("#fvFrameHint").textContent = "Fish detected here. Use Previous fish or Next fish to see a recorded measurement.";
        drawFishvisOverlay();
        renderCascade();
        renderMeasurementWorkspace();
      }
    };
    const stepFish = direction => {
      const scene = state.scenes.fishvis;
      if (!scene.loaded) return;
      scene.inspectedDetection = null;
      const ordered = scene.entities.entities.slice().sort((a, b) => a.detection.timeS - b.detection.timeS);
      const current = ordered.findIndex(fish => fish.objectId === scene.selected);
      if (current < 0 || !ordered.length) return;
      const next = (current + direction + ordered.length) % ordered.length;
      selectFishvisEntity(ordered[next].objectId);
    };
    $("#fvJumpFrame").onclick = () => stepFish(1);
    $("#fvPrevFish").onclick = () => stepFish(-1);
    for (const [control, video] of [["#fvSpeed", "#fvVideo"], ["#gSpeed", "#griidcVideo"]]) {
      const player = $(video);
      $(control).onchange = event => {
        const rate = Number(event.target.value);
        player.defaultPlaybackRate = player.playbackRate = rate;
      };
    }
    const fvRange = $("#fvTimeRange"); if (fvRange) fvRange.oninput = e => {
      const v = $("#fvVideo"); if (v && v.duration) { v.currentTime = Number(e.target.value); drawFishvisOverlay(); }
    };

    const gRange = $("#gFrameRange"); if (gRange) gRange.oninput = e => setGriidcFrame(e.target.value);
    const gp = $("#gPrev"); if (gp) gp.onclick = () => setGriidcFrame(state.scenes.griidc.frame - 1);
    const gn = $("#gNext"); if (gn) gn.onclick = () => setGriidcFrame(state.scenes.griidc.frame + 1);
    for (const [buttonId, direction] of [["#gFramePrev", -1], ["#gFrameNext", 1]]) {
      const button = $(buttonId);
      button.onclick = () => {
        if (button.getAttribute("aria-disabled") !== "true") setGriidcFrame(state.scenes.griidc.frame + direction);
      };
    }
    for (const button of $$("#gCountJumps button")) {
      button.onclick = () => setGriidcFrame(button.dataset.countFrame);
    }
    const gsel = $("#gFrame"); if (gsel) gsel.onchange = e => setGriidcFrame(e.target.value);
    $$("[data-gframe]").forEach(b => b.onclick = () => setGriidcFrame(+b.dataset.gframe));
    $("#gTrackSelect").onchange = e => setGriidcTrack(e.target.value);
    $("#gWindowStart").oninput = e => setCountBound("start", e.target.valueAsNumber);
    $("#gWindowEnd").oninput = e => setCountBound("end", e.target.valueAsNumber);

    $$("#ledgerPills button").forEach(b => b.onclick = () => {
      state.ledger.filters.status = b.dataset.status || "";
      syncLedgerFilterInputs();
      paintLedger();
    });
    [["#ledgerScene", "scene"], ["#ledgerSource", "source"], ["#ledgerType", "type"], ["#ledgerStatus", "status"]].forEach(([sel, key]) => {
      const el = $(sel);
      if (key !== "status") {
        el.classList.remove("srOnly");
        el.removeAttribute("aria-hidden");
        el.removeAttribute("tabindex");
        el.setAttribute("aria-label", "Ledger " + key);
        $("#ledgerFilters").append(el);
      }
      if (el) el.onchange = e => { state.ledger.filters[key] = e.target.value; paintLedger(); };
    });
    const jb = $("#ledgerJson"); if (jb) jb.onclick = () => ledgerDownload("json");
    const cb = $("#ledgerCsv"); if (cb) cb.onclick = () => ledgerDownload("csv");

    const gb = $("#gBoxes");
    if (gb) gb.onchange = () => { state.scenes.griidc.showBoxes = gb.checked; drawGriidcOverlay(); };

    const gv = $("#griidcVideo");
    if (gv) {
      bindVideoStatus(gv, $("#gPlay"));
      gv.addEventListener("timeupdate", () => {
        drawGriidcOverlay();
        const s = state.scenes.griidc;
        if (!s.loaded || gv.paused || state.tab !== "griidc") return;
        const index = Math.min(s.counts.frames.length - 1, Math.round(gv.currentTime));
        if (index !== s.frame) { s.frame = index; renderGriidc(false); }
      });
      gv.addEventListener("seeked", drawGriidcOverlay);
      gv.addEventListener("play", () => { $("#gPlay").textContent = "❚❚"; startGriidcLoop(); });
      gv.addEventListener("pause", () => { $("#gPlay").textContent = "▶"; drawGriidcOverlay(); });
    }
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        drawGriidcOverlay(); drawFishvisOverlay();
        if (state.tab === "fdwe") renderFdweCanvas();
      }, 80);
    });

    syncLedgerFilterInputs();
  }

  document.addEventListener("DOMContentLoaded", () => {
    bind();
    boot();
    // Public test hook: exposes state and the exact visible rows.
    window.__fishledger = {
      state, L, C,
      visibleRows: (filters = effectiveLedgerFilters()) => state.ledger.snapshot ? L.visibleRows(state.ledger.snapshot, filters) : [],
      exportJSON: (filters = effectiveLedgerFilters()) => state.ledger.snapshot ? L.exportJSON(state.ledger.snapshot, filters) : null,
      exportCSV: (filters = effectiveLedgerFilters()) => state.ledger.snapshot ? L.exportCSV(state.ledger.snapshot, filters) : null,
      setLedgerFilters,
      setFdwePolicy,
      setGriidcFrame,
      setGriidcTrack,
      rebuildFdwe: () => { buildFdweSnapshot(); renderFdwe(); refreshLedger(); },
      rebuildFishvis: () => { buildFishvisSnapshot(); renderFishvis(); refreshLedger(); },
      rebuildGriidc: () => { buildGriidcSnapshot(); renderGriidc(); refreshLedger(); },
      fishvisObservations,
      griidcObservations,
      fdweObservations: () => state.scenes.fdwe.sample ? fdweObservations(state.scenes.fdwe.sample) : []
    };
  });
})();
