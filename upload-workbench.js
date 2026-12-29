/* FishFish upload workbench — entity-centric state on top of the same FishCore.
 *
 * The important invariants of this controller:
 *   - species acceptance never depends on whether a length-weight formula exists;
 *   - a blocked / unmeasured entity never contributes a length or a mass to any total;
 *   - any calibration revision invalidates every derived length, mass and total;
 *   - the summary is always derived from the current entity results, never cached;
 *   - a new file / new run cancels the previous asynchronous task via a token.
 */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const video = $("#upload-video"), canvas = $("#upload-canvas"), ctx = canvas.getContext("2d");
  const overlayStyle = window.getComputedStyle?.(document.documentElement);
  const overlayColors = {
    available: overlayStyle?.getPropertyValue("--overlay-available").trim() || "#86e09e",
    withheld: overlayStyle?.getPropertyValue("--overlay-withheld").trim() || "#ffb15c",
    detected: overlayStyle?.getPropertyValue("--overlay-detected").trim() || "#72c9f4"
  };
  const withheldReasons = new Set(["geometry_blocked", "measurement_blocked", "species_not_accepted", "species_below_threshold", "length_type_mismatch", "length_below_formula_range", "length_above_formula_range"]);
  let mediaUrl = null;
  let pendingInspection = null;
  let playbackFrame = null;
  let playbackLoop = null;
  let selectedTrack = null;
  let timelineMode = "detections";
  let fullMeasurementTimeline = false;
  let measurementTimeline = null;
  const S = {
    file: null, kind: null, img: null, dets: [], selected: -1,
    scale: null, scaleSource: null, calibVersion: 0, manual: [],
    entities: [], sample: [], busy: false, playing: false, summary: null,
    task: 0, display: null, frames: [], timeline: [],
    classifierError: null, pipelineError: null, analyzed: false, speciesStatus: "",
    run: null, openObs: 0,
    capture: null, inputHash: null, timeOffset: 0, profileEpoch: 0,
    captureManifest: null, ready: false, countOnly: false, previewRequest: null,
    currentFrameTime: null, currentFrameDets: null
  };
  const fmt = (v, n = 1) => v == null || !isFinite(v) ? "—" : Number(v).toFixed(n);
  const pct = v => v == null || !isFinite(v) ? "—" : (v * 100).toFixed(1) + "%";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const kv = (k, v) => `<div class="flex items-start justify-between gap-3 border-b border-slate-100 last:border-0 pb-1.5"><span class="text-slate-500">${esc(k)}</span><span class="font-mono text-slate-900 text-right">${esc(v)}</span></div>`;
  const status = msg => { $("#uw-status").textContent = msg; };
  const englishError = error => /[\u3400-\u9fff]/.test(String(error || "")) ? "" : String(error || "");
  const median = a => { if (!a || !a.length) return null; const b = [...a].sort((x, y) => x - y), m = Math.floor(b.length / 2); return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  function setExportEnabled(v) {
    for (const id of ["uw-export", "uw-export-csv"]) {
      const el = document.querySelector('#' + id);
      if (el) { el.disabled = !v; el.classList.toggle("opacity-40", !v); el.classList.toggle("pointer-events-none", !v); }
    }
  }
  const domain = () => { const el = $("#uw-domain"); return el && el.value ? el.value : "general"; };
  const hasFixedScale = () => domain() === "fishvis" && S.capture?.matched &&
    rawProfile()?.lengthModel === window.FISHFISH_FISHVIS_LENGTH?.modelVersion &&
    window.FISHFISH_FISHVIS_LENGTH?.mm_per_feret_px > 0;
  function showScaleHelp() {
    const fixed = hasFixedScale(), manual = S.scale?.source === "manual";
    $("#uw-domain-info").textContent = !S.ready ? "Automatic scale" : fixed ? "FishVIS · verified camera" :
      S.countOnly ? "Count only" : manual ? "Scale from your measurement" : "Image scale";
    $("#uw-scale-info").textContent = !S.ready ? "Open a file to check for a known scale." :
      fixed ? "Lengths in mm use the FishVIS camera scale." : S.countOnly ? "No reliable scale for this scene." :
      manual ? fmt(S.scale.mmPerPx, 4) + " mm per pixel · same plane only." :
      "Add a known distance to measure in millimetres.";
    $("#uw-distance").hidden = !S.ready || S.countOnly;
    $("#uw-distance-label").hidden = !!S.measuring;
    $("#uw-distance-label").textContent = fixed ? "mm · FishVIS camera scale" :
      manual ? "mm · Your distance (" + S.scale.distanceMm + " mm)" : "Lengths in pixels";
    $("#uw-manual-start").hidden = !!(fixed || manual || S.measuring);
    $("#uw-clear-distance").hidden = !manual;
    $("#uw-manual-box").hidden = !S.measuring;
    $("#uw-manual-start").disabled = $("#uw-clear-distance").disabled = S.busy;
    $("#uw-mm-field").hidden = $("#uw-apply").hidden = S.manual.length !== 2;
    $("#uw-mm").disabled = S.manual.length !== 2;
    if (S.measuring) uploadMain.dataset.calibrating = "true";
    else delete uploadMain.dataset.calibrating;
    for (const panel of [$(".countCard"), $(".rightPanel"), $("#uw-settings-title")?.parentElement]) {
      if (panel) panel.inert = !!S.measuring;
    }
  }
  const uploadMain = $(".uploadMain");

  function updateControls() {
    showScaleHelp();
    const videoReady = !S.measuring && S.kind === "video" && video.readyState >= 2;
    $("#uw-play").disabled = !videoReady || S.busy;
    $("#uw-scrub").disabled = !videoReady || S.busy;
    const speed = $("#uw-speed"); if (speed) speed.disabled = !videoReady || S.busy;
    const legend = $("#uw-legend"); if (legend) legend.hidden = !S.analyzed || S.busy;
    for (const item of ["#uw-overlay-available", "#uw-overlay-withheld"]) {
      const entry = $(item); if (entry) entry.hidden = S.countOnly || (!S.scale && !hasFixedScale());
    }
    $("#uw-detect").disabled = !S.ready || S.busy || !!S.measuring;
    $("#uw-tiled").disabled = S.busy;
    $("#uw-detect").textContent = S.busy ? "Analyzing…" : S.kind === "image" ? "Analyze photo" : "Analyze video";
    const mode = $("#uw-analysis-mode");
    mode.hidden = !S.analyzed || S.busy;
    mode.textContent = S.run?.precomputed ? "Saved example analysis" : "Browser analysis";
    if (S.kind) uploadMain.dataset.mediaKind = S.kind;
    else delete uploadMain.dataset.mediaKind;
    uploadMain.dataset.analysisState = S.busy ? "running" : S.analyzed ? "complete" : "empty";
  }

  // R5 scheduling policy. The old controller stopped at 12 frames; now the
  // number of processed frames follows wall-clock time and a declared policy.
  const RUN = {
    policyVersion: "r6-whole-clip-v1",
    shortSec: 20, shortFps: 4, longFps: 2, countFps: 1,
    minFrames: 6, maxFrames: 240,
    confirmHits: 3, lostToleranceSec: 3.0, matchIoU: 0.05
  };
  function planFrameTimes(d, countOnly = false, fixedView = false) {
    const fps = countOnly ? RUN.countFps : fixedView || d > RUN.shortSec ? RUN.longFps : RUN.shortFps;
    let n = Math.max(RUN.minFrames, Math.round(d * fps));
    n = Math.min(n, RUN.maxFrames, Math.max(1, Math.ceil(d * 30)));
    const times = [];
    for (let k = 0; k < n; k++) times.push((k + 0.5) * d / n);
    return { times, step: d / n, fps: n / d, policy: `whole-video:0-${d.toFixed(3)};target:${fps}fps;cap=${RUN.maxFrames}` };
  }
  function boxIoU(a, b) {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy;
    const ua = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return ua > 0 ? inter / ua : 0;
  }
  function makeCalibration(scale) {
    if (!scale || scale.mmPerPx == null || !(scale.mmPerPx > 0)) return null;
    return { id: "cal-" + S.calibVersion, revision: S.calibVersion, mmPerPx: scale.mmPerPx, source: scale.source || S.scaleSource || "none", H: scale.H || null };
  }
  function rawProfile() {
    const p = window.FISHFISH_CAPTURE_PROFILES;
    return p && p[domain()] ? p[domain()] : null;
  }
  function captureProfile() { return rawProfile(); }
  function profileRecord() {
    const p = rawProfile();
    if (window.FishCaptureGeometry) return window.FishCaptureGeometry.normalize(p, domain());
    return p ? { profileId: p.profileId || p.id || domain(), referenceWidth: p.referenceWidth || null, referenceHeight: p.referenceHeight || null } : { profileId: "unbound", referenceWidth: null, referenceHeight: null };
  }
  function lengthModelVersion() {
    return profileRecord().lengthModel || null;
  }
  function profileBindingKey(cal) {
    return window.FishCaptureGeometry
      ? window.FishCaptureGeometry.bindingKey(profileRecord(), cal || makeCalibration(S.scale), lengthModelVersion())
      : [profileRecord().profileId, cal && cal.id, lengthModelVersion()].join("|");
  }
  async function sha256OfFile(file) {
    try {
      if (!(file && file.arrayBuffer && window.crypto && crypto.subtle && crypto.subtle.digest)) return null;
      const buf = await file.arrayBuffer();
      const d = await crypto.subtle.digest("SHA-256", buf);
      return "sha256:" + [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
    } catch (e) { return null; }
  }
  async function loadCaptureManifest() {
    if (S.captureManifest) return S.captureManifest;
    try {
      const r = await fetch("assets/demo-videos/capture-manifest.json", { cache: "no-store" });
      if (r.ok) S.captureManifest = await r.json();
    } catch (e) { /* manifest is optional for an unknown upload */ }
    return S.captureManifest;
  }
  // Only a verified file and a compatible, validated profile can supply a camera scale.
  async function bindCaptureProfile(file, source = file) {
    const hash = await sha256OfFile(file);
    const manifest = await loadCaptureManifest();
    if (S.file !== source) return;
    S.inputHash = hash;
    const entry = hash && Object.values(manifest?.media || {}).find(m =>
      m?.contentHash === hash && m.byteSize === file.size &&
      m.referenceWidth === canvas.width && m.referenceHeight === canvas.height &&
      S.kind === "video" && Math.abs(m.durationSec - video.duration) < .05);
    const profile = window.FISHFISH_CAPTURE_PROFILES?.[entry?.profileDomain];
    const verified = profile && entry.profileId === profile.profileId &&
      (entry.profileDomain === "general" || (profile.validated === true &&
        profile.referenceWidth === canvas.width && profile.referenceHeight === canvas.height &&
        entry.profileDomain === "fishvis" && profile.lengthModel === window.FISHFISH_FISHVIS_LENGTH?.modelVersion &&
        window.FISHFISH_FISHVIS_LENGTH?.mm_per_feret_px > 0));
    $("#uw-domain").value = verified ? entry.profileDomain : "general";
    S.capture = verified ? {
      source: "content_hash_manifest", videoId: entry.videoId, contentHash: hash,
      profileId: entry.profileId, split: entry.split || null,
      captureSession: entry.captureSession || null, annotationSource: entry.annotationSource || null,
      matched: true
    } : {
      source: hash ? "unbound_content_hash" : "unbound_no_hash",
      contentHash: hash, profileId: profileRecord().profileId, matched: false
    };
    return S.capture;
  }
  function softmaxArr(a) {
    let m = -Infinity; for (const v of a) if (v > m) m = v;
    let s = 0; const e = new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) { e[i] = Math.exp(a[i] - m); s += e[i]; }
    for (let i = 0; i < a.length; i++) e[i] /= s;
    return e;
  }
  function fdweFromLogits(logits, bbox) {
    const heads = window.FISHFISH_FDWE_HEADS;
    if (!heads || !logits || !logits.length) return null;
    const C = heads.speciesHead.coef, b = heads.speciesHead.bias, z = new Float64Array(C.length);
    for (let k = 0; k < C.length; k++) { let s = b[k]; const row = C[k]; for (let j = 0; j < row.length; j++) s += row[j] * logits[j]; z[k] = s; }
    const p = softmaxArr(z); let best = 0; for (let k = 1; k < p.length; k++) if (p[k] > p[best]) best = k;
    const accepted = p[best] >= ((heads.acceptThreshold != null) ? heads.acceptThreshold : 0.8);
    let mass = null;
    if (bbox) {
      const coef = heads.weightHead.coef, geo = [Math.log(bbox.w * 1280 / canvas.width), Math.log(bbox.h * 1280 / canvas.height), Math.log(bbox.w * bbox.h * Math.pow(1280 / canvas.width, 2))];
      let zw = heads.weightHead.bias;
      for (let j = 0; j < logits.length; j++) zw += coef[j] * logits[j];
      for (let j = 0; j < 3; j++) zw += coef[logits.length + j] * geo[j];
      const W = Math.exp(zw) * 1000.0;
      const spec = Object.assign({ nominalCoverage: 0.9, calibrationSplit: heads.interval && heads.interval.calibrationSplit || "val", modelVersion: heads.modelVersion, calibrationVersion: heads.generated || heads.modelVersion },
        heads.interval || {});
      if (spec.method !== "split_conformal" && spec.method !== "gaussian_log") spec.method = spec.q90Log != null ? "split_conformal" : "gaussian_log";
      if (spec.method === "gaussian_log" && spec.sigma == null) spec.sigma = heads.weightHead.sigmaLog || 0.22;
      const iv = window.FishPredictionInterval ? window.FishPredictionInterval.build(W, spec) : null;
      mass = { g: W, lo: iv ? iv.lower : W * Math.exp(-1.645 * (spec.q90Log || spec.sigma || 0.22)), hi: iv ? iv.upper : W * Math.exp(1.645 * (spec.q90Log || spec.sigma || 0.22)),
        interval: iv, status: accepted ? "valid" : "unavailable", method: "direct_regression", modelVersion: heads.modelVersion, domain: heads.domain, reasons: accepted ? [] : ["species_below_threshold"] };
    }
    return { species: heads.speciesNames[best], zh: heads.speciesZh[best], prob: p[best], accepted, mass, modelVersion: heads.modelVersion, domain: heads.domain };
  }
  function codProbFromLogits(logits) {
    const cr = window.FISHFISH_COD_RECHECKER;
    if (!cr || !logits) return null;
    let z = cr.bias;
    for (let j = 0; j < logits.length; j++) z += cr.coef[j] * (logits[j] - cr.mean[j]) / cr.scale[j];
    return 1 / (1 + Math.exp(-z));
  }

  function fishvisFromLogits(logits, codProbOverride = null) {
    const h = window.FISHFISH_FISHVIS_HEAD;
    if (!h || !logits || logits.length !== h.featureDimension) return null;
    const z = new Array(h.classes.length);
    for (let k = 0; k < z.length; k++) {
      let s = h.bias[k]; const row = h.coef[k];
      // stage2 export stores raw logistic coefficients.  Do NOT standardize
      // again here: the previous (logits-mean)/scale double-scaled the head
      // and collapsed test top1 from 87.5% to 15.1%.
      for (let j = 0; j < logits.length; j++) s += row[j] * logits[j];
      z[k] = s;
    }
    const p = softmaxArr(z); let best = 0;
    for (let k = 1; k < p.length; k++) if (p[k] > p[best]) best = k;
    const th = (h.classThresholds && h.classThresholds[best] != null)
      ? h.classThresholds[best]
      : (h.acceptThreshold != null ? h.acceptThreshold : 1.01);
    const common = h.classes[best];
    const sci = h.sci ? (Array.isArray(h.sci) ? h.sci[best] : h.sci[common]) : null;
    // cod-vs-haddock binary rechecker.  It only runs when the multiclass
    // head already says one of these two; it does not invent new classes.
    const cr = window.FISHFISH_COD_RECHECKER;
    if (cr && (common === "Atlantic cod" || common === "Haddock")) {
      let pc = codProbOverride;
      if (pc == null) {
        let z = cr.bias;
        for (let j = 0; j < logits.length; j++) z += cr.coef[j] * (logits[j] - cr.mean[j]) / cr.scale[j];
        pc = 1 / (1 + Math.exp(-z));
      }
      if (pc >= cr.threshold) {
        return { name: "Gadus morhua", commonName: "Atlantic cod", prob: pc, codProb: pc, accepted: true,
                 threshold: cr.threshold, modelVersion: cr.modelVersion, rechecker: "cod" };
      }
      if (common === "Atlantic cod") {
        return { name: "Gadus morhua", commonName: "Atlantic cod", prob: pc, codProb: pc, accepted: false,
                 threshold: cr.threshold, modelVersion: cr.modelVersion, rechecker: "cod_rejected" };
      }
      // Haddock candidate.  Two-way rule: a Haddock candidate is only
      // accepted when the binary cod probability is also low; the middle
      // region stays in review instead of silently accepting Haddock.
      const thad = cr.haddockThreshold != null ? cr.haddockThreshold : null;
      const overrideHead = cr.haddockOverrideHeadProb != null ? cr.haddockOverrideHeadProb : 1.01;
      if (thad != null && pc > thad && p[best] < overrideHead) {
        return { name: sci || common, commonName: common, prob: p[best], codProb: pc, accepted: false,
                 threshold: th, haddockThreshold: thad, modelVersion: cr.modelVersion, rechecker: "cod_review" };
      }
      const acceptedHaddock = p[best] >= th;
      return { name: sci || common, commonName: common, prob: p[best], codProb: pc, accepted: acceptedHaddock,
               threshold: th, haddockThreshold: thad, modelVersion: cr.modelVersion, rechecker: "haddock" };
    }
    const accepted = p[best] >= th;
    return { name: sci || common, commonName: common, prob: p[best], accepted, threshold: th, modelVersion: h.modelVersion };
  }

  function initSpecies() {
    const sel = $("#uw-species");
    for (const x of (window.FISHFISH_LWR || [])) {
      const o = document.createElement("option"); o.value = x.sci; o.textContent = x.sci; sel.appendChild(o);
    }
    const direct = window.FISHFISH_DIRECT_WEIGHT;
    if (direct && direct.species) {
      for (const [sci, info] of Object.entries(direct.species)) {
        if ((window.FISHFISH_LWR || []).some(x => x.sci === sci)) continue;
        const o = document.createElement("option"); o.value = sci; o.textContent = sci; sel.appendChild(o);
      }
    }
    // Species list follows the deployed head, not a hand-maintained table.
    const fvDom = window.FISHFISH_SPECIES_SUPPORT && window.FISHFISH_SPECIES_SUPPORT.fishvisDomain;
    if (fvDom && fvDom.classes) {
      fvDom.classes.forEach((common, i) => {
        const sci = fvDom.scientificNames ? fvDom.scientificNames[i] : null;
        if (!sci) return;
        if ([...sel.options].some(o => o.value === sci)) return;
        const o = document.createElement("option"); o.value = sci; o.textContent = `${common} (${sci})`; sel.appendChild(o);
      });
    }
    sel.addEventListener("change", () => {
      const sci = sel.value || null;
      const d = current();
      if (!d) return;
      const tr = d._tr || null;
      if (tr) tr.override = sci; else d._override = sci;
      const dec = window.FishSpeciesDecision ? window.FishSpeciesDecision.decide({
        domain: tr?.modelDomain || d._domain || domain(),
        override: sci || null,
        general: tr?.sp || d._sp || null,
        fdwe: tr?.fdwe || d._fdwe || null,
        fishvis: tr?.fishvis || d._fishvis || null
      }) : null;
      if (tr) tr.speciesDecision = dec; else d._speciesDecision = dec;
      if (tr) recomputeEntity(tr);
      recomputeSummary();
      drawOverlay(); renderSelected(); renderGate(); renderSummary(); renderTimeline();
    });
  }

  function cancelTask() { S.task++; S.busy = false; }

  async function ensurePipeline({ countOnly = false, classifier = true } = {}) {
    S.pipelineError = null; S.classifierError = null;
    try {
      if (window.FishCore.setDetectorMode) window.FishCore.setDetectorMode(domain() === "fishvis" ? "fishvis" : "fishial");
      if (countOnly && window.FishCore.ensureBoxDetector) await window.FishCore.ensureBoxDetector();
      else await window.FishCore.ensureModels();
      if (domain() === "fishvis" && window.FishCore.ensureFishvisDetector) {
        const fv = await window.FishCore.ensureFishvisDetector();
        if (!fv) {
          window.FishCore.setDetectorMode("fishial");
          $("#uw-species-status").textContent = "The conveyor detector could not load. Using the general detector.";
        }
      }
      const st = window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus() : {};
      if (!st.detector) {
        S.pipelineError = "The detector could not load." + (englishError(st.modelError) ? " " + englishError(st.modelError) : "");
      }
      if (classifier && !S.pipelineError) await prepareClassifier();
    } catch (e) {
      S.pipelineError = e && e.message ? e.message : String(e);
    }
    return !S.pipelineError;
  }

  async function prepareClassifier() {
    const ready = await window.FishCore.ensureClassifier();
    if (!ready) S.classifierError = window.FishCore.pipelineStatus?.().classifierError || "The species model could not load.";
  }

  function snapshotCanvas() {
    const c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height;
    c.getContext("2d").drawImage(canvas, 0, 0, canvas.width, canvas.height);
    return c;
  }

  function seekVideo(t) {
    return new Promise(resolve => {
      const requested = t;
      if (S.kind !== "video" || !video.duration) { resolve({ t: null, requested, decoded: false }); return; }
      const target = Math.min(Math.max(0, t), video.duration);
      const doneNow = () => resolve({
        t: video.currentTime, requested,
        decoded: !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - target) < .004
      });
      if (!video.seeking && Math.abs(video.currentTime - target) < 1e-3 && video.readyState >= 2) { doneNow(); return; }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        video.removeEventListener("seeked", finish);
        // Evidence is recorded only after the decoder has a frame ready.
        if (video.readyState >= 2) doneNow();
        else {
          const afterDecode = () => { video.removeEventListener("loadeddata", afterDecode); doneNow(); };
          video.addEventListener("loadeddata", afterDecode);
          setTimeout(() => { video.removeEventListener("loadeddata", afterDecode); doneNow(); }, 600);
        }
      };
      video.addEventListener("seeked", finish);
      video.currentTime = target;
      setTimeout(finish, 800);
    });
  }

  function loadFile(file, sample = null) {
    setPendingInspection(null);
    selectedTrack = null;
    timelineMode = "detections";
    fullMeasurementTimeline = false;
    S.example = sample?.choice.dataset.example || null;
    for (const choice of document.querySelectorAll("[data-clip]")) {
      choice.setAttribute("aria-pressed", "false");
    }
    $("#clipNote").hidden = true;
    S.previewRequest?.abort();
    S.previewRequest = null;
    cancelTask();
    S.file = file; S.img = null; S.dets = []; S.selected = -1; S.scale = null; S.scaleSource = null;
    S.manual = []; S.entities = []; S.sample = []; S.summary = null; S.frames = [];
    S.display = null; S.analyzed = false; S.classifierError = null; S.pipelineError = null;
    S.capture = null; S.inputHash = null; S.timeOffset = 0; S.run = null; S.lastProfileId = null;
    S.ready = false; S.countOnly = !!sample?.countOnly;
    $("#uw-domain").value = "general";
    S.measuring = false;
    $("#uw-mm").value = "";
    $("#uw-manual-info").textContent = "";
    S.currentFrameTime = null; S.currentFrameDets = null;
    S.timeline = []; S.analysisComplete = false; S.rejectedFrames = [];
    $("#uw-scale-mode").value = "none";
    showScaleHelp();
    $("#uw-species-status").textContent = "Analyze your media to review species suggestions.";
    const label = sample?.title || file.name;
    $("#uw-title").textContent = label;
    $("#uw-scale-label").textContent = "—";
    if (sample) {
      sample.choice.setAttribute("aria-pressed", "true");
      if (matchMedia("(max-width:820px)").matches) $(".mediaCard").scrollIntoView({block:"start", behavior:"instant"});
    }
    S.calibVersion++;
    setExportEnabled(false);
    $("#uw-file-badge").classList.toggle("hidden", !!sample); $("#uw-file-badge").textContent = file.name;
    $("#uw-empty").classList.add("hidden");
    $("#uw-species").value = "";
    const isVideo = file.type.startsWith("video/") || (!file.type && /\.(mp4|webm)$/i.test(file.name));
    renderSummary(); renderSelected(); renderGate(); renderTimeline();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    status(sample ? "Downloading video…" : "Opening file…");
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    mediaUrl = sample ? null : URL.createObjectURL(file);
    S.kind = isVideo ? "video" : "image";
    updateControls();
    $("#uw-play").classList.toggle("opacity-40", !isVideo);
    const cannotDecode = () => {
      S.kind = null;
      $("#uw-title").textContent = label;
      $("#uw-scale-label").textContent = "—";
      status("Unreadable file. Choose a valid image or video.");
      updateControls();
      renderSummary(); renderSelected(); renderGate(); renderTimeline(); drawOverlay();
    };
    const loaded = (async () => {
      if (isVideo) {
        let playbackFile = file;
        if (sample) {
          const request = new AbortController();
          S.previewRequest = request;
          try {
            const response = await fetch(sample.url, {signal: request.signal});
            if (!response.ok) throw new Error("HTTP " + response.status);
            playbackFile = new File([await response.blob()], file.name, {type: file.type});
          } catch (error) {
            if (request.signal.aborted || S.file !== file) return;
            status("The video could not download. Select the clip to retry.");
            return;
          } finally {
            if (S.previewRequest === request) S.previewRequest = null;
          }
          if (S.file !== file) return;
          // Playback, camera verification and saved analysis all use the same bytes.
          mediaUrl = URL.createObjectURL(playbackFile);
          status("Opening video…");
        }
        const decoded = await new Promise(resolve => {
          const finish = () => {
            clearTimeout(timeout);
            video.removeEventListener("loadedmetadata", finish);
            video.removeEventListener("error", finish);
            resolve(video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0 &&
              Number.isFinite(video.duration) && video.duration > 0);
          };
          const timeout = setTimeout(finish, 4000);
          video.addEventListener("loadedmetadata", finish);
          video.addEventListener("error", finish);
          video.src = mediaUrl;
        });
        if (S.file !== file) return;
        if (!decoded) { cannotDecode(); return; }
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        $("#uw-scale-label").textContent = `${canvas.width}×${canvas.height} · ${fmt(video.duration, 1)} s`;
        await seekVideo(Math.min(.01, video.duration / 2));
        if (S.file !== file) return;
        drawFrame(); updateControls();
        if (sample) status("Video ready. Checking its camera settings…");
        await bindCaptureProfile(playbackFile, file);
        if (S.file !== file) return;
        S.file = playbackFile;
        status("Ready to analyze.");
      } else {
        const img = new Image();
        const decoded = await new Promise(resolve => {
          img.onload = () => resolve(true);
          img.onerror = () => resolve(false);
          img.src = mediaUrl;
        });
        if (S.file !== file) return;
        if (!decoded || !img.naturalWidth || !img.naturalHeight) { cannotDecode(); return; }
        S.img = img;
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        await bindCaptureProfile(file);
        if (S.file !== file) return;
        $("#uw-title").textContent = file.name; $("#uw-scale-label").textContent = `${canvas.width}×${canvas.height}`;
        drawFrame(); status("Photo ready to analyze.");
      }
      S.ready = true;
      updateControls();
      renderSummary(); renderSelected(); renderGate(); renderTimeline(); drawOverlay();
      if (!sample && matchMedia("(max-width:820px)").matches) $(".mediaCard").scrollIntoView({block:"start", behavior:"instant"});
    })();
    return loaded;
  }

  function drawFrame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (S.kind === "video" && video.readyState >= 2) ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    else if (S.kind === "image" && S.img && S.img.complete) ctx.drawImage(S.img, 0, 0, canvas.width, canvas.height);
  }

  function drawOverlay(sample = null) {
    if (pendingInspection) return;
    if (S.display && S.display.canvas) ctx.drawImage(S.display.canvas, 0, 0, canvas.width, canvas.height);
    else drawFrame();
    const W = canvas.width, H = canvas.height;
    const displayedWidth = canvas.getBoundingClientRect().width;
    const displayRatio = displayedWidth > 0 ? displayedWidth / W : 1;
    const fs = Math.max(12, 12 / displayRatio);
    if (S.scale && S.scale.mmPerPx) {
      ctx.save(); ctx.strokeStyle = "rgba(2,132,199,.4)"; ctx.setLineDash([8, 6]); ctx.strokeRect(W * 0.03, H * 0.03, W * 0.94, H * 0.94); ctx.restore();
    }
    function drawFish(d, i, selected) {
      const mass = !S.countOnly && (S.scale || hasFixedScale()) && (d._tr?.result || resultFor(d)).mass;
      const withheld = mass && mass.g == null && (d._blocked || mass.status === "blocked" || mass.reasons?.some(reason => withheldReasons.has(reason)));
      const color = mass && mass.g != null ? overlayColors.available : withheld ? overlayColors.withheld : overlayColors.detected;
      const x = d.x1, y = d.y1, w = d.x2 - d.x1, h = d.y2 - d.y1;
      ctx.strokeStyle = "#0c1920";
      ctx.lineWidth = (selected ? 5.5 : 4) / displayRatio;
      ctx.strokeRect(x, y, w, h);
      ctx.strokeStyle = color;
      ctx.setLineDash(withheld ? [7 / displayRatio, 5 / displayRatio] : []);
      ctx.lineWidth = (selected ? 3 : 2) / displayRatio;
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
      const track = selected && selectedTrack && belongsToTrack(d, selectedTrack) ? selectedTrack : d._tr;
      const label = track ? "E" + track.id : `#${i + 1}`;
      ctx.font = `600 ${fs}px 'JetBrains Mono', monospace`;
      const gap = 5 / displayRatio;
      const tw = ctx.measureText(label).width + gap * 2;
      const left = Math.max(0, Math.min(x, W - tw));
      const top = Math.max(0, y - fs - gap);
      ctx.fillStyle = color;
      ctx.fillRect(left, top, tw, fs + gap);
      ctx.fillStyle = "#0f172a"; ctx.fillText(label, left + gap, top + fs);
    }
    const detections = sample?.dets || S.dets;
    const fish = current(), track = selectedTrack || fish?._tr;
    const selected = sample ? detections.findIndex(d => d === fish || (track && belongsToTrack(d, track))) : S.selected;
    detections.forEach((d, i) => { if (i !== selected) drawFish(d, i, false); });
    if (detections[selected]) drawFish(detections[selected], selected, true);
    if (!S.measuring) return;
    S.manual.forEach(p => {
      const x = p[0] * W, y = p[1] * H;
      ctx.fillStyle = "#f59e0b"; ctx.beginPath(); ctx.arc(x, y, 5 / displayRatio, 0, 7); ctx.fill();
    });
    if (S.manual.length === 2) {
      ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 2 / displayRatio; ctx.beginPath();
      ctx.moveTo(S.manual[0][0] * W, S.manual[0][1] * H); ctx.lineTo(S.manual[1][0] * W, S.manual[1][1] * H); ctx.stroke();
    }
  }

  async function getScale() {
    return S.scale;
  }

  function qualityFor(d, idx, dets) {
    return window.FishCore.qualityChecksFor(d, idx, dets, canvas.width, canvas.height);
  }

  function fixedViewLengthMm(m, opts) {
    const profile = opts?.profile || rawProfile();
    const h = window.FISHFISH_FISHVIS_LENGTH;
    if (!profile?.lengthModel || profile.lengthModel !== h?.modelVersion || profile.referenceWidth == null) return null;
    const w = (opts && opts.width) || canvas.width;
    const hgt = (opts && opts.height) || canvas.height;
    if (!h || !m || !(m.lenPx > 0) || !(h.mm_per_feret_px > 0)) return null;
    if (window.FishCaptureGeometry) return window.FishCaptureGeometry.lengthMm(profile, h, m.lenPx, w, hgt);
    return m.lenPx * (profile.referenceWidth / w) * h.mm_per_feret_px;
  }

  function applyFixedViewLength(m, opts) {
    if (!m) return m;
    if (m.lenMm == null) {
      const fx = fixedViewLengthMm(m, opts);
      if (fx != null) {
        m.lenMm = fx;
        m.lengthSource = "fixed_view_model";
        m.profileId = (opts && opts.profile && (opts.profile.profileId || opts.profile.id)) || profileRecord().profileId;
        m.scaleFactor = (opts && opts.width) ? ((opts.profile && opts.profile.referenceWidth) || profileRecord().referenceWidth) / opts.width : null;
      }
    }
    return m;
  }

  function measureDetection(d, idx, dets, scale) {
    d._q = qualityFor(d, idx, dets);
    d._blocked = d._q.some(x => x.level === "block");
    // Split eligibility: an overlap or mask-boundary block invalidates the
    // length, but the detection/track and classification crop remain usable.
    // Only a fish touching the image edge is unusable for identity too.
    d._edgeBlocked = d._q.some(x => x.level === "block" && x.kind === "edge");
    d._detUsable = !d._edgeBlocked;
    d._measureBlocked = d._blocked;
    d._measureReasons = d._q.filter(x => x.level === "block").map(x => x.kind || x.text);
    d._cal = makeCalibration(scale);
    d._m = d.mask ? applyFixedViewLength(window.FishCore.measure(d, scale || null), { profile: rawProfile(), width: canvas.width, height: canvas.height }) : { lenPx: null, lenMm: null, method: "bbox-only", flags: [] };
    d._detIndex = idx;
    return d;
  }

  function lengthDefinition(d) {
    if (d._lenDef) return d._lenDef;
    try {
      const g = window.FishCore.fishGeometry(d);
      return (g && g.useMid && g.mid && g.mid.curved) ? "unvalidated" : "TL";
    } catch (e) { return "unvalidated"; }
  }

  /* Single species-decision entry.  It reads only stored model outputs and an
   * explicit human override; the current dropdown value cannot change an
   * already-computed decision. */
  function decisionFor(d) {
    if (!d) return window.FishSpeciesDecision ? window.FishSpeciesDecision.unknown("species_unknown") : null;
    const tr = d._tr;
    if (tr?.speciesDecision) return tr.speciesDecision;
    if (d._speciesDecision) return d._speciesDecision;
    if (d.speciesDecision) return d.speciesDecision;
    if (!window.FishSpeciesDecision) {
      const ov = d._override || (tr && tr.override);
      if (ov) return { scientificName: ov, commonName: null, accepted: true, decision: "accepted", score: null, source: "human_override", modelVersion: "human", reason: "accepted_human_override", scoreMeaning: "human_override", topK: [] };
      return null;
    }
    return window.FishSpeciesDecision.decide({
      domain: d._domain || d.modelDomain || (tr && tr.modelDomain) || domain(),
      override: d._override || d.override || (tr && tr.override) || null,
      general: d._sp || d.sp || (tr && tr.sp) || null,
      fdwe: d._fdwe || d.fdwe || (tr && tr.fdwe) || null,
      fishvis: d._fishvis || d.fishvis || (tr && tr.fishvis) || null
    });
  }
  function speciesStatusFor(list, scope) {
    const decisions = (list || []).map(decisionFor);
    const accepted = decisions.filter(d => d?.accepted && d.source !== "human_override").length;
    const suggestions = decisions.filter(d => d?.scientificName && !d.accepted).length;
    return `${scope} accepted ${accepted} of ${decisions.length} labels.${suggestions ? " " + suggestions + " need review." : ""}`;
  }
  function speciesFor(d) {
    const dec = decisionFor(d);
    if (!dec) return d._sp || (d._tr && d._tr.sp) || null;
    d._speciesDecision = dec;
    return {
      name: dec.scientificName, prob: dec.score, accepted: !!dec.accepted,
      manual: dec.source === "human_override", top: dec.topK,
      scoreMeaning: dec.scoreMeaning, modelVersion: dec.modelVersion,
      zh: dec.commonName, decision: dec,
      fdwe: dec.source === "fdwe_head", fishvis: dec.source.indexOf("fishvis") === 0
    };
  }

  function bboxDimsFor(d) {
    const w = Math.abs((d.x2 || 0) - (d.x1 || 0)), h = Math.abs((d.y2 || 0) - (d.y1 || 0));
    return (w > 0 && h > 0) ? { w, h, area: w * h } : null;
  }

  function directMass(sp, bbox) {
    const prof = captureProfile();
    // A fixed-camera regression cannot be transferred to ordinary uploads.
    const table = prof?.validated ? prof.directWeight : null;
    if (!table || !sp || !sp.name || !bbox) return null;
    const s = table.species && table.species[sp.name]; if (!s) return null;
    // Geometry is normalised to the fixed-camera reference frame so a model
    // trained on one resolution stays valid for another.
    const refW = table.inputWidth || 1280, refH = table.inputHeight || 720;
    const sx = refW / (canvas.width || refW), sy = refH / (canvas.height || refH);
    const lw = Math.log(bbox.w * sx), lh = Math.log(bbox.h * sy), la = lw + lh;
    const z = (table.offset || 0) + (table.b1 || 0) * lw + (table.b2 || 0) * lh
      + (s.offset || 0) + (s.area || 0) * la;
    const W = Math.exp(z) * 1000.0; // coefficients predict log(kg); UI mass is grams
    const sig = Math.sqrt(Math.pow(s.sigmaRes || table.sigmaRes || 0.25, 2) + Math.pow(0.03, 2));
    const spec = { method: table.interval && table.interval.method || "gaussian_log", sigma: sig,
      q: table.interval && (table.interval.q || table.interval.q90Log),
      nominalCoverage: table.interval && table.interval.nominalCoverage != null ? table.interval.nominalCoverage : 0.9,
      calibrationSplit: table.interval && table.interval.calibrationSplit || "val",
      modelVersion: table.modelVersion || "direct-v1",
      calibrationVersion: table.calibrationVersion || table.modelVersion || "direct-v1" };
    const iv = window.FishPredictionInterval ? window.FishPredictionInterval.build(W, spec) : null;
    return {
      W, lo: iv ? iv.lower : W * Math.exp(-1.645 * sig), hi: iv ? iv.upper : W * Math.exp(1.645 * sig),
      interval: iv,
      method: "fixed_camera_regression",
      modelVersion: table.modelVersion || "direct-v1",
      domain: table.domain || (prof && prof.id) || null,
      accepted: !!(table.validated || (prof && prof.validated)),
      captureProfileId: prof ? prof.id : null,
      source: s
    };
  }

  function massFor(d) {
    const sp = speciesFor(d);
    const blocked = !!d._blocked;
    const reasons = [];
    const prof = captureProfile();
    const agnostic = !!(prof && prof.directWeight && prof.directWeight.speciesAgnostic);
    if (blocked) return { g: null, status: "blocked", method: "none", reasons: ["geometry_blocked"], species: sp || null };
    if (sp && sp.name && !(sp.accepted || sp.manual) && !agnostic) {
      return { g: null, status: "unavailable", method: "none", reasons: ["species_not_accepted"], species: sp };
    }
    if (!sp || !sp.name) {
      if (!agnostic) return { g: null, status: "unavailable", method: "none", reasons: ["species_unknown"], species: sp || null };
    }
    const fd = (d._tr && d._tr.fdwe) || d._fdwe;
    if (sp && sp.decision && sp.decision.source === "fdwe_head" && fd) {
      if (!fd.accepted) return { g: null, status: "unavailable", method: "none", reasons: ["species_below_threshold"], species: sp };
      const m = fd.mass || {};
      return { g: m.g, lo: m.lo, hi: m.hi, status: "valid", method: "direct_regression", modelVersion: m.modelVersion, domain: m.domain, reasons: [] };
    }
    const lenMm = d._m && d._m.lenMm != null ? d._m.lenMm : null;
    const lw = sp && sp.name ? ((window.FISHFISH_LWR || []).find(x => x.sci === sp.name) || null) : null;
    const lenDef = lengthDefinition(d);
    if (blocked) reasons.push("geometry_blocked");
    if (lenMm == null) reasons.push(d._measureBlocked ? "measurement_blocked" : "no_physical_scale");
    if (lw && lenMm != null && !blocked) {
      const L = lenMm / 10;
      if (lw.lengthType && lenDef !== "unvalidated" && lw.lengthType !== lenDef) reasons.push("length_type_mismatch");
      if (lw.minCm != null && L < lw.minCm) reasons.push("length_below_formula_range");
      if (lw.maxCm != null && L > lw.maxCm) reasons.push("length_above_formula_range");
      if (!reasons.length) {
        const W = lw.a * Math.pow(L, lw.b);
        const sigmaLen = 0.05 + 0.02;
        const sig = Math.sqrt(Math.pow((lw.b || 3) * sigmaLen, 2) + Math.pow(lw.sigmaRes || 0.15, 2));
        const spec = { method: "gaussian_log", sigma: sig, nominalCoverage: 0.9,
          calibrationSplit: lw.calibrationSplit || "train", modelVersion: "LWR:" + (lw.src || "unknown"),
          calibrationVersion: lw.calibrationVersion || lw.src || "lwr-table" };
        const iv = window.FishPredictionInterval ? window.FishPredictionInterval.build(W, spec) : null;
        return { g: W, lo: iv ? iv.lower : W * Math.exp(-1.645 * sig), hi: iv ? iv.upper : W * Math.exp(1.645 * sig),
          interval: iv, status: "valid", method: "length_weight", modelVersion: "LWR:" + (lw.src || "unknown"), lw, lengthDefinition: lenDef, reasons: [] };
      }
    }
    if (lenMm == null && !blocked) {
      const bbox = bboxDimsFor(d);
      const dm = directMass(sp, bbox);
      if (dm) return { g: dm.W, lo: dm.lo, hi: dm.hi, interval: dm.interval || null, status: dm.accepted ? "valid" : "experimental", method: dm.method, modelVersion: dm.modelVersion, domain: dm.domain, captureProfileId: dm.captureProfileId, reasons: dm.accepted ? [] : ["profile_not_validated"] };
      reasons.push("no_weight_model");
    } else if (lw && lenMm != null && reasons.length) {
      // invalid length for the available formula: do not silently produce a number
    } else if (!lw && lenMm != null && !blocked) {
      const bbox = bboxDimsFor(d);
      const dm = directMass(sp, bbox);
      if (dm) return { g: dm.W, lo: dm.lo, hi: dm.hi, interval: dm.interval || null, status: dm.accepted ? "valid" : "experimental", method: dm.method, modelVersion: dm.modelVersion, domain: dm.domain, captureProfileId: dm.captureProfileId, reasons: dm.accepted ? [] : ["profile_not_validated"] };
      reasons.push("no_weight_model");
    }
    return { g: null, lo: null, hi: null, status: blocked ? "blocked" : "unavailable", method: "none", reasons: [...new Set(reasons)], species: sp || null, lengthDefinition: lenDef };
  }

  // Compatibility wrapper used by the old regression probe and the UI.
  function weightFor(d) {
    const m = massFor(d);
    if (m.g == null) return null;
    return { W: m.g, lo: m.lo, hi: m.hi, lw: m.lw || null, method: m.method, status: m.status };
  }

  function resultFor(d) {
    if (d._tr && d._tr.result && !d._pseudo) return d._tr.result;
    const sp = speciesFor(d);
    const dec = decisionFor(d);
    const m = d._m || {};
    const mass = massFor(d);
    const cal = d._cal || makeCalibration(S.scale);
    const t = d._t != null ? d._t : null;
    const rec = profileRecord();
    const rejected = d._blocked ? [{ t, reason: "geometry_blocked", detail: (d._q || []).filter(x => x.level === "block").map(x => x.text).join("; ") || null }] : [];
    return {
      species: sp ? {
        scientificName: sp.name || null,
        source: dec && dec.source ? dec.source : (sp.manual ? "human_override" : (sp.accepted ? "model" : "unknown")),
        decision: sp.accepted || sp.manual ? "accepted" : "review",
        score: sp.prob != null ? sp.prob : null,
        scoreMeaning: sp.scoreMeaning || "raw_softmax",
        modelVersion: sp.modelVersion || "unknown",
        reason: dec ? dec.reason : null
      } : { scientificName: null, source: "unknown", decision: "unknown", score: null, scoreMeaning: "raw_softmax", modelVersion: "unknown", reason: "species_unknown" },
      speciesDecision: dec,
      length: {
        mm: d._blocked ? null : (m.lenMm != null ? m.lenMm : null),
        px: !d._blocked && m.lenPx != null ? m.lenPx : null,
        definition: lengthDefinition(d),
        source: (m && m.lengthSource) || (cal ? cal.source : "none"),
        status: d._blocked ? "blocked" : (m.lenMm != null ? "valid" : "unavailable"),
        reason: d._blocked ? "geometry_blocked" : (m.lenMm != null ? null : "no_physical_scale"),
        calibrationId: cal ? cal.id : null,
        calibrationRevision: cal ? cal.revision : null,
        profileId: rec.profileId
      },
      detectionValid: !d._blocked,
      identityStatus: "confirmed",
      mass,
      captureProfile: rec,
      evidence: {
        bestFrameTime: t,
        validFrameTimes: (t != null && !d._blocked) ? [t] : [],
        speciesFrameTimes: t != null ? [t] : [],
        rejectedFrames: rejected,
        timeOffsetSec: S.timeOffset || 0
      }
    };
  }

  function current() { return S.selected >= 0 ? S.dets[S.selected] : null; }

  function belongsToTrack(detection, track) {
    return detection._tr === track || detection._tr?.supersededBy === track.id;
  }

  const weightLimits = {
    geometry_blocked: "The fish overlaps another fish or touches the edge.",
    measurement_blocked: "A reliable length is needed.",
    no_physical_scale: "A known scale is needed.",
    species_not_accepted: "The species suggestion needs confirmation.",
    species_below_threshold: "The species suggestion needs confirmation.",
    species_unknown: "The species is unknown.",
    no_weight_model: "There is no supported weight formula for this species.",
    length_type_mismatch: "The measured length does not match the weight formula.",
    length_below_formula_range: "This fish is shorter than the formula’s supported range.",
    length_above_formula_range: "This fish is longer than the formula’s supported range."
  };

  const usableLength = value => Number.isFinite(value) && value > 0;

  function lengthRecheck(track) {
    return S.run?.lengthRangeSource?.replay?.originalMaskBlocks?.find(issue => issue.trackId === track?.id);
  }

  function trackLengthRange(track, unit) {
    const observationField = unit === "px" ? "lenPx" : "lenMm";
    const frameValues = new Map();
    const excluded = lengthRecheck(track);
    for (const observation of track?.observations || []) {
      if (excluded?.t === observation.t) continue;
      const length = observation[observationField];
      if (observation.detValid && observation.measureValid !== false && Number.isFinite(observation.t) && usableLength(length)) {
        frameValues.set(observation.t, length);
      }
    }
    const originalFrames = frameValues.size;
    for (const observation of track?.lengthRangeObservations || []) {
      const length = observation[observationField];
      if (Number.isFinite(observation.t) && usableLength(length) && !frameValues.has(observation.t)) {
        frameValues.set(observation.t, length);
      }
    }
    const frames = frameValues.size;
    const values = [...frameValues.values()];
    const low = frames > 1 ? Math.min(...values) : null;
    const high = frames > 1 ? Math.max(...values) : null;
    return {frames, low, high, frameTimes: [...frameValues.keys()], supplemented: frames > originalFrames, excluded};
  }

  function lengthReading(result, track, unit) {
    const value = result?.length?.[unit === "px" ? "px" : "mm"];
    if (!usableLength(value)) return null;
    return {value, ...trackLengthRange(track, unit)};
  }

  function lengthRangeText(low, high, unit) {
    if (low == null || high == null) return "";
    const first = fmt(low, 1), last = fmt(high, 1);
    return first !== last ? `${first}–${last} ${unit}` : "";
  }

  function lengthLabel(result, d, track) {
    const unit = usableLength(result.length.mm) ? "mm" : "px";
    const reading = lengthReading(result, track, unit);
    if (!reading) return d?._blocked ? "No reliable outline. See quality checks." : "No reliable length for this fish.";
    const range = lengthRangeText(reading.low, reading.high, unit);
    const amount = `About ${fmt(reading.value, 1)} ${unit}`;
    const scaleNote = unit === "px" ? " Millimetres require a scale." : "";
    if (range) return `${amount}. ${range} across ${reading.frames}${reading.excluded ? " other" : ""} frames.${scaleNote}`;
    const source = reading.frames > 1 ? ` across ${reading.frames} measured frames` : reading.frames === 1 || !track && S.kind === "video" ? " from one frame" : S.kind === "image" ? " in this photo" : "";
    return amount + source + "." + scaleNote;
  }

  function weightLabel(res) {
    const mass = res.mass;
    if (mass.g == null) return weightLimits[mass.reasons?.[0]] || "No supported estimate.";
    const prefix = mass.status === "experimental" ? "Experimental estimate: " : "Estimated ";
    const range = mass.lo != null && mass.hi != null ? ` (range ${fmt(mass.lo, 1)}–${fmt(mass.hi, 1)} g)` : "";
    return prefix + fmt(mass.g, 1) + " g" + range;
  }

  function renderOverview() {
    const count = $("#uw-result-count"), length = $("#uw-result-length"), weight = $("#uw-result-weight");
    if (weight.parentElement) weight.parentElement.hidden = !hasFixedScale() && !S.scale;
    if (length.parentElement) length.parentElement.hidden = !!S.countOnly;
    if (S.currentFrameTime != null) {
      const where = S.kind === "video" ? " at " + fmt(S.currentFrameTime, 2) + " s" : " in this photo";
      count.textContent = `${S.currentFrameDets.length} fish detections${where}.`;
    } else if (S.analyzed) {
      count.textContent = `${S.sample.length} frames sampled. Select a dot to inspect its detections.`;
    } else {
      count.textContent = "Analyze your media to see fish detections.";
    }
    const d = current();
    const track = selectedTrack || d?._tr;
    const result = track?.result || (d && resultFor(d));
    const scope = S.kind === "video" && track?.result ? `Fish E${track.id} across its track · ` : "";
    length.textContent = S.countOnly ? "No verified scale for this clip." : result
      ? scope + lengthLabel(result, d, track)
      : "Select a detected fish to see its length.";
    weight.textContent = S.countOnly ? "This clip supports counting only." : result
      ? scope + weightLabel(result)
      : "Select a fish to check its weight.";
  }

  function renderSelected() {
    renderOverview();
    renderFishResultPlots();
    const d = current(), body = $("#uw-entity"), badge = $("#uw-entity-badge");
    const sel = $("#uw-species");
    sel.disabled = !d || S.countOnly || !!pendingInspection;
    if (!d) {
      badge.textContent = selectedTrack ? "Outside this frame" : "—"; badge.className = "badge";
      sel.value = "";
      body.innerHTML = selectedTrack
        ? kv("Selection", "Fish E" + selectedTrack.id) + "<p>No detection is linked to this fish in this frame.</p>"
        : "<p>Select a fish after analysis.</p>";
      return;
    }
    const res = (d._tr && d._tr.result) ? d._tr.result : resultFor(d);
    const weightStatus = res.mass.status === "valid" ? "Weight available" : res.mass.status === "experimental" ? "Experimental estimate" :
      res.mass.reasons?.some(reason => withheldReasons.has(reason)) ? "Weight withheld" : "Weight unavailable";
    const statusText = S.countOnly ? "Detection only" : d._blocked ? "Measurement withheld" : !hasFixedScale() && !S.scale ? "Detection only" : weightStatus;
    badge.textContent = statusText;
    badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${S.countOnly || res.mass.status === "valid" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : d._blocked ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-amber-50 text-amber-700 border-amber-200"}`;
    const sp = speciesFor(d);
    const dec = decisionFor(d);
    const track = selectedTrack && belongsToTrack(d, selectedTrack) ? selectedTrack : d._tr;
    const detection = track ? "Fish E" + track.id : "Detection #" + (d._detIndex != null ? d._detIndex + 1 : S.selected + 1);
    const species = dec?.accepted ? sp?.name : null;
    const description = dec?.source === "human_override" ? "Confirmed by you" : "Model suggestion passed checks";
    body.innerHTML = kv("Selection", detection) +
      (S.countOnly ? "" : kv("Species", species || "Unconfirmed") + (species ? kv("Label status", description) : "")) +
      (Number.isFinite(d.score) ? kv("Detector score (0–1)", fmt(d.score, 2)) +
        "<p>Higher scores indicate a stronger match to a fish.</p>" : "");
    sel.value = S.countOnly ? "" : (d._tr?.override || d._override || "");
  }

  function renderFishResultPlots() {
    const acrossVideo = S.kind === "video" && S.analyzed && S.entities.length > 0;
    const results = S.countOnly ? [] : acrossVideo
      ? S.entities.map((track, index) => ({key: "t" + index, label: "Fish E" + track.id, result: track.result, track}))
      : S.dets.map((fish, index) => ({key: "d" + index, label: "Fish " + (index + 1), result: resultFor(fish)}));
    const lengthUnit = Boolean(S.scale || hasFixedScale()) && results.some(item => usableLength(item.result?.length.mm)) ? "mm" : "px";
    const lengthItems = results.flatMap(({key, label, result, track}) => {
      const reading = lengthReading(result, track, lengthUnit);
      return reading ? [{key, label, ...reading}] : [];
    });
    renderFishResultPlot($("#uw-length-plot"), lengthItems, lengthUnit, acrossVideo, results.length);
    const weightItems = !hasFixedScale() && !S.scale ? [] : results.flatMap(({key, label, result}) => {
      const mass = result?.mass;
      return Number.isFinite(mass?.g) ? [{key, label, value: mass.g, low: mass.lo, high: mass.hi,
        experimental: mass.status === "experimental"}] : [];
    });
    renderFishResultPlot($("#uw-weight-plot"), weightItems, "g", acrossVideo, results.length);
  }

  function renderFishResultPlot(container, items, unit, acrossVideo, total) {
    if (!items.length) {
      if (container.firstChild) container.replaceChildren();
      delete container._resultContents;
      delete container._selectedResult;
      return;
    }
    const weight = unit === "g";
    const subject = acrossVideo ? (total === 1 ? "track" : "tracks") : (total === 1 ? "detection" : "detections");
    const subset = `${items.length} of ${total} ${subject} with ${weight ? "estimates" : "lengths"}`;
    const max = Math.max(1, ...items.map(item => Math.max(item.value, item.high ?? 0)));
    const position = value => 100 * Math.min(1, Math.max(0, value / max));
    const selected = acrossVideo ? "t" + S.entities.indexOf(selectedTrack || current()?._tr) : "d" + S.selected;
    let hasRange = false;
    const contents = `<p>${subset}</p><div class="fishResultPlot" role="group" aria-label="${weight ? "Weight estimates by fish" : "Lengths by fish"}">
      ${items.map(item => {
        const {key,label:fishLabel,value,low,high,frames,supplemented,experimental} = item;
        const amount = `${fmt(value, 1)} ${unit}`;
        const rangeText = weight ? "" : lengthRangeText(low, high, unit);
        const range = weight ? Number.isFinite(low) && Number.isFinite(high) && high >= low : Boolean(rangeText);
        hasRange ||= range;
        const marker = `${range ? `<span class="plotInterval" style="left:${position(low)}%;width:${position(high)-position(low)}%"></span>` : ""}<span class="plotDot" style="left:${position(value)}%"></span>`;
        const caption = weight
          ? `${experimental ? "Experimental estimate" : "Estimated weight"} ${amount}.${range ? ` Estimate range ${fmt(low, 0)} to ${fmt(high, 0)} g.` : ""}`
          : `${supplemented ? "Original length" : frames > 1 ? "Median length" : "Approximate length"} ${amount}.${rangeText ? ` Observed range ${rangeText} across ${frames} frames.` : frames === 1 ? " One measured frame." : ""}${item.excluded ? " Original outline reached the crop edge and is excluded from the range." : ""}`;
        const label = `${fishLabel}. ${caption}`;
        return `<button type="button" data-fish-result="${key}" aria-pressed="false" aria-label="${esc(label)}" title="${esc(label)}">
          <span>${fishLabel}${item.excluded ? '<sup class="rangeNote">*</sup>' : ""}</span><span class="plotTrack${weight ? "" : " lengthTrack"}" aria-hidden="true">${marker}</span>
          <span class="plotValue">${experimental || !weight ? "≈ " : ""}${amount}</span></button>`;
      }).join("")}</div>`;
    const legend = weight ? hasRange ? "Dots show estimates. Orange lines show their estimated ranges." : ""
      : hasRange ? "Dots show reported lengths. Green lines span the shortest and longest measurements across frames."
      : acrossVideo && items.every(item => item.frames === 1) ? "Each fish has one measured frame." : "";
    const note = items.filter(item => item.excluded).map(item =>
      `<p class="rangeNote">* ${item.label} keeps its original reading. The range excludes that frame because the outline touched the crop edge.</p>`).join("");
    const markup = contents + (legend ? `<p>${legend}</p>` : "") + note;
    if (container._resultContents !== markup) {
      const focusedKey = container.contains(document.activeElement) ? document.activeElement.dataset.fishResult : null;
      const scroll = container.querySelector(".fishResultPlot")?.scrollTop || 0;
      container.innerHTML = markup;
      container._resultContents = markup;
      container.querySelector(".fishResultPlot").scrollTop = scroll;
      if (focusedKey) container.querySelector(`[data-fish-result="${focusedKey}"]`)?.focus({preventScroll:true});
    }
    const active = container.querySelector(`[data-fish-result="${selected}"]`);
    const previous = container.querySelector('[data-fish-result][aria-pressed="true"]');
    if (previous !== active) {
      previous?.setAttribute("aria-pressed", "false");
      active?.setAttribute("aria-pressed", "true");
    }
    if (active && container._selectedResult !== selected) {
      const plot = active.parentElement;
      const view = plot.getBoundingClientRect(), row = active.getBoundingClientRect();
      if (row.top < view.top) plot.scrollTop += row.top - view.top;
      if (row.bottom > view.bottom) plot.scrollTop += row.bottom - view.bottom;
    }
    container._selectedResult = selected;
    markSeeking(container, "data-fish-result", pendingFishKey());
  }

  $(".resultOverview").addEventListener("click", event => {
    const button = event.target.closest("[data-fish-result]");
    if (!button || S.busy || S.measuring) return;
    const key = button.dataset.fishResult, index = Number(key.slice(1));
    if (key[0] === "t") jumpToFish(S.entities[index], { reveal: false });
    else selectFish(index, null, { reveal: false });
  });

  // The Upload pipeline has its own eligibility policy. A study comparison
  // never changes its weight, confidence interval or subtotals.
  function uploadStudy(e) {
    const length = e.length;
    if (!window.ResearchLWR || !e.speciesDecision?.accepted || length?.definition !== "TL" ||
        length.status !== "valid" || !(length.mm > 0) || e.detectionValid === false ||
        e.identityStatus !== "confirmed" || e.mass?.status === "blocked") return null;
    const result = window.ResearchLWR.evaluate({ mode: "upload", species: e.species?.scientificName,
      lengthMm: length.mm, scale: true, quality: true, accepted: true });
    return result.referenceG == null ? null : result;
  }

  function renderGate() {
    const d = current(), body = $("#uw-gate"), badge = $("#uw-gate-badge");
    if (!d) {
      badge.hidden = true;
      body.innerHTML = "<p>Analyze the file, then select a fish to see which checks apply.</p>";
      return;
    }
    const checks = {
      score: ["Detector gave this box a relatively low score.", "The box stays in the detections list, but its fish identity may be less reliable."],
      boundary: ["The fish outline reaches the crop boundary.", "The fish may be cut off or merged with something, so its length and weight are withheld."],
      overlap: ["This box overlaps another fish box.", "This sighting can still count toward a track. Select a frame where the fish are separated for measurements."],
      edge: ["The box reaches the image edge.", "Part of the fish may be out of view, so this sighting is excluded from measurements."],
      fallback: ["A lower-resolution outline was used.", "Length may be less precise."],
      blur: ["The image is blurry or hazy.", "Length may be less precise."],
      contrast: ["The image has low contrast.", "The fish outline may be less reliable."],
      center: ["The fish is far from the image centre.", "Lens distortion may affect its measured length."],
      scale: ["The scale reference is far from the fish.", "It may not represent the fish’s size accurately."]
    };
    const frameChecks = d._q || (Number.isFinite(d.score) && d.score < 0.5 ? [{kind:"score", level:"warn"}] : []);
    const issues = frameChecks.map(check => ({
      level: check.level,
      text: checks[check.kind]?.[0] || "Review this fish before using its measurement.",
      effect: checks[check.kind]?.[1] || "This check may affect the fish’s measurement."
    }));
    const res = (d._tr && d._tr.result) ? d._tr.result : resultFor(d);
    if (lengthRecheck(d._tr)) {
      issues.push({text: "The original outline touched the crop edge.", effect: "The observed range uses the other frames."});
    }
    if (!S.countOnly && !d._blocked && !S.scale && !hasFixedScale() && res.length.mm == null) {
      issues.push({ text: "Pixels only.", effect: "Add a known distance to get millimetres." });
    }
    if (!S.countOnly && (S.scale || hasFixedScale()) && res.mass.g == null && !d._blocked) {
      const reasons = res.mass.reasons || [];
      const reason = reasons.find(item => item !== "no_physical_scale");
      if (reason && weightLimits[reason]) {
        const action = reason.startsWith("species_") ? "Confirm the species in Analysis settings if you know it." : null;
        issues.push({ text: weightLimits[reason], effect: "No supported weight estimate is available for this fish.", action });
      }
    }
    if (!S.countOnly && res.mass.g != null && res.mass.status === "experimental") {
      issues.push({ text: "This setup is outside the model’s tested conditions.", effect: "The experimental estimate is excluded from the supported subtotal." });
    }
    const blocked = issues.some(issue => issue.level === "block");
    badge.hidden = !blocked;
    badge.textContent = "Sighting blocked";
    badge.className = "badge text-rose-700";
    body.innerHTML = issues.length
      ? '<ul class="qualityIssues">' + issues.map(issue => `<li><strong>${esc(issue.text)}</strong><br>${esc(issue.effect)}${issue.action ? "<br>" + esc(issue.action) : ""}</li>`).join("") + "</ul>"
      : S.countOnly ? "<p>No detector score issues flagged. This clip supports counting.</p>" : "<p>No issues flagged for this sighting.</p>";
    const study = !S.countOnly && !d._blocked && uploadStudy(res);
    if (study) body.insertAdjacentHTML("beforeend", window.ResearchLWR.html(study));
  }

  function computeSummaryFromResults(results, frames, allowSingleTotal = false, opts = {}) {
    // The ledger is the only aggregation path.  Single-frame image detections
    // are treated as confirmed observations; video entities must carry their
    // own identity status.  A confirmed fish that leaves the frame is kept.
    const normalized = (results || []).map((r, i) => ({
      entityId: r.entityId || ("anon-" + i),
      identityStatus: r.identityStatus || (allowSingleTotal ? "confirmed" : "tentative"),
      superseded: !!r.superseded,
      supersededBy: r.supersededBy || null,
      mass: r.mass,
      speciesDecision: r.speciesDecision || null
    }));
    if (window.FishEntityLedger) {
      return window.FishEntityLedger.summarize(normalized, {
        frames,
        analysisComplete: opts.analysisComplete != null ? !!opts.analysisComplete : !!allowSingleTotal,
        allowSingleFrame: !!allowSingleTotal
      });
    }
    // Minimal fallback for a page that failed to load entity-ledger.js.
    const seen = new Set(), ents = [];
    for (const r of normalized) {
      if (seen.has(r.entityId)) continue;
      seen.add(r.entityId);
      if (r.superseded || r.identityStatus === "tentative" || r.identityStatus === "ended") continue;
      ents.push(r);
    }
    const valid = ents.filter(r => r.mass && r.mass.status === "valid" && r.mass.g != null);
    const subtotal = valid.length ? valid.reduce((a, r) => a + r.mass.g, 0) : null;
    const allValid = ents.length > 0 && valid.length === ents.length;
    const complete = allValid && (frames > 1 || allowSingleTotal);
    return {
      frames, entities: ents.length, observedEntityCount: ents.length,
      confirmedIdentityCount: ents.length, confirmedEntityCount: ents.length,
      validWeightCount: valid.length, weighedEntityCount: valid.length, weighed: valid.length,
      experimentalWeightCount: 0, pendingEntityCount: ents.length - valid.length,
      pending: ents.length - valid.length, validSubtotalG: subtotal, subtotal,
      experimentalSubtotalG: null, completeTotalG: complete ? subtotal : null, complete: complete ? subtotal : null,
      observedWeightCoverage: ents.length ? valid.length / ents.length : null,
      status: complete ? "complete" : ents.length ? "partial" : "empty",
      completeReasons: complete ? [] : ["ledger_module_missing"], pendingReasons: {}
    };
  }

  function recomputeEntity(tr) {
    const lens = [], lensPx = [], bws = [], bhs = [];
    let validObs = 0;
    const obs = tr.observations || [];
    const rejectedFrames = [];
    for (const o of obs) {
      // Each observation is measured with the calibration and capture profile
      // it was captured under, never with a later frame's state.
      const prof = o.profile || rawProfile();
      const measured = (o.detValid && o.measureValid !== false && o.d && o.d.mask)
        ? applyFixedViewLength(window.FishCore.measure(o.d, o.calibration || null), {
            profile: prof, width: o.frameWidth || canvas.width, height: o.frameHeight || canvas.height
          })
        : null;
      o.lenMm = measured ? measured.lenMm : null;
      o.lenPx = measured ? measured.lenPx : null;
      o.lengthStatus = o.lenMm != null ? "valid" : (o.detValid ? "unavailable" : "blocked");
      o.lengthReason = o.lenMm != null ? null : (o.detValid ? "no_physical_scale" : "geometry_blocked");
      if (o.detValid) {
        validObs++;
        const bb = bboxDimsFor(o.d); if (bb) { bws.push(bb.w); bhs.push(bb.h); }
      } else {
        rejectedFrames.push({
          t: o.t,
          reason: o.rejectReason || "geometry_blocked",
          detail: (o.d._q || []).filter(x => x.level === "block").map(x => x.text).join("; ") || null
        });
      }
      if (o.detValid && o.measureValid === false) {
        rejectedFrames.push({
          t: o.t, reason: "measurement_blocked",
          detail: o.measureReason || (o.d._q || []).filter(x => x.level === "block").map(x => x.text).join("; ") || null
        });
      }
      if (o.lenMm != null) lens.push(o.lenMm);
      if (o.lenPx > 0) lensPx.push(o.lenPx);
    }
    const lenMm = median(lens);
    const lenPx = median(lensPx);
    tr.mms = lens;
    tr.blocked = obs.length - validObs;
    tr.measurementBlockedCount = obs.filter(o => o.detValid && o.measureValid === false).length;
    tr.measurementReasons = Array.from(new Set(obs.filter(o => o.detValid && o.measureValid === false).map(o => o.measureReason).filter(Boolean)));
    const detectionValid = validObs > 0;
    const bb = (bws.length && bhs.length)
      ? { w: median(bws), h: median(bhs), area: median(bws) * median(bhs) }
      : (tr.best ? bboxDimsFor(tr.best.box) : null);
    const bestDet = tr.best ? tr.best.box : null;
    const pseudo = {
      _m: { lenMm, lenPx },
      _blocked: !detectionValid,           // identity/detection only; length has its own gate
      _measureBlocked: (tr.measurementBlockedCount || 0) > 0,
      _sp: tr.sp,
      _fdwe: tr.fdwe,
      _fishvis: tr.fishvis,
      _tr: tr,
      _speciesDecision: tr.speciesDecision || null,
      _pseudo: true,
      _lenDef: bestDet ? lengthDefinition(bestDet) : "unvalidated",
      _cal: tr.calibration || null,
      x1: 0, y1: 0, x2: bb ? bb.w : 0, y2: bb ? bb.h : 0
    };
    if (bb) { pseudo.x1 = 0; pseudo.y1 = 0; pseudo.x2 = bb.w; pseudo.y2 = bb.h; }
    const res = resultFor(pseudo);
    // A confirmed fish that leaves the frame is still one observed individual;
    // only never-confirmed tracks end as discarded.
    const identityStatus = tr.superseded ? "superseded"
      : tr.hits >= RUN.confirmHits ? "confirmed"
      : (tr.state === "ended" ? "ended" : "tentative");
    let lastCalObs = null;
    for (const o of obs) if (o.calibration) lastCalObs = o;
    const rec = profileRecord();
    const prevProfile = tr.result && tr.result.captureProfile && tr.result.captureProfile.profileId;
    if (prevProfile && prevProfile !== rec.profileId) {
      tr.invalidated = { from: prevProfile, to: rec.profileId, reason: "capture_profile_changed", atSec: null };
    }
    const validObsList = obs.filter(o => o.detValid);
    const validFrameTimes = validObsList.map(o => o.t);
    const measurementFrameTimes = obs.filter(o => o.lenMm != null || o.lenPx > 0).map(o => o.t);
    // bestFrameTime must be a frame that actually contributed valid evidence.
    // If every observation was blocked there is no valid best frame (null),
    // while bestAvailableFrameTime keeps the best blocked frame for display.
    const bestValidObs = validObsList.slice().sort((a, b) => (b.d.score || 0) - (a.d.score || 0))[0] || null;
    const speciesFrameTimes = tr.speciesFrameTimes && tr.speciesFrameTimes.length
      ? tr.speciesFrameTimes.slice()
      : obs.filter(o => o.detValid).map(o => o.t);
    tr.result = {
      runId: S.run ? S.run.runId : null,
      entityId: "E" + tr.id,
      trackletIds: tr.trackletIds.slice(),
      mergedFrom: (tr.mergedFrom || []).slice(),
      superseded: !!tr.superseded,
      supersededBy: tr.supersededBy != null ? "E" + tr.supersededBy : null,
      frames: obs.length,
      firstSeenSec: tr.firstT,
      lastSeenSec: tr.lastT,
      detectionValid,
      identityStatus,
      identityEvidence: {
        hits: tr.hits, tracklets: tr.trackletIds.length, missedFrames: tr.misses,
        mergedFrom: (tr.mergedFrom || []).length, confirmHits: RUN.confirmHits
      },
      species: res.species,
      speciesDecision: res.speciesDecision,
      length: {
        ...res.length, mm: lenMm,
        px: lenPx,
        valueMm: lenMm,
        status: lenMm != null ? "valid" : (detectionValid ? "unavailable" : "blocked"),
        calibrationId: lastCalObs ? lastCalObs.calibration.id : null,
        calibrationRevision: lastCalObs ? lastCalObs.calibration.revision : null,
        profileId: rec.profileId,
        reason: lenMm != null ? null : (!detectionValid ? "geometry_blocked" :
          ((tr.measurementBlockedCount || 0) > 0 ? "measurement_blocked" : "no_physical_scale"))
      },
      mass: res.mass,
      measurements: lens,
      observations: obs.length,
      blockedFrames: tr.blocked,
      active: !tr.superseded && tr.state !== "ended",
      captureProfile: rec,
      invalidated: tr.invalidated || null,
      evidence: {
        bestFrameTime: bestValidObs ? bestValidObs.t : null,
        bestAvailableFrameTime: tr.best && tr.best.t != null ? tr.best.t : null,
        bestFrameIndex: tr.best && tr.best.frameIndex != null ? tr.best.frameIndex : null,
        validFrameTimes,
        measurementFrameTimes,
        speciesFrameTimes,
        rejectedFrames,
        timeOffsetSec: S.timeOffset || 0,
        framesProcessed: S.run ? S.run.framesProcessed : null,
        framesPlanned: S.run ? S.run.framesPlanned : null
      }
    };
    return tr.result;
  }

  function recomputeSummary() {
    if (S.kind === "video" && S.entities.length) {
      const results = S.entities.map(tr => recomputeEntity(tr));
      S.summary = computeSummaryFromResults(results, S.sample.length, false,
        { analysisComplete: S.run ? !!S.run.analysisComplete : !!S.analysisComplete });
      return S.summary;
    }
    if (S.dets.length) {
      const results = S.dets.map(d => resultFor(d));
      S.summary = computeSummaryFromResults(results, 1, S.kind === "image", { analysisComplete: true });
      return S.summary;
    }
    S.summary = null; return null;
  }

  let lastPickerOptions = "";
  function renderFishPicker() {
    const box = $("#uw-entity-table"), picker = $("#uw-fish-picker");
    box.hidden = !S.dets.length && !S.entities.length;
    const option = (key, label, detail) => `<option value="${key}">${esc(detail ? label + " · " + detail : label)}</option>`;
    const tracks = S.entities.map((tr, i) =>
      option("t" + i, "Fish E" + tr.id + " · open its frame", tr.result?.speciesDecision?.accepted ? tr.result.species.scientificName : null));
    const detections = S.dets.map((d, i) =>
      option("d" + i, d._tr ? "Fish E" + d._tr.id + " · stay in this frame" : "Detection " + (i + 1),
        S.countOnly ? "detector score " + fmt(d.score, 2) : decisionFor(d)?.accepted ? speciesFor(d)?.name : null));
    const options = '<option value="" disabled>Choose a fish…</option>' +
      (tracks.length ? `<optgroup label="Tracks across the video">${tracks.join("")}</optgroup>` : "") +
      (detections.length && tracks.length ? `<optgroup label="Detections in this frame">${detections.join("")}</optgroup>` : detections.join(""));
    if (lastPickerOptions !== options) {
      picker.innerHTML = options;
      lastPickerOptions = options;
    }
    syncFishPickerSelection();
  }

  function syncFishPickerSelection() {
    const trackIndex = S.entities.indexOf(selectedTrack || current()?._tr);
    $("#uw-fish-picker").value = pendingFishKey() || (trackIndex >= 0 ? "t" + trackIndex : (S.selected < 0 ? "" : "d" + S.selected));
  }

  $("#uw-fish-picker").addEventListener("change", event => {
    const key = event.target.value;
    if (!key) return;
    const index = Number(key.slice(1));
    if (S.busy || S.measuring) { renderFishPicker(); return; }
    if (key[0] === "t") jumpToFish(S.entities[index]);
    else selectFish(index, S.frames.find(frame => frame.dets === S.dets));
  });

  function renderSummary() {
    const body = $("#uw-summary"), badge = $("#uw-summary-badge");
    const s = S.summary;
    const frameCount = S.currentFrameDets?.length;
    badge.hidden = !S.analyzed;
    badge.textContent = S.run?.analysisComplete === false ? "Stopped early" : "Analyzed";
    const frameLine = frameCount == null ? "" : kv(S.kind === "video" ? "Detections in this frame" : "Detections in this photo", frameCount);
    if (S.analyzed) {
      body.innerHTML = (S.kind === "video" ? kv("Frames sampled", S.sample.length) : "") + frameLine +
        (s && !S.countOnly ? (S.kind === "video" ? kv("Tracks found", s.observedEntityCount) +
          kv("Tracks with repeated sightings", s.confirmedIdentityCount) : "") +
          (S.scale || hasFixedScale() ? kv("Supported weight estimates", s.validWeightCount) +
          kv("Supported weight subtotal", s.validSubtotalG == null ? "Unavailable" : fmt(s.validSubtotalG, 0) + " g") : "") : "") +
        (s && S.kind === "video" && !S.countOnly ? "<p>A fish can appear in more than one track.</p>" : "") +
        (S.kind === "video" && S.countOnly && frameCount == null ? "<p>Select a sampled frame to see its detections.</p>" : "");
    } else {
      body.innerHTML = frameLine || "<p>Analyze your media to see its results.</p>";
    }
    renderFishPicker();
  }

  function timelineMeasurements() {
    const frames = S.frames.map(({t}) => ({t, mm: [], px: [], g: []}));
    if (S.countOnly) return frames;
    const indexes = new Map(S.frames.map(({t}, index) => [t, index]));
    const hasScale = Boolean(S.scale || hasFixedScale());
    for (const [trackIndex, track] of S.entities.entries()) {
      const ranges = {px: trackLengthRange(track, "px"), mm: trackLengthRange(track, "mm")};
      for (const observation of track.observations) {
        if (!observation.detValid || observation.measureValid === false) continue;
        const index = indexes.get(observation.t);
        if (index == null || !S.frames[index].dets.includes(observation.d)) continue;
        const frame = frames[index];
        const point = {id: `E${track.id}`, trackIndex, detection: observation.d};
        for (const [unit, value] of [["px", observation.lenPx], ["mm", hasScale ? observation.lenMm : null]]) {
          if (!usableLength(value)) continue;
          const {frames: supportingFrames, low, high, excluded} = ranges[unit];
          frame[unit].push({...point, value, low, high, supportingFrames, excluded: excluded?.t === observation.t});
        }
        if (!hasScale || !usableLength(observation.lenMm) || ranges.mm.excluded?.t === observation.t) continue;
        const mass = massFor({...observation.d, _m: {lenMm: observation.lenMm}, _tr: track});
        if (mass.status !== "valid" || mass.method !== "length_weight" || !usableLength(mass.g)) continue;
        const {interval} = mass;
        const supported = interval?.nominalCoverage === 0.9 && usableLength(interval.lower) &&
          Number.isFinite(interval.upper) && interval.lower <= mass.g && interval.upper >= mass.g;
        frame.g.push({...point, value: mass.g, low: supported ? interval.lower : null, high: supported ? interval.upper : null});
      }
    }
    return frames;
  }

  const timeline = $("#uw-timeline");
  const timelineZoom = $("[data-timeline-zoom]");
  const measurementDetails = $("[data-measurement-details]");

  function renderTimeline() {
    const duration = video.duration;
    const series = S.kind === "video" && S.analyzed && !S.busy && Number.isFinite(duration) && duration > 0 ? S.sample : [];
    $("#uw-timeline-panel").hidden = !series.length;
    if (!series.length) {
      timelineMode = "detections";
      fullMeasurementTimeline = false;
      measurementTimeline = null;
      timeline.innerHTML = "";
      timelineZoom.hidden = measurementDetails.hidden = true;
      syncVideoControls();
      return;
    }
    const measurements = timelineMeasurements();
    const lengthUnit = measurements.some(frame => frame.mm.length) ? "mm" : "px";
    const available = { detections: true, length: measurements.some(frame => frame[lengthUnit].length), weight: measurements.some(frame => frame.g.length) };
    if (!available[timelineMode]) timelineMode = "detections";
    const unavailable = [];
    for (const button of document.querySelectorAll("[data-timeline-mode]")) {
      const mode = button.dataset.timelineMode;
      button.setAttribute("aria-pressed", mode === timelineMode);
      button.disabled = !available[mode];
      if (available[mode]) {
        button.removeAttribute("aria-describedby");
        continue;
      }
      button.setAttribute("aria-describedby", "uw-tl-unavailable");
      unavailable.push(mode === "length" ? "Length" : "Weight");
    }
    const notice = $("#uw-tl-unavailable");
    notice.hidden = unavailable.length === 0;
    notice.textContent = unavailable.length ? S.countOnly ? "This clip has detection counts only."
      : unavailable.length === 2 ? "No lengths or supported weight estimates by frame."
        : unavailable[0] === "Length" ? "No reliable frame lengths are available."
          : "Weight estimates by frame need a measured length and a supported species formula." : "";
    const attributes = ["data-measurement-id", "data-timeline-frame", "data-chart-id"];
    const active = timeline.contains(document.activeElement) ? document.activeElement : null;
    const focusedAttribute = attributes.find(attribute => active?.hasAttribute(attribute));
    const focused = focusedAttribute ? active.getAttribute(focusedAttribute) : null;
    timelineZoom.hidden = measurementDetails.hidden = timelineMode === "detections";
    const help = $("#uw-tl-help"), legend = $("#uw-tl-legend");
    if (timelineMode === "detections") {
      measurementTimeline = null;
      const windows = Math.min(24, Math.ceil((S.run?.framesPlanned ?? series.length) / 3));
      const frames = series.map(({t,n}) => ({demoTimeS:t,count:n}));
      const charts = window.FishLedgerCharts;
      timeline.innerHTML = charts.countScatter(frames, 0, 0, frames.length - 1, null, { upload:true, duration, windows });
      legend.innerHTML = charts.countScatterLegend();
      help.textContent = `${windows} time ${windows === 1 ? "window" : "windows"} · Select a dot to see its frame.`;
    } else {
      const weight = timelineMode === "weight";
      const unit = weight ? "g" : lengthUnit;
      const frames = measurements.map(frame => ({t: frame.t, values: frame[unit]}));
      const width = timeline.clientWidth;
      const stripScroll = timeline.querySelector(".measurementStripScroll")?.scrollLeft;
      measurementTimeline = {frames, unit, width};
      timelineZoom.textContent = fullMeasurementTimeline ? "Zoom to data" : "Full timeline";
      timeline.innerHTML = window.FishUploadTimelineCharts.render(frames, duration, timelineMode, unit, {fullTimeline: fullMeasurementTimeline, width});
      if (stripScroll) timeline.querySelector(".measurementStripScroll").scrollLeft = stripScroll;
      legend.innerHTML = '<span><i class="chartEstimate" aria-hidden="true">●</i>' + (weight ? "Fish estimate" : "Fish length") + '</span>' +
        '<span><i class="chartWarning" aria-hidden="true">↕</i>' + (weight ? "Nominal 90% prediction interval" : "Observed range for the same fish") + '</span>';
      help.textContent = weight
        ? "Intervals apply where a supported species formula uses a valid length. Coverage has not been verified for this clip. Select a dot to inspect its fish."
        : "Ranges span the shortest and longest valid lengths recorded for the same fish. Select a dot to inspect its fish.";
    }
    syncVideoControls();
    if (pendingInspection && measurementTimeline) renderMeasurementDetails(nearestSampleIndex(S.currentFrameTime));
    markTimelineSeeking();
    if (focused != null) timeline.querySelector(`[${focusedAttribute}="${focused}"]`)?.focus({preventScroll:true});
  }

  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      if (measurementTimeline && timeline.clientWidth !== measurementTimeline.width) renderTimeline();
    }).observe(timeline);
  }

  function nearestSampleIndex(time) {
    let index = -1;
    let distance = Infinity;
    for (let i = 0; i < S.frames.length; i++) {
      const gap = Math.abs(S.frames[i].t - time);
      if (gap < distance) { index = i; distance = gap; }
    }
    return index;
  }

  function selectedMeasurement(index) {
    if (S.playing || S.currentFrameTime !== S.frames[index]?.t) return null;
    return measurementTimeline.frames[index]?.values.find(point => point.detection === current()) || null;
  }

  function renderMeasurementDetails(index, point = selectedMeasurement(index)) {
    const frame = measurementTimeline.frames[index];
    const weight = timelineMode === "weight";
    const quantity = weight ? "weight estimate" : "length";
    let message = "Select a dot to inspect a fish.";
    let choices = "";
    if (frame && !S.playing && S.currentFrameTime === frame.t) {
      const time = `${fmt(frame.t, 2)} s`;
      if (point) {
        const {unit} = measurementTimeline;
        const amount = `${fmt(point.value, 1)} ${unit}`;
        const range = point.low == null ? "" : `<b class="readingBounds">${fmt(point.low, 1)}–${fmt(point.high, 1)} ${unit}</b>`;
        const basis = weight
          ? range ? `Nominal 90% prediction interval ${range}.` : "No model interval available."
          : range ? `Observed range ${range} across ${point.supportingFrames} ${point.excluded ? "other " : ""}frames.`
            : "An observed range needs readings from at least two valid frames.";
        const cropNote = point.excluded ? " This reading is excluded from the range because the outline touched the crop edge." : "";
        message = `<strong class="readingHead">Fish ${point.id} · ${time} · <span>${amount}</span></strong> <span class="readingBasis">${basis}${cropNote}</span>`;
      } else {
        message = frame.values.length ? `Choose a fish with a ${quantity} at ${time}.` : `No ${quantity} at ${time}.`;
      }
      if (frame.values.length > 1 || !point && frame.values.length) {
        choices = `<div class="measurementChoices" role="group" aria-label="Fish measured in this frame">${frame.values.map(item =>
          `<button type="button" class="miniButton" data-measurement-choice="${index}:${item.trackIndex}" aria-pressed="${item === point}">Fish ${item.id}</button>`).join("")}</div>`;
      }
    }
    const markup = `<p>${message}</p>${choices}`;
    if (measurementDetails._content === markup) return;
    const focused = measurementDetails.contains(document.activeElement) ? document.activeElement.dataset.measurementChoice : null;
    measurementDetails.innerHTML = markup;
    measurementDetails._content = markup;
    if (focused) (measurementDetails.querySelector(`[data-measurement-choice="${focused}"]`) ||
      timeline.querySelector(`[data-measurement-id="${focused}"]`))?.focus({preventScroll:true});
  }

  function syncVideoControls() {
    if (pendingInspection) return;
    const time = S.kind === "video" ? video.currentTime : 0;
    const scrub = $("#uw-scrub");
    const step = S.analyzed && S.frames.length ? nearestSampleIndex(time) : -1;
    $("#uw-time").textContent = fmt(time, 2) + " s";
    scrub.max = String(step < 0 ? 1000 : Math.max(1, S.frames.length - 1));
    scrub.value = String(step < 0 ? Math.round(time / (video.duration || 1) * 1000) : step);
    scrub.setAttribute("aria-valuetext", fmt(time, 2) + " seconds");
    const prev = $("#uw-prev-frame"), next = $("#uw-next-frame");
    const timeControls = $("#uw-time-controls");
    if (timeControls) timeControls.hidden = step < 0 || S.frames.length < 2;
    if (prev) prev.disabled = S.busy || step <= 0;
    if (next) next.disabled = S.busy || step < 0 || step >= S.frames.length - 1;
    if (step >= 0) {
      const selected = !S.playing && !video.seeking && S.currentFrameTime === S.frames[step].t;
      if (timelineMode === "detections") window.FishLedgerCharts.syncCountScatter(timeline, time, step, selected);
      else {
        const point = selectedMeasurement(step);
        window.FishUploadTimelineCharts.sync(timeline, time, step, selected, point?.trackIndex);
        renderMeasurementDetails(step, point);
      }
    }
  }

  function showSample(frame, fish, track = fish?._tr) {
    S.display = null;
    S.dets = frame ? frame.dets : [];
    S.currentFrameDets = frame?.dets ?? null;
    S.currentFrameTime = frame?.t ?? null;
    if (!S.entities.includes(selectedTrack)) selectedTrack = null;
    if (fish && frame) selectedTrack = S.entities.includes(track) ? track : null;
    if (fish && frame) S.selected = S.dets.indexOf(fish);
    else if (selectedTrack) S.selected = S.dets.findIndex(d => belongsToTrack(d, selectedTrack));
    else S.selected = S.dets.length ? 0 : -1;
    if (!selectedTrack && S.entities.includes(current()?._tr)) selectedTrack = current()._tr;
    drawOverlay(); renderSelected(); renderGate(); renderSummary(); syncVideoControls();
  }

  function pendingFishKey() {
    const index = S.entities.indexOf(pendingInspection?.track);
    return index >= 0 ? "t" + index : null;
  }

  function pendingFrameKey() {
    const index = S.frames.indexOf(pendingInspection?.frame);
    return index >= 0 ? String(index) : null;
  }

  function markSeeking(container, attribute, key) {
    const next = key != null ? container.querySelector(`[${attribute}="${key}"]`) : null;
    const previous = container.querySelector(`[${attribute}][data-seeking]`);
    if (next === previous) return;
    previous?.removeAttribute("data-seeking");
    next?.setAttribute("data-seeking", "");
  }

  function markTimelineSeeking() {
    const frame = pendingFrameKey();
    const trackIndex = S.entities.indexOf(pendingInspection?.track);
    const point = frame != null && trackIndex >= 0 ? `${frame}:${trackIndex}` : null;
    if (timelineMode === "detections") markSeeking(timeline, "data-chart-id", frame);
    else {
      markSeeking(timeline, "data-measurement-id", point);
      markSeeking(timeline, "data-timeline-frame", frame);
    }
  }

  function setPendingInspection(request) {
    pendingInspection = request;
    const key = pendingFishKey();
    for (const id of ["#uw-length-plot", "#uw-weight-plot"]) markSeeking($(id), "data-fish-result", key);
    markTimelineSeeking();
    const live = $("#uw-seek-status");
    const message = !request || S.busy ? "" : key
      ? `Opening Fish E${request.track.id}…`
      : `Opening the frame at ${fmt(request.frame.t, 2)} seconds…`;
    if (live.textContent !== message) live.textContent = message;
    $("#uw-species").disabled = !!request || !current() || S.countOnly;
    syncFishPickerSelection();
  }

  function inspectSample(frame, fish, {track = fish?._tr, reveal = false} = {}) {
    if (!frame) return;
    if (pendingInspection?.frame === frame) {
      Object.assign(pendingInspection, {fish, track, reveal});
      setPendingInspection(pendingInspection);
      return pendingInspection.ready;
    }
    // Keep the committed preview and details visible until this seek has decoded.
    const previous = pendingInspection;
    const request = {frame, fish, track, reveal};
    setPendingInspection(request);
    video.pause();
    // Chrome can stall when a second currentTime assignment aborts an active
    // seek. Finish decoding first and skip any choices already superseded.
    request.ready = Promise.resolve(previous?.ready).then(() => {
      if (pendingInspection !== request) return null;
      return seekVideo(frame.t);
    }).catch(() => ({decoded: false})).then(result => {
      if (pendingInspection !== request) return false;
      setPendingInspection(null);
      showSample(result.decoded ? frame : null, request.fish, request.track);
      if (result.decoded && request.reveal) revealMediaPreview();
      if (!S.busy) {
        const failure = "This frame could not open. Select its dot or fish to try again.";
        if (!result.decoded) status(failure);
        else if ($("#uw-status").textContent === failure) status("Select a fish or a dot to inspect another frame.");
      }
      return result.decoded;
    });
    return request.ready;
  }

  function jumpToFish(track, { reveal = true } = {}) {
    if (!track || S.measuring) return;
    const measurement = track.result?.evidence?.measurementFrameTimes;
    const observation = track.observations.find(o => o.t === measurement?.[0]) ||
      track.observations.find(o => o.detValid && o.measureValid !== false && o.lenPx != null);
    const box = observation?.d || track.best?.box;
    const time = observation?.t ?? track.best?.t;
    const frame = S.frames.find(f => f.t === time && f.dets.includes(box));
    return inspectSample(frame, box, {track, reveal});
  }

  function revealMediaPreview() {
    if (!matchMedia("(max-width:820px)").matches) return;
    const stage = canvas.getBoundingClientRect();
    if (stage.bottom < 96 || stage.top > innerHeight - 60) $(".mediaCard").scrollIntoView({block:"start", behavior:"instant"});
  }

  function selectFish(index, sample = null, { reveal = true } = {}) {
    const d = (sample?.dets || S.dets)[index];
    if (!d || S.busy || S.measuring) return;
    if (sample && (pendingInspection || video.seeking || S.playing || sample.t !== S.currentFrameTime)) { inspectSample(sample, d); return; }
    if (!sample && d._tr && S.analyzed) { jumpToFish(d._tr, { reveal }); return; }
    S.selected = index;
    selectedTrack = S.entities.includes(d._tr) ? d._tr : null;
    drawOverlay(); renderSelected(); renderGate(); renderFishPicker(); syncVideoControls();
    if (reveal) revealMediaPreview();
  }

  function nearestTimelinePoint(event, direct) {
    const svg = event.target.closest("svg");
    const matrix = svg?.getScreenCTM();
    if (!matrix || !event.detail) return direct;
    let nearest = direct;
    let distance = event.pointerType === "touch" ? 22 : 15;
    for (const point of svg.querySelectorAll("[data-chart-id]")) {
      const mark = point.querySelector("circle");
      const center = new DOMPoint(mark.cx.baseVal.value, mark.cy.baseVal.value).matrixTransform(matrix);
      const gap = Math.hypot(event.clientX - center.x, event.clientY - center.y);
      if (gap < distance) { nearest = point; distance = gap; }
    }
    return nearest;
  }

  function chooseTimelinePoint(event) {
    const keyboard = event.type === "keydown";
    if (S.busy || S.measuring || (keyboard && !["Enter"," "].includes(event.key))) return;
    const direct = event.target.closest("[data-chart-id]");
    const point = keyboard ? direct : nearestTimelinePoint(event, direct);
    if (!point) return;
    event.preventDefault();
    if (point.dataset.measurementId) chooseMeasurement(point.dataset.measurementId);
    else inspectSample(S.frames[Number(point.dataset.chartId)]);
  }

  function chooseMeasurement(key) {
    const [index, trackIndex] = key.split(":").map(Number);
    const point = measurementTimeline?.frames[index]?.values.find(item => item.trackIndex === trackIndex);
    if (point) inspectSample(S.frames[index], point.detection, {track: S.entities[trackIndex]});
  }

  timeline.addEventListener("click", event => {
    const frame = event.target.closest("[data-timeline-frame]");
    if (frame) {
      if (!S.busy && !S.measuring) inspectSample(S.frames[Number(frame.dataset.timelineFrame)]);
      return;
    }
    chooseTimelinePoint(event);
  });
  timeline.addEventListener("keydown", chooseTimelinePoint);
  measurementDetails.addEventListener("click", event => {
    const button = event.target.closest("[data-measurement-choice]");
    if (button && !S.busy && !S.measuring) chooseMeasurement(button.dataset.measurementChoice);
  });
  timelineZoom.addEventListener("click", () => {
    if (S.busy || S.measuring || !measurementTimeline) return;
    fullMeasurementTimeline = !fullMeasurementTimeline;
    renderTimeline();
  });
  for (const button of document.querySelectorAll("[data-timeline-mode]")) {
    button.addEventListener("click", () => {
      if (S.busy || S.measuring || button.disabled || timelineMode === button.dataset.timelineMode) return;
      timelineMode = button.dataset.timelineMode;
      renderTimeline();
    });
  }

  async function analyzePhoto() {
    if (S.busy || !S.file) return;
    const tok = ++S.task;
    video.pause();
    S.busy = true; updateControls(); status("Loading the detector…");
    try {
      const ok = await ensurePipeline({ countOnly: S.countOnly, classifier: false });
      if (tok !== S.task) return;
      if (!ok) { status("The detector could not load. Select Analyze to retry."); return; }
      drawFrame();
      const snap = snapshotCanvas();
      status("Finding fish in the photo…");
      const time = 0;
      const dets = S.countOnly ? await window.FishCore.detectBoxesOnCanvas(snap) : await window.FishCore.detectOnCanvas(snap);
      if (tok !== S.task) return;
      for (const d of dets) d._t = time;
      const scale = await getScale(snap);
      if (tok !== S.task) return;
      for (let i = 0; i < dets.length; i++) measureDetection(dets[i], i, dets, scale);
      S.dets = dets; S.selected = dets.length ? 0 : -1;
      S.currentFrameDets = dets;
      S.currentFrameTime = time;
      S.display = { canvas: snap, dets, t: time };
      drawOverlay(); renderSelected(); renderGate(); renderSummary();
      if (dets.length && !S.countOnly) {
        status("Fish found. Checking species and measurements…");
        await prepareClassifier();
        if (tok !== S.task) return;
        await classifyAll(snap, dets, tok);
      }
      if (tok !== S.task) return;
      recomputeSummary();
      S.analyzed = true;
      S.lastProfileId = profileRecord().profileId;
      status(!dets.length ? "Photo analyzed. No fish detected." :
        S.classifierError ? "Photo analyzed. Species suggestions are unavailable." :
        "Photo analyzed. Select a fish to inspect its results.");
      drawOverlay(); renderSelected(); renderGate(); renderSummary(); renderTimeline();
      setExportEnabled(dets.length > 0);
    } catch (e) { if (tok === S.task) status("Analysis failed. " + englishError(e.message)); }
    finally { if (tok === S.task) { S.busy = false; updateControls(); } }
  }

  async function classifyAll(snap, dets, tok) {
    if (!dets.length || S.classifierError) return;
    $("#uw-species-status").textContent = "Checking species…";
    for (let i = 0; i < dets.length; i++) {
      const d = dets[i];
      if (tok !== S.task) return;
      try {
        const probs = await window.FishCore.classifyCrop(snap, d);
        if (tok !== S.task) return;
        d._probs = probs; d._sp = window.FishCore.speciesDecision(probs);
        d._fdwe = probs && probs.logits ? fdweFromLogits(probs.logits, bboxDimsFor(d)) : null;
        d._fishvis = probs && probs.logits ? fishvisFromLogits(probs.logits) : null;
        if (d._fishvis && probs) d._fishvis.topK = probs;
        d._domain = domain();
        d._speciesDecision = window.FishSpeciesDecision ? window.FishSpeciesDecision.decide({
          domain: domain(), override: d._override || null,
          general: d._sp, fdwe: d._fdwe, fishvis: d._fishvis
        }) : null;
      } catch (e) {
        if (tok !== S.task) return;
        d._sp = null; S.classifierError = e.message || String(e);
      }
      if (i === S.selected) { drawOverlay(); renderSelected(); renderGate(); }
      status(`Checking species · ${i + 1} of ${dets.length} fish`);
    }
    if (S.classifierError) $("#uw-species-status").textContent = "Species suggestions are unavailable.";
    else {
      const scope = domain() === "fishvis" ? "The FishVIS model" : domain() === "fdwe" ? "The FDWE model" : "The general model";
      $("#uw-species-status").textContent = speciesStatusFor(dets, scope);
    }
    S.speciesStatus = $("#uw-species-status").textContent;
  }

  // Motion-predicted, globally one-to-one association. Replaces the old
  // first-match near() lookup so two fish crossing are not merged and a
  // fish that is briefly lost keeps its identity when it reappears.
  function predictBox(tr, t) {
    const dt = Math.max(0, t - tr.lastT);
    return { x1: tr.box.x1 + tr.vel[0] * dt, y1: tr.box.y1 + tr.vel[1] * dt, x2: tr.box.x2 + tr.vel[0] * dt, y2: tr.box.y2 + tr.vel[1] * dt };
  }
  function associate(tracks, dets, t) {
    const pairs = [];
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      if (tr.state === "ended") continue;
      if (t - tr.lastT > RUN.lostToleranceSec) continue;
      const pred = predictBox(tr, t);
      const pc = [(pred.x1 + pred.x2) / 2, (pred.y1 + pred.y2) / 2];
      const pdiag = Math.hypot(pred.x2 - pred.x1, pred.y2 - pred.y1);
      const speed = Math.hypot(tr.vel[0], tr.vel[1]);
      for (let di = 0; di < dets.length; di++) {
        const d = dets[di];
        const dc = [(d.x1 + d.x2) / 2, (d.y1 + d.y2) / 2];
        const dist = Math.hypot(pc[0] - dc[0], pc[1] - dc[1]);
        const iouVal = boxIoU(pred, d);
        const gate = Math.max(0.8 * pdiag, 60) + speed * Math.max(0, t - tr.lastT);
        if (dist <= gate && (iouVal >= RUN.matchIoU || dist <= 0.65 * Math.max(pdiag, 1))) {
          pairs.push({ ti, di, cost: iouVal - 0.002 * dist + 0.05 * (d.score || 0) });
        }
      }
    }
    pairs.sort((a, b) => b.cost - a.cost);
    const usedT = new Set(), usedD = new Set(), out = [];
    for (const p of pairs) {
      if (usedT.has(p.ti) || usedD.has(p.di)) continue;
      usedT.add(p.ti); usedD.add(p.di); out.push(p);
    }
    return out;
  }
  function assignTracklet(tr) { tr.trackletIds.push("T" + (S.openObs = (S.openObs || 0) + 1)); }

  /* Merge a short fragment into a confirmed track only when there is
   * same-frame box evidence that they are the same fish.  The merged entity is
   * measured again from the union of observations; the fragment is marked
   * superseded and excluded from counts and totals. */
  function mergeTrackFragments(tracks) {
    const confirmed = tracks.filter(t => !t.superseded && t.hits >= RUN.confirmHits);
    for (const frag of tracks) {
      if (frag.superseded || frag.hits >= RUN.confirmHits) continue;
      if (!frag.observations || !frag.observations.length) continue;
      let target = null, score = 0;
      for (const t of confirmed) {
        if (t === frag) continue;
        if (t.firstT > frag.lastT + 0.75 || t.lastT < frag.firstT - 0.75) continue;
        let s = 0;
        for (const o of frag.observations) {
          for (const q of t.observations) {
            if (Math.abs((o.t || 0) - (q.t || 0)) > 0.35) continue;
            const iou = boxIoU(o.d, q.d);
            if (iou > s) s = iou;
          }
        }
        if (s > score) { score = s; target = t; }
      }
      if (!target || score < 0.55) continue;
      if (window.FishEntityLedger) window.FishEntityLedger.mergeObservations(target, frag);
      else {
        target.observations = target.observations.concat(frag.observations).sort((a, b) => a.t - b.t);
        target.trackletIds = Array.from(new Set(target.trackletIds.concat(frag.trackletIds)));
      }
      frag.superseded = true;
      frag.supersededBy = target.id;
      frag.state = "superseded";
      frag.result = null;
      // Re-select the evidence frame after merging so bestFrameTime and the
      // classification crop come from the union, not from the old fragment.
      const cands = target.observations.filter(o => o.detValid && o.canvas).sort((a, b) => (b.d.score || 0) - (a.d.score || 0));
      if (cands.length) target.best = { t: cands[0].t, box: cands[0].d, score: cands[0].d.score, canvas: cands[0].canvas, frameIndex: null };
      target.hits = target.observations.length;
    }
    return tracks;
  }

  /* Pick up to k frames that cover the trajectory: split the track's time
   * span into k equal bins and take the best-quality frame in each.  This
   * prevents five near-identical consecutive frames and gives measurement
   * frames from different parts of the pass. */
  function stratifiedPicks(cands, k, scoreFn) {
    const rows = (cands || []).slice().sort((a, b) => a.t - b.t);
    if (rows.length <= k) return rows;
    const t0 = rows[0].t, t1 = rows[rows.length - 1].t;
    const span = Math.max(1e-6, t1 - t0);
    const bins = Array.from({ length: k }, () => []);
    for (const r of rows) {
      const b = Math.min(k - 1, Math.max(0, Math.floor((r.t - t0) / span * k)));
      bins[b].push(r);
    }
    const picks = [];
    for (const bin of bins) {
      if (!bin.length) continue;
      bin.sort((a, b) => scoreFn(b) - scoreFn(a));
      picks.push(bin[0]);
    }
    // fill empty bins from the best remaining rows
    if (picks.length < k) {
      const used = new Set(picks);
      const rest = rows.filter(r => !used.has(r)).sort((a, b) => scoreFn(b) - scoreFn(a));
      for (const r of rest) { picks.push(r); if (picks.length >= k) break; }
    }
    return picks.sort((a, b) => a.t - b.t);
  }

  // Only the gallery may replay saved detections. An uploaded copy of the
  // same file still runs inference, as do changes to the analysis settings.
  async function loadExampleRun() {
    if (!S.example || !S.inputHash || $("#uw-scale-mode").value !== "none" || $("#uw-tiled")?.checked) return null;
    const response = await fetch("assets/video-examples/" + S.example + ".json?v=chi10");
    if (!response.ok) return null;
    const {frames, tracks, entities, run, summary} = await response.json();
    if (run.inputSha256 !== S.inputHash || run.policyVersion !== RUN.policyVersion ||
        run.modelDomain !== domain() || run.captureProfileId !== profileRecord().profileId ||
        !run.analysisComplete || frames.length !== run.framesPlanned ||
        Math.abs(run.fullVideoDurationSec - video.duration) > .025 ||
        $("#uw-scale-mode").value !== "none" || $("#uw-tiled")?.checked) return null;
    // Rebuild shared references, so a plot selection and a video click resolve
    // to the same observation. Masks are stored as runs of foreground pixels.
    for (const f of frames) for (const d of f.dets) {
      if (d.edges) {
        d.mask = new Uint8Array(d.bw * d.bh);
        for (let i = 0; i < d.edges.length; i += 2) d.mask.fill(1, d.edges[i], d.edges[i+1]);
        delete d.edges;
      }
      if (d.track >= 0) { d._tr = tracks[d.track]; d._frameDets = f.dets; }
      delete d.track;
    }
    const boxes = frames.flatMap(f => f.dets);
    for (const tr of tracks) {
      tr.box = boxes[tr.box];
      if (tr.best) tr.best.box = boxes[tr.best.box];
      for (const o of tr.observations) { o.d = boxes[o.d]; o.profile = rawProfile(); }
    }
    // Saved masks carry the original pixel evidence even without a physical scale.
    for (const i of entities) {
      const track = tracks[i];
      if (track.result?.length?.px > 0 && track.result.length.mm == null) {
        track.result.evidence.measurementFrameTimes = track.observations
          .filter(o => o.detValid && o.measureValid !== false && o.lenPx > 0).map(o => o.t);
      }
    }
    const sample = frames.map(({dets,...entry}) => entry);
    return {frames, sample, timeline:sample.slice(), entities:entities.map(i => tracks[i]), summary,
      run:{...run, precomputed:true}, lastProfileId:run.captureProfileId, analysisComplete:true};
  }

  async function analyzeVideo() {
    if (S.busy || !S.file || S.kind !== "video" || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const tok = ++S.task;
    setPendingInspection(null);
    const nowMs = () => ((window.performance && performance.now) ? performance.now() : Date.now());
    const timing = { modelLoadMs: 0, decodeMs: 0, detectMs: 0, scaleMs: 0, trackMs: 0, classifyMs: 0, segmentMs: 0, measureMs: 0, aggregateMs: 0 };
    async function timed(key, fn) { const t = nowMs(); const v = await fn(); timing[key] += nowMs() - t; return v; }
    video.pause();
    S.busy = true; S.summary = null; S.entities = []; S.frames = []; S.sample = []; S.timeline = []; S.analyzed = false; S.run = null;
    S.rejectedFrames = []; S.timeOffset = 0; S.analysisComplete = false;
    showSample(null);
    renderTimeline(); updateControls(); setExportEnabled(false);
    status(S.example ? "Checking for saved analysis…" : "Loading models for video analysis…");
    try {
      const saved = await loadExampleRun().catch(() => null);
      if (tok !== S.task) return;
      if (saved) {
        Object.assign(S, saved, {analyzed:true});
        await openResultFrame();
        if (tok !== S.task) return;
        $("#uw-species-status").textContent = S.countOnly ? "This clip supports counting only." :
          speciesStatusFor(S.entities, hasFixedScale() ? "FishVIS" : "The model");
        status(`Saved analysis · ${S.frames.length} frames. Select a fish or a dot.`);
        setExportEnabled(S.entities.length > 0);
        return;
      }
      status(S.countOnly ? "Loading the detector…" : "Loading models for video analysis…");
      const loadT = nowMs();
      const ok = await ensurePipeline({countOnly:S.countOnly, classifier:!S.countOnly});
      timing.modelLoadMs += nowMs() - loadT;
      if (tok !== S.task) return;
      if (!ok) { status("The detector could not load. Select Analyze to retry."); return; }
      const startedAt = new Date().toISOString(), t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      const fullDur = video.duration;
      const runId = "run-" + Date.now().toString(36);
      const prof = captureProfile();
      const tracks = []; let nextId = 1;
      const fixedView = domain() === "fishvis" && !!(window.FISHFISH_FISHVIS_LENGTH && window.FISHFISH_FISHVIS_LENGTH.mm_per_feret_px);
      // The lab demo samples at 1 Hz with segmentation. User uploads keep their normal rate.
      const plan = planFrameTimes(fullDur, S.countOnly || S.example === "lab", fixedView);
      let processed = 0;
      for (let k = 0; k < plan.times.length; k++) {
        if (tok !== S.task) return;
        const tRequested = plan.times[k];
        const seek = await timed("decodeMs", () => seekVideo(tRequested));
        if (tok !== S.task) return;
        if (!seek || seek.decoded === false) {
          S.rejectedFrames.push({ tRequested, tActual: seek ? seek.t : null, reason: "decode_incomplete" });
          continue;
        }
        const t = seek.t != null ? seek.t : tRequested;
        drawFrame();
        const elapsed = (((window.performance && performance.now) ? performance.now() : Date.now()) - t0) / 1000;
        const eta = k > 0 ? elapsed / k * (plan.times.length - k) : null;
        status(`Analyzing sampled frame ${k + 1} of ${plan.times.length}` + (eta != null ? ` · about ${Math.ceil(eta)} s left for detection` : "…"));
        const masksNeeded = !fixedView;
        const dets = await timed("detectMs", () => !S.countOnly && masksNeeded ? window.FishCore.detectOnCanvas(canvas) : window.FishCore.detectBoxesOnCanvas(canvas));
        if (tok !== S.task) return;
        if (S.countOnly) {
          const entry = { t, n:dets.length };
          S.sample.push(entry); S.frames.push({...entry, dets}); S.timeline.push(entry);
          processed++;
          continue;
        }
        const snap = dets.length ? snapshotCanvas() : canvas;
        const scale = await timed("scaleMs", () => getScale(snap, { keepOnMiss: true }));
        if (tok !== S.task) return;
        const cal = makeCalibration(scale);
        for (let i = 0; i < dets.length; i++) {
          measureDetection(dets[i], i, dets, scale);
          dets[i]._t = t; dets[i]._frameDets = dets; dets[i]._cal = cal;
        }
        const trackT = nowMs();
        const pairs = associate(tracks, dets, t);
        const matchedT = new Set(pairs.map(p => p.ti));
        for (const p of pairs) {
          const tr = tracks[p.ti], d = dets[p.di], dt = Math.max(1e-3, t - tr.lastT);
          const oc = [(tr.box.x1 + tr.box.x2) / 2, (tr.box.y1 + tr.box.y2) / 2], nc = [(d.x1 + d.x2) / 2, (d.y1 + d.y2) / 2];
          const rvx = (nc[0] - oc[0]) / dt, rvy = (nc[1] - oc[1]) / dt;
          tr.vel = tr.hits ? [0.6 * tr.vel[0] + 0.4 * rvx, 0.6 * tr.vel[1] + 0.4 * rvy] : [rvx, rvy];
          tr.box = d; tr.lastT = t; tr.hits++; tr.misses = 0;
          if (tr.state === "lost") { tr.state = "tentative_recovered"; assignTracklet(tr); }
          d._tr = tr;
          tr.observations.push({ t, d, canvas: snap, detValid: d._detUsable !== false, measureValid: !d._blocked, measureReason: (d._measureReasons || []).join("|") || null, calibration: cal, profile: rawProfile(), frameWidth: canvas.width, frameHeight: canvas.height, lenMm: d._m ? d._m.lenMm : null, lenPx: d._m ? d._m.lenPx : null });
          if (d._detUsable !== false && (!tr.best || (d.score || 0) > (tr.best.score || 0))) tr.best = { t, box: d, score: d.score, canvas: snap, frameIndex: k };
        }
        for (let di = 0; di < dets.length; di++) {
          if (pairs.some(p => p.di === di)) continue;
          const d = dets[di];
          const tr = { id: nextId, entityId: "E" + nextId, box: d, lastT: t, firstT: t, vel: [0, 0], hits: 1, misses: 0, trackletIds: [], observations: [], blocked: 0, best: null, sp: null, override: null, fdwe: null, fishvis: null, speciesDecision: null, speciesFrameTimes: [], mergedFrom: [], superseded: false, supersededBy: null, state: "tentative", result: null, calibration: cal };
          assignTracklet(tr);
          nextId++;
          d._tr = tr;
          tr.observations.push({ t, d, canvas: snap, detValid: d._detUsable !== false, measureValid: !d._blocked, measureReason: (d._measureReasons || []).join("|") || null, calibration: cal, profile: rawProfile(), frameWidth: canvas.width, frameHeight: canvas.height, lenMm: d._m ? d._m.lenMm : null, lenPx: d._m ? d._m.lenPx : null });
          if (d._detUsable !== false) tr.best = { t, box: d, score: d.score, canvas: snap, frameIndex: k };
          tracks.push(tr);
        }
        for (let ti = 0; ti < tracks.length; ti++) {
          if (matchedT.has(ti)) continue;
          const tr = tracks[ti];
          if (tr.lastT === t) continue;
          tr.misses++;
          tr.state = "lost";
          if (t - tr.lastT > RUN.lostToleranceSec * 2) tr.state = "ended";
        }
        for (const tr of tracks) if (tr.hits >= RUN.confirmHits) { tr.state = tr.state === "lost" ? "lost" : "confirmed"; }
        const validCount = dets.filter(d => !d._blocked).length;
        S.frames.push({ t, n: dets.length, valid: validCount, dets });
        S.sample.push({ t, n: dets.length, valid: validCount });
        S.timeline.push({ t, n: dets.length, valid: validCount });
        processed++;
        timing.trackMs += nowMs() - trackT;
      }
      for (const tr of tracks) {
        if (!tr.best) {
          const cand = tr.observations.slice().sort((a, b) => (b.d.score || 0) - (a.d.score || 0))[0];
          if (cand) tr.best = { t: cand.t, box: cand.d, score: cand.d.score, canvas: null, frameIndex: null };
        }
      }
      // FishVIS fixed-view: one mask per entity at its best frame, after the
      // detection/tracking pass.  This avoids segmenting every detection on
      // every frame and matches the browser latency budget.
      window.__stage2State = S; window.__stage2Debug = { fixedView, tracks: tracks.map(tr => ({ id: tr.id, hits: tr.hits, best: !!tr.best, mask: !!(tr.best && tr.best.box && tr.best.box.mask), lenPx: tr.best && tr.best.box && tr.best.box._m ? tr.best.box._m.lenPx : null, lenMm: tr.best && tr.best.box && tr.best.box._m ? tr.best.box._m.lenMm : null })) };
      // Classification uses each entity's best-frame canvas; the video is never
      // left on a classification seek.  We start with three spaced frames and
      // only spend two more crops on entities that are still doubtful.
      for (const [index, tr] of tracks.entries()) {
        if (tok !== S.task) return;
        if (!tr.best || !tr.best.canvas || S.classifierError) continue;
        status(`Checking species for fish track ${index + 1} of ${tracks.length}…`);
        await new Promise(resolve => setTimeout(resolve, 0));
        if (tok !== S.task) return;
        try {
          // Whole-track classification candidates: detUsable frames, ranked by
          // measurement validity then detection score, then spread in time.
          const cands = tr.observations.filter(o => o.canvas && o.detValid)
            .sort((a, b) => ((b.measureValid !== false ? 1 : 0) + 0.2 * (b.d.score || 0)) -
                            ((a.measureValid !== false ? 1 : 0) + 0.2 * (a.d.score || 0)));
          const picks = stratifiedPicks(cands, 5, o => (o.measureValid !== false ? 1 : 0) + 0.2 * (o.d.score || 0));
          if (!picks.length && tr.best && tr.best.canvas) picks.push({ canvas: tr.best.canvas, d: tr.best.box, t: tr.best.t });
          const agg = { logitSum: null, logitN: 0, topAgg: new Map(), topN: 0, codPs: [], usedT: [] };
          async function addPicks(list) {
            for (const o of list) {
              if (tok !== S.task) return;
              const probs = await timed("classifyMs", () => window.FishCore.classifyCrop(o.canvas, o.d));
              if (!probs) continue;
              agg.usedT.push(o.t);
              if (probs.logits) {
                if (!agg.logitSum) agg.logitSum = new Float64Array(probs.logits.length);
                for (let j = 0; j < probs.logits.length; j++) agg.logitSum[j] += probs.logits[j];
                agg.logitN++;
                const cp = codProbFromLogits(probs.logits); if (cp != null) agg.codPs.push(cp);
              }
              for (const x of probs) agg.topAgg.set(x.name, (agg.topAgg.get(x.name) || 0) + x.prob);
              agg.topN++;
            }
          }
          function finalize() {
            let probs = null;
            if (agg.topN) probs = [...agg.topAgg.entries()].map(([name, prob]) => ({ name, prob: prob / agg.topN })).sort((a, b) => b.prob - a.prob).slice(0, 5);
            if (agg.logitN) probs = probs || [];
            if (agg.logitN && probs) probs.logits = Array.from(agg.logitSum, v => v / agg.logitN);
            const sp = window.FishCore.speciesDecision(probs);
            const fdwe = agg.logitN ? fdweFromLogits(probs.logits, bboxDimsFor(tr.best.box)) : null;
            const codMed = agg.codPs.length ? median(agg.codPs) : null;
            const fishvis = agg.logitN ? fishvisFromLogits(probs.logits, codMed) : null;
            if (fishvis && agg.topN) fishvis.topK = probs;
            const decision = window.FishSpeciesDecision ? window.FishSpeciesDecision.decide({
              domain: domain(), override: tr.override || null, general: sp, fdwe, fishvis
            }) : null;
            return { sp, fdwe, fishvis, decision };
          }
          await addPicks(picks.slice(0, 3));
          if (tok !== S.task) return;
          let res = finalize();
          if ((!res.decision || !res.decision.accepted) && picks.length > 3) {
            await addPicks(picks.slice(3));
            if (tok !== S.task) return;
            res = finalize();
          }
          tr.sp = res.sp; tr.fdwe = res.fdwe; tr.fishvis = res.fishvis;
          tr.speciesFrameTimes = agg.usedT.slice();
          tr.best.box._fdwe = tr.fdwe; tr.best.box._fishvis = tr.fishvis;
          tr.speciesDecision = res.decision;
          tr.best.box._speciesDecision = tr.speciesDecision;
        } catch (e) { if (tok !== S.task) return; tr.sp = null; S.classifierError = e.message || String(e); }
      }

      // Fixed-view measurement runs after classification: one representative
      // frame for every entity, plus two more spaced frames only when the
      // species was accepted (a pending entity cannot contribute a weight, so
      // extra segmentation there adds latency without adding output).
      if (fixedView) {
        for (const [index, tr] of tracks.entries()) {
          if (tok !== S.task) return;
          if (!tr.best || !tr.best.box) continue;
          status(`Measuring fish track ${index + 1} of ${tracks.length}…`);
          await new Promise(resolve => setTimeout(resolve, 0));
          if (tok !== S.task) return;
          const cands = tr.observations.filter(o => o.canvas && o.measureValid !== false)
            .sort((a, b) => ((b.d.score || 0) + (b.d._detUsable ? 0.1 : 0)) - ((a.d.score || 0) + (a.d._detUsable ? 0.1 : 0)));
          const measureFrames = Math.max(1, Math.min(5, Number(window.FISHFISH_MEASURE_FRAMES) || 1));
          let picks = stratifiedPicks(cands, measureFrames, o => (o.d.score || 0) + (o.measureValid !== false ? 0.1 : 0));
          if (!picks.length) {
            const bestObs = tr.observations.find(o => o.d === tr.best.box && o.measureValid !== false);
            if (bestObs) picks.push(bestObs);
          }
          picks.sort((a, b) => a.t - b.t);
          const accepted = !!(tr.speciesDecision && tr.speciesDecision.accepted);
          const use = accepted ? picks : picks.slice(0, 1);
          tr.measurementFrameTimes = use.map(o => o.t);
          for (const o of use) {
            if (tok !== S.task) return;
            const d = o.d;
            if (!d.mask) {
              try {
                const seg = await timed("segmentMs", () => window.FishCore.segmentFishial(d, o.canvas, o.frameWidth || canvas.width, o.frameHeight || canvas.height));
                if (tok !== S.task) return;
                if (seg) Object.assign(d, seg);
                else o.measurementRejectReason = "segmentation_empty";
              } catch (e) { o.measurementRejectReason = "segmentation_failed"; console.warn("fixed-view segmentation failed", e); }
            }
            if (d.mask) {
              d._m = await timed("measureMs", async () => applyFixedViewLength(window.FishCore.measure(d, null), { profile: o.profile || rawProfile(), width: o.frameWidth || canvas.width, height: o.frameHeight || canvas.height }));
              if (d._m) d._mm = d._m.lenMm;
            }
          }
        }
      }

      // Merge short, unconfirmed fragments into a confirmed identity when the
      // same-frame evidence overlaps; the fragment keeps only a source link
      // and never contributes a second count or a second weight.
      mergeTrackFragments(tracks);
      S.entities = tracks.filter(tr => tr.best && !tr.superseded && (tr.state !== "ended" || tr.hits >= RUN.confirmHits));
      const analysisComplete = processed === plan.times.length;
      S.analysisComplete = analysisComplete;
      const rec = profileRecord();
      S.lastProfileId = rec.profileId;
      const manifestModels = (window.FISHFISH_MODEL_MANIFEST && window.FISHFISH_MODEL_MANIFEST.models) || {};
      S.run = {
        runId, sourceKey: `${S.file.name}|${S.file.size}|${S.file.lastModified || 0}`,
        pipelineVersion: "phase1-core-v1", policyVersion: RUN.policyVersion,
        captureProfileId: rec.profileId, captureProfile: rec,
        captureBinding: S.capture || null,
        modelDomain: domain(),
        originalFps: null, trackingFps: plan.fps, samplingPolicy: plan.policy,
        rangeSec: [0, fullDur], timeOffsetSec: 0, fullVideoDurationSec: fullDur,
        analysisComplete,
        framesPlanned: plan.times.length, framesProcessed: processed,
        rejectedFrames: S.rejectedFrames.slice(),
        inputSha256: S.inputHash || null,
        configSource: {
          captureProfiles: "capture-profiles.js@" + rec.profileId,
          captureBinding: S.capture ? S.capture.source : "none",
          speciesHead: window.FISHFISH_FISHVIS_HEAD ? window.FISHFISH_FISHVIS_HEAD.modelVersion : null,
          codRechecker: window.FISHFISH_COD_RECHECKER ? window.FISHFISH_COD_RECHECKER.modelVersion : null,
          lengthModel: lengthModelVersion(),
          decisionModule: "species-decision.js",
          ledgerModule: "entity-ledger.js"
        },
        startedAt, finishedAt: new Date().toISOString(),
        modelBundleVersion: (window.FISHFISH_MODEL_MANIFEST && window.FISHFISH_MODEL_MANIFEST.bundleVersion) || null,
        modelHashes: Object.fromEntries(Object.entries(manifestModels).map(([k, m]) => [k, m.sha256 || null])),
        executionProvider: (window.FishCore.pipelineStatus && window.FishCore.pipelineStatus().executionProvider) || null,
        timing: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, Math.round(v)]))
      };
      const aggT = nowMs();
      for (const tr of S.entities) {
        tr.calibration = (tr.observations.find(o => o.calibration) || {}).calibration || null;
        recomputeEntity(tr);
      }
      S.summary = S.countOnly ? null : computeSummaryFromResults(S.entities.map(tr => tr.result), S.sample.length, false, { analysisComplete });
      timing.aggregateMs += nowMs() - aggT;
      for (const tr of tracks) {
        for (const observation of tr.observations) observation.canvas = null;
        if (tr.best) tr.best.canvas = null;
      }
      if (!S.frames.length) { status("No frames could be analyzed. Select Analyze to retry."); return; }
      S.analyzed = true;
      await openResultFrame();
      if (tok !== S.task) return;
      if (S.countOnly) $("#uw-species-status").textContent = "This clip supports counting only.";
      else if (S.classifierError) $("#uw-species-status").textContent = "Species suggestions are unavailable.";
      else {
        const scope = domain() === "fishvis" ? "The FishVIS model" : domain() === "fdwe" ? "The FDWE model" : "The general model";
        $("#uw-species-status").textContent = speciesStatusFor(S.entities, scope);
      }
      status(`${analysisComplete ? "Analysis complete." : "Analysis incomplete."} Processed ${processed} of ${plan.times.length} sampled frames.`);
      setExportEnabled(S.entities.length > 0);
    } catch (e) {
      if (tok !== S.task) return;
      S.analyzed = S.frames.length > 0;
      await openResultFrame();
      if (tok === S.task) status("Video analysis stopped early. " + englishError(e.message));
    }
    finally {
      if (tok === S.task) {
        S.busy = false;
        updateControls();
        renderTimeline();
      }
    }
  }

  function openResultFrame() {
    const rank = d => Number.isFinite(d._tr?.result?.mass?.g) ? 3 : Number.isFinite(d._tr?.result?.length?.mm) ? 2 : 1;
    let best = null, bestScore = -1;
    for (const frame of S.frames) {
      const score = frame.dets.reduce((sum, d) => sum + (rank(d) === 3 ? 1e6 : rank(d) === 2 ? 1e3 : 1), 0);
      if (score > bestScore) { best = frame; bestScore = score; }
    }
    const fish = best?.dets.reduce((candidate, d) => !candidate || rank(d) > rank(candidate) ? d : candidate, null);
    return inspectSample(best, fish);
  }

  // A distance applies to a fixed view. Refresh every frame, including those
  // outside the current selection, before rebuilding the track summaries.
  function setDistance(scale) {
    S.measuring = false;
    S.scale = scale;
    S.scaleSource = scale?.source || null;
    S.calibVersion++;
    $("#uw-scale-mode").value = scale ? "manual" : "none";
    S.manual = [];
    $("#uw-mm").value = "";
    const cal = makeCalibration(scale);
    const groups = new Set([S.dets, ...S.frames.map(f => f.dets)]);
    for (const dets of groups) {
      for (const [i, d] of dets.entries()) {
        if (d.mask) measureDetection(d, i, dets, scale);
        d._cal = cal;
      }
    }
    for (const tr of S.entities) {
      delete tr.lengthRangeObservations;
      tr.calibration = cal;
      for (const o of tr.observations) {
        o.calibration = cal;
        o.measureValid = !o.d._blocked;
        o.measureReason = (o.d._measureReasons || []).join("|") || null;
      }
    }
    delete S.run?.lengthRangeSource;
    if (S.analyzed || S.dets.length) recomputeSummary();
    updateControls(); drawOverlay(); renderSelected(); renderGate(); renderSummary(); renderTimeline();
    status(scale ? "Distance applied." : "Distance removed. Lengths in pixels.");
  }
  function cancelDistance() {
    S.measuring = false;
    S.manual = [];
    $("#uw-mm").value = "";
    updateControls(); drawOverlay();
    $("#uw-manual-start").focus();
  }

  const tiledEl = $("#uw-tiled");
  if (tiledEl) tiledEl.addEventListener("change", () => {
    if (window.FishCore && window.FishCore.setTiled) window.FishCore.setTiled(tiledEl.checked);
    status(tiledEl.checked ? "Small-fish search is on. Analysis takes longer." : "Standard fish search is on.");
  });

  // events
  $("#uw-file").addEventListener("change", e => { const f = e.target.files[0]; if (f) loadFile(f); });
  $("#uw-detect").addEventListener("click", () => S.kind === "video" ? analyzeVideo() : analyzePhoto());
  $("#uw-play").addEventListener("click", () => {
    if (S.kind !== "video" || S.busy) return;
    if (video.paused) video.play().catch(() => status("The video could not play. Select Play to retry."));
    else {
      video.pause();
      if (S.analyzed) inspectSample(S.frames[nearestSampleIndex(video.currentTime)]);
    }
  });
  $("#uw-speed")?.addEventListener("change", event => {
    const rate = Number(event.target.value);
    video.defaultPlaybackRate = video.playbackRate = rate;
  });
  video.addEventListener("ratechange", () => { const speed = $("#uw-speed"); if (speed) speed.value = String(video.playbackRate); });
  video.addEventListener("play", () => {
    S.playing = true;
    setPendingInspection(null);
    $("#uw-play").textContent = "❚❚";
    if (playbackLoop == null) drawLoop();
    syncVideoControls();
  });
  video.addEventListener("pause", () => {
    S.playing = false;
    playbackFrame = null;
    $("#uw-play").textContent = "▶";
    if (!S.busy) drawOverlay();
  });
  video.addEventListener("seeking", () => {
    if (!pendingInspection && !S.busy && !S.playing && S.currentFrameTime != null) showSample(null);
  });
  video.addEventListener("seeked", () => {
    if (!S.busy && !S.playing && S.currentFrameTime == null) drawOverlay();
    syncVideoControls();
  });
  video.addEventListener("timeupdate", syncVideoControls);
  $("#uw-scrub").addEventListener("input", () => {
    if (S.kind !== "video" || S.busy) return;
    const position = Number($("#uw-scrub").value);
    if (S.analyzed && S.frames.length) {
      inspectSample(S.frames[Math.min(position, S.frames.length - 1)]);
      return;
    }
    setPendingInspection(null);
    video.pause();
    video.currentTime = position / 1000 * video.duration;
  });
  const inspectionIndex = () => nearestSampleIndex(pendingInspection?.frame.t ?? video.currentTime);
  $("#uw-prev-frame")?.addEventListener("click", () => inspectSample(S.frames[inspectionIndex() - 1]));
  $("#uw-next-frame")?.addEventListener("click", () => inspectSample(S.frames[inspectionIndex() + 1]));
  function drawLoop() {
    playbackLoop = null;
    if (!S.playing || video.paused) return;
    playbackFrame = S.analyzed ? S.frames[nearestSampleIndex(video.currentTime)] || null : null;
    drawOverlay(playbackFrame);
    playbackLoop = requestAnimationFrame(drawLoop);
  }

  $("#uw-manual-start").addEventListener("click", () => {
    if (S.busy || !S.ready || hasFixedScale() || S.countOnly || S.scale) return;
    setPendingInspection(null);
    video.pause();
    S.measuring = true;
    S.manual = [];
    $("#uw-mm").value = "";
    $("#uw-manual-info").textContent = "1/3 · Pick the first endpoint on the fish’s plane. Use a fixed view.";
    updateControls(); drawOverlay();
    $("#uw-cancel").focus({preventScroll:true});
  });
  $("#uw-cancel").addEventListener("click", cancelDistance);
  document.addEventListener?.("keydown", e => { if (S.measuring && e.key === "Escape") cancelDistance(); });
  $("#uw-clear-distance").addEventListener("click", () => {
    if (!S.busy && S.scale?.source === "manual") setDistance(null);
  });
  $("#uw-manual-box").addEventListener("submit", e => {
    e.preventDefault();
    if (!S.measuring || S.manual.length !== 2) return;
    const mm = Number($("#uw-mm").value);
    const px = pointDistance();
    if (!(mm > 0 && Number.isFinite(mm) && px > 8)) {
      $("#uw-manual-info").textContent = "Enter a positive distance in millimetres.";
      return;
    }
    setDistance({mmPerPx:mm / px, distanceMm:mm, points:S.manual, source:"manual", version:S.calibVersion + 1});
  });
  function pointDistance() {
    const [a,b] = S.manual;
    return Math.hypot((a[0] - b[0]) * canvas.width, (a[1] - b[1]) * canvas.height);
  }
  canvas.addEventListener("click", e => {
    if (S.busy || video.seeking) return;
    if (S.measuring) {
      if (S.manual.length === 2) return;
      const rect = canvas.getBoundingClientRect();
      S.manual.push([(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height]);
      const hint = $("#uw-manual-info");
      if (S.manual.length === 1) hint.textContent = "2/3 · Pick the other endpoint.";
      else if (pointDistance() <= 8) {
        S.manual.pop();
        hint.textContent = "Too close. Pick a second point farther away.";
      } else {
        hint.textContent = "3/3 · Enter the real distance between the points.";
        showScaleHelp();
        $("#uw-mm").focus();
      }
      drawOverlay(); return;
    }
    const r = canvas.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width * canvas.width, y = (e.clientY - r.top) / r.height * canvas.height;
    let best = -1, bd = 1e9;
    const sample = playbackFrame || S.frames.find(frame => frame.dets === S.dets);
    const detections = sample?.dets || S.dets;
    detections.forEach((d, i) => { if (x >= d.x1 && x <= d.x2 && y >= d.y1 && y <= d.y2) { const c = Math.hypot(x - (d.x1 + d.x2) / 2, y - (d.y1 + d.y2) / 2); if (c < bd) { bd = c; best = i; } } });
    if (best >= 0) selectFish(best, sample);
  });

  function resultsForExport() {
    return S.kind === "video" && S.entities.length
      ? S.entities.map(track => ({result: track.result, track}))
      : S.dets.map(d => ({result: resultFor(d)}));
  }

  function observedLengthRange(result, track, unit) {
    const reading = lengthReading(result, track, unit);
    if (!reading || reading.frames < 2) return null;
    return {min: reading.low, max: reading.high, frameTimesSec: reading.frameTimes.sort((a, b) => a - b)};
  }

  function exportPayload() {
    const rec = profileRecord();
    const entities = resultsForExport().map(({result: e, track}) => {
      const ev = e.evidence || {};
      const dec = e.speciesDecision || null;
      const m = e.mass || {};
      return {
        ...e,
        observedLengthRange: {mm: observedLengthRange(e, track, "mm"), px: observedLengthRange(e, track, "px")},
        trackIds: e.trackletIds || [],
        countSemantics: S.summary ? S.summary.countSemantics : "individuals_seen_in_range",
        bestFrameTime: ev.bestFrameTime != null ? ev.bestFrameTime : null,
        validFrameTimes: ev.validFrameTimes || [],
        measurementFrameTimes: ev.measurementFrameTimes || [],
        speciesFrameTimes: ev.speciesFrameTimes || [],
        rejectedFrames: ev.rejectedFrames || [],
        timeOffsetSec: ev.timeOffsetSec != null ? ev.timeOffsetSec : (S.timeOffset || 0),
        speciesTopK: dec ? dec.topK : (e.species && e.species.scientificName ? [{ scientificName: e.species.scientificName, prob: e.species.score }] : []),
        scientificName: e.species ? e.species.scientificName : null,
        speciesDecision: dec,
        measurement: {
          lengthPx: e.length ? e.length.px : null,
          lengthMm: e.length ? e.length.mm : null,
          lengthType: e.length ? e.length.definition : null,
          lengthSource: e.length ? e.length.source : "none",
          modelId: m.modelVersion || null,
          scaleQuality: e.length ? e.length.status : "unavailable",
          studyComparison: uploadStudy(e),
          weightG: m.g != null ? m.g : null,
          weightMethod: m.method || "none",
          coefficientSource: m.lw ? m.lw.src : null,
          weightStatus: m.status || "unavailable",
          interval: m.interval || null,
          includedInSubtotal: !!(m.g != null && m.status === "valid"),
          includedInExperimentalSubtotal: !!(m.g != null && m.status === "experimental"),
          reasons: m.reasons ? m.reasons.slice() : []
        }
      };
    });
    const s = S.summary || {};
    const accepted = entities.filter(e => e.speciesDecision && e.speciesDecision.accepted).length;
    const manifestModels = (window.FISHFISH_MODEL_MANIFEST && window.FISHFISH_MODEL_MANIFEST.models) || {};
    return {
      schemaVersion: "4",
      exported: new Date().toISOString(),
      file: S.file && S.file.name, kind: S.kind,
      calibration: S.scale
        ? { source: S.scale.source || S.scaleSource, points: S.scale.points, distanceMm: S.scale.distanceMm, mmPerPx: S.scale.mmPerPx || null, version: S.calibVersion, profileBinding: profileBindingKey(makeCalibration(S.scale)) }
        : { source: hasFixedScale() ? "fixed_view_model" : "none", version: S.calibVersion, profileBinding: profileBindingKey(null) },
      captureProfile: rec,
      speciesStatus: { classifierError: S.classifierError, pipelineError: S.pipelineError, status: S.speciesStatus },
      run: {
        ...(S.run || {}),
        sourceType: S.kind,
        inputSha256: S.inputHash || (S.run && S.run.inputSha256) || null,
        rangeSec: S.run && S.run.rangeSec ? S.run.rangeSec : null,
        timeOffsetSec: S.run && S.run.timeOffsetSec != null ? S.run.timeOffsetSec : (S.timeOffset || 0),
        profile: rec.profileId,
        profileEvidence: S.capture || null,
        modelVersions: {
          detector: window.FishCore && window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus().detectorMode : null,
          classifier: "fishial-cls-v9.2-fc",
          fishvisHead: window.FISHFISH_FISHVIS_HEAD ? window.FISHFISH_FISHVIS_HEAD.modelVersion : null,
          codRechecker: window.FISHFISH_COD_RECHECKER ? window.FISHFISH_COD_RECHECKER.modelVersion : null,
          length: lengthModelVersion()
        },
        modelHashes: Object.fromEntries(Object.entries(manifestModels).map(([k, v]) => [k, v.sha256 || null])),
        executionProvider: window.FishCore && window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus().executionProvider : "unknown",
        configSource: (S.run && S.run.configSource) ? S.run.configSource : null,
        cacheStatus: null,
        predictionSource: "on_device"
      },
      entities,
      summary: {
        ...s,
        tracksFound: s.observedEntityCount != null ? s.observedEntityCount : null,
        stableEntities: s.confirmedIdentityCount != null ? s.confirmedIdentityCount : null,
        acceptedSpecies: accepted,
        eligibleEntities: s.observedEntityCount != null ? s.observedEntityCount : null,
        weighedEntities: s.validWeightCount != null ? s.validWeightCount : null,
        experimentalEntities: s.experimentalWeightCount != null ? s.experimentalWeightCount : null,
        subtotalG: s.validSubtotalG != null ? s.validSubtotalG : null,
        experimentalSubtotalG: s.experimentalSubtotalG != null ? s.experimentalSubtotalG : null,
        completeTotalG: s.completeTotalG != null ? s.completeTotalG : null,
        unresolvedIds: s.pendingWeightCount != null ? s.pendingWeightCount : null,
        status: s.status || "empty"
      },
      summaryLegacy: s,
      samples: S.sample,
      selected: current() ? resultFor(current()) : null
    };
  }

  function toCSV() {
    const rows = [["entity_id", "scientific_name", "species_decision", "species_score", "species_source", "species_reason", "detection_valid", "identity_status", "length_mm", "length_definition", "length_status", "calibration_revision", "mass_g", "mass_status", "mass_method", "mass_lo90", "mass_hi90", "interval_method", "interval_coverage", "reasons", "best_frame_time", "valid_frame_times", "rejected_frames", "profile_id", "time_offset_s", "superseded_by", "length_px", "scale_source"]];
    rows[0].push("observed_length_min_mm", "observed_length_max_mm", "observed_length_frame_times_mm", "observed_length_min_px", "observed_length_max_px", "observed_length_frame_times_px");
    rows[0].push("study_comparison_g", "study_formula", "study_min_mm", "study_max_mm");
    for (const {result: e, track} of resultsForExport()) {
      const dec = e.speciesDecision || {};
      const ev = e.evidence || {};
      const m = e.mass || {};
      const iv = m.interval || {};
      rows.push([e.entityId || "", e.species && e.species.scientificName || "", e.species ? e.species.decision : "", e.species && e.species.score == null ? "" : (e.species ? e.species.score : ""), dec.source || "", dec.reason || "", e.detectionValid === false ? "false" : "true", e.identityStatus || "", e.length && e.length.mm != null ? e.length.mm : "", e.length ? e.length.definition : "", e.length ? e.length.status : "", e.length && e.length.calibrationRevision != null ? e.length.calibrationRevision : "", m.g == null ? "" : m.g, m.status || "", m.method || "", m.lo == null ? "" : m.lo, m.hi == null ? "" : m.hi, iv.method || "", iv.nominalCoverage == null ? "" : iv.nominalCoverage, (m.reasons || []).join("|"), ev.bestFrameTime == null ? "" : ev.bestFrameTime, (ev.validFrameTimes || []).join("|"), (ev.rejectedFrames || []).map(x => x.t + ":" + x.reason).join("|"), e.length ? e.length.profileId : profileRecord().profileId, ev.timeOffsetSec == null ? "" : ev.timeOffsetSec, e.supersededBy || "", e.length?.px ?? "", e.length?.mm == null ? "none" : S.scale?.source || (hasFixedScale() ? "fixed_view_model" : e.length.source)]);
      const row = rows.at(-1);
      for (const unit of ["mm", "px"]) {
        const range = observedLengthRange(e, track, unit);
        row.push(range?.min ?? "", range?.max ?? "", range?.frameTimesSec.join("|") ?? "");
      }
      const study = uploadStudy(e);
      row.push(study?.referenceG ?? "", study?.studyFormula.id ?? "", ...(study?.studyFormula.rangeMm ?? ["",""]));
    }
    const s = S.summary || {};
    rows.push([]); rows.push(["summary_observed", s.observedEntityCount, "confirmed", s.confirmedIdentityCount, "valid", s.validWeightCount, "experimental", s.experimentalWeightCount, "pending", s.pendingWeightCount, "excluded_tracklets", s.excludedTrackletCount, "valid_subtotal_g", s.validSubtotalG, "experimental_subtotal_g", s.experimentalSubtotalG, "complete_total_g", s.completeTotalG, "coverage", s.observedWeightCoverage, "complete_reasons", (s.completeReasons || []).join("|")]);
    if (S.run) rows.push(["run_id", S.run.runId, "pipeline", S.run.pipelineVersion, "frames", S.run.framesProcessed + "/" + S.run.framesPlanned, "fps", S.run.trackingFps, "analysis_complete", S.run.analysisComplete]);
    return "﻿" + rows.map(r => r.map(v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`).join(",")).join("\n");
  }

  $("#uw-export").addEventListener("click", () => {
    if (!S.analyzed && !S.dets.length) return;
    const out = exportPayload();
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "fishfish-upload.json"; a.click(); URL.revokeObjectURL(a.href);
  });
  const csvBtn = $("#uw-export-csv");
  if (csvBtn) csvBtn.addEventListener("click", () => {
    if (!S.analyzed && !S.dets.length) return;
    const blob = new Blob([toCSV()], { type: "text/csv;charset=utf-8" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "fishfish-entities.csv"; a.click(); URL.revokeObjectURL(a.href);
  });

  window.FishUploadWorkbench = {
    exportPayload,
    toCSV,
    state() { return S; },
    summary() { return S.summary; }
  };

  const returnTask = new URLSearchParams(location.search).get("from");
  if (new URLSearchParams(location.search).has("examples")) {
    uploadMain.dataset.examples = "true";
    document.title = "FishLedger · Example videos";
    $(".uploadHeading h1").textContent = "Choose a video";
    status("Choose a clip to preview it.");
    $("#uw-empty").textContent = "Choose an example video or open your own file.";
    $(".uploadHeading p").textContent = "Choose a clip to analyze.";
  }
  for (const choice of document.querySelectorAll("[data-clip]")) {
    choice.onclick = () => {
      const url = choice.dataset.clip;
      const file = new File([], url.split("/").pop(), { type: "video/mp4" });
      loadFile(file, { choice, url, title: choice.querySelector(".clipTitle").firstChild.textContent.trim(),
        countOnly: choice.hasAttribute("data-count-only") });
    };
  }
  const taskLabels = { fishvis: "Measure fish", fdwe: "Estimate weight", griidc: "Count fish" };
  if (Object.hasOwn(taskLabels, returnTask)) {
    $("#uw-return").hidden = false;
    $("#uw-return").href = "index.html#" + returnTask;
    $("#uw-return").textContent = "Return to " + taskLabels[returnTask];
  }
  updateControls();
  initSpecies();
})();
