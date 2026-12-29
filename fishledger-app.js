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
  const review = window.FishLedgerMeasureReview;
  const charts = window.FishLedgerCharts;
  let weightPlotControls;
  const modes = {
    precomputed: "Saved example",
    cached: "Saved results with new checks",
    simulation: "Simulated scale"
  };
  const copy = {
    fishvis: ["Can you make this weight estimate disappear without changing the image?", "Measurement frame"],
    fdwe: ["Will the closer estimate survive stricter checks?", "Fish photo"],
    griidc: ["Can you find the frame with the most detections?", "Underwater video"]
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
    length_out_of_range: "Outside the project weight range",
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
    detected: overlayStyle.getPropertyValue("--overlay-detected").trim() || "#72c9f4",
    selected: overlayStyle.getPropertyValue("--accent").trim() || "#abe4df",
    countTrack: overlayStyle.getPropertyValue("--count-track").trim()
  };

  const state = {
    entry: null,
    fdweIndex: null,
    fdweEval: null,
    tab: "fishvis",
    scenes: {
      fdwe: { sampleId: null, sample: null, policy: "fdwe_baseline", mode: "precomputed", selected: null, snapshot: null, seq: 0, loaded: false, samples: {},
        coverage: "demo", coverageRequest: 0, weightEvidence: "paired",
        gallery: null, dev: null, scores: [], galleryRows: [], candidateRows: new Map(), species: "", level: 0.9, tolerance: 50, brush: null,
        plot: { mode: "pan", viewport: null }, analysis: "compare", weightChart: "paired", changed: new Set(), onlyChanged: false,
        policyChange: null, reason: "" },
      fishvis: { scale: "on", offset: 0, mode: "precomputed", entities: null, config: null, selected: "21", snapshot: null,
        loaded: false, error: null, videoReady: false, step: "weight", layer: "selected",
        guide: -1, guideProgress: null, batch: false, previous: null, playback: null,
        reviews: new Map(), reviewDrafts: new Map(), reviewEvidence: null },
      griidc: { frame: 0, start: 0, end: 14, showBoxes: true, highlightTrack: null, scene: null, counts: null, tracks: null,
        mode: "precomputed", view: "window", why: false, reviewingPeak: false, snapshot: null, loaded: false, error: null }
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
      await changeFdweSample(index.defaultSampleId, null, true);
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
    renderFdwePhotoOptions(state.fdweIndex.samples);
    $("#fdweCoverage").disabled = !state.entry.assets.fdweFullTest;
    return state.fdweIndex;
  }
  function renderFdwePhotoOptions(photos) {
    photos.forEach((s, i) => photoNames.set(s.imageId, `Photo ${i + 1}`));
    $("#fdweSample").innerHTML = photos.map(s =>
      `<option value="${esc(s.imageId)}">${photoName(s.imageId)}</option>`).join("");
  }
  function useFdweCoverage(coverage) {
    const s = state.scenes.fdwe;
    const full = coverage === "full";
    s.coverage = coverage;
    s.weightEvidence = full ? "records" : "paired";
    s.weightChart = full ? "scatter" : "paired";
    s.gallery = full ? s.fullGallery : s.demoGallery;
    s.galleryMissing = full ? 0 : s.demoGalleryMissing || 0;
    renderFdwePhotoOptions(full ? s.fullGallery : state.fdweIndex.samples);
    setWeightSpecies("");
    $("#fdweCoverage").value = coverage;
    $("#fdweCoverageStatus").textContent = "";
  }
  async function changeFdweCoverage(coverage) {
    const s = state.scenes.fdwe, request = ++s.coverageRequest;
    const status = $("#fdweCoverageStatus");
    status.textContent = "";
    if (coverage === s.coverage) return;
    if (coverage === "full" && !s.fullGallery) {
      status.textContent = "Loading the full test set…";
      try {
        s.fullJob ||= loadJSON(state.entry.assets.fdweFullTest).then(({ samples }) => {
          if (!Array.isArray(samples) || samples.length !== 99) throw new Error("Incomplete FDWE test set");
          for (const sample of samples) s.samples[sample.imageId] ||= sample;
          s.fullGallery = samples;
        }).catch(error => { s.fullJob = null; throw error; });
        await s.fullJob;
      } catch {
        if (request === s.coverageRequest) {
          $("#fdweCoverage").value = s.coverage;
          status.textContent = "The full test set could not load. Select it again to retry.";
        }
        return;
      }
    }
    if (request !== s.coverageRequest) return;
    const options = coverage === "full" ? s.fullGallery : state.fdweIndex.samples;
    const photo = options.some(sample => sample.imageId === s.sampleId) ? s.sampleId : state.fdweIndex.defaultSampleId;
    useFdweCoverage(coverage);
    await changeFdweSample(photo, s.selected, true);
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
      asset_sha256: h.original || sample.assetSha256 || null,
      display_asset_sha256: h.display || sample.displayAssetSha256 || null,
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
    s.snapshot = snapshotForFdwe(s.sample);
  }
  function snapshotForFdwe(sample) {
    const s = state.scenes.fdwe;
    const snapshot = L.makeSnapshot({
      scene: "FDWE", run_id: `fdwe-selected-${sample.imageId}`, mode: s.mode,
      policy: s.policy, prefix: "fdwe",
      observations: fdweObservations(sample), ctx: fdweCtx(sample)
    });
    const rows = snapshot.evaluation.observations;
    const matches = new Map(rows.filter(row => row.meta?.matched).map(row => [row.entityId, row]));
    snapshot.records.forEach((record, index) => {
      const row = rows[index];
      const prediction = row.evidenceSource === "regression" ? row : matches.get(row.entityId);
      record.fdwe_pairing = fdwePairing(prediction);
      record.fdwe_predicted_species = prediction?.meta?.species ?? null;
      record.fdwe_reference_species = prediction?.meta?.trueSpecies ?? (row.evidenceSource === "measured" ? row.meta?.species : null);
      record.fdwe_candidate_g = row.evidenceSource === "regression" ? row.value : null;
      record.fdwe_error_g = row.evidenceSource === "regression" && row.status === "accepted" && paired(row)
        ? row.effectiveValue - row.meta.trueW : null;
    });
    return snapshot;
  }
  function fdweEvalRows() {
    const s = state.scenes.fdwe;
    return s.snapshot ? s.snapshot.evaluation.observations : [];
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
    renderFdweEvalCard();
    const rows = fdweEvalRows();
    const regressions = rows.filter(row => row.evidenceSource === "regression");
    const fishNames = [...regressions, ...rows.filter(row => row.evidenceSource === "measured")];
    const picker = $("#fdweFish");
    const seen = new Set();
    const choices = fishNames.filter(row => !seen.has(row.entityId) && seen.add(row.entityId))
      .sort((a, b) => photoFishLabel(a).localeCompare(photoFishLabel(b), undefined, { numeric: true }));
    picker.innerHTML = '<option value="">Choose a fish</option>' + choices.map(row =>
      `<option value="${esc(row.id)}">${esc(photoFishLabel(row))}</option>`).join("");
    const selected = rows.find(row => row.id === s.selected);
    picker.value = choices.find(row => row.entityId === selected?.entityId)?.id || "";
    picker.disabled = !choices.length;
    $("#fdweExportJson").disabled = $("#fdweExportCsv").disabled = false;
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
      fdwe_strict: "Requires higher species confidence and more edge space. Allows slightly softer photos."
    })[s.policy];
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
  function fdweReason(row) {
    const labels = { edge_margin_below_threshold: "Near image edge", species_below_threshold: "Low species score" };
    return row.reasons?.map(({ code }) => labels[code] || resultReason(code)).join(" · ") || "Required evidence is unavailable";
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
      const selected = rows.find(o => o.id === s.selected);

      const labels = [];

      refs.forEach(r => {
        if (!r.meta?.box) return;
        const b = displayBox(r.meta.box);
        g.strokeStyle = r.entityId === selected?.entityId ? COLORS.selected : COLORS.measured;
        g.lineWidth = r.entityId === selected?.entityId ? lw * 2 : lw; g.setLineDash([]);
        g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
        labels.push({row:r, box:b, below:true, text:`Weighed ${photoFishLabel(r)}`, bg:"#183c35"});
      });
      preds.forEach(p => {
        if (!p.meta?.box) return;
        const b = displayBox(p.meta.box);
        const idx = photoFishLabel(p);
        if (p.status === "accepted") {
          g.strokeStyle = p.entityId === selected?.entityId ? COLORS.selected : COLORS.available;
          g.lineWidth = p.entityId === selected?.entityId ? lw * 2 : lw; g.setLineDash([]);
          g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
          labels.push({row:p, box:b, text:`Est. ${idx}`, bg:"#14673e"});
        } else {
          g.strokeStyle = COLORS.withheld; g.lineWidth = p.entityId === selected?.entityId ? lw * 2 : lw; g.setLineDash([6 * k, 4 * k]);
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
        if (best) selectWeightPoint(best.id);
      };
    }).catch(e => { if (my === s.seq) sceneError("fdwe", e); });
  }

  function loadWeightGallery() {
    const s = state.scenes.fdwe;
    if (s.galleryJob) return;
    s.galleryJob = Promise.allSettled(state.fdweIndex.samples.map(entry => loadFdweSample(entry.imageId))).then(results => {
      s.demoGallery = results.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
      s.demoGalleryMissing = results.length - s.demoGallery.length;
      if (s.demoGalleryMissing) s.galleryJob = null;
      if (s.coverage !== "demo") return;
      s.gallery = s.demoGallery;
      s.galleryMissing = s.demoGalleryMissing;
      buildGallery();
      if (state.tab === "fdwe") renderWeightWorkspace();
      refreshLedger();
    });
  }
  function retryFdweGallery() {
    const s = state.scenes.fdwe;
    if (s.coverage !== "demo" || !s.galleryMissing || s.galleryJob) return;
    loadWeightGallery();
    renderWeightWorkspace();
  }
  function fdweSpeciesLabel(species) {
    const label = human(species);
    return label ? label[0].toUpperCase() + label.slice(1) : "All species";
  }
  function paired(o) {
    return o.evidenceSource === "regression" && o.meta?.matched && o.meta.species === o.meta.trueSpecies && o.meta.trueW > 0;
  }
  function fdwePairing(prediction) {
    if (!prediction) return "unmatched_reference";
    if (!prediction.meta?.matched) return "unmatched_prediction";
    return prediction.meta.species === prediction.meta.trueSpecies ? "matched" : "species_mismatch";
  }
  function fdweRowSpecies(row) {
    return row.meta?.trueSpecies || row.meta?.species || "";
  }
  function fdwePairingNote(record) {
    if (!record) return "";
    if (record.fdwe_pairing === "unmatched_reference") return "No matched estimate";
    if (record.fdwe_pairing === "unmatched_prediction") return "No matched scale reading";
    if (record.fdwe_pairing === "species_mismatch") {
      return `Species mismatch · Scale record: ${fdweSpeciesLabel(record.fdwe_reference_species)}. Model: ${fdweSpeciesLabel(record.fdwe_predicted_species)}.`;
    }
    return "";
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
    const source = s.gallery || s.sample;
    const previous = s.galleryBuild;
    if (previous && previous.source === source && previous.policy === s.policy && previous.mode === s.mode && previous.change === s.policyChange) return;
    s.galleryBuild = { source, policy: s.policy, mode: s.mode, change: s.policyChange };
    s.candidateRows = new Map();
    s.gallerySnapshots = new Map();
    const samples = s.gallery || (s.sample ? [s.sample] : []);
    s.policyAffected = new Set();
    s.galleryRows = samples.flatMap(sample => {
      const snapshot = sample.imageId === s.sampleId && s.snapshot ? s.snapshot : snapshotForFdwe(sample);
      s.gallerySnapshots.set(sample.imageId, snapshot);
      const rows = snapshot.evaluation.observations;
      rows.forEach(row => s.candidateRows.set(row.id, { row, imageId: sample.imageId }));
      const pairs = rows.filter(paired);
      if (s.policyChange) {
        const before = new Map(C.evaluateContracts(fdweObservations(sample), s.policyChange).observations.map(row => [row.id, row.status]));
        pairs.filter(row => row.status !== before.get(row.id)).forEach(row => s.policyAffected.add(row.id));
      }
      return pairs.map(row => ({ row, imageId: sample.imageId }));
    });
  }
  function syncFdweSpeciesOptions(rows) {
    const s = state.scenes.fdwe;
    const species = [...new Set(rows.map(({ row }) => fdweRowSpecies(row)).filter(Boolean))]
      .sort((a, b) => fdweSpeciesLabel(a).localeCompare(fdweSpeciesLabel(b)));
    const select = $("#fdweSpecies");
    if (select.dataset.species !== species.join(",")) {
      select.replaceChildren(new Option("All species", ""), ...species.map(value => new Option(fdweSpeciesLabel(value), value)));
      select.dataset.species = species.join(",");
    }
    select.value = s.species;
    select.disabled = !species.length;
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
        fishId: String(row.entityId).split(":").pop(), actual, estimate, accepted, interval, reason: accepted ? "" : fdweReason(row),
        within: !!interval && interval.lower <= actual && actual <= interval.upper,
        fits: !!interval && interval.lower >= estimate - s.tolerance && interval.upper <= estimate + s.tolerance
      };
    });
  }
  function statusSignature(p) { return [p.accepted, p.within, p.fits].join("|"); }
  function weightScope() {
    const s = state.scenes.fdwe;
    const singlePhoto = s.weightChart === "paired";
    const intervals = s.analysis === "intervals";
    const points = weightPoints().filter(p => singlePhoto ? p.imageId === s.sampleId : !s.species || p.species === s.species);
    const brushed = singlePhoto ? null : s.brush;
    const changes = intervals ? s.changed : s.policyAffected;
    const onlyChanged = !singlePhoto && (intervals ? s.onlyIntervalChanged : s.onlyChanged);
    const inGroup = point => !brushed || brushed.has(point.id);
    const countChanged = points.filter(p => inGroup(p) && changes.has(p.id)).length;
    const visible = onlyChanged ? points.filter(p => changes.has(p.id)) : points;
    const displayed = visible.filter(inGroup);
    return { singlePhoto, points, brushed, onlyChanged, countChanged, visible, displayed };
  }
  function fdweAllRecords() {
    const s = state.scenes.fdwe;
    return s.analysis === "compare" && s.weightEvidence === "records";
  }
  function fdweCoverageLabel() {
    return state.scenes.fdwe.coverage === "full" ? "Full test set" : "Demo examples";
  }
  function fdweViewRecords(scope, all) {
    const s = state.scenes.fdwe;
    const records = scope.singlePhoto ? s.snapshot?.records || [] : Array.from(s.gallerySnapshots?.values() || []).flatMap(photo => photo.records);
    if (scope.singlePhoto && (all || s.coverage === "demo")) return records;
    if (all) return s.species ? records.filter(record => (record.fdwe_reference_species || record.fdwe_predicted_species) === s.species) : records;
    const pairIds = new Set(scope.displayed.map(point => point.id));
    const entityIds = new Set(scope.displayed.map(point => s.candidateRows.get(point.id).row.entityId));
    return records.filter(record => pairIds.has(record.observation_id) || (record.source === "measured" && entityIds.has(record.entity_id)));
  }
  function updateWeightExport(singlePhoto, all) {
    const label = singlePhoto && (all || state.scenes.fdwe.coverage === "demo") ? "Export current photo"
      : singlePhoto ? "Export pairs on this photo" : all ? "Export records across photos" : "Export pairs across photos";
    const control = $("#fdweExport");
    control.querySelector(".hint").textContent = label;
    control.setAttribute("aria-label", label);
    for (const button of control.querySelectorAll("button")) button.title = `${label} as ${button.textContent}`;
  }
  function weightGalleryExport(records, filters) {
    const s = state.scenes.fdwe;
    const ids = records.map(record => record.observation_id);
    const key = JSON.stringify([s.policy, s.mode, filters, ids]);
    if (s.galleryExport?.key === key) return s.galleryExport.snapshot;
    const snapshotId = L.nextSnapshotId("fdwe-photos", { policy: s.policy, records: ids });
    const snapshot = { ...s.snapshot, run_id: filters.asset_id ? s.snapshot.run_id : "fdwe-across-photos", snapshot_id: snapshotId,
      records: records.map(record => ({ ...record, snapshot_id: snapshotId })) };
    s.galleryExport = { key, snapshot };
    return snapshot;
  }
  function fdweExportFilters(scope, all) {
    const s = state.scenes.fdwe;
    const coverage = s.coverage === "full" ? "full_test_set" : "demo_examples";
    return scope.singlePhoto ? { coverage, asset_id: s.snapshot?.records[0]?.asset_id, weight_view: all || s.coverage === "demo" ? "records" : "paired" } : {
      coverage, weight_view: all ? "records" : "paired", species: s.species || null,
      selected_area: !all && Boolean(scope.brushed), affected_only: !all && Boolean(scope.onlyChanged)
    };
  }
  function fdweActiveSnapshot() {
    const s = state.scenes.fdwe;
    if (!s.snapshot || !["compare", "intervals"].includes(s.analysis)) return s.snapshot;
    const scope = weightScope(), all = fdweAllRecords();
    if (scope.singlePhoto && (all || s.coverage === "demo")) return s.snapshot;
    return weightGalleryExport(fdweViewRecords(scope, all), fdweExportFilters(scope, all));
  }
  function exportFdwe(format) {
    const s = state.scenes.fdwe;
    if (!s.snapshot) return;
    const view = weightScope(), all = fdweAllRecords();
    const filters = fdweExportFilters(view, all);
    const snapshot = fdweActiveSnapshot();
    const scope = view.singlePhoto ? s.sampleId.replace(".png", "") : "across-photos";
    const body = format === "csv" ? L.exportCSV(snapshot, filters) : JSON.stringify(L.exportJSON(snapshot, filters), null, 2);
    download(`fishledger-fdwe-${scope}-${snapshot.snapshot_id}.${format}`, body, format === "csv" ? "text/csv" : "application/json");
  }
  function compareWeightPoints(before, reason) {
    const s = state.scenes.fdwe, after = new Map(weightPoints().map(p => [p.id, p]));
    s.changed = new Set(before.filter(p => after.has(p.id) && statusSignature(p) !== statusSignature(after.get(p.id))).map(p => p.id));
    s.previous = new Map(before.map(p => [p.id, p]));
    s.reason = reason;
  }
  function fdweRecordChart(records, selected, singlePhoto, coverageCount, filtered) {
    const predictions = records.filter(record => record.source === "regression");
    const measured = records.length - predictions.length;
    const available = predictions.filter(record => record.status === "accepted").length;
    const correct = predictions.filter(record => record.fdwe_pairing === "matched").length;
    const wrong = predictions.filter(record => record.fdwe_pairing === "species_mismatch").length;
    const unmatchedReferences = records.filter(record => record.fdwe_pairing === "unmatched_reference").length;
    const errors = predictions.flatMap(record => record.fdwe_error_g == null ? [] : [Math.abs(record.fdwe_error_g)]);
    const groups = new Map();
    for (const record of records) {
      if (!groups.has(record.entity_id)) groups.set(record.entity_id, []);
      groups.get(record.entity_id).push(record);
    }
    const heading = singlePhoto ? "" : '<span class="fdweRecordPhoto">Photo</span>';
    const rows = Array.from(groups.values(), group => {
      const reference = group.find(record => record.source === "measured");
      const prediction = group.find(record => record.source === "regression");
      const record = prediction || reference;
      const withheld = prediction && prediction.status !== "accepted";
      const info = [withheld && reasonOf(prediction), fdwePairingNote(record)].filter(Boolean).join(" · ");
      const photo = photoName(record.asset_id.split("/").pop());
      const species = fdweSpeciesLabel(record.fdwe_reference_species || record.fdwe_predicted_species);
      const fish = reference ? `Fish #${reference.entity_id.split(":").pop()}` : `Prediction P${record.observation_id.split(":").pop()}`;
      const estimate = withheld ? "Withheld" : prediction ? `${weightText(prediction.value)} · Available` : "—";
      const difference = prediction?.fdwe_error_g == null ? "—" : charts.weightDifference(prediction.fdwe_error_g, 0);
      const chosen = group.some(item => item.observation_id === selected);
      return `<button type="button" class="fdweRecord" data-chart-action="weight" data-chart-id="${esc(record.observation_id)}" aria-pressed="${chosen}">
        ${singlePhoto ? "" : `<span class="fdweRecordPhoto">${esc(photo)}</span>`}
        <span><strong>${esc(fish)}</strong><small>${esc(species)}</small></span>
        <span class="fdwePairActual">${esc(weightText(reference?.value))}</span>
        <span class="${withheld ? "fdweRecordWithheld" : "fdwePairPrediction"}">${esc(estimate)}</span>
        <span>${esc(difference)}</span>${info ? `<small class="fdweRecordNote">${esc(info)}</small>` : ""}
      </button>`;
    }).join("");
    const counted = (n, singular, plural = singular + "s") => `${n} ${n === 1 ? singular : plural}`;
    const photoCount = filtered ? `${new Set(records.map(record => record.asset_id)).size} of ${coverageCount} photos` : counted(coverageCount, "photo");
    return `<div class="fdweRecordSummary"><p>${photoCount} · ${counted(measured, "scale reading")} · ${counted(predictions.length, "estimate")}</p>
      <p>${available} available · ${predictions.length - available} withheld · ${counted(correct, "same-species match", "same-species matches")} · ${counted(wrong, "species mismatch", "species mismatches")}</p>
      <p>${counted(unmatchedReferences, "scale reading")} without a match · ${counted(predictions.length - correct - wrong, "unmatched prediction")}</p>
      <p>${errors.length ? `Mean absolute error ${num(errors.reduce((sum, error) => sum + error, 0) / errors.length)} g across ${counted(errors.length, "available same-species match", "available same-species matches")}.` : "No available same-species matches for weight error."}</p></div>
      ${rows ? `<div class="fdweRecords${singlePhoto ? "" : " across"}" tabindex="0" aria-label="Weight records">
        <div class="fdweRecord fdweRecordHeader" aria-hidden="true">${heading}<span>Fish</span><span>Scale</span><span>Estimate</span><span>Difference</span></div>${rows}</div>`
        : '<p class="chartEmpty">No records in this view.</p>'}`;
  }
  function revealFdweRecord(list, row) {
    const bounds = list.getBoundingClientRect();
    const { top, bottom } = row.getBoundingClientRect();
    const header = list.firstElementChild.getBoundingClientRect().height;
    const inset = list.clientTop;
    if (top < bounds.top + inset + header) list.scrollTop += top - (bounds.top + inset + header);
    else if (bottom > bounds.top + inset + list.clientHeight) list.scrollTop += bottom - (bounds.top + inset + list.clientHeight);
  }
  function renderWeightWorkspace() {
    const s = state.scenes.fdwe;
    const chart = $("#workChart");
    const focusedPair = document.activeElement.closest("#fdwePairs [data-chart-id], .fdweRecords [data-chart-id]")?.dataset.chartId;
    const previousList = chart.querySelector(".fdweRecords");
    const recordScroll = previousList?.scrollTop;
    const previousRecord = previousList?.querySelector('[aria-pressed="true"]')?.dataset.chartId;
    const secondary = s.analysis === "practice" || s.analysis === "test";
    const intervals = s.analysis === "intervals";
    $("#fdweView").value = s.analysis;
    $("#fdweChecks").hidden = !secondary;
    $("#fdweChartDock").hidden = secondary;
    $("#fdwePractice").hidden = s.analysis !== "practice";
    $("#fdweTestResults").hidden = s.analysis !== "test";
    $("#fdweIntervalControls").hidden = !intervals;
    $("#fdwePolicyControls").hidden = s.analysis === "practice";
    $("#fdweExport").hidden = secondary;
    chart.hidden = secondary;
    const policyGuide = $("#fdwePolicyGuide");
    if (s.analysis !== "compare") policyGuide.textContent = "";
    if (!s.snapshot) return;
    $("#workspaceHeading").textContent = "Estimate weight";

    const rows = fdweEvalRows();
    const selection = rows.find(row => row.id === s.selected);
    const predictions = selection && rows.filter(row => row.entityId === selection.entityId && row.evidenceSource === "regression");
    const prediction = predictions && (selection.evidenceSource === "regression" ? selection : predictions.find(paired) || predictions[0]);
    const reference = selection && rows.find(row => row.entityId === selection.entityId && row.evidenceSource === "measured");
    const weighed = reference?.effectiveValue;
    const estimated = prediction?.effectiveValue;
    const difference = estimated == null || weighed == null || !paired(prediction) ? "—" : charts.weightDifference(estimated, weighed);
    const species = reference?.meta?.species || prediction?.meta?.trueSpecies || prediction?.meta?.species;
    const withheld = prediction && prediction.status !== "accepted";
    const pairingNote = selection ? fdwePairingNote(s.snapshot.records.find(record => record.observation_id === selection.id)) : "";
    paintVerify(selection ? `
      <div class="resultName">${photoName(s.sampleId)} · ${photoFishLabel(selection).startsWith("P") ? "Unmatched prediction " : "Fish "}${esc(photoFishLabel(selection))}${species ? " · " + esc(human(species)) : ""}</div>
      <dl class="resultGrid fdweReadings">
        <div><dt>Scale reading</dt><dd>${weightText(weighed)}</dd></div>
        <div><dt>Estimate</dt><dd>${withheld ? "Withheld" : weightText(estimated)}</dd></div>
        <div><dt>Difference</dt><dd>${difference}</dd></div>
      </dl>
      ${withheld ? `<p class="statusText fdweReason changed" role="status">${esc(fdweReason(prediction))}</p>` : ""}
      ${pairingNote ? `<p class="hint">${esc(pairingNote)}</p>` : ""}
      <button class="miniBtn" data-audit="FDWE" data-record="${esc(selection.id)}" data-focus="inspect">Inspect record</button>` :
      `<div class="resultName">${photoName(s.sampleId)}</div><p class="hint">Select a box or a fish in the chart to inspect its records.</p>`);
    if (secondary) return;

    const level = $("#fdweLevel");
    const maxLevel = Math.min(0.99, Math.floor(100 * s.scores.length / (s.scores.length + 1)) / 100);
    const calibrationAvailable = maxLevel >= Number(level.min);
    level.disabled = !calibrationAvailable;
    $("#fdweTolerance").disabled = !calibrationAvailable;
    level.max = calibrationAvailable ? String(maxLevel) : "0.99";
    if (calibrationAvailable) s.level = Math.min(s.level, maxLevel);
    level.value = String(s.level);
    $("#fdweLevelValue").textContent = num(s.level, 2);
    $("#fdweTolerance").value = String(s.tolerance);
    $("#fdweToleranceValue").textContent = `±${s.tolerance} g`;
    $$("[data-level]").forEach(b => { b.disabled = !calibrationAvailable || Number(b.dataset.level) > maxLevel; });

    const all = fdweAllRecords();
    syncFdweSpeciesOptions(all ? Array.from(s.candidateRows.values()) : s.galleryRows);
    if (s.species && !$("#fdweSpecies").value) setWeightSpecies("", "Showing all species in this view.");
    const weightView = weightScope();
    const { singlePhoto, points, brushed, onlyChanged, countChanged, visible, displayed } = weightView;
    chart.dataset.fdweChart = all ? "records" : intervals || !singlePhoto ? "analysis" : "paired";
    $("#fdweSpeciesFilter").hidden = singlePhoto;
    const accepted = displayed.filter(p => p.accepted).length;
    const scope = singlePhoto ? photoName(s.sampleId) : `${fdweCoverageLabel()} · ${fdweSpeciesLabel(s.species)}`;
    const photoCount = s.gallery ? `${s.gallery.length} photos` : "Loading photos…";
    const groupCount = new Set(displayed.map(p => p.imageId)).size;
    const photos = singlePhoto ? "" : s.gallery && (brushed || onlyChanged || s.species || groupCount < s.gallery.length)
      ? ` · ${groupCount} of ${photoCount}` : ` · ${photoCount}`;
    const pairCount = `${displayed.length} matched ${displayed.length === 1 ? "pair" : "pairs"}`;
    const filters = [brushed && "Selected area", onlyChanged && "Affected only"].filter(Boolean);
    const affected = singlePhoto && !intervals && s.policyChange ? ` · ${countChanged} affected` : "";
    const summary = `${scope}${photos} · ${pairCount} · ${accepted} ${accepted === 1 ? "estimate" : "estimates"} available${affected}${filters.length ? " · " + filters.join(" · ") : ""}`;
    if (s.analysis === "compare") {
      const strict = s.policy === "fdwe_strict";
      const hasWithheld = accepted < displayed.length;
      let guidance = "";
      if (all) {
        $("#workspaceHeading").textContent = "Review measured and estimated weights";
        guidance = "Select a record to view its scale reading or estimate.";
      } else if (singlePhoto) {
        $("#workspaceHeading").textContent = !displayed.length ? "No paired estimate on this photo" :
          !accepted ? (displayed.length === 1 ? "Why was this estimate withheld?" : "Why were these estimates withheld?") :
          accepted === 1 ? "How close is this estimate to the scale reading?" :
          strict ? "Which estimates passed these checks?" : copy.fdwe[0];
        if (!strict && accepted > 0) {
          guidance = displayed.length === 2 && accepted === 2 ? "Compare the two fish, then try Species + edge." :
            "Compare the weights, then try Species + edge.";
        } else if (hasWithheld) {
          const differentReasons = displayed.length === 2 && accepted === 0 && displayed[0].reason !== displayed[1].reason;
          guidance = strict && differentReasons
            ? "Both estimates were withheld for different reasons. The measured weights remain."
            : "Scale readings remain available for withheld estimates.";
        }
      } else if (displayed.length) {
        guidance = strict ? (hasWithheld ? "Scale readings remain available for withheld estimates." : "") :
          "Try Species + edge to see which estimates are still available.";
      }
      if (policyGuide.textContent !== guidance) policyGuide.textContent = guidance;
    }
    const legend = singlePhoto
      ? '<span><i class="chartMeasured">┃</i>Scale reading</span><span><i class="chartEstimate">●</i>Estimate</span>' +
        (intervals ? '<span><i class="chartAccent">━</i>Prediction interval</span>' : "")
      : charts.weightScatterLegend(intervals);
    const views = `<div class="plotModes weightChartModes" role="group" aria-label="Weight chart view">
        <button class="miniBtn" data-weight-chart="paired" aria-pressed="${singlePhoto}">This photo</button>
        <button class="miniBtn" data-weight-chart="scatter" aria-pressed="${!singlePhoto}">Across photos</button></div>`;
    const evidence = intervals ? "" : `<div class="plotModes weightChartModes" role="group" aria-label="Weight evidence view">
        <button class="miniBtn" data-weight-evidence="paired" aria-pressed="${!all}">Paired weights</button>
        <button class="miniBtn" data-weight-evidence="records" aria-pressed="${all}">All records</button></div>`;
    const chartSelection = prediction?.id || selection?.id;
    const galleryStatus = !singlePhoto && s.galleryMissing ? `<div class="chartButtons">
      <span class="chartHint">${s.galleryMissing} ${s.galleryMissing === 1 ? "photo is" : "photos are"} unavailable.</span>
      <button class="miniBtn" data-weight-action="retry-gallery" ${s.galleryJob ? "disabled" : ""}>${s.galleryJob ? "Retrying…" : "Retry unavailable photos"}</button></div>` : "";
    if (all) {
      const records = fdweViewRecords(weightView, all);
      const photoCount = singlePhoto ? 1 : s.gallery?.length ?? 1;
      const coverage = singlePhoto ? `${fdweCoverageLabel()} · ${scope}` : scope;
      const speciesBasis = singlePhoto ? "" : '<p class="hint">Species comes from the scale record when matched. Unmatched estimates use the model species.</p>';
      weightPlotControls = null;
      updateWeightExport(singlePhoto, all);
      paintChart("Weight records", coverage, fdweRecordChart(records, chartSelection, singlePhoto, photoCount, !singlePhoto && Boolean(s.species)), galleryStatus + speciesBasis, views + evidence);
      const list = chart.querySelector(".fdweRecords");
      if (list) {
        list.dataset.scope = coverage;
        const sameScope = previousList?.dataset.scope === coverage;
        if (sameScope) list.scrollTop = recordScroll;
        const current = list.querySelector('[aria-pressed="true"]');
        if (current && (!sameScope || current.dataset.chartId !== previousRecord)) revealFdweRecord(list, current);
        if (focusedPair) list.querySelector(`[data-chart-id="${CSS.escape(focusedPair)}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
    const calculation = intervals && s.intervalCalculation;
    const { q } = quantile(s.scores, s.level);
    const intervalExtent = singlePhoto && intervals ? Math.max(0, ...points.map(point =>
      predictionInterval(point.estimate, q, s.level)?.upper ?? 0)) : 0;
    const pairMarkup = singlePhoto ? charts.weightPairs(points, chartSelection, intervals, intervalExtent) : "";
    const eligible = displayed.filter(p => p.interval);
    const covered = eligible.filter(p => p.within).length;
    const usable = eligible.filter(p => p.fits).length;
    const coverageHint = $("#fdweCoverageHint");
    coverageHint.textContent = calibrationAvailable ? "Sets the width of the prediction intervals." :
      s.devError ? "The development data could not load." : s.dev ? "Intervals are unavailable for this coverage." : "Loading development data…";
    const intervalNote = intervals ? `<p class="hint">${eligible.length ?
      `Observed coverage ${pct(covered / eligible.length)} (${covered}/${eligible.length}) · ${usable}/${eligible.length} within ±${s.tolerance} g tolerance.` :
      "No available intervals in the current view."}</p>
      ${s.devError ? '<button class="miniBtn" data-weight-action="retry-ranges">Retry loading intervals</button>' : ""}` : "";
    const toggleAffected = !singlePhoto && (onlyChanged || (intervals ? s.reason : s.policyChange));
    const title = intervals ? "Prediction intervals" : singlePhoto ? "Weights by fish" : "Weights across photos";
    updateWeightExport(singlePhoto, all);
    paintChart(title, summary,
      calculation ? intervalCalculation() : pairMarkup,
      `${calculation ? "" : `<div class="chartLegend">${legend}</div>`}
        ${singlePhoto ? '<p class="hint fdweDifferenceKey">Difference = estimate − scale reading</p>' : ""}
        ${intervalNote}${galleryStatus}
        <div class="chartButtons"><span class="chartHint" id="weightPlotHint"></span>
        ${brushed && !calculation ? '<button class="miniBtn" data-weight-action="clear-group">Clear group</button>' : ""}
        ${toggleAffected && !calculation ? `<button class="miniBtn" data-weight-action="toggle-changed" aria-pressed="${Boolean(onlyChanged)}"${countChanged || onlyChanged ? "" : " disabled"}>${onlyChanged ? "Show all" : `Show affected (${countChanged})`}</button>` : ""}
        ${intervals ? `<button class="miniBtn" data-weight-action="calculation" aria-pressed="${Boolean(calculation)}">${calculation ? "Show intervals" : "Calculation"}</button>` : ""}</div>`,
      views + evidence + (singlePhoto || calculation ? "" : `<div class="plotMagnification" role="group" aria-label="Scatter plot zoom">
        <button class="miniBtn" data-plot-zoom="in" aria-label="Zoom in">+</button>
        <button class="miniBtn" data-plot-zoom="out" aria-label="Zoom out">−</button>
        <button class="miniBtn" data-plot-zoom="reset">Reset view</button></div>
        <div class="plotModes" role="group" aria-label="Scatter plot drag mode">
          <button class="miniBtn" data-plot-mode="pan" aria-pressed="${s.plot.mode === "pan"}">Pan</button>
          <button class="miniBtn" data-plot-mode="group" aria-pressed="${s.plot.mode === "group"}">Select area</button>
        </div>`));
    if (focusedPair) chart.querySelector(`[data-chart-id="${CSS.escape(focusedPair)}"]`)?.focus({ preventScroll: true });
    let controlsState;
    weightPlotControls = singlePhoto || calculation ? null : charts.mountWeightScatter($("#chartSurface"), visible, {
      selected: chartSelection, brushed, viewState: s.plot, intervals,
      onPoint: selectWeightPoint,
      onGroup: ids => { if (ids.length) { s.brush = new Set(ids); renderWeightWorkspace(); refreshLedger(); } },
      onClearGroup: () => { s.brush = null; renderWeightWorkspace(); refreshLedger(); },
      onView: atHome => {
        const key = s.plot.mode + atHome;
        if (key === controlsState) return;
        controlsState = key;
        $$('[data-plot-mode]').forEach(button => button.setAttribute("aria-pressed", button.dataset.plotMode === s.plot.mode));
        $$('[data-plot-zoom="out"], [data-plot-zoom="reset"]').forEach(button => { button.disabled = atHome; });
        const hint = s.plot.mode === "group" ? "Drag to select a group." :
          atHome ? "Zoom in to pan." : "Drag to pan.";
        $("#weightPlotHint").textContent = hint;
      }
    });
  }

  function intervalCalculation() {
    const s = state.scenes.fdwe;
    const { q } = quantile(s.scores, s.level);
    return `<section class="fdweCalculation" aria-label="Prediction interval calculation">
      <div class="mathFormula weightMath"><math display="block"><mrow><mtext>Error</mtext><mo>=</mo><mrow><mo stretchy="true" symmetric="true" form="prefix">|</mo><mrow><mi>ln</mi><mo>(</mo><mfrac><mi>E</mi><mi>S</mi></mfrac><mo>)</mo></mrow><mo stretchy="true" symmetric="true" form="postfix">|</mo></mrow></mrow></math><math display="block"><mrow><mtext>Range</mtext><mo>=</mo><mi>E</mi><mo>×</mo><mo>[</mo><msup><mi>e</mi><mrow><mo>−</mo><mi>q</mi></mrow></msup><mo>,</mo><msup><mi>e</mi><mi>q</mi></msup><mo>]</mo></mrow></math></div>
      <p class="hint"><i>E</i> is estimated weight, <i>S</i> is weighed, and <i>q</i> is the error cutoff${q == null ? "" : ` (${num(q, 3)})`}.</p>
      <p class="hint">The interval uses residuals from photos that helped develop the model. Coverage on new fish may differ.</p>
    </section>`;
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
  const challengeFish = "21";
  const reviewSpecies = {
    "Atlantic cod": "Gadus morhua", "Haddock": "Melanogrammus aeglefinus",
    "Whiting": "Merlangius merlangus", "Atlantic herring": "Clupea harengus",
    "European hake": "Merluccius merluccius", "American plaice": "Hippoglossoides platessoides",
    "European plaice": "Pleuronectes platessa", "Common dab": "Limanda limanda",
    "Saithe": "Pollachius virens", "Horse mackerel": "Trachurus trachurus",
    "Anglerfish": "Lophius piscatorius", "Lemon sole": "Microstomus kitt", "Other / unknown": null
  };
  const reviewTrack = (s, e) => s.reviewEvidence?.tracks[e.entityId];
  function reviewedFish(s, e, ignoreManual = false) {
    const track = reviewTrack(s, e);
    const revision = ignoreManual ? null : s.reviews.get(e.entityId);
    const originalName = Object.keys(reviewSpecies).find(name => reviewSpecies[name] && reviewSpecies[name] === e.species) ||
      track?.votes.original?.name || null;
    const manual = Boolean(revision?.species);
    const species = manual ? reviewSpecies[revision.species] : e.species;
    return {
      track, revision, manual, species, name: manual ? revision.species : originalName,
      originalName, accepted: manual ? Boolean(species) : Boolean(e.speciesAccepted),
      quality: Boolean(revision?.endpoints) || !review.flags(track).length,
      px: revision?.endpoints?.px ?? (e.detection.measureValid && Number.isFinite(e.pxLength) ? e.pxLength : null)
    };
  }
  const fishvisReference = fish => fish.referenceObjectId === undefined ? fish.objectId : fish.referenceObjectId;
  const fishvisName = fish => fishvisReference(fish) != null ? `Fish #${fishvisReference(fish)}` :
    `Track ${fish.trackIds.join(" / ")} · ${fish.entityId}`;
  function loadFishvisCoverage() {
    return loadJSON(state.entry.assets.fishvisCoverage || "validation/fishledger/v2/fishvis-coverage.json").then(cache => {
      if (cache.schemaVersion !== "fishledger-fishvis-coverage-v1" || !Array.isArray(cache.entities)) {
        throw new Error("Full-clip measurement records are invalid.");
      }
      return cache;
    });
  }
  function validFishvisCoverage(saved, coverage) {
    if (!coverage) return false;
    const entities = [...saved.entities, ...coverage.entities];
    return typeof coverage.runId === "string" && entities.length === coverage.trackedRecords &&
      new Set(entities.map(fish => fish.entityId)).size === entities.length &&
      new Set(entities.map(fish => fish.objectId)).size === entities.length;
  }
  function setFishvisScope(scope) {
    const s = state.scenes.fishvis;
    const saved = s.evaluationCohort.entities;
    s.coverageScope = scope === "all" && s.coverage ? "all" : "evaluation";
    const rows = s.coverageScope === "all" ? [...saved, ...s.coverage.entities] : saved;
    s.entities = { ...s.evaluationCohort, entities: rows.slice().sort((a, b) =>
      a.objectId.localeCompare(b.objectId, undefined, { numeric: true })) };
    const previous = s.selected;
    if (!rows.some(fish => fish.objectId === s.selected)) s.selected = challengeFish;
    s.inspectedDetection = null;
    s.previous = null;
    s.scrubOrigin = null;
    $("#fvCoverageScope").value = s.coverageScope;
    $('#fvCoverageScope option[value="all"]').disabled = !s.coverage;
    $("#fvFish").innerHTML = s.entities.entities.map(fish =>
      `<option value="${esc(fish.objectId)}">${esc(fishvisName(fish))}</option>`).join("");
    const baseline = C.evaluateContracts(fishvisObservations("on", 0, true), "fishvis_v2_scale_on").observations;
    s.baselineWeights = new Map(baseline.filter(row => row.evidenceSource === "LWR").map(row => [row.entityId, row.effectiveValue]));
    buildFishvisSnapshot();
    renderCompatFishvisTable();
    renderFishvis();
    if (s.selected !== previous) seekFishvis();
  }
  function syncFishvisCoverageIssue(error) {
    $("#fvCoverageIssue").hidden = !error;
    $("#fvCoverageStatus").textContent = error ? "Full records could not load. Showing the original 13-fish evaluation set." : "";
  }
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
        loadJSON(state.entry.assets.fishvisCache),
        loadFishvisCoverage().catch(() => null),
        loadJSON(review.path + "evidence.json").catch(() => null)
    ]).then(([cfg, cache, coverage, evidence]) => {
      s.config = cfg; s.evaluationCohort = cache;
      s.coverage = validFishvisCoverage(cache, coverage) ? coverage : null;
      s.reviewEvidence = evidence?.version === "fishvis-measure-review-v1" && evidence.ratio === cfg.lengthModel.mmPerFeretPx ? evidence : null;
      s.loaded = true; s.error = null;
      syncFishvisCoverageIssue(!s.coverage);
      setFishvisScope("all");
    }).catch(e => { s.init = null; s.loaded = false; s.error = e; sceneError("fishvis", e); renderGuide(); });
    return s.init;
  }
  function fishvisScale(s, offset = s.offset) {
    const model = s.config.lengthModel;
    const ratio = model.mmPerFeretPx * (1 + offset / 100);
    return { ratio, id: offset ? `${model.calibrationId} (simulated ${offset}%)` : model.calibrationId };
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
  function fishvisObservations(scaleMode = state.scenes.fishvis.scale, offset = state.scenes.fishvis.offset, ignoreManual = false) {
    const s = state.scenes.fishvis, cfg = s.config;
    const scale = scaleMode === "on", calibration = fishvisScale(s, offset);
    const out = [];
    for (const e of s.entities.entities) {
      const detId = `det:${e.entityId}`, pxId = `px:${e.entityId}`, tlId = `tl:${e.entityId}`, wId = `w:${e.entityId}`;
      const effective = reviewedFish(s, e, ignoreManual);
      const hasPixels = Number.isFinite(effective.px) && effective.px > 0;
      const length = hasPixels && effective.quality ? effective.px * calibration.ratio : null;
      const model = cfg.species[effective.species];
      const range = (!effective.manual && e.range) || model, formula = (!effective.manual && e.formula) || model;
      const inRange = length == null || !range ? undefined : length >= range.minMm && length <= range.maxMm;
      const reviewed = effective.revision?.endpoints;
      const flags = review.flags(effective.track);
      const measurementReview = {
        policy: "fishvis-measure-review-v1",
        original: { species: effective.originalName, scientificName: e.species, accepted: e.speciesAccepted,
          px: e.pxLength, frame: e.detection.frameIndex, model: effective.track?.votes.original || null },
        evidence: { source: s.reviewEvidence?.sourceAsset || null, source_sha256: s.reviewEvidence?.sourceSHA256 || null,
          frames: effective.track?.frames.map(row => row.frame) || [], geometry: effective.track?.geometry || null,
          source_inspection: effective.track?.sourceInspection || null,
          multiframe_candidate: effective.track?.votes.multiframe || null },
        effective: { species: effective.name, scientificName: effective.species, accepted: effective.accepted,
          speciesSource: effective.manual ? "reviewer" : "model", measurementSource: reviewed ? "reviewer" : "model",
          quality: effective.quality, endpoints: reviewed || null },
        revisions: effective.revision?.events || []
      };
      const base = { split: "dev_demo", frameIndex: e.detection.frameIndex, timeS: e.detection.timeS,
        trackIds: e.trackIds, bbox: e.detection.bbox, evidenceRef: e.evidence.crop || e.evidence.observation || null,
        auditReasons: e.auditReasons || [] };
      const frame = reviewed && effective.track?.frames.find(row => row.frame === reviewed.frame);
      const measurement = { ...base, ...frame && {
        frameIndex: frame.frame, timeS: (frame.frame - 760) / 8, bbox: frame.box, evidenceRef: reviewed.asset
      }, auditReasons: [...base.auditReasons, ...(!effective.quality ? flags : [])], measurementReview };
      const referenceObjectId = fishvisReference(e);
      const refFields = referenceObjectId == null ? {} : { referenceId: `fishvis:object:${referenceObjectId}`,
        referenceValue: e.evaluationOnly?.truthLengthMm, referenceUnit: e.evaluationOnly ? "mm" : null,
        referenceProvenance: { dataset: "FishVIS v1.02", objectId: referenceObjectId, batch: "batch_04",
          ...(e.evaluationOnly ? { field: "length_information", note: "XML reference; evaluation only" }
            : { note: "Reference identity from the saved per-frame matching evaluation" }) } };
      out.push(Object.assign({}, base, {
        id: detId, entityId: e.entityId, observationType: "count", evidenceSource: "detection",
        value: 1, unit: "fish", method: "fishvis-det-r5", methodVersion: "fishvis-det-r5",
        facts: { detectionValid: e.detection.detValid }, dedupeKey: `${e.entityId}|count|detection`, dependsOn: []
      }));
      out.push(Object.assign({}, measurement, {
        id: pxId, entityId: e.entityId, observationType: "length", evidenceSource: "detection",
        value: hasPixels ? effective.px : null, unit: "px", method: reviewed ? "reviewer-endpoints" : "fishvis-det-r5",
        methodVersion: reviewed ? "fishvis-measure-review-v1" : "fishvis-det-r5",
        facts: { detectionValid: e.detection.detValid, bboxValid: hasPixels, imageValid: true },
        dedupeKey: `${e.entityId}|length|px`, dependsOn: [detId]
      }));
      out.push(Object.assign({}, measurement, refFields, {
        id: tlId, entityId: e.entityId, observationType: "length", evidenceSource: "regression",
        value: length, unit: "mm", method: "fixed-view-ratio", methodVersion: cfg.lengthModel.id,
        calibrationId: scale ? calibration.id : cfg.lengthModel.calibrationId,
        facts: { requiresScale: true, scaleValid: scale, lengthTypeMatch: true, imageValid: effective.quality,
          methodKnown: true, calibrationRequired: true },
        dedupeKey: `${e.entityId}|length|mm`, dependsOn: [pxId]
      }));
      const wVal = length != null && formula ? formula.a * Math.pow(length / 10, formula.b) : null;
      const legacyG = scale && effective.quality && effective.accepted && inRange && e.detection.detValid ? wVal : null;
      const weightResearch = window.ResearchLWR?.evaluate({
        species: effective.name, accepted: effective.accepted, lengthMm: scale ? length : null,
        scale, quality: Boolean(effective.track) && effective.quality, simulated: offset !== 0, legacyG
      });
      out.push(Object.assign({}, measurement, refFields, {
        id: wId, entityId: e.entityId, observationType: "weight", evidenceSource: "LWR",
        value: wVal, unit: "g", method: "LWR-fishvis-v2", methodVersion: "fishvis-v2",
        calibrationId: scale ? calibration.id : cfg.lengthModel.calibrationId,
        weightResearch,
        facts: { scaleValid: scale, lengthValid: scale && hasPixels && effective.quality, lengthTypeMatch: true,
          lengthInRange: inRange, speciesFormula: Boolean(formula), speciesAccepted: effective.accepted,
          imageValid: effective.quality, methodKnown: true },
        dedupeKey: `${e.entityId}|weight|LWR`, dependsOn: [tlId]
      }));
    }
    return out;
  }
  function buildFishvisSnapshot() {
    const s = state.scenes.fishvis;
    s.snapshot = L.makeSnapshot({
      scene: "FishVIS", run_id: s.coverageScope === "all" ? s.coverage.runId : "fishvis-41s-b-cohort", mode: s.mode,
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
      b.disabled = false;
      b.classList.toggle("on", b.dataset.scale === s.scale);
      b.setAttribute("aria-pressed", b.dataset.scale === s.scale);
    });
    $("#fvFish").value = s.selected;
    const offset = $("#fvOffset");
    offset.value = String(s.offset);
    const progress = (s.offset - Number(offset.min)) / (Number(offset.max) - Number(offset.min));
    offset.style.setProperty("--fv-offset-position", progress * 100 + "%");
    offset.disabled = s.scale === "off";
    $$("[data-offset]").forEach(b => { b.disabled = s.scale === "off"; });
    $("#fvOffsetValue").textContent = (s.offset > 0 ? "+" : "") + s.offset + "%";
    renderCascade();
    drawFishvisOverlay();
    renderGuide();
    if (state.tab === "fishvis") renderMeasurementWorkspace();
  }
  function renderCascade() {
    const el = $("#fvCascade");
    if (!el) return;
    const s = state.scenes.fishvis;
    if (!s.snapshot) { el.replaceChildren(); return; }
    const ev = s.snapshot.evaluation.observations;
    const acc = f => ev.filter(o => o.status === "accepted" && f(o)).length;
    const det = acc(o => o.evidenceSource === "detection" && o.observationType === "count");
    const px = acc(o => o.evidenceSource === "detection" && o.observationType === "length");
    const tl = acc(o => o.evidenceSource === "regression" && o.observationType === "length");
    const lwr = acc(o => o.evidenceSource === "LWR");
    const total = s.entities.entities.length;
    let withdrawn = 0, restored = 0, updated = 0;
    for (const o of ev) {
      if (o.evidenceSource !== "LWR") continue;
      const before = s.previous?.get(o.id);
      if (!before) continue;
      if (before.value != null && o.effectiveValue == null) withdrawn++;
      if (before.value == null && o.effectiveValue != null) restored++;
      if (before.value != null && o.effectiveValue != null && Math.abs(before.value - o.effectiveValue) > 0.0001) updated++;
    }
    const changes = [withdrawn && `${withdrawn} withheld`, restored && `${restored} restored`, updated && `${updated} updated`].filter(Boolean);
    const summary = `${lwr} of ${total} weight estimates available${changes.length ? ` (${changes.join(", ")})` : ""}`;
    if ($("#fvBatchSummary").textContent !== summary) $("#fvBatchSummary").textContent = summary;
    $("#fvOutputs").hidden = !s.batch || state.tab !== "fishvis";
    $("#fvBatchView").textContent = s.batch ? "Back to fish" : "Batch";
    $("#fvBatchView").setAttribute("aria-pressed", s.batch);
    el.innerHTML = [["Accepted detections", det], ["Pixel lengths", px], ["Total lengths", tl], ["Weight estimates", lwr]]
      .map(([label, count]) => `<div class="node ${count ? "valid" : "revoked"}"><span>${label}</span><strong class="nodeCount">${count}/${total}</strong></div>`).join("");
    const batch = $("#fvBatchResearch");
    if (!s.batch) { batch.replaceChildren(); return; }
    const rows = fvByEntity();
    batch.innerHTML = `<table aria-label="Batch weight evidence"><caption>Study comparisons (${Object.values(rows).filter(row => row["LWR:weight"]?.weightResearch?.referenceG != null).length}) are excluded from totals.</caption><thead><tr><th scope="col">Record</th><th scope="col">Length</th><th scope="col">Reporting tier</th>
      <th scope="col">Estimate</th><th scope="col">Study comparison</th></tr></thead><tbody>${
      s.entities.entities.map(fish => {
        const row = rows[fish.entityId]["LWR:weight"];
        const research = row.weightResearch;
        return `<tr><th scope="row"><button type="button" class="miniBtn" data-batch-fish="${esc(fish.objectId)}">${esc(fishvisName(fish))}</button></th>
          <td>${lengthText(rows[fish.entityId]["regression:length"].effectiveValue)}</td><td>${esc(research?.reportingTier || research?.tier || (row.effectiveValue == null ? "Withheld" : "Legacy estimate"))}</td>
          <td>${weightText(row.effectiveValue)}</td><td>${weightText(research?.referenceG)}</td></tr>`;
      }).join("")}</tbody></table>`;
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
    const recorded = paused ? fishvisFrameEntities(time) : [];
    const recordedIds = new Set(recorded.map(e => e.objectId));
    // The playback cache comes from a separate decode. Hide a coincident
    // playback box while showing the source box, without transferring its ID.
    const unmatched = recorded.filter(e => fishvisReference(e) == null);
    return [
      ...sampled.filter(box => !recordedIds.has(box.objectId) && !unmatched.some(e =>
        box.bbox.every((edge, i) => Math.abs(edge - e.detection.bbox[i]) <= 1))),
      ...recorded.map(e => ({ objectId: e.objectId, bbox: e.detection.bbox, recorded: true }))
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
    const hint = s.playbackUnavailable ? "Playback boxes could not load. Saved measurement frames are available." : "";
    const frameHint = $("#fvFrameHint");
    if (frameHint.textContent !== hint) frameHint.textContent = hint;
    const atMeasurement = fishvisAtMeasurementFrame(s.selected, time) && !s.inspectedDetection;
    if (state.tab === "fishvis") {
      const atDetection = v.paused && !v.seeking && !s.inspectedDetection && near.some(box => box.recorded && box.objectId === s.selected);
      const label = atMeasurement ? "Measurement frame" : atDetection ? "Recorded detection frame" : `Video at ${num(time, 2)} s`;
      if ($("#mediaLabel").textContent !== label) $("#mediaLabel").textContent = label;
      const progress = s.guideProgress;
      if (progress && s.guide === 0) {
        const atTarget = atMeasurement && s.selected === challengeFish;
        if (atTarget && progress.frameSeek) {
          if (progress.frameSeek.inspect) progress.frameSeen = true;
          progress.frameSeek = null;
          progress.frameFailed = false;
          progress.atTarget = true;
          renderGuide();
        } else if (progress.atTarget !== atTarget) {
          progress.atTarget = atTarget;
          renderGuide();
        }
      }
    }
    const weights = s.snapshot.evaluation.observations;
    const visible = s.layer === "evidence" ? near : s.layer === "selected" ? near.filter(e =>
      s.inspectedDetection ? e === s.inspectedDetection : e.objectId === s.selected) : [];
    s.displayBoxes = visible;
    const boxes = visible.map(e => {
      const inspected = e === s.inspectedDetection;
      const hot = !s.inspectedDetection && e.objectId === s.selected;
      const entry = s.entities.entities.find(fish => fish.objectId === e.objectId);
      const weight = entry && weights.find(row => row.evidenceSource === "LWR" && row.entityId === entry.entityId);
      const status = !entry?.detection.measureValid ? "detected" : weight?.status === "accepted" ? "available" : "withheld";
      const frameLabel = s.step === "frame" && e.recorded ? ` · frame ${entry.detection.frameIndex}` : "";
      return {
        bbox: e.bbox.map((value, i) => value / (i % 2 ? rect.vh : rect.vw)),
        label: hot && entry ? `${fishvisName(entry)}${frameLabel}` : inspected ? "Playback detection" : "",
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
  function fishvisAtMeasurementFrame(objectId = state.scenes.fishvis.selected, time = $("#fvVideo").currentTime) {
    const video = $("#fvVideo");
    return video.paused && !video.error && !video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      fishvisFrameEntities(time).some(fish => fish.objectId === objectId && fish.detection.measureValid);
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
      // Both saved FishVIS clips have the same black margins in the decoded frames.
      v.closest(".stageView").toggleAttribute("data-fv-letterboxed", v.videoWidth === 678 && v.videoHeight === 542);
      drawFishvisOverlay(); seekFishvis();
    });
    v.addEventListener("loadeddata", drawFishvisOverlay);
    v.addEventListener("error", () => {
      const progress = s.guideProgress;
      if (progress && s.guide === 0) {
        progress.frameFailed = true;
        renderGuide();
      }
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
    stage.append(status);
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
    video.addEventListener("canplay", () => report(""));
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
    if (s.selected !== String(objectId)) s.guideFinished = false;
    s.selected = String(objectId);
    s.inspectedDetection = null;
    if (s.selected !== challengeFish && s.guideProgress) s.guideProgress.frameSeek = null;
    if (s.loaded) { renderFishvis(); seekFishvis(); }
  }

  function positionChallengeFrame(inspect = false) {
    const s = state.scenes.fishvis, progress = s.guideProgress;
    if (!progress || s.guide !== 0 || s.selected !== challengeFish) return;
    const request = { inspect };
    progress.frameSeek = request;
    progress.inspectRequested = inspect;
    progress.frameFailed = false;
    const video = $("#fvVideo");
    if (video.error) video.load();
    if (!fishvisAtMeasurementFrame(challengeFish)) seekFishvis();
    drawFishvisOverlay();
    renderGuide();
    setTimeout(() => {
      if (s.guide !== 0 || s.guideProgress?.frameSeek !== request) return;
      progress.frameSeek = null;
      progress.frameFailed = true;
      renderGuide();
    }, 5000);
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
  function lwrDetails(research) {
    if (!research) return "";
    return `<div class="fvResearchDetails">${window.ResearchLWR?.html(research) || ""}</div>`;
  }
  function saveFishReview(entity, action, change) {
    const s = state.scenes.fishvis, id = entity.entityId;
    const revision = s.reviews.get(id) || { species: null, endpoints: null, events: [] };
    const values = () => {
      const rows = fvByEntity()[id];
      const effective = reviewedFish(s, entity);
      return { species: effective.name, speciesAccepted: effective.accepted, geometryPass: effective.quality,
        pixels: rows["detection:length"].effectiveValue, lengthMm: rows["regression:length"].effectiveValue,
        weightG: rows["LWR:weight"].effectiveValue, tier: rows["LWR:weight"].weightResearch?.tier ?? null };
    };
    const before = values();
    const next = action === "restore" ? { species: null, endpoints: null, events: revision.events } :
      { ...revision, ...(action === "species" ? { species: change.species } : { endpoints: change.endpoints }) };
    s.reviews.set(id, next);
    s.previous = new Map(s.snapshot.evaluation.observations.map(row => [row.id, { status: row.status, value: row.effectiveValue }]));
    s.mode = s.offset ? "simulation" : "cached";
    buildFishvisSnapshot();
    const reviewDraft = s.reviewDrafts.get(id);
    if (action === "restore") Object.assign(reviewDraft, { points: [], complete: false, species: "", message: "Restored the saved decision and original outline." });
    if (action === "species") reviewDraft.message = `Reviewer selected ${change.species}.`;
    if (action === "endpoints") reviewDraft.message = "Applied source-frame endpoints and recalculated the length.";
    const index = revision.events.length;
    next.events = [...revision.events, {
      revision: index + 1, parent_revision: index || null, time: new Date().toISOString(), source: "researcher_review", action,
      ...change, before, after: values()
    }];
    buildFishvisSnapshot();
    if (s.guide === 3 && action === "restore") s.guideProgress.estimateRestored = true;
    refreshLedger();
    paintMode();
  }
  function fishvisMissingMeasurement(fish) {
    const notes = fish.auditReasons || [];
    if (notes.includes("near_frame_edge") && notes.includes("overlap")) return "The fish reaches the frame edge, with overlap in some saved observations.";
    if (notes.includes("near_frame_edge")) return "The fish reaches the frame edge in its saved observations.";
    if (notes.includes("overlap")) return "The fish overlaps another fish in its saved observations.";
    return "No valid pixel measurement was saved for this record.";
  }
  function fitFishvisChartLabels() {
    const plot = $("#fishvisPlot");
    if (!plot?.clientWidth) return;
    const scale = plot.getScreenCTM()?.a;
    if (scale > 0) plot.style.setProperty("--fv-axis-font", parseFloat(getComputedStyle($("#chartSummary")).fontSize) / scale + "px");
  }
  function renderMeasurementWorkspace() {
    const s = state.scenes.fishvis, e = s.entities.entities.find(x => x.objectId === s.selected);
    if (!e) return;
    $("#ctrl-fishvis").dataset.evidenceStage = s.inspectedDetection ? "" : s.step;
    $$("[data-layer]").forEach(b => {
      b.classList.toggle("on", b.dataset.layer === s.layer);
      b.setAttribute("aria-pressed", b.dataset.layer === s.layer);
    });
    if (s.inspectedDetection) {
      const id = s.inspectedDetection.objectId;
      paintVerify(`
        <div class="measureVerify">
          <div class="resultName">${id ? `Playback fish #${esc(id)}` : "Playback detection"}</div>
          <p class="statusText">This playback detection has no linked record in the selected set.</p>
          <dl class="resultGrid verifyReadouts"><div><dt>Pixels</dt><dd>—</dd></div><div><dt>Length</dt><dd>—</dd></div>
            <div><dt>Estimated</dt><dd>—</dd></div></dl>
        </div>`);
      paintChart("Length vs. weight", "", '<p class="chartHint">Choose a recorded fish to view its curve.</p>');
      return;
    }

    const by = fvByEntity(), rows = by[e.entityId];
    const pixels = rows["detection:length"], tl = rows["regression:length"], w = rows["LWR:weight"];
    const effective = reviewedFish(s, e);
    const model = s.config.species[effective.species];
    const range = (!effective.manual && e.range) || model, formula = (!effective.manual && e.formula) || model;
    const { ratio } = fishvisScale(s);
    const length = tl.effectiveValue, weight = w.effectiveValue;
    const lengthLabel = length != null && s.offset !== 0 ? "Simulated length" : "Length";
    const identity = effective.manual ? `${effective.name} · Human review` :
      pixels.effectiveValue == null ? "Detection only" : effective.accepted ? effective.name || "Species accepted" : "Species unconfirmed";
    let reason = "";
    if (pixels.effectiveValue == null) reason = fishvisMissingMeasurement(e);
    else if (!effective.quality) reason = review.flags(effective.track).map(flag => review.messages[flag]).join(" ");
    else if (s.scale === "off") reason = "Calibration missing";
    else if (range && length > range.maxMm) reason = `Above the FishVIS limit of ${range.maxMm} mm`;
    else if (range && length < range.minMm) reason = `Below the FishVIS limit of ${range.minMm} mm`;
    else if (!effective.accepted) reason = "Species identification uncertain";
    else if (weight == null) reason = reasonText(w);
    if (model && pixels.effectiveValue != null) {
      const peers = s.entities.entities.filter(other => other !== e &&
        by[other.entityId]["LWR:weight"].measurementReview?.effective.scientificName === effective.species);
      const records = peers.filter(other => by[other.entityId]["LWR:weight"].effectiveValue != null)
        .map(other => ({ id: other.objectId, label: fishvisName(other), length: by[other.entityId]["regression:length"].effectiveValue,
          weight: by[other.entityId]["LWR:weight"].effectiveValue }));
      const slider = $("#fvOffset");
      const baseRatio = fishvisScale(s, 0).ratio;
      const factors = [slider.min, slider.max].map(offset => 1 + Number(offset) / 100);
      const baseline = effective.quality ? effective.px * baseRatio : null;
      const scaleBounds = baseline == null ? [] : factors.map(factor => baseline * factor);
      const focusLengths = peers.flatMap(other => {
        const peer = by[other.entityId];
        const decision = peer["LWR:weight"].measurementReview.effective;
        const px = peer["detection:length"].effectiveValue;
        if (!decision.accepted || !decision.quality || !Number.isFinite(px)) return [];
        const window = (decision.speciesSource === "model" && other.range) || model;
        const from = Math.max(px * baseRatio * factors[0], window.minMm);
        const through = Math.min(px * baseRatio * factors[1], window.maxMm);
        return from <= through ? [from, through] : [];
      });
      const canFocus = focusLengths.length > 0 || scaleBounds.length > 0;
      const full = !canFocus || s.lengthWeightView === "full";
      const baselineWeight = baseline != null && !effective.revision?.endpoints && !effective.manual && (s.offset || weight == null)
        ? s.baselineWeights.get(e.entityId) ?? null : null;
      const research = w.weightResearch;
      const study = research?.studyFormula && { ...research.studyFormula,
        minMm: research.studyFormula.rangeMm[0], maxMm: research.studyFormula.rangeMm[1] };
      const project = { a: formula.a, b: formula.b, minMm: range.minMm, maxMm: range.maxMm };
      const studyWeight = research?.referenceG ?? null;
      const active = { id: e.objectId, label: fishvisName(e), baseline, baselineWeight, length, weight, studyWeight, scaleBounds, simulated: s.offset !== 0 };
      const name = effective.accepted ? model.commonName : `Possible ${model.commonName.toLowerCase()}`;
      const headline = study ? `${name} · Cefas study ${study.minMm}–${study.maxMm} mm` : name;
      const curveKey = `<div class="chartLegend fvCurveLegend">
        ${study ? '<span><i class="fvStudyKey" aria-hidden="true"></i>Cefas study curve</span>' : ""}
        <span><i class="fvProjectKey" aria-hidden="true"></i>FishVIS window <b>${range.minMm}–${range.maxMm} mm</b></span>
      </div>`;
      const curveControls = `<div class="fvCurveControls">
        ${canFocus ? `<button type="button" class="miniBtn" id="fvCurveZoom" aria-controls="fishvisPlot">${full ? "Zoom to fish records" : "Show full curve"}</button>` : ""}
        ${study ? '<button type="button" class="miniBtn" data-coefficients aria-haspopup="dialog">Compare a &amp; b</button>' : ""}
      </div>`;
      const estimateStatus = `<span>${weight == null ? `<i class="fvWithheldKey" aria-hidden="true"></i>FishVIS estimate <b>withheld</b>` :
        `<i class="fvEstimateKey" aria-hidden="true"></i>${s.offset ? "Simulated estimate" : "FishVIS estimate"} <b>${weightText(weight)}</b>`}</span>`;
      const studyStatus = study ? `<span>${studyWeight == null ? "Study comparison unavailable" :
        `<i class="fvComparisonKey" aria-hidden="true"></i>Study comparison <b>${weightText(studyWeight)}</b>`}</span>` : "";
      const selectedStatus = `<div class="chartLegend fvCurveReadout">
        <span><b>${esc(active.label)}</b> · ${length == null ? "Physical length unavailable" : `${lengthText(length)}${s.offset ? " at simulated scale" : ""}`}</span>
        ${estimateStatus}${studyStatus}${baselineWeight == null ? "" : '<span>○ Saved-scale reference</span>'}
      </div>`;
      paintChart("Length vs. weight", headline,
        curveKey + curveControls + charts.lengthWeight(project, study, active, records, focusLengths, full), selectedStatus);
      const zoom = $("#fvCurveZoom");
      if (zoom) zoom.onclick = () => {
        s.lengthWeightView = full ? "records" : "full";
        renderMeasurementWorkspace();
        $("#fvCurveZoom")?.focus({ preventScroll: true });
      };
      requestAnimationFrame(fitFishvisChartLabels);
    } else {
      const hint = pixels.effectiveValue == null ? "A saved pixel length is required for the curve." : "The saved species has no supported length–weight curve.";
      paintChart("Length vs. weight", "", `<p class="chartHint">${esc(hint)}</p>`);
    }

    const steps = {
      frame: { label: "Frame", record: rows["detection:count"], calculation: `Saved detection in frame ${e.detection.frameIndex} at ${num(e.detection.timeS, 2)} s.` },
      pixel: { label: "Pixels", record: pixels, calculation: pixels.effectiveValue == null ? "No reliable pixel length is available."
        : effective.revision?.endpoints ? `Reviewer marked both endpoints on frame ${effective.revision.endpoints.frame}.`
        : !effective.quality ? "The saved outline span is retained for review. Endpoint quality checks block total length."
        : "Pixel length is the longest distance across the detected outline. The frame shows the saved detection box." },
      length: { label: lengthLabel, record: tl, calculation: pixels.effectiveValue == null ? "A physical length needs a reliable pixel length."
        : !effective.quality ? "Inspect the source frame and verify the endpoints to recover total length."
        : length == null ? "The conversion needs a millimetres-per-pixel calibration."
        : `${s.offset ? "Simulated" : "Saved"} calibration · ${num(pixels.effectiveValue)} px × ${num(ratio, 4)} mm/px ≈ ${lengthText(length)}` },
      weight: { label: "Estimated weight", record: w, calculation: weight == null ? "FishVIS needs a confirmed species and a length in its weight range."
        : `${formula.a} × (${num(length / 10, 2)} cm)^${formula.b} ≈ ${weightText(weight)}` }
    };
    const options = [...new Set([...Object.keys(reviewSpecies), ...(effective.track?.votes.original?.top3 || []).map(candidate => candidate[0])])]
      .sort((a, b) => a.localeCompare(b));
    if (!s.reviewDrafts.has(e.entityId)) s.reviewDrafts.set(e.entityId, {});
    const draft = s.reviewDrafts.get(e.entityId);
    const reviewPanel = { track: effective.track, revision: effective.revision, draft, data: s.reviewEvidence, options,
      original: { name: effective.originalName, accepted: e.speciesAccepted }, effective };
    const step = steps[s.step];
    const readout = (key, label, value) => {
      return `<button class="miniBtn measureReadout" type="button" data-step="${key}" data-focus="step-${key}" aria-label="${label}${value ? `, ${value === "—" ? "unavailable" : value}` : ""}" aria-controls="fvCalculation" aria-pressed="${s.step === key}">
        ${value ? `<strong class="measureReadoutValue">${value}</strong>` : ""}<span class="measureReadoutLabel">${label}</span>
      </button>`;
    };
    paintVerify(`
      <div class="measureVerify" data-fish-id="${esc(e.objectId)}" data-weight-available="${weight != null}">
        <div class="fvChainHeader">
          <div class="resultName">${esc(fishvisName(e))} · ${esc(identity)} · ${num(e.detection.timeS, 2)} s</div>
          <button class="miniBtn" data-audit="FishVIS" data-record="${esc(step.record.id)}" data-focus="audit">Inspect record</button>
        </div>
        <div class="fvMeasureChain" role="group" aria-label="Calculation stages">
          ${readout("frame", "Frame", "")}
          <span aria-hidden="true">→</span>${readout("pixel", "Pixels", pixels.effectiveValue == null ? "—" : `${num(pixels.effectiveValue)} px`)}
          <span aria-hidden="true">→</span>${readout("length", lengthLabel, lengthText(length))}
          <span aria-hidden="true">→</span>${readout("weight", "Estimated", weightText(weight))}
        </div>
        <p class="statusText" id="fvMeasureReason">${esc(reason)}</p>
        <div class="fvMeasureDetails">
          <section class="measureDetail" id="fvCalculation" aria-label="${step.label} evidence">
            <p class="equation">${esc(step.calculation)}</p>
          </section>
          <div class="fvEvidencePanels">
            ${lwrDetails(w.weightResearch)}
            ${review.markup(reviewPanel)}
          </div>
        </div>
      </div>`);
    const panel = $("#fvReview");
    if (panel) {
      panel.ontoggle = () => {
        if (panel.open && s.guide === 2 && e.objectId === challengeFish) {
          s.guideProgress.reviewSeen = true;
          renderGuide();
        }
      };
      review.bind(panel, { ...reviewPanel, allowed: options, rerender: renderFishvis, save: (action, change) => saveFishReview(e, action, change) });
    }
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
    s.guideFinished = false;
    if (s.guide >= 1) s.step = "weight";
    buildFishvisSnapshot();
    s.offsetPending = dragging;
    if (!dragging) observeGuideScale();
    renderFishvis();
    refreshLedger();
    paintMode();
  }
  const challenge = [
    ["Where did this estimate come from?", "Select Frame in the calculation chain or click Fish #21 in its measurement frame."],
    ["What survives without calibration?", "Turn calibration Off and compare pixels, total length, and estimated weight."],
    ["What does the model see across frames?", "Turn calibration On at 0% and open Review frames & measurements."],
    ["Can you record and reverse a review?", "Confirm Haddock under Reviewer species. Then restore the saved model and length."]
  ];

  function guideEvidence() {
    const s = state.scenes.fishvis;
    if (!s.loaded || s.selected !== challengeFish || s.inspectedDetection) return null;
    const fish = s.entities.entities.find(entry => entry.objectId === challengeFish);
    if (!fish) return null;
    const rows = fvByEntity()[fish.entityId];
    const detection = rows["detection:count"], pixels = rows["detection:length"];
    const length = rows["regression:length"], weight = rows["LWR:weight"];
    const accepted = row => row.status === "accepted" && Number.isFinite(row.effectiveValue);
    const hasReason = (row, code) => row.reasons.some(reason => reason.code === code);
    const chain = accepted(detection) && accepted(pixels) && pixels.dependsOn.includes(detection.id) &&
      length.dependsOn.includes(pixels.id) && weight.dependsOn.includes(length.id);
    const baseline = chain && s.scale === "on" && s.offset === 0 && accepted(length) && accepted(weight);
    const pixelsOnly = chain && s.scale === "off" && length.effectiveValue == null && weight.effectiveValue == null &&
      hasReason(length, "scale_missing") && hasReason(weight, "scale_missing");
    return { fish, pixels, length, weight, chain, baseline, pixelsOnly };
  }

  function observeGuideScale() {
    const s = state.scenes.fishvis, progress = s.guideProgress;
    if (!progress || s.offsetPending) return;
    const evidence = guideEvidence();
    if (!evidence) return;
    if (s.guide === 1 && evidence.pixelsOnly) progress.calibrationOff = true;
  }

  function guideResult() {
    const s = state.scenes.fishvis, progress = s.guideProgress;
    const waiting = message => ({ message, complete: false });
    const done = message => ({ message, complete: true });
    if (state.tab !== "fishvis" || !progress || s.guide < 0) return waiting("");
    if (!s.loaded || (s.guide === 0 && progress.frameFailed)) return waiting(s.error ? "The saved measurements could not load." : "The measurement frame could not load.");
    if (s.selected !== challengeFish || s.inspectedDetection) return waiting("Return to Fish #21 to continue.");
    const evidence = guideEvidence();
    if (!evidence?.chain) return waiting("The saved measurement results are unavailable.");
    const { fish, pixels, length, weight } = evidence;
    if (s.guide === 0) {
      if (progress.frameSeek) return waiting("Locating the measurement frame…");
      if (progress.frameSeen && fishvisAtMeasurementFrame(challengeFish)) {
        if (!evidence.baseline) return waiting("Still needed: restore the estimate with calibration On at 0%.");
        return done(`Fish #${fish.objectId} · ${num(pixels.effectiveValue)} px → ${lengthText(length.effectiveValue)} → ${weightText(weight.effectiveValue)}`);
      }
      return waiting("Still needed: inspect the measurement frame.");
    }
    if (s.guide === 1) return progress.calibrationOff && evidence.pixelsOnly
      ? done(`${num(pixels.effectiveValue)} px remains. Length and weight need calibration.`)
      : waiting("Still needed: turn calibration Off.");
    if (s.offsetPending) return waiting("Release the slider or key to confirm the adjustment.");
    if (s.guide === 2) {
      if (!evidence.baseline) return waiting("Restore calibration at the saved scale to recover the estimate.");
      return progress.reviewSeen ? done("Source frames and classifier scores are available for review.")
        : waiting("Open Review frames & measurements.");
    }
    const edits = s.reviews.get(fish.entityId)?.events || [];
    if (!edits.some(edit => edit.action === "species" && edit.species === "Haddock")) return waiting("Confirm Haddock in the reviewer species menu.");
    return progress.estimateRestored && evidence.baseline ? done(`Estimate restored · ${weightText(weight.effectiveValue)}`)
      : waiting("Restore the saved model and length. Ledger will retain both revisions.");
  }

  function renderGuide() {
    if (state.tab !== "fishvis") {
      for (const id of ["#fvGuideNav", "#fvGuideProgress", "#fvGuideMessage"]) $(id).hidden = true;
      return;
    }
    const { guide, guideFinished, loaded, error, selected, inspectedDetection, guideProgress } = state.scenes.fishvis;
    const active = guide >= 0, result = guideResult();
    const start = $("#fvGuideStart");
    start.disabled = !loaded && !error && !active;
    start.textContent = active || guideFinished ? "Exit challenge" : "Start challenge";
    start.setAttribute("aria-pressed", active || guideFinished);
    const heading = $("#workspaceHeading");
    const title = active ? challenge[guide][0] : guideFinished ? `Estimate restored · ${weightText(guideEvidence()?.weight.effectiveValue)}` : copy.fishvis[0];
    if (heading.textContent !== title) heading.textContent = title;
    $("#fvGuideNav").hidden = !active && !guideFinished;
    $("#fvGuideMessage").hidden = !active && !guideFinished;
    $("#fvGuideProgress").hidden = !active;
    $("#fvGuideProgress").textContent = active ? `Step ${guide + 1} of ${challenge.length}` : "";
    const status = $("#fvGuideStatus");
    const message = guideFinished ? "The image never changed. The evidence supporting the estimate did." : result.message;
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("complete", result.complete || guideFinished);
    const hintOpen = active && guideProgress.hint;
    $("#fvGuideHint").hidden = !active;
    $("#fvGuideHint").setAttribute("aria-expanded", Boolean(hintOpen));
    $("#fvGuideHintText").hidden = !hintOpen;
    $("#fvGuideHintText").textContent = hintOpen ? challenge[guide][1] : "";
    $("#fvGuideBack").hidden = !active;
    $("#fvGuideBack").disabled = guide <= 0;
    $("#fvGuideNext").hidden = !active;
    $("#fvGuideNext").disabled = !result.complete;
    $("#fvGuideNext").textContent = guide === challenge.length - 1 ? "Finish" : "Next";
    $("#fvGuideReturn").hidden = !active || !loaded || (selected === challengeFish && !inspectedDetection);
    $("#fvGuideRetry").hidden = !active || (!error && !(guide === 0 && guideProgress.frameFailed));
    $("#fvGuideInspect").hidden = !guideFinished;
  }

  /* ---------------------------------------------------------------- GRIIDC */
  const detectionCount = value => `${value} ${value === 1 ? "detection" : "detections"}`;
  const windowIsFull = s => s.start === 0 && s.end === s.counts.frames.length - 1;
  const exceedsInventory = (count, inventory) => inventory != null && count > inventory;
  function countInventory(s) {
    const count = s.counts?.inventory?.count;
    return Number.isFinite(count) ? count : null;
  }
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
        `<option value="${i}">${f.demoTimeS} s · ${detectionCount(f.count)}</option>`).join("");
      select.value = String(s.frame);
    }
    const range = $("#gFrameRange");
    if (range) {
      range.max = String(frames.length - 1);
      range.value = String(s.frame);
      const sample = frames[s.frame];
      range.setAttribute("aria-valuetext", `Sample at ${sample.demoTimeS} s, ${detectionCount(sample.count)}`);
    }
    const last = frames.length - 1;
    $("#gPrev").setAttribute("aria-disabled", String(s.frame === 0));
    $("#gNext").setAttribute("aria-disabled", String(s.frame === last));
    $("#gFrameOutside").hidden = s.frame >= s.start && s.frame <= s.end;
    $$("[data-gframe]").forEach(b => b.classList.toggle("on", s.frame === +b.dataset.gframe));
    const gb = $("#gBoxes"); if (gb) gb.checked = s.showBoxes;
    for (const [kind, index] of [["Start", s.start], ["End", s.end]]) {
      const input = $("#gWindow" + kind), seconds = frames[index].demoTimeS;
      input.max = String(last);
      input.value = String(index);
      input.setAttribute("aria-valuetext", `${seconds} ${seconds === 1 ? "second" : "seconds"}`);
      $("#g" + kind + "Time").textContent = seconds + " s";
      const duration = frames[last].demoTimeS - frames[0].demoTimeS;
      input.parentElement.style.setProperty("--" + kind.toLowerCase(), (duration ? 100 * (seconds - frames[0].demoTimeS) / duration : 0) + "%");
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
    if (!v || !f || v.readyState === 0) return;
    try { v.currentTime = f.demoTimeS; } catch (e) { /* metadata not ready */ }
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
    const timeEl = $("#gPlaybackTime");
    const sampledTime = s.counts.frames[s.frame].demoTimeS;
    const timeLabel = `${v.paused && Math.abs(t - sampledTime) < 0.025 ? sampledTime : num(t, 1)} s`;
    if (timeEl.textContent !== timeLabel) timeEl.textContent = timeLabel;
    const styled = boxes.map(b => {
      const hot = s.highlightTrack != null && b.trackId === s.highlightTrack;
      return {
        bbox: b.bbox,
        label: hot ? "T" + b.trackId : null,
        labelColor: COLORS.countTrack,
        color: hot ? COLORS.countTrack : s.highlightTrack == null ? COLORS.detected : COLORS.detected + "85",
        outline: hot,
        selected: hot
      };
    }).sort((a, b) => Number(a.selected) - Number(b.selected));
    drawBoxes(c, styled, rect, { color: COLORS.detected });
  }
  function setGriidcFrame(value, reviewingPeak = false) {
    const s = state.scenes.griidc;
    s.reviewingPeak = reviewingPeak;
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
    s.reviewingPeak = false;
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
        button.innerHTML = `<span>${detectionCount(count)}</span><i aria-hidden="true"></i><span>${indices.length} ${indices.length === 1 ? "frame" : "frames"}</span>`;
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
    const selected = frames[s.frame], analysis = s.view === "window", full = windowIsFull(s);
    const inventory = countInventory(s), aboveInventory = exceedsInventory(selected.count, inventory);
    const showPeakReview = aboveInventory && s.reviewingPeak;
    const duration = frames.at(-1).demoTimeS + 1;
    const track = s.highlightTrack;
    for (const button of $$("#gViewButtons button")) {
      const active = button.dataset.countView === s.view;
      button.setAttribute("aria-pressed", active);
      button.classList.toggle("on", active);
    }

    const selectedFrames = frames.slice(s.start, s.end + 1);
    renderCountFrequency(s, selectedFrames);
    const values = selectedFrames.map(f => f.count).sort((a, b) => a - b);
    const center = (values.length - 1) / 2;
    const median = (values[Math.floor(center)] + values[Math.ceil(center)]) / 2;
    const lowest = values[0], highest = values.at(-1);
    $("#workspaceHeading").textContent = !full ? "Find the peak in this window." : inventory == null ? copy.griidc[0]
      : `The tank held ${inventory} fish. Can you find a frame with more detections?`;
    $("#gFullClip").hidden = full;
    $("#gSampleCount").textContent = `${values.length} ${values.length === 1 ? "sample" : "samples"}`;
    $("#gMedian").textContent = String(median);
    $("#gMedian").title = `Median of the selected window: ${detectionCount(median)}`;
    $("#gCountLowest").hidden = lowest === highest;
    for (const [buttonId, count] of [["#gCountLowest", lowest], ["#gCountHighest", highest]]) {
      const frame = selectedFrames.findIndex(f => f.count === count) + s.start;
      const button = $(buttonId);
      const name = buttonId === "#gCountHighest" ? "Show peak" : "Go to lowest count";
      button.disabled = false;
      button.dataset.countFrame = String(frame);
      button.title = name + " in the selected range (earliest in a tie)";
      button.setAttribute("aria-label", name);
    }

    const summary = s.start === s.end ? `${frames[s.start].demoTimeS} s` : `${frames[s.start].demoTimeS}–${frames[s.end].demoTimeS} s`;
    const focused = $("#countPlot")?.contains(document.activeElement) ? document.activeElement.dataset : null;
    const width = $("#chartSurface").clientWidth;
    const plot = charts.countReplayLayout(width, frames, duration);
    const controls = $("#gWindowControls");
    controls.style.setProperty("--count-left", `${plot.start}px`);
    controls.style.setProperty("--count-right", `${plot.width - plot.end}px`);
    paintChart("Detections by time", summary, charts.countScatter(frames, s.frame, s.start, s.end, track,
      { duration, windows: Math.ceil(duration / 3), analysis, inventory, replay: plot }));
    $("#gCountLegend").innerHTML = analysis ? charts.countScatterLegend(null) : "";
    if (focused?.chartId != null) {
      $(`#countPlot [data-chart-action="${focused.chartAction}"][data-chart-id="${focused.chartId}"]`)?.focus({ preventScroll: true });
    }
    const selectedTime = selected.demoTimeS;
    const explanation = aboveInventory
      ? `The model drew ${selected.count} boxes. The tank inventory is ${inventory} fish. The number of distinct fish is unknown. Check for duplicate boxes or false detections.`
      : inventory == null ? "These are detections in one sample. Tank inventory is unavailable for this clip."
        : "These are detections in one sample. The inventory describes the whole tank.";
    paintVerify(`
      <div class="countVerify">
        <div class="resultName">${selectedTime} s <span aria-hidden="true">·</span> <span id="gSampleStatus">Selected sample</span></div>
        <div class="resultNumber">${selected.count} <span>${selected.count === 1 ? "detection" : "detections"}</span></div>
        <dl class="resultGrid verifyReadouts">
          <div><dt>Pool inventory</dt><dd>${inventory == null ? "Unavailable" : inventory + " fish"}</dd></div>
          <div><dt>Unique fish</dt><dd><button type="button" class="countUnique" data-audit="GRIIDC" data-record="unique" data-focus="unique" aria-label="Why is the unique fish count unknown?">Unknown</button></dd></div>
        </dl>
        <div class="inlineActions">
          <button type="button" class="miniBtn" id="gWhy" data-focus="why" aria-controls="gCountWhyText" aria-expanded="${s.why}">Why?</button>
          <button type="button" class="miniBtn" data-audit="GRIIDC" data-record="frame:${selected.analysisFrame}" data-focus="audit">Inspect record</button>
        </div>
        <div class="countReview">
          ${showPeakReview ? '<p class="countWarning" id="gCountWarning">Above inventory · Review this frame</p>' : ""}
          <p id="gCountWhyText" ${s.why ? "" : "hidden"}>${explanation}</p>
          <p class="${showPeakReview ? "countQuestion" : "hint"}" id="gCountTip" ${s.why ? "hidden" : ""}>${showPeakReview
            ? `You found ${detectionCount(selected.count)}. Can you report ${selected.count} individual fish?`
            : "Each box marks one detection. Select a point on the plot to compare samples."}</p>
        </div>
      </div>`);
    updateCountSampleStatus();

    const present = track != null && selected.trackIds.includes(track);
    const jump = $("#gTrackJump");
    let nearest = null, gap = Infinity;
    if (track != null && !present) {
      for (const [index, sample] of frames.entries()) {
        const distance = Math.abs(selectedTime - sample.demoTimeS);
        if (!sample.trackIds.includes(track) || distance >= gap) continue;
        nearest = index;
        gap = distance;
      }
    }
    const trackHint = $("#gTrackHint");
    const hint = track == null ? "Follow a recorded track across samples."
      : `Track #${track}: ${present ? "recorded" : "not recorded"} at ${selectedTime} s.`;
    if (trackHint.textContent !== hint) trackHint.textContent = hint;
    trackHint.dataset.trackState = track == null ? "none" : present ? "recorded" : "missing";
    if (nearest == null && document.activeElement === jump) $("#gTrackSelect").focus({ preventScroll: true });
    jump.hidden = nearest == null;
    if (nearest != null) {
      jump.dataset.countFrame = String(nearest);
      jump.textContent = `Go to ${frames[nearest].demoTimeS} s`;
    }
  }

  function updateCountSampleStatus() {
    const status = $("#gSampleStatus");
    if (!status) return;
    const s = state.scenes.griidc, video = $("#griidcVideo");
    const sampledTime = s.counts.frames[s.frame].demoTimeS;
    status.textContent = !video.paused || Math.abs(video.currentTime - sampledTime) >= .025 ? "Nearest sample" : "Selected sample";
  }

  /* ---------------------------------------------------------------- ledger */
  function refreshLedger() {
    const fdwe = state.ledger.scope?.scene === "FDWE" ? state.scenes.fdwe.snapshot : fdweActiveSnapshot();
    const snaps = [fdwe, state.scenes.fishvis.snapshot, state.scenes.griidc.snapshot].filter(Boolean);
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
      return ent ? fishvisName(ent) : r.entity_id || "Fish measurement";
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
      const fish = r.scene === "FishVIS" && state.scenes.fishvis.entities?.entities.find(entity => entity.entityId === r.entity_id);
      if (r.measurement_review?.effective.quality === false) {
        const flags = r.measurement_review.evidence.geometry?.flags || [];
        if (flags.length) return flags.map(flag => review.messages[flag]).join(" ");
      }
      if (fish && fish.pxLength == null) return fishvisMissingMeasurement(fish);
      if (r.scene === "FishVIS" && r.type === "weight" && r.reasons.includes("dependency_rejected")) return "Needs a physical length";
      if (r.reasons.includes("scale_missing")) return "Calibration missing";
      if (r.scene === "FishVIS" && r.reasons.includes("length_out_of_range")) {
        const length = state.scenes.fishvis.snapshot?.records.find(row => row.entity_id === r.entity_id && row.unit === "mm")?.value;
        const audited = r.measurement_review?.effective;
        const range = fish && ((audited?.speciesSource !== "reviewer" && fish.range) ||
          state.scenes.fishvis.config.species[audited?.scientificName || fish.species]);
        if (range && length != null) return length > range.maxMm ? `Above the FishVIS limit of ${range.maxMm} mm` : `Below the FishVIS limit of ${range.minMm} mm`;
      }
      if (fish && r.reasons.includes("species_not_accepted")) return "Species identification uncertain";
      return [...new Set(r.reasons.map(code => code === "edge_margin_below_threshold" ? "Too close to the edge" : resultReason(code)))].join(" · ") ||
        "Required evidence is unavailable";
    }
    if (r.source === "measured") return "Recorded scale reading";
    if (r.source === "LWR") return r.reporting_tier || "FishBase length–weight formula";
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
    if (s.filters.scene === "FDWE") {
      const weight = state.scenes.fdwe;
      if (weight.sample && weight.weightChart === "scatter" && ["compare", "intervals"].includes(weight.analysis)) {
        return `${fdweCoverageLabel()} · ${fdweAllRecords() ? "Records" : "Paired weights"} across photos${weight.species ? " · " + fdweSpeciesLabel(weight.species) : ""}`;
      }
      const photo = weight.sample;
      const view = photo && weight.coverage === "full" && !fdweAllRecords() && ["compare", "intervals"].includes(weight.analysis) ? "Paired weights" : "Weight records";
      return `${photo ? photoName(photo.imageId) : "Estimate weight"} · ${view}`;
    }
    if (s.filters.scene === "FishVIS") return "Measure fish · Measurement records";
    if (s.filters.scene === "GRIIDC") return "Count fish · Sample and unique fish records";
    return "All loaded examples";
  }
  function ledgerReviewInventory(record) {
    if (record.scene !== "GRIIDC" || record.status !== "accepted" || record.frame_index == null) return null;
    const inventory = countInventory(state.scenes.griidc);
    return exceedsInventory(record.value, inventory) ? inventory : null;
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
      const review = ledgerReviewInventory(r) != null ? ' <span class="ledgerReviewFlag">Above inventory · Review this frame</span>' : "";
      const match = r.scene === "FDWE" && fdwePairingNote(r);
      return `<tr class="row${key === s.selected ? " sel" : ""}" data-obs="${esc(key)}" data-status="${esc(r.status)}">
        <th scope="row" class="idCell"><button type="button" class="ledgerRowButton" aria-pressed="${key === s.selected}">${esc(label)}</button></th>
        <td class="valCell">${esc(ledgerValue(r))}</td>
        <td><span class="statusBadge ${valid ? "valid" : "revoked"}">${ledgerStatus(r)}</span></td>
        <td class="reasonCell ${valid ? "" : "revoked"}">${esc(reasonOf(r))}${review}${match ? ` <span class="ledgerFdwePairing">${esc(match)}</span>` : ""}
        ${r.study_comparison_g == null ? "" : ` <span class="ledgerFdwePairing">Study comparison ${weightText(r.study_comparison_g)} · excluded</span>`}</td>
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
    const snapshot = rec.scene === "FDWE" ? scene.gallerySnapshots?.get(rec.asset_id.split("/").pop()) || scene.snapshot : scene?.snapshot;
    const raw = snapshot?.evaluation.observations.find(row => row.id === rec.observation_id);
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
    const fieldNames = rec.scene === "FishVIS" ? [...L.FIELDS, "reporting_tier", "study_comparison_g", "length_weight_research", "measurement_review"] : L.FIELDS;
    const meta = fieldNames.filter(f => f !== "depends_on" && f !== "checks")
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
    const original = rec.scene === "FishVIS" && (rec.measurement_review?.effective.endpoints?.asset ||
      state.scenes.fishvis.entities?.entities.find(fish => fish.entityId === rec.entity_id)?.evidence.full);
    const revisions = rec.measurement_review?.revisions || [];
    const detail = rec.scene === "GRIIDC" && rec.observation_id === "unique" ? "Fish identities could not be confirmed across frames." :
      rec.scene === "FDWE" && rec.source === "regression" ? `${reasonOf(rec)}. Checks use the photo and prediction scores. Difference is estimated minus weighed.` : reasonOf(rec);
    const inventory = ledgerReviewInventory(rec);
    const pairing = rec.scene === "FDWE" && fdwePairingNote(rec);
    const review = inventory == null ? "" : `<dl class="ledgerReviewDetails">
      <div><dt>Review note</dt><dd>Exceeds the recorded inventory of ${inventory} fish.</dd></div>
      <div><dt>Interpretation</dt><dd>This is a count of detection boxes in one frame. The number of distinct fish is unknown.</dd></div>
    </dl>`;
    body.innerHTML = `
      <div class="drawerTop"><strong>${esc(inventory == null ? ledgerField(rec) : ledgerValue(rec))}</strong><span class="statusBadge ${rec.status === "accepted" ? "valid" : "revoked"}">${ledgerStatus(rec)}</span></div>
      <div class="chartButtons ledgerDetailTabs" role="group" aria-label="Record detail view">
        <button class="miniBtn" data-ledger-detail="record" aria-pressed="${!technical}">Record</button>
        <button class="miniBtn" data-ledger-detail="technical" aria-pressed="${Boolean(technical)}">Technical details</button>
      </div>
      ${technical ? technicalLedgerDetails(rec) : `
        <p class="hint">${esc(detail)}</p>
        <p class="hint">${esc(rec.dataset_version)} · ${esc(ledgerObject(rec))}</p>
        ${pairing ? `<p class="hint">${esc(pairing)}</p>` : ""}
        ${rec.status !== "accepted" && rec.fdwe_candidate_g != null ? `<p class="hint">Saved candidate estimate · ${esc(weightText(rec.fdwe_candidate_g))}</p>` : ""}
        ${review}
        ${lwrDetails(rec.length_weight_research)}
        ${revisions.length ? `<details><summary>Review history · ${revisions.length}</summary><ol>${
          revisions.map(item => `<li>${esc(human(item.action))} · ${esc(item.after.species || "Species unresolved")} ·
            ${lengthText(item.before.lengthMm)} → ${lengthText(item.after.lengthMm)} ·
            ${weightText(item.before.weightG)} → ${weightText(item.after.weightG)}</li>`).join("")}</ol></details>` : ""}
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
    const rec = scene === "FDWE" ? state.scenes.fdwe.snapshot?.records.find(record => record.observation_id === observationId)
      : scene && findRecordByKey(scene + "|" + observationId);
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
      s.scopeLabel = scene === "GRIIDC" ? "Count fish · " + (rec.observation_id === "unique" ? "Unique fish" : ledgerObject(rec) + " · Sample record")
        : ledgerObject(rec) + (scene === "FishVIS" ? " · Measurement record" : " · Weight record");
      s.selected = recordKey(rec);
    }
    setLedgerFilters();
    refreshLedger();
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
    refreshLedger();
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
    $({ fishvis: "#fvTimeRange", griidc: "#gFrameRange", fdwe: "#fdweFish" }[scene]).focus({ preventScroll: true });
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
    const content = $("#workChart");
    const count = state.tab === "griidc";
    $("#gCompactChart").hidden = !count;
    const focused = document.activeElement;
    if (state.tab === "fishvis") {
      if (content.parentElement === $("#fvExploreChart")) return;
      $("#fvExploreChart").append(content);
    } else if (count) {
      if (content.parentElement === $("#gCompactChart")) return;
      $("#gCompactChart").prepend(content);
      content.querySelector(".chartHeading").append($("#gChartMeta"));
    } else {
      if (content.parentElement === $("#fdweChartDock")) return;
      $("#fdweChartDock").prepend(content);
    }
    if (!count) $("#gCompactChart").append($("#gChartMeta"));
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
    const evidence = $("#verifyBody");
    if (tab === "fishvis" && evidence.parentElement !== $("#fvMeasurement")) $("#fvMeasurement").append(evidence);
    else if (tab !== "fishvis" && evidence.parentElement === $("#fvMeasurement")) $("#gTrackControls").before(evidence);
    for (const id of ["#gSource", "#gCountHighest", "#gTrackControls"]) $(id).hidden = tab !== "griidc";
    const boxLegends = {
      available: ["overlayAvailable", "Estimate"],
      withheld: ["overlayWithheld", "Withheld"],
      detected: ["overlayDetected", "Detection only"],
      measured: ["overlayMeasured", "Scale reading"]
    };
    const legendKeys = { fishvis: ["available", "withheld", "detected"], fdwe: ["available", "withheld", "measured"], griidc: ["detected"] };
    $("#legend").innerHTML = legendKeys[tab].map(key => {
      const [swatch, label] = tab === "fishvis" && key === "detected" ? ["overlayDetected", "Detection"] : boxLegends[key];
      return `<span class="legendItem"><i class="legendSwatch ${swatch}"></i>${label}</span>`;
    }).join("") + (tab === "fdwe" ? '<span class="legendItem">P = unmatched prediction</span>' : "");
    $$("#tabs button").forEach(b => {
      b.classList.toggle("on", b.dataset.tab === tab);
      b.setAttribute("aria-pressed", b.dataset.tab === tab);
    });
    $$(".stageView").forEach(p => p.classList.toggle("on", p.id === "stage-" + tab));
    $("#fvOutputs").hidden = tab !== "fishvis" || !state.scenes.fishvis.batch;
    $("#fdweChecks").hidden = true;
    $("#fdweChartDock").hidden = tab !== "fdwe";
    $("#fdwePolicyControls").hidden = tab !== "fdwe";
    $("#fdweSpeciesFilter").hidden = true;
    if (tab !== "fdwe") $("#workChart").hidden = false;
    placeResponsiveEvidence();
    $$(".toolSet").forEach(p => p.classList.toggle("on", p.id === "tools-" + tab));
    $$(".ctrlView").forEach(p => p.classList.toggle("on", p.id === "ctrl-" + tab));
    ["#workspaceHeading", "#mediaLabel"].forEach((selector, i) => {
      $(selector).textContent = copy[tab][i];
    });
    renderGuide();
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
      ++s.coverageRequest;
      useFdweCoverage("demo");
      Object.assign(s, { policy: "fdwe_baseline", selected: null, species: "", level: 0.9, tolerance: 50, brush: null,
        plot: { mode: "pan", viewport: null }, analysis: "compare", weightChart: "paired", changed: new Set(),
        onlyChanged: false, onlyIntervalChanged: false, intervalCalculation: false, policyChange: null, reason: "", ruleOrigin: null, galleryExport: null });
      setWeightSpecies("");
      resetDevelopmentGate();
      buildGallery();
      await changeFdweSample(state.fdweIndex.defaultSampleId, null, true);
    } else if (tab === "fishvis") {
      Object.assign(s, { scale: "on", offset: 0, selected: challengeFish, layer: "selected", step: "weight",
        previous: null, guide: -1, guideProgress: null, guideFinished: false, batch: false, scrubOrigin: null,
        offsetPending: false, inspectedDetection: null, reviewDrafts: new Map() });
      if (s.loaded) { setFishvisScope("all"); seekFishvis(); }
      else renderGuide();
    } else if (tab === "griidc" && s.loaded) {
      Object.assign(s, { start: 0, end: s.counts.frames.length - 1, highlightTrack: null, showBoxes: true, view: "window", why: false });
      setGriidcFrame(0);
    }
    paintMode();
    refreshLedger();
  }
  async function resetDemo() {
    state.ledger.selected = null;
    state.ledger.scope = null;
    state.ledger.scopeLabel = "";
    state.ledger.returnTab = "fishvis";
    state.ledger.technical = false;
    setLedgerFilters();
    await Promise.all(Object.keys(state.scenes).map(resetTask));
    await navigateTo("fishvis");
    $("#workspaceHeading").focus({ preventScroll: true });
  }

  /* ---------------------------------------------------------------- bind */
  function setFdwePolicy(id) {
    const s = state.scenes.fdwe;
    if (!id || !C.POLICIES[id] || C.POLICIES[id].family !== "FDWE" || id === s.policy) return;
    s.policyChange = s.policy;
    s.onlyChanged = false;
    s.policy = id;
    s.mode = "cached";
    if (!s.sample) { syncPolicyButtons(); renderFdweEvalCard(); updateCtrlTag(); }
    if (s.sample) {
      buildFdweSnapshot();
      buildGallery();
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
    s.onlyIntervalChanged = false;
    s.plot.viewport = null;
    $("#fdweSpecies").value = species;
    $("#fdweSpeciesNotice").textContent = notice;
  }
  async function changeFdweSample(value, selected = null, selectExample = false) {
    const s = state.scenes.fdwe, my = ++s.seq;
    s.sampleId = value;
    s.snapshot = null;
    s.sample = null;
    $("#fdweFish").replaceChildren();
    $("#fdweFish").disabled = true;
    $("#fdweExportJson").disabled = $("#fdweExportCsv").disabled = true;
    refreshLedger();
    const canvas = $("#fdweCanvas");
    canvas.width = canvas.width;
    canvas.onclick = null;
    $("#fdweError").classList.remove("show");
    canvas.setAttribute("aria-label", "Loading fish photo");
    if (state.tab === "fdwe") {
      $("#fdwePolicyGuide").textContent = "";
      if (s.weightChart === "paired" || !s.gallery) paintChart("Loading photo", "", '<p class="chartHint">Loading the selected photo and results…</p>');
      paintVerify("<p>Loading the selected photo and results…</p>");
    }
    const sel = $("#fdweSample"); if (sel) sel.value = value;
    syncPhotoLabel();
    try {
      const sample = await loadFdweSample(value);
      if (my !== s.seq) return;
      s.sample = sample; s.loaded = true;
      if (s.coverage === "demo" && s.galleryMissing && !s.gallery.some(photo => photo.imageId === value)) {
        s.demoGallery = state.fdweIndex.samples.flatMap(entry => s.samples[entry.imageId] ? [s.samples[entry.imageId]] : []);
        s.gallery = s.demoGallery;
        s.galleryMissing = s.demoGalleryMissing = state.fdweIndex.samples.length - s.gallery.length;
      }
      canvas.setAttribute("aria-label", "Fish photo with weight annotations");
      buildFdweSnapshot();
      const rows = fdweEvalRows();
      const all = fdweAllRecords();
      const speciesPair = s.species && rows.find(row => (all || paired(row)) && fdweRowSpecies(row) === s.species);
      if (s.species && !speciesPair) setWeightSpecies("", `No ${human(s.species)} ${all ? "record" : "pair"} on ${photoName(value)}. Showing all species.`);
      else $("#fdweSpeciesNotice").textContent = "";
      const example = selectExample ? rows.find(row => paired(row) && row.status === "accepted") : null;
      s.selected = rows.find(row => row.id === selected)?.id || speciesPair?.id || example?.id || null;
      buildGallery();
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
    if (s.sample && s.snapshot?.mode !== s.mode) { buildFdweSnapshot(); buildGallery(); }
    paintMode();
    renderWeightWorkspace();
    refreshLedger();
  }
  function activateChart(button) {
    const id = button.dataset.chartId;
    if (button.dataset.chartAction === "policy") setFdwePolicy(id);
    else if (button.dataset.chartAction === "fish") selectFishvisEntity(id);
    else if (["frame", "count-track-frame"].includes(button.dataset.chartAction)) setGriidcFrame(id);
    else selectWeightPoint(id);
  }
  function selectWeightPoint(id) {
    const s = state.scenes.fdwe, pair = s.candidateRows.get(id);
    if (!id && s.sample) { s.selected = null; renderFdwe(); return; }
    if (!pair) return;
    const species = fdweRowSpecies(pair.row);
    if (s.weightChart === "scatter" && s.species && species && s.species !== species) {
      setWeightSpecies("", "Showing all species for the selected fish.");
    }
    if (s.sampleId === pair.imageId) { s.selected = id; renderFdwe(); refreshLedger(); }
    else changeFdweSample(pair.imageId, id);
  }
  function bind() {
    compactWorkspace.addEventListener("change", placeResponsiveEvidence);
    new ResizeObserver(fitFishvisChartLabels).observe($("#fvExploreChart"));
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
      const scope = state.ledger.scope;
      const origin = scope ? scope.scene === "GRIIDC"
        ? $(scope.observation_id === "unique" ? '#verifyBody [data-focus="unique"]' : '#verifyBody [data-focus="audit"]')
        : scope.scene === "FishVIS" && state.scenes.fishvis.guideFinished ? $("#fvGuideInspect") : $("#verifyBody [data-audit]") : $("#openLedger");
      origin?.focus({ preventScroll: true });
    };
    $("#ledgerAllRecords").onclick = () => {
      state.ledger.scope = null;
      setLedgerFilters();
      refreshLedger();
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
        refreshLedger();
        $(`[data-weight-chart="${mode}"]`).focus({ preventScroll: true });
      } else if (button.dataset.weightEvidence) {
        const mode = button.dataset.weightEvidence;
        const s = state.scenes.fdwe;
        if (s.weightEvidence === mode) return;
        s.weightEvidence = mode;
        setWeightSpecies(s.species);
        renderWeightWorkspace();
        refreshLedger();
        $(`[data-weight-evidence="${mode}"]`).focus({ preventScroll: true });
      } else if (!weightPlotControls) return;
      else if (button.dataset.plotMode) weightPlotControls.setMode(button.dataset.plotMode);
      else if (button.dataset.plotZoom === "reset") weightPlotControls.reset();
      else weightPlotControls.zoom(button.dataset.plotZoom === "in" ? 0.65 : 1 / 0.65);
    };
    $("#chartActions").onclick = event => {
      const button = event.target.closest("button");
      if (!button) return;
      const s = state.scenes.fdwe;
      if (button.dataset.weightAction === "clear-group") {
        s.brush = null;
        renderWeightWorkspace();
        refreshLedger();
        $("#fdwePlot")?.focus({ preventScroll: true });
      }
      if (button.dataset.weightAction === "toggle-changed") {
        const key = s.analysis === "intervals" ? "onlyIntervalChanged" : "onlyChanged";
        s[key] = !s[key];
        renderWeightWorkspace();
        refreshLedger();
        $("[data-weight-action=toggle-changed]")?.focus({ preventScroll: true });
      }
      if (button.dataset.weightAction === "calculation") {
        s.intervalCalculation = !s.intervalCalculation;
        renderWeightWorkspace();
        $("[data-weight-action=calculation]")?.focus({ preventScroll: true });
      }
      if (button.dataset.weightAction === "retry-ranges") loadFdweDevelopment();
      if (button.dataset.weightAction === "retry-gallery") retryFdweGallery();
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
      if (b.id === "gWhy") {
        $("#griidcVideo").pause();
        const s = state.scenes.griidc;
        s.why = !s.why;
        b.setAttribute("aria-expanded", String(s.why));
        $("#gCountWhyText").hidden = !s.why;
        const tip = $("#gCountTip");
        if (tip) tip.hidden = s.why;
      } else if (b.dataset.explain) {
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
        if ((s.step === "frame" || s.step === "pixel") && s.layer === "original") s.layer = "selected";
        if (s.step === "frame" && s.guide === 0 && s.selected === challengeFish) positionChallengeFrame(true);
        else if (s.step === "frame" || s.step === "pixel") seekFishvis();
        renderFishvis();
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
    $("#fdweCoverage").onchange = e => changeFdweCoverage(e.target.value);
    $("#fdweFish").onchange = e => selectWeightPoint(e.target.value);
    $("#fdweChecks").append($("#fdwePractice"));
    $("#fdweView").onchange = e => {
      const s = state.scenes.fdwe;
      s.analysis = e.target.value;
      if (s.analysis === "intervals" || s.analysis === "practice") loadFdweDevelopment();
      if (s.analysis === "test") ensureFdwe();
      renderWeightWorkspace();
      refreshLedger();
    };
    $$("#fdwePolicyButtons button").forEach(b => b.onclick = () => setFdwePolicy(b.dataset.policy));
    const hiddenPolicy = $("#fdwePolicy");
    if (hiddenPolicy) hiddenPolicy.onchange = e => setFdwePolicy(e.target.value);
    $("#fdweSpecies").onchange = event => {
      const s = state.scenes.fdwe;
      const species = event.target.value;
      if (!species) {
        setWeightSpecies("");
        renderWeightWorkspace();
        refreshLedger();
        return;
      }
      const candidates = fdweAllRecords() ? Array.from(s.candidateRows.values()) : s.galleryRows;
      const points = candidates.filter(({ row }) => fdweRowSpecies(row) === species);
      const match = points.find(({ row }) => row.id === s.selected) ||
        points.find(point => point.imageId === s.sampleId) || points[0];
      if (!match) return;
      setWeightSpecies(species);
      selectWeightPoint(match.row.id);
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

    $("#fdweExportJson").onclick = () => exportFdwe("json");
    $("#fdweExportCsv").onclick = () => exportFdwe("csv");

    $$("#scaleToggle button").forEach(b => b.onclick = () => {
      const s = state.scenes.fishvis;
      changeFishvisScale(b.dataset.scale, s.offset);
    });
    $("#fvFish").onchange = e => selectFishvisEntity(e.target.value);
    $("#fvCoverageScope").onchange = event => {
      setFishvisScope(event.target.value);
      refreshLedger();
    };
    $("#fvCoverageRetry").onclick = async event => {
      const s = state.scenes.fishvis;
      const retry = event.currentTarget;
      retry.disabled = true;
      $("#fvCoverageStatus").textContent = "Loading full records…";
      try {
        const coverage = await loadFishvisCoverage();
        if (!validFishvisCoverage(s.evaluationCohort, coverage)) throw new Error("Full-clip records disagree with the saved cohort.");
        s.coverage = coverage;
        setFishvisScope("all");
        syncFishvisCoverageIssue(false);
        refreshLedger();
      } catch {
        syncFishvisCoverageIssue(true);
      } finally {
        retry.disabled = false;
      }
    };
    const offsetSlider = $("#fvOffset");
    const offsetKeys = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, End: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1, Home: -1 };
    let keyboardDirection = 0;
    const endScaleAdjustment = () => {
      keyboardDirection = 0;
      const s = state.scenes.fishvis;
      s.scrubOrigin = null;
      if (s.offsetPending) {
        s.offsetPending = false;
        observeGuideScale();
        renderGuide();
      }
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
    offsetSlider.onkeyup = event => {
      if (!offsetKeys[event.key]) return;
      const s = state.scenes.fishvis;
      s.offsetPending = false;
      observeGuideScale();
      renderGuide();
    };
    $$("[data-offset]").forEach(b => { b.onclick = () => changeFishvisScale("on", Number(b.dataset.offset)); });
    $("#fvGuideStart").onclick = async () => {
      const s = state.scenes.fishvis;
      if (s.guide >= 0 || s.guideFinished) {
        s.guide = -1;
        s.guideProgress = null;
        s.guideFinished = false;
        renderGuide();
        return;
      }
      await resetTask("fishvis");
      s.guide = 0;
      s.guideProgress = {};
      renderGuide();
      $("#workspaceHeading").focus({ preventScroll: true });
      if (s.loaded) positionChallengeFrame();
    };
    $("#fvGuideHint").onclick = () => {
      const progress = state.scenes.fishvis.guideProgress;
      if (!progress) return;
      progress.hint = !progress.hint;
      renderGuide();
    };
    $("#fvGuideBack").onclick = () => {
      const s = state.scenes.fishvis;
      if (s.guide <= 0) return;
      s.guide--;
      s.guideProgress.hint = false;
      renderGuide();
      $("#workspaceHeading").focus({ preventScroll: true });
    };
    $("#fvGuideNext").onclick = () => {
      const s = state.scenes.fishvis;
      if (!guideResult().complete) return;
      if (s.guide === challenge.length - 1) {
        s.guide = -1;
        s.guideFinished = true;
        s.guideProgress = null;
      } else {
        s.guide++;
        s.guideProgress.hint = false;
        if (s.guide >= 1) s.step = "weight";
        if (s.guide === 2) s.guideProgress.reviewSeen = Boolean($("#fvReview")?.open);
        if (s.guide === 3) s.guideProgress.estimateRestored = false;
        renderFishvis();
      }
      renderGuide();
      $("#workspaceHeading").focus({ preventScroll: true });
    };
    $("#fvGuideReturn").onclick = () => {
      const s = state.scenes.fishvis;
      selectFishvisEntity(challengeFish);
      if (s.guide === 0) positionChallengeFrame();
      $("#workspaceHeading").focus({ preventScroll: true });
    };
    $("#fvGuideRetry").onclick = async () => {
      const s = state.scenes.fishvis, progress = s.guideProgress;
      if (!progress) return;
      if (!s.loaded) {
        $("#fvError").classList.remove("show");
        await loadFishvis();
        if (s.guideProgress !== progress || !s.loaded) return;
        ensureFishvisVideo();
      }
      positionChallengeFrame(progress.inspectRequested);
      $("#workspaceHeading").focus({ preventScroll: true });
    };
    $("#fvGuideInspect").onclick = () => {
      const evidence = guideEvidence();
      if (evidence?.baseline) openLedger("FishVIS", evidence.weight.id);
    };
    $("#fvBatchView").onclick = () => {
      const s = state.scenes.fishvis;
      if (!s.loaded) return;
      s.batch = !s.batch;
      renderCascade();
    };
    $("#fvBatchResearch").onclick = event => {
      const button = event.target.closest("[data-batch-fish]");
      if (!button) return;
      selectFishvisEntity(button.dataset.batchFish);
      $("#verify").scrollIntoView({ block: "nearest" });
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
        if (s.guide === 0 && hit.objectId === challengeFish) {
          s.step = "frame";
          positionChallengeFrame(true);
          renderFishvis();
        }
      } else {
        video.pause();
        s.inspectedDetection = hit;
        s.guideFinished = false;
        if (s.guideProgress) s.guideProgress.frameSeek = null;
        renderFishvis();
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
    for (const [buttonId, direction] of [["#gPrev", -1], ["#gNext", 1]]) {
      const button = $(buttonId);
      button.onclick = () => {
        if (button.getAttribute("aria-disabled") !== "true") setGriidcFrame(state.scenes.griidc.frame + direction);
      };
    }
    for (const button of $$("#gCountLowest, #gCountHighest, #gTrackJump")) {
      button.onclick = () => setGriidcFrame(button.dataset.countFrame, button.id === "gCountHighest");
    }
    $("#gFullClip").onclick = () => {
      const s = state.scenes.griidc;
      s.reviewingPeak = false;
      s.start = 0;
      s.end = s.counts.frames.length - 1;
      renderGriidc(false);
      $("#gWindowEnd").focus({ preventScroll: true });
    };
    for (const button of $$("#gViewButtons button")) {
      button.onclick = () => {
        const s = state.scenes.griidc;
        s.view = button.dataset.countView;
        renderGriidc(false);
        drawGriidcOverlay();
      };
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
        const s = state.scenes.griidc;
        if (!s.loaded || state.tab !== "griidc") return;
        if (!gv.paused) {
          const nearest = s.counts.frames.reduce((best, frame, index, frames) =>
            Math.abs(frame.demoTimeS - gv.currentTime) < Math.abs(frames[best].demoTimeS - gv.currentTime) ? index : best, 0);
          if (nearest !== s.frame) { s.frame = nearest; renderGriidc(false); }
        }
        drawGriidcOverlay();
      });
      gv.addEventListener("loadedmetadata", seekGriidc);
      gv.addEventListener("seeked", drawGriidcOverlay);
      function updateCountPlayback(playing) {
        $("#gPlay").textContent = playing ? "❚❚" : "▶";
        updateCountSampleStatus();
      }
      gv.addEventListener("play", () => {
        const s = state.scenes.griidc;
        if (s.reviewingPeak) {
          s.reviewingPeak = false;
          renderGriidc(false);
        }
        updateCountPlayback(true);
        startGriidcLoop();
      });
      gv.addEventListener("pause", () => { updateCountPlayback(false); drawGriidcOverlay(); });
      gv.addEventListener("seeked", () => updateCountPlayback(!gv.paused));
    }
    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        drawGriidcOverlay(); drawFishvisOverlay();
        if (state.tab === "fdwe") {
          renderFdweCanvas();
          weightPlotControls?.resize();
        }
        if (state.tab === "griidc" && state.scenes.griidc.loaded) renderCountWorkspace();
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
