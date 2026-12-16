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
  let mediaUrl = null;
  let sampleRequest;
  const S = {
    file: null, kind: null, img: null, dets: [], selected: -1,
    scale: null, scaleSource: null, calibVersion: 0, manual: [],
    entities: [], sample: [], busy: false, playing: false, summary: null,
    task: 0, display: null, lastFrameT: 0, frames: [], timeline: [],
    classifierError: null, pipelineError: null, analyzed: false, speciesStatus: "",
    run: null, openObs: 0,
    capture: null, inputHash: null, timeOffset: 0, profileEpoch: 0,
    captureManifest: null
  };
  const fmt = (v, n = 1) => v == null || !isFinite(v) ? "—" : Number(v).toFixed(n);
  const pct = v => v == null || !isFinite(v) ? "—" : (v * 100).toFixed(1) + "%";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const kv = (k, v) => `<div class="flex items-start justify-between gap-3 border-b border-slate-100 last:border-0 pb-1.5"><span class="text-slate-500">${esc(k)}</span><span class="font-mono text-slate-900 text-right">${esc(v)}</span></div>`;
  const status = msg => { $("#uw-status").textContent = msg; };
  const median = a => { if (!a || !a.length) return null; const b = [...a].sort((x, y) => x - y), m = Math.floor(b.length / 2); return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
  function setExportEnabled(v) {
    for (const id of ["uw-export", "uw-export-csv"]) {
      const el = document.querySelector('#' + id);
      if (el) { el.disabled = !v; el.classList.toggle("opacity-40", !v); el.classList.toggle("pointer-events-none", !v); }
    }
  }
  const domain = () => { const el = $("#uw-domain"); return el && el.value ? el.value : "general"; };

  // R5 scheduling policy. The old controller stopped at 12 frames; now the
  // number of processed frames follows wall-clock time and a declared policy.
  const RUN = {
    policyVersion: "r5-time-v1",
    shortSec: 20, shortFps: 4, longFps: 2,
    minFrames: 6, maxFrames: 240,
    confirmHits: 3, lostToleranceSec: 3.0, matchIoU: 0.05
  };
  function planFrameTimes(dur, start = 0) {
    const d = Math.max(0.04, Number(dur) || 0.04);
    const fps = d <= RUN.shortSec ? RUN.shortFps : RUN.longFps;
    let n = Math.max(RUN.minFrames, Math.round(d * fps));
    n = Math.min(n, RUN.maxFrames, Math.max(1, Math.floor(d * 30)));
    const times = [];
    for (let k = 0; k < n; k++) times.push(start + (k + 0.5) * d / n);
    return { times, step: d / n, fps: n / d, policy: `range:${start.toFixed(1)}-${(start+d).toFixed(1)};dur<=${RUN.shortSec}s:${RUN.shortFps}fps;long:${RUN.longFps}fps;cap=${RUN.maxFrames}` };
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
    return (window.FISHFISH_FISHVIS_LENGTH && window.FISHFISH_FISHVIS_LENGTH.modelVersion) || profileRecord().modelVersion || null;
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
  /* Bind by content hash, never by aspect ratio or duration.  Unknown uploads
   * keep the user's selected profile and are explicitly marked unbound. */
  async function bindCaptureProfile(file) {
    const hash = await sha256OfFile(file);
    const manifest = await loadCaptureManifest();
    if (S.file !== file) return;
    S.inputHash = hash;
    let entry = null;
    if (manifest && manifest.media && hash) {
      entry = Object.values(manifest.media).find(m => m.contentHash === hash) || null;
    }
    if (entry) {
      const dom = $("#uw-domain");
      if (dom && entry.profileDomain && dom.value !== entry.profileDomain) {
        dom.value = entry.profileDomain;
        dom.dispatchEvent(new Event("change"));
      }
      S.capture = {
        source: "content_hash_manifest", videoId: entry.videoId, contentHash: hash,
        profileId: entry.profileId, split: entry.split || null,
        captureSession: entry.captureSession || null, annotationSource: entry.annotationSource || null,
        matched: true
      };
    } else {
      // An unbound upload must not inherit a fixed-camera scale from a previous
      // sample.  The old aspect-ratio heuristic is gone; a fixed profile is used
      // only when the content hash matches or the user explicitly selects it.
      const dom = $("#uw-domain");
      let note = null;
      if (dom && (dom.value === "fishvis" || dom.value === "fdwe")) {
        dom.value = "general";
        dom.dispatchEvent(new Event("change"));
        note = "unbound_fixed_profile_reset_to_general";
        const info = $("#uw-domain-info");
        if (info) info.textContent = "未找到该视频的拍摄配置绑定，已切回通用；若确为同一固定机位，请手动选择对应 profile 并重新标定。";
      }
      S.capture = {
        source: hash ? "unbound_content_hash" : "unbound_no_hash",
        contentHash: hash, profileId: profileRecord().profileId,
        matched: false, note
      };
    }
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
      const o = document.createElement("option"); o.value = x.sci; o.textContent = `${x.zh}（${x.sci}）`; sel.appendChild(o);
    }
    const direct = window.FISHFISH_DIRECT_WEIGHT;
    if (direct && direct.species) {
      for (const [sci, info] of Object.entries(direct.species)) {
        if ((window.FISHFISH_LWR || []).some(x => x.sci === sci)) continue;
        const o = document.createElement("option"); o.value = sci; o.textContent = `${info.zh || sci}（${sci}）· 直接估重`; sel.appendChild(o);
      }
    }
    // Species list follows the deployed head, not a hand-maintained table.
    const fvDom = window.FISHFISH_SPECIES_SUPPORT && window.FISHFISH_SPECIES_SUPPORT.fishvisDomain;
    if (fvDom && fvDom.classes) {
      fvDom.classes.forEach((common, i) => {
        const sci = fvDom.scientificNames ? fvDom.scientificNames[i] : null;
        if (!sci) return;
        if ([...sel.options].some(o => o.value === sci)) return;
        const o = document.createElement("option"); o.value = sci; o.textContent = `${common}（${sci}）· 头内类别，无长重`; sel.appendChild(o);
      });
    }
    sel.addEventListener("change", () => {
      const sci = sel.value || null;
      const d = current();
      if (!d) return;
      const tr = d._tr || null;
      if (tr) tr.override = sci; else d._override = sci;
      const dec = window.FishSpeciesDecision ? window.FishSpeciesDecision.decide({
        domain: d._domain || (tr && tr.modelDomain) || domain(),
        override: sci || null,
        general: d._sp || (tr && tr.sp) || null,
        fdwe: d._fdwe || (tr && tr.fdwe) || null,
        fishvis: d._fishvis || (tr && tr.fishvis) || null
      }) : null;
      if (tr) tr.speciesDecision = dec; else d._speciesDecision = dec;
      if (tr) recomputeEntity(tr);
      recomputeSummary();
      drawOverlay(); renderSelected(); renderGate(); renderSummary();
    });
  }

  function cancelTask() { S.task++; S.busy = false; }

  async function ensurePipeline() {
    S.pipelineError = null; S.classifierError = null;
    try {
      if (window.FishCore.setDetectorMode) window.FishCore.setDetectorMode(domain() === "fishvis" ? "fishvis" : "fishial");
      await window.FishCore.ensureModels();
      if (domain() === "fishvis" && window.FishCore.ensureFishvisDetector) {
        const fv = await window.FishCore.ensureFishvisDetector();
        if (!fv) {
          window.FishCore.setDetectorMode("fishial");
          $("#uw-species-status").textContent = "FishVIS 目标域检测模型加载失败，已回退 Fishial。";
        }
      }
      const st = window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus() : {};
      if (!st.detector) {
        S.pipelineError = "检测模型未就绪" + (st.modelError ? "：" + st.modelError : "");
      }
      const ok = await window.FishCore.ensureClassifier();
      if (!ok) {
        const st2 = window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus() : {};
        S.classifierError = (st2 && st2.classifierError) || "分类模型加载失败";
      }
    } catch (e) {
      S.pipelineError = e && e.message ? e.message : String(e);
    }
    return !S.pipelineError;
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
      const target = Math.min(Math.max(0, t), Math.max(0, video.duration - 0.02));
      const doneNow = () => resolve({ t: video.currentTime, requested, decoded: video.readyState >= 2 });
      if (Math.abs(video.currentTime - target) < 1e-3 && video.readyState >= 2) { doneNow(); return; }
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

  function loadFile(file) {
    for (const choice of document.querySelectorAll("[data-clip]")) {
      choice.setAttribute("aria-pressed", "false");
    }
    $("#clipNote").hidden = true;
    sampleRequest?.abort();
    sampleRequest = null;
    cancelTask();
    S.file = file; S.img = null; S.dets = []; S.selected = -1; S.scale = null; S.scaleSource = null;
    S.manual = []; S.entities = []; S.sample = []; S.summary = null; S.frames = [];
    S.display = null; S.analyzed = false; S.classifierError = null; S.pipelineError = null;
    S.capture = null; S.inputHash = null; S.timeOffset = 0; S.run = null; S.lastProfileId = null;
    S.calibVersion++;
    setExportEnabled(false);
    $("#uw-file-badge").classList.remove("hidden"); $("#uw-file-badge").textContent = file.name;
    $("#uw-empty").classList.add("hidden");
    $("#uw-species").value = "";
    const isVideo = file.type.startsWith("video/");
    $("#uw-detect").textContent = isVideo ? "Find fish at this moment" : "Find fish in this photo";
    renderSummary(); renderSelected(); renderGate(); renderTimeline();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    status("Opening file…");
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (mediaUrl) URL.revokeObjectURL(mediaUrl);
    mediaUrl = URL.createObjectURL(file);
    S.kind = isVideo ? "video" : "image";
    $("#uw-play").classList.toggle("opacity-40", !isVideo);
    const cannotDecode = () => {
      S.kind = null;
      $("#uw-title").textContent = file.name;
      $("#uw-scale-label").textContent = "—";
      status("Unreadable file. Choose a valid image or video.");
      renderSummary(); renderSelected(); renderGate(); renderTimeline(); drawOverlay();
    };
    const loaded = (async () => {
      if (isVideo) {
        const decoded = await new Promise(resolve => {
          const finish = () => {
            clearTimeout(timeout);
            video.removeEventListener("loadedmetadata", finish);
            video.removeEventListener("error", finish);
            resolve(video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0);
          };
          const timeout = setTimeout(finish, 4000);
          video.addEventListener("loadedmetadata", finish);
          video.addEventListener("error", finish);
          video.src = mediaUrl;
        });
        if (S.file !== file) return;
        if (!decoded) { cannotDecode(); return; }
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        // Capture binding comes from the content-hash manifest.  The old
        // aspect-ratio/duration heuristic silently put arbitrary 678×542
        // clips on the FishVIS fixed-camera scale and is deliberately gone.
        await bindCaptureProfile(file);
        if (S.file !== file) return;
        $("#uw-title").textContent = file.name; $("#uw-scale-label").textContent = `${canvas.width}×${canvas.height} · ${fmt(video.duration, 1)} s`;
        await seekVideo(0.01);
        if (S.file !== file) return;
        drawFrame(); status("Video ready. Analyze a frame, the clip, or a time range.");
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
        drawFrame(); status("Image ready. Analyze the frame.");
      }
      renderSummary(); renderSelected(); renderGate(); renderTimeline(); drawOverlay();
    })();
    return loaded;
  }

  function drawFrame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (S.kind === "video" && video.readyState >= 2) ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    else if (S.kind === "image" && S.img && S.img.complete) ctx.drawImage(S.img, 0, 0, canvas.width, canvas.height);
  }

  function drawOverlay() {
    if (S.display && S.display.canvas) ctx.drawImage(S.display.canvas, 0, 0, canvas.width, canvas.height);
    else drawFrame();
    const W = canvas.width, H = canvas.height, fs = Math.max(12, W / 80);
    if (S.scale && S.scale.mmPerPx) {
      ctx.save(); ctx.strokeStyle = "rgba(2,132,199,.4)"; ctx.setLineDash([8, 6]); ctx.strokeRect(W * 0.03, H * 0.03, W * 0.94, H * 0.94); ctx.restore();
    }
    S.dets.forEach((d, i) => {
      const sel = i === S.selected;
      const x = d.x1, y = d.y1, w = d.x2 - d.x1, h = d.y2 - d.y1;
      ctx.strokeStyle = d._blocked ? "rgba(244,63,94,.9)" : sel ? "rgba(2,132,199,.98)" : "rgba(16,185,129,.8)";
      ctx.lineWidth = sel ? Math.max(2, W / 500) : Math.max(1, W / 900);
      ctx.strokeRect(x, y, w, h);
      let label = `#${i + 1}`;
      const res = resultFor(d);
      if (res.species && res.species.scientificName) label = res.species.scientificName;
      if (res.mass && res.mass.g != null) label += ` · ${fmt(res.mass.g, 0)} g`;
      else if (d._m && d._m.lenMm != null) label += ` · ${fmt(d._m.lenMm / 10, 1)} cm`;
      if (d._blocked) label += " · BLOCKED";
      ctx.font = `600 ${fs}px 'JetBrains Mono', monospace`;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = sel ? "rgba(2,132,199,.95)" : d._blocked ? "rgba(244,63,94,.9)" : "rgba(255,255,255,.92)";
      ctx.fillRect(x, Math.max(0, y - fs - 6), tw, fs + 6);
      ctx.fillStyle = sel || d._blocked ? "#fff" : "#0f172a"; ctx.fillText(label, x + 5, Math.max(fs, y - 6));
    });
    S.manual.forEach(p => {
      const x = p[0] * W, y = p[1] * H;
      ctx.fillStyle = "#f59e0b"; ctx.beginPath(); ctx.arc(x, y, Math.max(4, W / 300), 0, 7); ctx.fill();
    });
    if (S.manual.length === 2) {
      ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 2; ctx.beginPath();
      ctx.moveTo(S.manual[0][0] * W, S.manual[0][1] * H); ctx.lineTo(S.manual[1][0] * W, S.manual[1][1] * H); ctx.stroke();
    }
  }

  function setDisplayFrame(idx) {
    const fr = S.frames[idx];
    if (!fr) return;
    S.display = null;
    S.dets = []; S.selected = -1;   // never show the last frame's boxes on another time
    S.lastFrameT = fr.t;
    video.currentTime = fr.t;
    drawFrame();
  }

  async function getScale(sourceCanvas, opts) {
    const mode = $("#uw-scale-mode").value;
    const keep = !!(opts && opts.keepOnMiss);
    if (mode === "none") {
      S.scale = null; S.scaleSource = null;
      $("#uw-scale-info").textContent = "无尺度：只输出像素体长；重量待确认。";
      $("#uw-scale-label").textContent = "无物理尺度";
      return null;
    }
    if (mode === "manual") {
      if (S.scale && S.scale.source === "manual") { $("#uw-scale-info").textContent = `手动两点：${fmt(S.scale.mmPerPx, 4)} mm/px`; return S.scale; }
      $("#uw-scale-info").textContent = "请先在画面上点两个点，并填写它们之间的实际长度。";
      return null;
    }
    const raw = $("#uw-marker").value.trim(), mm = Number(raw);
    if (!raw || !isFinite(mm) || mm <= 0) {
      if (keep && S.scale) return S.scale;
      S.scale = null; S.scaleSource = null;
      $("#uw-scale-info").textContent = "请填写 ArUco 标定卡的实际边长（mm）；不确认尺寸不会输出绝对长度。";
      return null;
    }
    const cv = sourceCanvas || canvas;
    const c2 = cv.getContext("2d", { willReadFrequently: true });
    const im = c2.getImageData(0, 0, cv.width, cv.height);
    const a = window.FishCore.findAruco(im, mm);
    if (!a) {
      // A fixed camera keeps its previously validated calibration when the
      // marker is momentarily occluded; only an explicit user change clears it.
      if (keep && S.scale && S.scale.source === "aruco") return S.scale;
      if (keep && S.scale) return S.scale;
      S.scale = null; S.scaleSource = null;
      $("#uw-scale-info").textContent = "未检测到 ArUco；请换清晰画面或改用手动两点。"; return null;
    }
    S.scale = { H: a.H, mmPerPx: a.mmPerPx, source: "aruco", version: S.calibVersion };
    S.scaleSource = "aruco";
    $("#uw-scale-info").textContent = `ArUco 四角单应：${fmt(a.mmPerPx, 4)} mm/px`;
    $("#uw-scale-label").textContent = `ArUco ${mm} mm · ${fmt(a.mmPerPx, 4)} mm/px`;
    return S.scale;
  }

  function qualityFor(d, idx, dets) {
    return window.FishCore.qualityChecksFor(d, idx, dets, canvas.width, canvas.height);
  }

  function fixedViewLengthMm(m, opts) {
    const profile = (opts && opts.profile) || rawProfile();
    const rec = window.FishCaptureGeometry && profile ? window.FishCaptureGeometry.normalize(profile, domain()) : profileRecord();
    if (!rec || rec.referenceWidth == null) return null;
    const h = window.FISHFISH_FISHVIS_LENGTH;
    const w = (opts && opts.width) || canvas.width;
    const hgt = (opts && opts.height) || canvas.height;
    if (!h || !m || !(m.lenPx > 0) || !(h.mm_per_feret_px > 0)) return null;
    if (window.FishCaptureGeometry) return window.FishCaptureGeometry.lengthMm(rec, h, m.lenPx, w, hgt);
    if (domain() !== "fishvis") return null;
    return m.lenPx * (rec.referenceWidth / w) * h.mm_per_feret_px;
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
    if (d._speciesDecision) return d._speciesDecision;
    if (d.speciesDecision) return d.speciesDecision;
    const tr = d._tr;
    if (tr && tr.speciesDecision) return tr.speciesDecision;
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
    const decs = (list || []).map(decisionFor);
    if (!window.FishSpeciesDecision) return `自动分类：${decs.filter(d => d && d.accepted).length}/${decs.length}`;
    return window.FishSpeciesDecision.statusText(decs, scope) + "；当前帧状态条、逐鱼详情与导出读取同一决定。";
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
    const table = (prof && prof.directWeight) || window.FISHFISH_DIRECT_WEIGHT;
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
        px: m.lenPx != null ? m.lenPx : null,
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

  function renderSelected() {
    const d = current(), body = $("#uw-entity"), badge = $("#uw-entity-badge");
    if (!d) {
      badge.textContent = "未选中"; badge.className = "px-2 py-1 rounded text-[10px] font-mono bg-slate-100 border border-slate-200 text-slate-500";
      body.innerHTML = `<p class="text-slate-400 text-[11px]">检测后点击画面中的鱼。</p>`; return;
    }
    const res = (d._tr && d._tr.result) ? d._tr.result : resultFor(d);
    const statusText = d._blocked ? "BLOCKED" : res.mass.status === "valid" ? "PASS" : res.mass.status === "experimental" ? "EXPERIMENTAL" : "PENDING";
    badge.textContent = statusText;
    badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${statusText === "PASS" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : statusText === "BLOCKED" ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-amber-50 text-amber-700 border-amber-200"}`;
    const sp = speciesFor(d);
    let html = `<div><div class="text-[10px] uppercase text-slate-400 font-semibold">检测 #${S.selected + 1}${d._tr ? " · 轨迹 #" + d._tr.id : ""}</div><div class="font-semibold text-slate-900 text-sm">${sp && sp.name ? esc(sp.name) : "鱼种未识别"}</div>${sp && sp.prob != null ? `<div class="text-[10px] text-slate-500">top-1 ${pct(sp.prob)} · top-2 ${pct(sp.top && sp.top[1] && sp.top[1].prob)}</div>` : ""}</div>`;
    html += kv("像素体长", d._m && d._m.lenPx != null ? fmt(d._m.lenPx, 1) + " px" : "—");
    html += kv("绝对体长", res.length.mm != null ? fmt(res.length.mm / 10, 2) + " cm（" + res.length.definition + "）" : (d._blocked ? "被质量门禁拦截" : "待确认（缺尺度）"));
    html += kv("估重", res.mass.g != null ? `${fmt(res.mass.g, 1)} g` : "待确认");
    if (res.mass.g != null) html += kv("90% 区间", `${fmt(res.mass.lo, 0)} – ${fmt(res.mass.hi, 0)} g`);
    const dec = decisionFor(d);
    const spText = dec ? (dec.source === "human_override" ? "人工修正（独立来源）"
      : dec.accepted ? `自动接受（${dec.source}）`
      : dec.decision === "unknown" ? `未知（${dec.reason}）`
      : `候选，未接受（${dec.reason}）`) : "未知";
    html += kv("鱼种状态", spText);
    if (dec) html += kv("决定来源 / 版本", `${dec.source} · ${dec.modelVersion}`);
    html += kv("检测", res.detectionValid === false ? "几何无效" : "有效");
    if (res.identityStatus) html += kv("身份", res.identityStatus);
    if (res.length) html += kv("长度状态", res.length.status + (res.length.reason ? "（" + res.length.reason + "）" : ""));
    html += kv("估重状态", res.mass.status + (res.mass.reasons && res.mass.reasons.length ? "（" + res.mass.reasons.join(", ") + "）" : ""));
    html += kv("估重方法", res.mass.g != null ? (res.mass.method === "length_weight" ? "长重公式" : "固定机位直接回归") : "—");
    if (res.mass.g != null && res.mass.modelVersion) html += kv("模型版本", res.mass.modelVersion);
    if (res.mass.reasons && res.mass.reasons.length) html += kv("待确认原因", res.mass.reasons.join(", "));
    if (d._q && d._q.length) html += `<div class="pt-1 text-[10px] text-slate-500 leading-snug">${d._q.map(x => esc(x.text)).join("；")}</div>`;
    body.innerHTML = html;
    const sel = $("#uw-species"); if (sp && sp.name && [...sel.options].some(o => o.value === sp.name)) sel.value = sp.name; else if (!(d._override || (d._tr && d._tr.override))) sel.value = "";
  }

  function renderGate() {
    const d = current(), body = $("#uw-gate"), badge = $("#uw-gate-badge");
    if (!d) { badge.textContent = "—"; badge.className = "px-2 py-1 rounded text-[10px] font-mono bg-slate-100 border border-slate-200 text-slate-500"; body.innerHTML = `<p class="text-slate-400 text-[11px]">选中鱼后显示。</p>`; return; }
    const rows = (d._q || []).map(x => `<div class="flex items-start gap-2"><span class="mt-1 w-2 h-2 rounded-full ${x.level === "block" ? "bg-rose-500" : x.level === "warn" ? "bg-amber-500" : "bg-emerald-500"} shrink-0"></span><span class="text-[11px] ${x.level === "block" ? "text-rose-700" : x.level === "warn" ? "text-amber-700" : "text-slate-600"}">${esc(x.text)}</span></div>`).join("");
    const extras = [];
    if (!S.scale) extras.push(`<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-amber-500"></span><span class="text-[11px] text-amber-700">无物理尺度：绝对体长/重量待确认</span></div>`);
    const res = (d._tr && d._tr.result) ? d._tr.result : resultFor(d);
    if (res.mass.reasons && (res.mass.reasons.includes("species_not_accepted") || res.mass.reasons.includes("species_below_threshold"))) extras.push(`<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-amber-500"></span><span class="text-[11px] text-amber-700">鱼种候选未接受：不套用重量模型</span></div>`);
    if (res.mass.reasons && res.mass.reasons.includes("no_weight_model")) extras.push(`<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-amber-500"></span><span class="text-[11px] text-amber-700">该鱼种暂无适用重量模型</span></div>`);
    if (res.mass.reasons && res.mass.reasons.includes("geometry_blocked")) extras.push(`<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-rose-500"></span><span class="text-[11px] text-rose-700">几何门禁拦截：该测量不进入任何汇总</span></div>`);
    body.innerHTML = (rows + extras.join("")) || `<p class="text-[11px] text-emerald-700">未发现门禁问题。</p>`;
    const st = d._blocked ? "BLOCKED" : (extras.length) ? "WARN" : "PASS";
    badge.textContent = st;
    badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${st === "PASS" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : st === "WARN" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-rose-50 text-rose-700 border-rose-200"}`;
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
      if (o.lenMm != null) { lens.push(o.lenMm); if (o.lenPx != null) lensPx.push(o.lenPx); }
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
      _m: { lenMm, lenPx: lenPx != null ? lenPx : (bestDet ? (bestDet.x2 - bestDet.x1) : null) },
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
    const measurementFrameTimes = obs.filter(o => o.lenMm != null).map(o => o.t);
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

  function renderEntityTable() {
    const box = $("#uw-entity-table"); if (!box || typeof box.querySelectorAll !== "function") return;
    const rows = [];
    if (S.kind === "video" && S.entities.length) {
      S.entities.forEach((tr, i) => {
        const r = tr.result || {};
        rows.push({ i, entityId: r.entityId || ("E" + tr.id), species: r.species && r.species.scientificName ? r.species.scientificName : "unknown",
          accepted: r.species && r.species.decision === "accepted", len: r.length && r.length.mm != null ? (r.length.mm / 10).toFixed(2) + " cm" : "—",
          mass: r.mass && r.mass.g != null ? (r.mass.status === "experimental" ? "~" : "") + r.mass.g.toFixed(1) + " g" : "—", frames: tr.hits, status: r.mass ? r.mass.status : "unavailable", t: tr.best ? tr.best.t : null });
      });
    } else {
      S.dets.forEach((d, i) => {
        const r = resultFor(d);
        rows.push({ i, entityId: "D" + (i + 1), species: r.species.scientificName || "unknown", accepted: r.species.decision === "accepted",
          len: r.length.mm != null ? (r.length.mm / 10).toFixed(2) + " cm" : "—", mass: r.mass.g != null ? r.mass.g.toFixed(1) + " g" : "—",
          frames: 1, status: r.mass.status, t: null });
      });
    }
    if (!rows.length) { box.innerHTML = ""; return; }
    box.innerHTML = `<table class="w-full text-[10px] border-collapse"><thead><tr class="text-slate-400 text-left border-b border-slate-200"><th class="py-1">实体</th><th>鱼种</th><th>体长</th><th>估重</th><th>帧</th></tr></thead><tbody>` +
      rows.map(r => `<tr class="border-b border-slate-100 cursor-pointer hover:bg-sky-50" data-i="${r.i}" data-t="${r.t == null ? "" : r.t}"><td class="py-1 font-mono">${esc(r.entityId)}</td><td class="truncate max-w-[90px]" title="${esc(r.species)}">${esc(r.species)}${r.accepted ? " ✓" : ""}</td><td>${esc(r.len)}</td><td>${esc(r.mass)}</td><td>${r.frames}</td></tr>`).join("") + `</tbody></table>`;
    box.querySelectorAll("tr[data-i]").forEach(row => {
      row.tabIndex = 0;
      row.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); row.click(); }
      });
      row.addEventListener("click", () => {
      const i = Number(row.dataset.i), t = row.dataset.t;
      if (S.kind === "video" && S.entities[i]) {
        const tr = S.entities[i];
        if (tr.best && tr.best.box) {
          if (t !== "") { S.display = null; video.currentTime = Number(t); drawFrame(); }
          S.dets = [tr.best.box]; S.selected = 0; drawOverlay(); renderSelected(); renderGate();
        }
      } else if (S.dets[i]) { S.selected = i; drawOverlay(); renderSelected(); renderGate(); }
      });
    });
  }

  function renderSummary() {
    const body = $("#uw-summary"), badge = $("#uw-summary-badge");
    if (S.summary) {
      const s = S.summary;
      badge.textContent = s.status === "complete" ? "COMPLETE" : s.status === "partial" ? "PARTIAL" : "—";
      badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${s.status === "complete" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : s.status === "partial" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-slate-100 text-slate-500 border-slate-200"}`;
      body.innerHTML = kv("采样帧 / 已发现实体", `${s.frames} / ${s.observedEntityCount}`) + kv("已确认身份", String(s.confirmedIdentityCount)) + kv("有效 / 实验性 / 待确认", `${s.validWeightCount} / ${s.experimentalWeightCount} / ${s.pendingWeightCount}`) + kv("tentative 估值", s.tentativeEstimateCount ? s.tentativeEstimateCount + " 个（不计入汇总）" : "无") + kv("已合并/排除轨迹片段", String(s.excludedTrackletCount)) + kv("已发现个体有效估重比例", s.observedWeightCoverage == null ? "—" : pct(s.observedWeightCoverage)) + kv("有效重量小计", s.validSubtotalG == null ? "待确认" : fmt(s.validSubtotalG, 0) + " g") + kv("实验性重量小计（不计入总数）", s.experimentalSubtotalG == null ? "—" : fmt(s.experimentalSubtotalG, 0) + " g") + kv("完整批次总重量", s.completeTotalG == null ? "待确认" : fmt(s.completeTotalG, 0) + " g") + (s.completeReasons && s.completeReasons.length ? kv("未完整原因", s.completeReasons.join(", ")) : "") + (Object.keys(s.pendingReasons || {}).length ? kv("待确认原因", Object.entries(s.pendingReasons).map(([k, v]) => k + "×" + v).join(", ")) : "") + `<p class="text-[10px] text-slate-400 leading-snug">每个个体只汇总一次；tentative 估值可查看但不进入正式汇总；被拦截、无尺度、未识别或无可适用模型的个体保留待确认，不按 0。没有实称真值时这不是准确率。</p>`;
      renderEntityTable();
      return;
    }
    badge.textContent = "—"; badge.className = "px-2 py-1 rounded text-[10px] font-mono bg-slate-100 border border-slate-200 text-slate-500";
    body.innerHTML = `<p class="text-slate-400 text-[11px]">尚未分析。</p>`;
    renderEntityTable();
  }

  function renderTimeline() {
    const cont = $("#uw-timeline"); cont.innerHTML = "";
    const items = S.sample.length ? S.sample : S.dets.map(d => ({ t: video.currentTime || 0, n: 1, valid: d._blocked ? 0 : 1 }));
    const n = Math.max(1, items.length);
    cont.style.gridTemplateColumns = `repeat(${Math.min(20, n)}, minmax(0,1fr))`;
    items.forEach((it, i) => {
      const v = it.valid != null ? it.valid : it.n;
      const b = document.createElement("button"); b.type = "button";
      b.className = "w-full rounded-sm"; b.style.height = (it.n === 0 ? 22 : 25 + Math.min(1, v / Math.max(1, it.n)) * 75) + "%";
      b.style.background = it.n === 0 ? "#fb7185" : (v === 0 ? "#f59e0b" : "#38bdf8");
      b.title = `t=${fmt(it.t, 2)} s · ${it.n} 检测 · ${v} 有效`;
      b.addEventListener("click", () => {
        if (S.frames[i]) { setDisplayFrame(i); drawOverlay(); renderSelected(); renderGate(); }
        else { video.currentTime = it.t || 0; drawFrame(); }
      });
      cont.appendChild(b);
    });
    $("#uw-tl-badge").textContent = S.sample.length ? `${S.sample.length} 采样帧` : S.dets.length ? "当前帧" : "—";
  }

  async function detectCurrent() {
    if (S.busy || !S.file) return;
    const tok = ++S.task; S.busy = true; status("加载模型 / 检测…");
    try {
      const ok = await ensurePipeline();
      if (tok !== S.task) return;
      if (!ok) { status("检测模型失败：" + S.pipelineError); return; }
      drawFrame();
      const snap = snapshotCanvas();
      const dets = await window.FishCore.detectOnCanvas(canvas);
      if (tok !== S.task) return;
      for (const d of dets) d._t = video.currentTime || 0;
      const scale = await getScale(snap);
      for (let i = 0; i < dets.length; i++) measureDetection(dets[i], i, dets, scale);
      S.dets = dets; S.selected = dets.length ? 0 : -1;
      // Current-frame detection is a second view of the same run; it must not
      // delete the whole-video entity ledger or its export.
      S.currentFrameDets = dets;
      S.display = { canvas: snap, dets, t: video.currentTime || 0 };
      if (dets.length) await classifyAll(snap, dets, tok);
      if (tok !== S.task) return;
      S.analyzed = false;
      recomputeSummary();
      status(`当前帧：${dets.length} 条检测` + (S.classifierError ? "；分类模型不可用：" + S.classifierError : ""));
      drawOverlay(); renderSelected(); renderGate(); renderSummary(); renderTimeline();
      setExportEnabled(dets.length > 0);
    } catch (e) { console.error(e); status("检测失败：" + e.message); }
    finally { if (tok === S.task) S.busy = false; }
  }

  async function classifyAll(snap, dets, tok) {
    if (!dets.length || S.classifierError) return;
    $("#uw-species-status").textContent = "自动分类…";
    for (const d of dets) {
      if (tok !== S.task) return;
      try {
        const probs = await window.FishCore.classifyCrop(snap, d);
        d._probs = probs; d._sp = window.FishCore.speciesDecision(probs);
        d._fdwe = probs && probs.logits ? fdweFromLogits(probs.logits, bboxDimsFor(d)) : null;
        d._fishvis = probs && probs.logits ? fishvisFromLogits(probs.logits) : null;
        if (d._fishvis && probs) d._fishvis.topK = probs;
        d._domain = domain();
        d._speciesDecision = window.FishSpeciesDecision ? window.FishSpeciesDecision.decide({
          domain: domain(), override: d._override || null,
          general: d._sp, fdwe: d._fdwe, fishvis: d._fishvis
        }) : null;
      } catch (e) { d._sp = null; S.classifierError = e.message || String(e); }
    }
    if (S.classifierError) $("#uw-species-status").textContent = `分类失败：${S.classifierError}`;
    else {
      const scope = domain() === "fishvis" ? "FishVIS 目标域头" : domain() === "fdwe" ? "FDWE 线性头" : "通用分类";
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

  async function analyzeVideo(rangeStart = null, rangeEnd = null) {
    if (S.busy || !S.file) return;
    if (S.kind !== "video") { await detectCurrent(); return; }
    const tok = ++S.task;
    const nowMs = () => ((window.performance && performance.now) ? performance.now() : Date.now());
    const timing = { modelLoadMs: 0, decodeMs: 0, detectMs: 0, scaleMs: 0, trackMs: 0, classifyMs: 0, segmentMs: 0, measureMs: 0, aggregateMs: 0 };
    async function timed(key, fn) { const t = nowMs(); const v = await fn(); timing[key] += nowMs() - t; return v; }
    S.busy = true; S.summary = null; S.entities = []; S.frames = []; S.sample = []; S.timeline = []; S.analyzed = false; S.run = null;
    S.rejectedFrames = []; S.timeOffset = 0; S.analysisComplete = false;
    try {
      const loadT = nowMs();
      const ok = await ensurePipeline();
      timing.modelLoadMs += nowMs() - loadT;
      if (tok !== S.task) return;
      if (!ok) { status("检测模型失败：" + S.pipelineError); return; }
      const startedAt = new Date().toISOString(), t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      const fullDur = video.duration || 1;
      const hasStart = rangeStart !== null && rangeStart !== undefined && rangeStart !== "";
      const hasEnd = rangeEnd !== null && rangeEnd !== undefined && rangeEnd !== "";
      const a = Math.max(0, Math.min(hasStart && Number.isFinite(Number(rangeStart)) ? Number(rangeStart) : 0, fullDur));
      const b = Math.max(a + 0.04, Math.min(hasEnd && Number.isFinite(Number(rangeEnd)) ? Number(rangeEnd) : fullDur, fullDur));
      const dur = b - a;
      const plan = planFrameTimes(dur, a);
      const runId = "run-" + Date.now().toString(36);
      const prof = captureProfile();
      const tracks = []; let nextId = 1;
      const fixedView = domain() === "fishvis" && !!(window.FISHFISH_FISHVIS_LENGTH && window.FISHFISH_FISHVIS_LENGTH.mm_per_feret_px);
      let lastDets = [], lastFrameCanvas = null, lastT = 0, processed = 0;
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
        const snap = snapshotCanvas();
        const elapsed = (((window.performance && performance.now) ? performance.now() : Date.now()) - t0) / 1000;
        const eta = k > 0 ? elapsed / k * (plan.times.length - k) : null;
        status(`整段分析 ${k + 1}/${plan.times.length}（t=${fmt(t, 1)} s，${fmt(plan.fps, 1)} fps 采样）` + (eta != null ? ` · 预计剩余 ${Math.ceil(eta)} s` : "…"));
        const masksNeeded = !fixedView && $("#uw-scale-mode").value !== "none";
        const dets = await timed("detectMs", () => masksNeeded ? window.FishCore.detectOnCanvas(canvas) : window.FishCore.detectBoxesOnCanvas(canvas));
        if (tok !== S.task) return;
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
        S.frames.push({ t, n: dets.length, valid: validCount });
        S.sample.push({ t, n: dets.length, valid: validCount });
        S.timeline.push({ t, n: dets.length, valid: validCount });
        lastDets = dets; lastFrameCanvas = snap; lastT = t; processed++;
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
      for (const tr of tracks) {
        if (tok !== S.task) return;
        if (!tr.best || !tr.best.canvas || S.classifierError) continue;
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
          let res = finalize();
          if ((!res.decision || !res.decision.accepted) && picks.length > 3) {
            await addPicks(picks.slice(3));
            res = finalize();
          }
          tr.sp = res.sp; tr.fdwe = res.fdwe; tr.fishvis = res.fishvis;
          tr.speciesFrameTimes = agg.usedT.slice();
          tr.best.box._fdwe = tr.fdwe; tr.best.box._fishvis = tr.fishvis;
          tr.speciesDecision = res.decision;
          tr.best.box._speciesDecision = tr.speciesDecision;
        } catch (e) { tr.sp = null; S.classifierError = e.message || String(e); }
      }

      // Fixed-view measurement runs after classification: one representative
      // frame for every entity, plus two more spaced frames only when the
      // species was accepted (a pending entity cannot contribute a weight, so
      // extra segmentation there adds latency without adding output).
      if (fixedView) {
        for (const tr of tracks) {
          if (tok !== S.task) return;
          if (!tr.best || !tr.best.box) continue;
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
      // A full batch requires the requested analysis range to have been fully
      // decoded and processed; a partial range can never yield a complete total.
      const analysisComplete = processed === plan.times.length && a <= 0.01 && b >= fullDur - 0.05;
      S.analysisComplete = analysisComplete;
      S.timeOffset = a;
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
        rangeSec: [a, b], timeOffsetSec: a, fullVideoDurationSec: fullDur,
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
      S.summary = computeSummaryFromResults(S.entities.map(tr => tr.result), S.sample.length, false, { analysisComplete });
      timing.aggregateMs += nowMs() - aggT;
      // Restore the displayed frame to the last analysed frame; no stale overlay from a classification seek.
      if (S.frames.length) { S.display = null; S.dets = lastDets; S.selected = lastDets.length ? 0 : -1; await seekVideo(lastT); drawOverlay(); }
      S.analyzed = true;
      if (S.classifierError) $("#uw-species-status").textContent = `分类失败：${S.classifierError}`;
      else {
        const scope = domain() === "fishvis" ? "FishVIS 目标域头" : domain() === "fdwe" ? "FDWE 线性头" : "通用分类";
        $("#uw-species-status").textContent = speciesStatusFor(S.entities, scope);
      }
      const ledger = S.summary || {};
      status(`整段完成：已发现 ${ledger.observedEntityCount} · 已确认 ${ledger.confirmedIdentityCount} · 有效估重 ${ledger.validWeightCount} · 实验性 ${ledger.experimentalWeightCount} · 待确认 ${ledger.pendingEntityCount}；处理 ${processed}/${plan.times.length} 帧（${fmt(plan.fps, 1)} fps）` + (S.classifierError ? "；分类模型不可用：" + S.classifierError : ""));
      drawOverlay(); renderSelected(); renderGate(); renderSummary(); renderTimeline();
      setExportEnabled(S.entities.length > 0);
    } catch (e) { console.error(e); status("整段分析失败：" + e.message); }
    finally { if (tok === S.task) S.busy = false; }
  }

  function remeasureDets() {
    for (const d of S.dets) {
      const idx = d._detIndex != null ? d._detIndex : S.dets.indexOf(d);
      const dets = d._frameDets || S.dets;
      d._q = qualityFor(d, idx, dets);
      d._blocked = d._q.some(x => x.level === "block");
      d._m = window.FishCore.measure(d, S.scale || null);
      d._cal = makeCalibration(S.scale);
    }
  }

  // A user calibration change creates a new calibration version and rebinds
  // every observation captured under this fixed camera, then recomputes the
  // affected lengths, masses and the total in one place.
  function rebindObservations() {
    const cal = makeCalibration(S.scale);
    for (const tr of S.entities) {
      for (const o of tr.observations) o.calibration = cal;
      tr.calibration = cal;
      recomputeEntity(tr);
    }
  }

  async function onScaleModeChange() {
    const m = $("#uw-scale-mode").value;
    $("#uw-aruco-box").classList.toggle("hidden", m !== "aruco");
    $("#uw-manual-box").classList.toggle("hidden", m !== "manual");
    S.scale = null; S.scaleSource = m === "none" ? null : m; S.manual = [];
    S.calibVersion++;
    $("#uw-scale-info").textContent = m === "none" ? "无尺度：只输出像素体长；重量待确认。" : m === "aruco" ? "填写标定卡实际边长后检测。" : "点两个点并填写实际长度。";
    if (S.analyzed || S.dets.length) {
      if (m === "aruco") { const snap = S.display && S.display.canvas ? S.display.canvas : snapshotCanvas(); await getScale(snap); }
      remeasureDets();
      rebindObservations();
      recomputeSummary(); drawOverlay(); renderSelected(); renderGate(); renderSummary();
    }
  }

  async function onScaleParamChange() {
    S.calibVersion++;
    S.scale = null; S.scaleSource = null;
    const m = $("#uw-scale-mode").value;
    if (m === "aruco") { const snap = S.display && S.display.canvas ? S.display.canvas : snapshotCanvas(); await getScale(snap); }
    if (m === "manual" && S.manual.length === 2) {
      const mm = Number($("#uw-mm").value);
      const dx = (S.manual[0][0] - S.manual[1][0]) * canvas.width, dy = (S.manual[0][1] - S.manual[1][1]) * canvas.height;
      const px = Math.hypot(dx, dy);
      S.scale = px > 8 && mm > 0 ? { mmPerPx: mm / px, source: "manual", version: S.calibVersion } : null;
      if (S.scale) S.scaleSource = "manual";
    }
    remeasureDets();
    rebindObservations();
    recomputeSummary(); drawOverlay(); renderSelected(); renderGate(); renderSummary();
  }

  const domEl = $("#uw-domain");
  if (domEl) domEl.addEventListener("change", () => {
    const info = $("#uw-domain-info");
    if (info) info.textContent = domEl.value === "fdwe" ? "FDWE 固定机位模式：使用 FDWE train+val 线性头直接估重；仅限同域传送带俯拍，其他场景请切回通用。"
      : domEl.value === "fishvis" ? "FishVIS 目标域：在 Fishial 639 维 logits 上使用 R5 鱼种头；自动确认精度未达 95%，输出仅作候选。"
      : domEl.value === "rockfish" ? "Rockfish BY：已核验物种长重（Sebastes melanops/flavidus），需真实尺度或标定卡；俯拍检测器尚未达标。"
      : "通用场景：鱼种需通过支持矩阵；绝对重量需要物理尺度与适用长重公式。";
    const now = profileRecord().profileId;
    if (S.analyzed && S.lastProfileId && S.lastProfileId !== now) {
      // The user has declared a different capture setup: old fixed-view
      // lengths and every derived mass/total are invalid for the new profile.
      for (const tr of S.entities) {
        tr.invalidated = { from: S.lastProfileId, to: now, reason: "capture_profile_changed", atSec: null };
        for (const o of tr.observations || []) o.profile = rawProfile();
      }
      status(`拍摄配置已从 ${S.lastProfileId} 切换到 ${now}：旧尺度与派生结果已失效并重算。`);
    }
    recomputeSummary(); S.lastProfileId = now; drawOverlay(); renderSelected(); renderGate(); renderSummary();
  });

  const tiledEl = $("#uw-tiled");
  if (tiledEl) tiledEl.addEventListener("change", () => {
    if (window.FishCore && window.FishCore.setTiled) window.FishCore.setTiled(tiledEl.checked);
    status(tiledEl.checked ? "已启用 3×3 分块检测（适合小目标，耗时约 9 倍）" : "已关闭分块检测");
  });

  // events
  $("#uw-file").addEventListener("change", e => { const f = e.target.files[0]; if (f) loadFile(f); });
  $("#uw-detect").addEventListener("click", detectCurrent);
  $("#uw-analyze").addEventListener("click", () => analyzeVideo(0, video.duration || null));
  const rangeBtn = $("#uw-analyze-range");
  if (rangeBtn) rangeBtn.addEventListener("click", () => {
    const a = Number($("#uw-range-start").value || 0);
    const bEl = $("#uw-range-end"); const b = bEl && bEl.value !== "" ? Number(bEl.value) : (video.duration || null);
    analyzeVideo(a, b);
  });
  $("#uw-play").addEventListener("click", () => { if (S.kind !== "video") return; if (video.paused) video.play(); else video.pause(); });
  video.addEventListener("play", () => { S.playing = true; $("#uw-play").textContent = "❚❚"; S.display = null; S.dets = []; drawLoop(); });
  video.addEventListener("pause", () => { S.playing = false; $("#uw-play").textContent = "▶"; drawFrame(); });
  video.addEventListener("timeupdate", () => { $("#uw-time").textContent = fmt(video.currentTime, 2) + " s"; $("#uw-scrub").value = String(Math.round(video.currentTime / (video.duration || 1) * 1000)); if (!S.playing) drawFrame(); });
  $("#uw-scrub").addEventListener("input", () => { if (S.kind !== "video") return; video.pause(); S.display = null; video.currentTime = Number($("#uw-scrub").value) / 1000 * (video.duration || 1); drawFrame(); });
  function drawLoop() { if (!S.playing) return; drawFrame(); requestAnimationFrame(drawLoop); }

  $("#uw-scale-mode").addEventListener("change", onScaleModeChange);
  $("#uw-marker").addEventListener("input", onScaleParamChange);
  $("#uw-marker").addEventListener("change", onScaleParamChange);
  $("#uw-mm").addEventListener("input", onScaleParamChange);
  $("#uw-mm").addEventListener("change", onScaleParamChange);
  $("#uw-manual-start").addEventListener("click", () => { S.manual = []; S.scale = null; S.calibVersion++; $("#uw-manual-info").textContent = "点击起点…"; drawOverlay(); });
  canvas.addEventListener("click", e => {
    if ($("#uw-scale-mode").value === "manual" && S.manual.length < 2) {
      const r = canvas.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      S.manual.push([x, y]);
      if (S.manual.length === 1) $("#uw-manual-info").textContent = "再点击终点…";
      if (S.manual.length === 2) {
        const mm = Number($("#uw-mm").value); const dx = (S.manual[0][0] - S.manual[1][0]) * canvas.width, dy = (S.manual[0][1] - S.manual[1][1]) * canvas.height;
        const px = Math.hypot(dx, dy); S.calibVersion++;
        S.scale = px > 8 && mm > 0 ? { mmPerPx: mm / px, source: "manual", version: S.calibVersion } : null;
        S.scaleSource = S.scale ? "manual" : null;
        $("#uw-manual-info").textContent = S.scale ? `两点 ${fmt(px, 1)} px / ${fmt(mm, 1)} mm → ${fmt(S.scale.mmPerPx, 4)} mm/px；已使旧测量失效并重算。` : "两点太近或长度无效。";
        rebindObservations();
        recomputeSummary(); renderSelected(); renderGate(); renderSummary();
      }
      drawOverlay(); return;
    }
    const r = canvas.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width * canvas.width, y = (e.clientY - r.top) / r.height * canvas.height;
    let best = -1, bd = 1e9;
    S.dets.forEach((d, i) => { if (x >= d.x1 && x <= d.x2 && y >= d.y1 && y <= d.y2) { const c = Math.hypot(x - (d.x1 + d.x2) / 2, y - (d.y1 + d.y2) / 2); if (c < bd) { bd = c; best = i; } } });
    if (best >= 0) { S.selected = best; drawOverlay(); renderSelected(); renderGate(); }
  });

  function exportPayload() {
    const rawEnts = (S.kind === "video" && S.entities.length ? S.entities.map(tr => tr.result) : S.dets.map(d => resultFor(d)));
    const rec = profileRecord();
    const entities = rawEnts.map(e => {
      const ev = e.evidence || {};
      const dec = e.speciesDecision || null;
      const m = e.mass || {};
      return {
        ...e,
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
        ? { source: S.scale.source || S.scaleSource, mmPerPx: S.scale.mmPerPx || null, version: S.calibVersion, profileBinding: profileBindingKey(makeCalibration(S.scale)) }
        : { source: "none", version: S.calibVersion, profileBinding: profileBindingKey(null) },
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
    const ents = (S.kind === "video" && S.entities.length ? S.entities.map(tr => tr.result) : S.dets.map(d => resultFor(d)));
    const rows = [["entity_id", "scientific_name", "species_decision", "species_score", "species_source", "species_reason", "detection_valid", "identity_status", "length_mm", "length_definition", "length_status", "calibration_revision", "mass_g", "mass_status", "mass_method", "mass_lo90", "mass_hi90", "interval_method", "interval_coverage", "reasons", "best_frame_time", "valid_frame_times", "rejected_frames", "profile_id", "time_offset_s", "superseded_by"]];
    for (const e of ents) {
      const dec = e.speciesDecision || {};
      const ev = e.evidence || {};
      const m = e.mass || {};
      const iv = m.interval || {};
      rows.push([e.entityId || "", e.species && e.species.scientificName || "", e.species ? e.species.decision : "", e.species && e.species.score == null ? "" : (e.species ? e.species.score : ""), dec.source || "", dec.reason || "", e.detectionValid === false ? "false" : "true", e.identityStatus || "", e.length && e.length.mm != null ? e.length.mm : "", e.length ? e.length.definition : "", e.length ? e.length.status : "", e.length && e.length.calibrationRevision != null ? e.length.calibrationRevision : "", m.g == null ? "" : m.g, m.status || "", m.method || "", m.lo == null ? "" : m.lo, m.hi == null ? "" : m.hi, iv.method || "", iv.nominalCoverage == null ? "" : iv.nominalCoverage, (m.reasons || []).join("|"), ev.bestFrameTime == null ? "" : ev.bestFrameTime, (ev.validFrameTimes || []).join("|"), (ev.rejectedFrames || []).map(x => x.t + ":" + x.reason).join("|"), e.length ? e.length.profileId : profileRecord().profileId, ev.timeOffsetSec == null ? "" : ev.timeOffsetSec, e.supersededBy || ""]);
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
    summary() { return S.summary; },
    async loadFromUrl(url, name) {
      sampleRequest?.abort();
      const request = new AbortController();
      sampleRequest = request;
      status("Loading sample…");
      try {
        const response = await fetch(url, { signal: request.signal });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const blob = await response.blob();
        if (sampleRequest !== request) return;
        sampleRequest = null;
        const file = new File([blob], name || url.split("/").pop(), { type: blob.type });
        await loadFile(file);
        return S.file === file && S.kind === "video";
      } catch (error) {
        if (request.signal.aborted) return;
        sampleRequest = null;
        status(`Sample could not load (${error.message}). Select it again or choose a local file.`);
      }
    }
  };

  const returnTask = new URLSearchParams(location.search).get("from");
  if (new URLSearchParams(location.search).has("examples")) {
    document.title = "FishLedger · Example videos";
    $(".uploadHeading h1").textContent = "Choose a video";
    status("4 videos available");
    $("#uw-empty").textContent = "Pick a video above to see it here.";
    $(".inputPanel h2").textContent = "Or use your own file";
    $(".uploadHeading p").textContent = "Pick a clip to play it or find fish at any moment. No upload needed.";
  }
  for (const choice of document.querySelectorAll("[data-clip]")) {
    choice.onclick = async () => {
      const label = choice.querySelector("span").textContent.split(" ·")[0];
      if (!await window.FishUploadWorkbench.loadFromUrl(choice.dataset.clip)) return;
      choice.setAttribute("aria-pressed", "true");
      $("#uw-title").textContent = label;
      $("#clipNote").hidden = false;
      $("#clipNote").textContent = "Press play or pick a moment, then find fish. A detection counts a sighting, not a unique fish.";
      $("#uw-detect").focus({preventScroll:true});
      $(".mediaCard").scrollIntoView({block:"start", behavior:"instant"});
    };
  }
  const taskLabels = { fishvis: "Measure fish", fdwe: "Estimate weight", griidc: "Count fish" };
  if (Object.hasOwn(taskLabels, returnTask)) {
    $("#uw-return").href = "index.html#" + returnTask;
    $("#uw-return").textContent = "Return to " + taskLabels[returnTask];
  }
  initSpecies();
})();
