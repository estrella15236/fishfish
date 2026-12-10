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
  const S = {
    file: null, kind: null, img: null, dets: [], selected: -1,
    scale: null, scaleSource: null, calibVersion: 0, manual: [],
    entities: [], sample: [], busy: false, playing: false, summary: null,
    task: 0, display: null, lastFrameT: 0, frames: [], timeline: [],
    classifierError: null, pipelineError: null, analyzed: false, speciesStatus: "",
    run: null, openObs: 0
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
  function captureProfile() {
    const p = window.FISHFISH_CAPTURE_PROFILES;
    return p && p[domain()] ? p[domain()] : null;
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
      const sig = (heads.interval && heads.interval.q90Log != null) ? heads.interval.q90Log : (heads.weightHead.sigmaLog || 0.22);
      mass = { g: W, lo: W * Math.exp(-1.645 * sig), hi: W * Math.exp(1.645 * sig), status: accepted ? "valid" : "unavailable", method: "direct_regression", modelVersion: heads.modelVersion, domain: heads.domain, reasons: accepted ? [] : ["species_below_threshold"] };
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
        return { name: "Gadus morhua", commonName: "Atlantic cod", prob: pc, accepted: true,
                 threshold: cr.threshold, modelVersion: cr.modelVersion, rechecker: "cod" };
      }
      if (common === "Atlantic cod") {
        return { name: "Gadus morhua", commonName: "Atlantic cod", prob: pc, accepted: false,
                 threshold: cr.threshold, modelVersion: cr.modelVersion, rechecker: "cod_rejected" };
      }
      // Haddock candidate that the binary says is not cod: fall through to
      // the normal Haddock threshold, not an automatic accept.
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
    sel.addEventListener("change", () => {
      const sci = sel.value || null;
      const d = current();
      if (d) {
        if (d._tr) d._tr.override = sci;
        else d._override = sci;
        if (d._tr) recomputeEntity(d._tr);
        else { /* image entity */ }
        recomputeSummary();
        drawOverlay(); renderSelected(); renderGate(); renderSummary();
      }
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
      if (S.kind !== "video" || !video.duration) { resolve(); return; }
      const target = Math.min(Math.max(0, t), Math.max(0, video.duration - 0.02));
      if (Math.abs(video.currentTime - target) < 1e-3 && video.readyState >= 2) { resolve(); return; }
      let done = false;
      const finish = () => { if (done) return; done = true; video.removeEventListener("seeked", finish); resolve(); };
      video.addEventListener("seeked", finish);
      video.currentTime = target;
      setTimeout(finish, 800);
    });
  }

  function loadFile(file) {
    cancelTask();
    S.file = file; S.dets = []; S.selected = -1; S.scale = null; S.scaleSource = null;
    S.manual = []; S.entities = []; S.sample = []; S.summary = null; S.frames = [];
    S.display = null; S.analyzed = false; S.classifierError = null; S.pipelineError = null;
    S.calibVersion++;
    setExportEnabled(false);
    $("#uw-file-badge").classList.remove("hidden"); $("#uw-file-badge").textContent = file.name;
    $("#uw-empty").classList.add("hidden");
    $("#uw-species").value = "";
    const isVideo = file.type.startsWith("video/");
    S.kind = isVideo ? "video" : "image";
    $("#uw-play").classList.toggle("opacity-40", !isVideo);
    const loaded = (async () => {
      if (isVideo) {
        video.src = URL.createObjectURL(file); video.load();
        await new Promise(res => { video.onloadedmetadata = res; video.onerror = res; setTimeout(res, 4000); });
        canvas.width = video.videoWidth || 1280; canvas.height = video.videoHeight || 720;
        const ar = canvas.width / Math.max(1, canvas.height);
        if (Math.abs(ar - 678/542) < 0.01 && Math.abs((video.duration || 0) - 10) < 3) {
          const dom = $("#uw-domain");
          if (dom && dom.value === "general") { dom.value = "fishvis"; dom.dispatchEvent(new Event("change")); }
        }
        $("#uw-title").textContent = file.name; $("#uw-scale-label").textContent = `${canvas.width}×${canvas.height} · ${fmt(video.duration, 1)} s`;
        await seekVideo(0.01); drawFrame();
        status("已载入视频 · 整段分析会按时间采样并输出逐实体结果");
      } else {
        S.img = new Image(); S.img.src = URL.createObjectURL(file);
        await new Promise(res => { S.img.onload = res; S.img.onerror = res; });
        canvas.width = S.img.naturalWidth; canvas.height = S.img.naturalHeight;
        $("#uw-title").textContent = file.name; $("#uw-scale-label").textContent = `${canvas.width}×${canvas.height}`;
        drawFrame(); status("已载入图片 · 检测当前帧");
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

  function fixedViewLengthMm(m) {
    if (domain() !== "fishvis") return null;
    const h = window.FISHFISH_FISHVIS_LENGTH;
    if (!h || !m || !(m.lenPx > 0) || !(h.mm_per_feret_px > 0)) return null;
    return m.lenPx * h.mm_per_feret_px;
  }

  function applyFixedViewLength(m) {
    if (!m) return m;
    if (m.lenMm == null) {
      const fx = fixedViewLengthMm(m);
      if (fx != null) { m.lenMm = fx; m.lengthSource = "fixed_view_model"; }
    }
    return m;
  }

  function measureDetection(d, idx, dets, scale) {
    d._q = qualityFor(d, idx, dets);
    d._blocked = d._q.some(x => x.level === "block");
    d._cal = makeCalibration(scale);
    d._m = d.mask ? applyFixedViewLength(window.FishCore.measure(d, scale || null)) : { lenPx: null, lenMm: null, method: "bbox-only", flags: [] };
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

  function speciesFor(d) {
    if (d._tr && d._tr.override) return { name: d._tr.override, accepted: true, manual: true, top: null, scoreMeaning: "human_override", modelVersion: "human" };
    if (d._override) return { name: d._override, accepted: true, manual: true, top: null, scoreMeaning: "human_override", modelVersion: "human" };
    if (domain() === "fdwe") {
      const fd = (d._tr && d._tr.fdwe) || d._fdwe;
      if (fd) return { name: fd.species, prob: fd.prob, accepted: !!fd.accepted, manual: false, fdwe: true, top: null, scoreMeaning: "fdwe_linear_head", modelVersion: fd.modelVersion, zh: fd.zh };
    }
    if (domain() === "fishvis") {
      const fv = (d._tr && d._tr.fishvis) || d._fishvis;
      if (fv) return { name: fv.name, zh: fv.commonName, prob: fv.prob, accepted: !!fv.accepted, manual: false, fishvis: true, top: null, scoreMeaning: "fishvis_head", modelVersion: fv.modelVersion };
    }
    return d._sp || (d._tr && d._tr.sp) || null;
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
    return {
      W, lo: W * Math.exp(-1.645 * sig), hi: W * Math.exp(1.645 * sig),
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
    if (sp && sp.fdwe && fd && domain() === "fdwe") {
      if (!fd.accepted) return { g: null, status: "unavailable", method: "none", reasons: ["species_below_threshold"], species: sp };
      const m = fd.mass || {};
      return { g: m.g, lo: m.lo, hi: m.hi, status: "valid", method: "direct_regression", modelVersion: m.modelVersion, domain: m.domain, reasons: [] };
    }
    const lenMm = d._m && d._m.lenMm != null ? d._m.lenMm : null;
    const lw = sp && sp.name ? ((window.FISHFISH_LWR || []).find(x => x.sci === sp.name) || null) : null;
    const lenDef = lengthDefinition(d);
    if (blocked) reasons.push("geometry_blocked");
    if (lenMm == null) reasons.push("no_physical_scale");
    if (lw && lenMm != null && !blocked) {
      const L = lenMm / 10;
      if (lw.lengthType && lenDef !== "unvalidated" && lw.lengthType !== lenDef) reasons.push("length_type_mismatch");
      if (lw.minCm != null && L < lw.minCm) reasons.push("length_below_formula_range");
      if (lw.maxCm != null && L > lw.maxCm) reasons.push("length_above_formula_range");
      if (!reasons.length) {
        const W = lw.a * Math.pow(L, lw.b);
        const sigmaLen = 0.05 + 0.02;
        const sig = Math.sqrt(Math.pow((lw.b || 3) * sigmaLen, 2) + Math.pow(lw.sigmaRes || 0.15, 2));
        return { g: W, lo: W * Math.exp(-1.645 * sig), hi: W * Math.exp(1.645 * sig), status: "valid", method: "length_weight", modelVersion: "LWR:" + (lw.src || "unknown"), lw, lengthDefinition: lenDef, reasons: [] };
      }
    }
    if (lenMm == null && !blocked) {
      const bbox = bboxDimsFor(d);
      const dm = directMass(sp, bbox);
      if (dm) return { g: dm.W, lo: dm.lo, hi: dm.hi, status: dm.accepted ? "valid" : "experimental", method: dm.method, modelVersion: dm.modelVersion, domain: dm.domain, captureProfileId: dm.captureProfileId, reasons: dm.accepted ? [] : ["profile_not_validated"] };
      reasons.push("no_weight_model");
    } else if (lw && lenMm != null && reasons.length) {
      // invalid length for the available formula: do not silently produce a number
    } else if (!lw && lenMm != null && !blocked) {
      const bbox = bboxDimsFor(d);
      const dm = directMass(sp, bbox);
      if (dm) return { g: dm.W, lo: dm.lo, hi: dm.hi, status: dm.accepted ? "valid" : "experimental", method: dm.method, modelVersion: dm.modelVersion, domain: dm.domain, captureProfileId: dm.captureProfileId, reasons: dm.accepted ? [] : ["profile_not_validated"] };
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
    const m = d._m || {};
    const mass = massFor(d);
    return {
      species: sp ? {
        scientificName: sp.name || null,
        source: sp.manual ? "human_override" : (sp.accepted ? "model" : "unknown"),
        decision: sp.accepted || sp.manual ? "accepted" : "review",
        score: sp.prob != null ? sp.prob : null,
        scoreMeaning: sp.scoreMeaning || "raw_softmax",
        modelVersion: sp.modelVersion || "unknown"
      } : { scientificName: null, source: "unknown", decision: "unknown", score: null, scoreMeaning: "raw_softmax", modelVersion: "unknown" },
      length: (() => {
        const cal = d._cal || makeCalibration(S.scale);
        return {
          mm: d._blocked ? null : (m.lenMm != null ? m.lenMm : null),
          definition: lengthDefinition(d),
          source: (m && m.lengthSource) || (cal ? cal.source : "none"),
          status: d._blocked ? "blocked" : (m.lenMm != null ? "valid" : "unavailable"),
          reason: d._blocked ? "geometry_blocked" : (m.lenMm != null ? null : "no_physical_scale"),
          calibrationId: cal ? cal.id : null,
          calibrationRevision: cal ? cal.revision : null
        };
      })(),
      detectionValid: !d._blocked,
      mass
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
    const statusText = d._blocked ? "BLOCKED" : (res.mass.status === "valid" || res.mass.status === "experimental") ? "PASS" : "PENDING";
    badge.textContent = statusText;
    badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${statusText === "PASS" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : statusText === "BLOCKED" ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-amber-50 text-amber-700 border-amber-200"}`;
    const sp = speciesFor(d);
    let html = `<div><div class="text-[10px] uppercase text-slate-400 font-semibold">检测 #${S.selected + 1}${d._tr ? " · 轨迹 #" + d._tr.id : ""}</div><div class="font-semibold text-slate-900 text-sm">${sp && sp.name ? esc(sp.name) : "鱼种未识别"}</div>${sp && sp.prob != null ? `<div class="text-[10px] text-slate-500">top-1 ${pct(sp.prob)} · top-2 ${pct(sp.top && sp.top[1] && sp.top[1].prob)}</div>` : ""}</div>`;
    html += kv("像素体长", d._m && d._m.lenPx != null ? fmt(d._m.lenPx, 1) + " px" : "—");
    html += kv("绝对体长", res.length.mm != null ? fmt(res.length.mm / 10, 2) + " cm（" + res.length.definition + "）" : (d._blocked ? "被质量门禁拦截" : "待确认（缺尺度）"));
    html += kv("估重", res.mass.g != null ? `${fmt(res.mass.g, 1)} g` : "待确认");
    if (res.mass.g != null) html += kv("90% 区间", `${fmt(res.mass.lo, 0)} – ${fmt(res.mass.hi, 0)} g`);
    const spText = sp ? (sp.manual ? "人工修正" : sp.fdwe ? (sp.accepted ? "FDWE 线性头自动接受" : "FDWE 候选，低于 0.8") : sp.accepted ? "自动接受（支持矩阵）" : "候选，未接受") : "未知";
    html += kv("鱼种状态", spText);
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

  function computeSummaryFromResults(results, frames, allowSingleTotal = false) {
    // One entity contributes at most one stable weight. Entities that already
    // ended or were superseded are not part of the current summary.
    const seen = new Set(), ents = [];
    for (const r of results) {
      const key = r.entityId || ("anon-" + ents.length);
      if (seen.has(key)) continue;
      seen.add(key);
      if (r.active === false || r.identityStatus === "ended") continue;
      ents.push(r);
    }
    const weighedResults = ents.filter(r => r.mass && (r.mass.status === "valid" || r.mass.status === "experimental") && r.mass.g != null);
    const weighed = weighedResults.length;
    const subtotal = weighed ? weighedResults.reduce((a, r) => a + r.mass.g, 0) : null;
    const allValid = ents.length > 0 && ents.every(r => r.mass && r.mass.status === "valid" && r.mass.g != null);
    const confirmed = ents.filter(r => !r.identityStatus || r.identityStatus === "confirmed" || r.identityStatus === "recovered").length;
    const reasons = {};
    for (const r of ents) for (const x of (r.mass && r.mass.reasons) || []) reasons[x] = (reasons[x] || 0) + 1;
    return {
      frames, entities: ents.length,
      observedEntityCount: ents.length,
      confirmedEntityCount: confirmed,
      weighedEntityCount: weighed,
      pendingEntityCount: ents.length - weighed,
      weighed, pending: ents.length - weighed,
      observedWeightCoverage: ents.length ? weighed / ents.length : null,
      subtotal, estimatedSubtotalG: subtotal,
      complete: (allValid && (frames > 1 || allowSingleTotal)) ? subtotal : null,
      estimatedTotalG: (allValid && (frames > 1 || allowSingleTotal)) ? subtotal : null,
      status: ents.length && allValid && (frames > 1 || allowSingleTotal) ? "complete" : ents.length ? "partial" : "empty",
      countSemantics: frames <= 1 ? "single_frame" : "visible_entities",
      pendingReasons: reasons
    };
  }

  function recomputeEntity(tr) {
    const lens = [], bws = [], bhs = [];
    let validObs = 0;
    const obs = tr.observations || [];
    for (const o of obs) {
      // Each observation is measured with the calibration it was captured
      // under, never with a later frame's S.scale.
      const measured = o.detValid ? applyFixedViewLength(window.FishCore.measure(o.d, o.calibration || null)) : null;
      o.lenMm = measured ? measured.lenMm : null;
      o.lenPx = measured ? measured.lenPx : null;
      o.lengthStatus = o.lenMm != null ? "valid" : (o.detValid ? "unavailable" : "blocked");
      o.lengthReason = o.lenMm != null ? null : (o.detValid ? "no_physical_scale" : "geometry_blocked");
      if (o.detValid) {
        validObs++;
        const bb = bboxDimsFor(o.d); if (bb) { bws.push(bb.w); bhs.push(bb.h); }
      }
      if (o.lenMm != null) lens.push(o.lenMm);
    }
    const lenMm = median(lens);
    tr.mms = lens;
    tr.blocked = obs.length - validObs;
    const detectionValid = validObs > 0;
    const bb = (bws.length && bhs.length)
      ? { w: median(bws), h: median(bhs), area: median(bws) * median(bhs) }
      : (tr.best ? bboxDimsFor(tr.best.box) : null);
    const bestDet = tr.best ? tr.best.box : null;
    const pseudo = {
      _m: { lenMm, lenPx: bestDet ? (bestDet.x2 - bestDet.x1) : null },
      _blocked: !detectionValid,           // geometry only; missing scale is separate
      _sp: tr.sp,
      _fdwe: tr.fdwe,
      _fishvis: tr.fishvis,
      _tr: tr,
      _pseudo: true,
      _lenDef: bestDet ? lengthDefinition(bestDet) : "unvalidated",
      _cal: tr.calibration || null,
      x1: 0, y1: 0, x2: bb ? bb.w : 0, y2: bb ? bb.h : 0
    };
    if (bb) { pseudo.x1 = 0; pseudo.y1 = 0; pseudo.x2 = bb.w; pseudo.y2 = bb.h; }
    const res = resultFor(pseudo);
    // A confirmed fish that leaves the frame is still one observed individual;
    // only never-confirmed tracks end as discarded.
    const identityStatus = tr.hits >= RUN.confirmHits ? "confirmed" : (tr.state === "ended" ? "ended" : "tentative");
    let lastCalObs = null;
    for (const o of obs) if (o.calibration) lastCalObs = o;
    tr.result = {
      runId: S.run ? S.run.runId : null,
      entityId: "E" + tr.id,
      trackletIds: tr.trackletIds.slice(),
      frames: obs.length,
      firstSeenSec: tr.firstT,
      lastSeenSec: tr.lastT,
      detectionValid,
      identityStatus,
      identityEvidence: { hits: tr.hits, tracklets: tr.trackletIds.length, missedFrames: tr.misses },
      species: res.species,
      length: {
        ...res.length, mm: lenMm,
        valueMm: lenMm,
        status: lenMm != null ? "valid" : (detectionValid ? "unavailable" : "blocked"),
        calibrationId: lastCalObs ? lastCalObs.calibration.id : null,
        calibrationRevision: lastCalObs ? lastCalObs.calibration.revision : null
      },
      mass: res.mass,
      measurements: lens,
      observations: obs.length,
      blockedFrames: tr.blocked,
      active: tr.state !== "ended"
    };
    return tr.result;
  }

  function recomputeSummary() {
    if (S.kind === "video" && S.entities.length) {
      const results = S.entities.map(tr => recomputeEntity(tr));
      S.summary = computeSummaryFromResults(results, S.sample.length);
      return S.summary;
    }
    if (S.dets.length) {
      const results = S.dets.map(d => resultFor(d));
      S.summary = computeSummaryFromResults(results, 1, S.kind === "image");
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
          mass: r.mass && r.mass.g != null ? r.mass.g.toFixed(1) + " g" : "—", frames: tr.hits, status: r.mass ? r.mass.status : "unavailable", t: tr.best ? tr.best.t : null });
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
    box.querySelectorAll("tr[data-i]").forEach(row => row.addEventListener("click", () => {
      const i = Number(row.dataset.i), t = row.dataset.t;
      if (S.kind === "video" && S.entities[i]) {
        const tr = S.entities[i];
        if (tr.best && tr.best.box) {
          if (t !== "") { S.display = null; video.currentTime = Number(t); drawFrame(); }
          S.dets = [tr.best.box]; S.selected = 0; drawOverlay(); renderSelected(); renderGate();
        }
      } else if (S.dets[i]) { S.selected = i; drawOverlay(); renderSelected(); renderGate(); }
    }));
  }

  function renderSummary() {
    const body = $("#uw-summary"), badge = $("#uw-summary-badge");
    if (S.summary) {
      const s = S.summary;
      badge.textContent = s.status === "complete" ? "COMPLETE" : s.status === "partial" ? "PARTIAL" : "—";
      badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${s.status === "complete" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : s.status === "partial" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-slate-100 text-slate-500 border-slate-200"}`;
      body.innerHTML = kv("采样帧 / 实体", `${s.frames} / ${s.entities}`) + kv("已确认 / 已估重 / 待确认", `${s.confirmedEntityCount != null ? s.confirmedEntityCount : "—"} / ${s.weighed} / ${s.pending}`) + kv("已发现个体估重比例", s.observedWeightCoverage == null ? "—" : pct(s.observedWeightCoverage)) + kv("已估算部分重量", s.subtotal == null ? "待确认" : fmt(s.subtotal, 0) + " g") + kv("完整批次总重量", s.complete == null ? "待确认" : fmt(s.complete, 0) + " g") + (Object.keys(s.pendingReasons || {}).length ? kv("待确认原因", Object.entries(s.pendingReasons).map(([k, v]) => k + "×" + v).join(", ")) : "") + `<p class="text-[10px] text-slate-400 leading-snug">每个实体只算一次；被拦截、无尺度、未识别或无可适用模型的实体保留待确认，不按 0。没有实称真值时这不是准确率。</p>`;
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
      const scale = await getScale(snap);
      for (let i = 0; i < dets.length; i++) measureDetection(dets[i], i, dets, scale);
      S.dets = dets; S.selected = dets.length ? 0 : -1;
      S.entities = []; S.sample = []; S.run = null;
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
      } catch (e) { d._sp = null; S.classifierError = e.message || String(e); }
    }
    if (S.classifierError) $("#uw-species-status").textContent = `分类失败：${S.classifierError}`;
    else if (domain() === "fdwe") {
      const fa = dets.filter(d => d._fdwe && d._fdwe.accepted).length;
      $("#uw-species-status").textContent = `FDWE 线性头：${fa}/${dets.length} 自动接受（阈值 0.8）；其余保留候选。`;
    } else {
      const acc = dets.filter(d => d._sp && d._sp.accepted).length;
      $("#uw-species-status").textContent = `自动分类完成：${acc}/${dets.length} 自动接受；候选保留并标未接受。`;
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

  async function analyzeVideo(rangeStart = null, rangeEnd = null) {
    if (S.busy || !S.file) return;
    if (S.kind !== "video") { await detectCurrent(); return; }
    const tok = ++S.task;
    S.busy = true; S.summary = null; S.entities = []; S.frames = []; S.sample = []; S.timeline = []; S.analyzed = false; S.run = null;
    try {
      const ok = await ensurePipeline();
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
        const t = plan.times[k];
        await seekVideo(t);
        if (tok !== S.task) return;
        drawFrame();
        const snap = snapshotCanvas();
        const elapsed = (((window.performance && performance.now) ? performance.now() : Date.now()) - t0) / 1000;
        const eta = k > 0 ? elapsed / k * (plan.times.length - k) : null;
        status(`整段分析 ${k + 1}/${plan.times.length}（t=${fmt(t, 1)} s，${fmt(plan.fps, 1)} fps 采样）` + (eta != null ? ` · 预计剩余 ${Math.ceil(eta)} s` : "…"));
        const masksNeeded = !fixedView && $("#uw-scale-mode").value !== "none";
        const dets = masksNeeded ? await window.FishCore.detectOnCanvas(canvas) : await window.FishCore.detectBoxesOnCanvas(canvas);
        if (tok !== S.task) return;
        const scale = await getScale(snap, { keepOnMiss: true });
        if (tok !== S.task) return;
        const cal = makeCalibration(scale);
        for (let i = 0; i < dets.length; i++) {
          measureDetection(dets[i], i, dets, scale);
          dets[i]._t = t; dets[i]._frameDets = dets; dets[i]._cal = cal;
        }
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
          tr.observations.push({ t, d, canvas: snap, detValid: !d._blocked, calibration: cal, lenMm: d._m ? d._m.lenMm : null, lenPx: d._m ? d._m.lenPx : null });
          if (!d._blocked && (!tr.best || (d.score || 0) > (tr.best.score || 0))) tr.best = { t, box: d, score: d.score, canvas: snap, frameIndex: k };
        }
        for (let di = 0; di < dets.length; di++) {
          if (pairs.some(p => p.di === di)) continue;
          const d = dets[di];
          const tr = { id: nextId, entityId: "E" + nextId, box: d, lastT: t, firstT: t, vel: [0, 0], hits: 1, misses: 0, trackletIds: [], observations: [], blocked: 0, best: null, sp: null, override: null, fdwe: null, state: "tentative", result: null, calibration: cal };
          nextId++;
          d._tr = tr;
          tr.observations.push({ t, d, canvas: snap, detValid: !d._blocked, calibration: cal, lenMm: d._m ? d._m.lenMm : null, lenPx: d._m ? d._m.lenPx : null });
          if (!d._blocked) tr.best = { t, box: d, score: d.score, canvas: snap, frameIndex: k };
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
      if (fixedView) {
        for (const tr of tracks) {
          if (tok !== S.task) return;
          if (!tr.best || !tr.best.box) continue;
          const d = tr.best.box;
          if (!d.mask && tr.best.canvas) {
            try {
              const seg = await window.FishCore.segmentFishial(d, tr.best.canvas, canvas.width, canvas.height);
              if (seg) Object.assign(d, seg);
            } catch (e) { console.warn("fixed-view segmentation failed", e); }
          }
          if (d.mask) {
            d._m = applyFixedViewLength(window.FishCore.measure(d, null));
            if (d._m) d._mm = d._m.lenMm;
          }
        }
      }

      window.__stage2State = S; window.__stage2Debug = { fixedView, tracks: tracks.map(tr => ({ id: tr.id, hits: tr.hits, best: !!tr.best, mask: !!(tr.best && tr.best.box && tr.best.box.mask), lenPx: tr.best && tr.best.box && tr.best.box._m ? tr.best.box._m.lenPx : null, lenMm: tr.best && tr.best.box && tr.best.box._m ? tr.best.box._m.lenMm : null })) };
      // Classification uses each entity's best-frame canvas; the video is never left on a classification seek.
      for (const tr of tracks) {
        if (tok !== S.task) return;
        if (!tr.best || !tr.best.canvas || S.classifierError) continue;
        try {
          // Multi-frame species aggregation: up to 5 valid observations spaced
          // >=0.5 s, average logits for FishVIS/FDWE and top-k for general.
          const cands = tr.observations.filter(o => o.canvas && o.detValid).sort((a, b) => a.t - b.t);
          const picks = []; let last = -1e9;
          for (const o of cands) { if (o.t - last >= 0.5) { picks.push(o); last = o.t; } if (picks.length >= 5) break; }
          if (!picks.length && tr.best && tr.best.canvas) picks.push({ canvas: tr.best.canvas, d: tr.best.box, t: tr.best.t });
          let logitSum = null, logitN = 0, topAgg = new Map(), topN = 0, codPs = [];
          for (const o of picks) {
            const probs = await window.FishCore.classifyCrop(o.canvas, o.d);
            if (!probs) continue;
            if (probs.logits) {
              if (!logitSum) logitSum = new Float64Array(probs.logits.length);
              for (let j = 0; j < probs.logits.length; j++) logitSum[j] += probs.logits[j];
              logitN++;
              const cp = codProbFromLogits(probs.logits); if (cp != null) codPs.push(cp);
            }
            for (const x of probs) topAgg.set(x.name, (topAgg.get(x.name) || 0) + x.prob);
            topN++;
          }
          let probs = null;
          if (topN) probs = [...topAgg.entries()].map(([name, prob]) => ({ name, prob: prob / topN })).sort((a, b) => b.prob - a.prob).slice(0, 5);
          if (logitN) probs = probs || [];
          if (logitN && probs) probs.logits = Array.from(logitSum, v => v / logitN);
          tr.sp = window.FishCore.speciesDecision(probs);
          tr.fdwe = logitN ? fdweFromLogits(probs.logits, bboxDimsFor(tr.best.box)) : null;
          const codMed = codPs.length ? median(codPs) : null;
          tr.fishvis = logitN ? fishvisFromLogits(probs.logits, codMed) : null;
          tr.best.box._fdwe = tr.fdwe; tr.best.box._fishvis = tr.fishvis;
          if (tr.override) tr.sp = { name: tr.override, accepted: true, manual: true, top: null, scoreMeaning: "human_override", modelVersion: "human" };
        } catch (e) { tr.sp = null; S.classifierError = e.message || String(e); }
      }
      S.entities = tracks.filter(tr => tr.best && (tr.state !== "ended" || tr.hits >= RUN.confirmHits));
      for (const tr of S.entities) {
        tr.calibration = (tr.observations.find(o => o.calibration) || {}).calibration || null;
        recomputeEntity(tr);
      }
      S.summary = computeSummaryFromResults(S.entities.map(tr => tr.result), S.sample.length);
      S.run = {
        runId, sourceKey: `${S.file.name}|${S.file.size}|${S.file.lastModified || 0}`,
        pipelineVersion: "r5-upload-v1", policyVersion: RUN.policyVersion,
        captureProfileId: prof ? prof.id : null, modelDomain: domain(),
        originalFps: null, trackingFps: plan.fps, samplingPolicy: plan.policy,
        rangeSec: [a, b],
        framesPlanned: plan.times.length, framesProcessed: processed,
        startedAt, finishedAt: new Date().toISOString(),
        modelBundleVersion: (window.FISHFISH_MODEL_MANIFEST && window.FISHFISH_MODEL_MANIFEST.bundleVersion) || null,
        executionProvider: (window.FishCore.pipelineStatus && window.FishCore.pipelineStatus().executionProvider) || null
      };
      // Restore the displayed frame to the last analysed frame; no stale overlay from a classification seek.
      if (S.frames.length) { S.display = null; S.dets = lastDets; S.selected = lastDets.length ? 0 : -1; await seekVideo(lastT); drawOverlay(); }
      S.analyzed = true;
      if (S.classifierError) $("#uw-species-status").textContent = `分类失败：${S.classifierError}`;
      else if (domain() === "fdwe") {
        const fa = S.entities.filter(tr => tr.fdwe && tr.fdwe.accepted).length;
        $("#uw-species-status").textContent = `FDWE 线性头：${fa}/${S.entities.length} 自动接受（阈值 0.8）；其余保留候选。`;
      } else if (domain() === "fishvis") {
        const fa = S.entities.filter(tr => tr.fishvis && tr.fishvis.accepted).length;
        const h = window.FISHFISH_FISHVIS_HEAD;
        const gate = h && h.classThresholds ? "按类阈值（val precision≥95%）" : (h && h.acceptThreshold != null && h.acceptThreshold <= 1 ? `阈值 ${fmt(h.acceptThreshold, 2)}` : "验证集精度未达 95%，本轮不自动接受");
        $("#uw-species-status").textContent = `FishVIS 目标域头：${fa}/${S.entities.length} 自动接受（${gate}）；其余为候选。`;
      } else {
        const acc = S.entities.filter(tr => tr.sp && tr.sp.accepted).length;
        $("#uw-species-status").textContent = `自动分类完成：${acc}/${S.entities.length} 自动接受；其余保留候选/未接受。`;
      }
      const weighed = S.summary.weighed;
      status(`整段完成：${S.entities.length} 个实体，${weighed} 个可估重；处理 ${processed}/${plan.times.length} 帧（${fmt(plan.fps, 1)} fps）` + (S.classifierError ? "；分类模型不可用：" + S.classifierError : ""));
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
    recomputeSummary(); drawOverlay(); renderSelected(); renderGate(); renderSummary();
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
    const entities = rawEnts.map(e => ({
      ...e,
      trackIds: e.trackletIds || [],
      countSemantics: S.summary ? S.summary.countSemantics : "visible_entities",
      crossingTime: null,
      bestFrameTime: e.lastSeenSec != null ? e.lastSeenSec : null,
      validFrameTimes: e.measurements ? e.measurements.map((_, i) => i) : [],
      rejectedFrames: [],
      speciesTopK: e.species && e.species.scientificName ? [{ name: e.species.scientificName, prob: e.species.score }] : [],
      scientificName: e.species ? e.species.scientificName : null,
      measurement: {
        lengthPx: null,
        lengthMm: e.length ? e.length.mm : null,
        lengthType: e.length ? e.length.definition : null,
        lengthSource: e.length ? e.length.source : "none",
        modelId: e.mass ? e.mass.modelVersion : null,
        scaleQuality: e.length ? e.length.status : "unavailable",
        weightG: e.mass ? e.mass.g : null,
        weightMethod: e.mass ? e.mass.method : "none",
        coefficientSource: e.mass && e.mass.lw ? e.mass.lw.src : null,
        weightStatus: e.mass ? e.mass.status : "unavailable",
        includedInSubtotal: !!(e.mass && e.mass.g != null && (e.mass.status === "valid" || e.mass.status === "experimental")),
        reasons: e.mass && e.mass.reasons ? e.mass.reasons.slice() : []
      }
    }));
    const s = S.summary || {};
    return {
      schemaVersion: "3",
      exported: new Date().toISOString(),
      file: S.file && S.file.name, kind: S.kind,
      calibration: S.scale ? { source: S.scale.source || S.scaleSource, mmPerPx: S.scale.mmPerPx || null, version: S.calibVersion } : { source: "none", version: S.calibVersion },
      speciesStatus: { classifierError: S.classifierError, pipelineError: S.pipelineError, status: S.speciesStatus },
      run: {
        ...(S.run || {}),
        sourceType: S.kind,
        inputSha256: null,
        rangeSec: S.run && S.run.rangeSec ? S.run.rangeSec : null,
        profile: window.FISHFISH_CAPTURE_PROFILES && window.FISHFISH_CAPTURE_PROFILES[domain()] ? window.FISHFISH_CAPTURE_PROFILES[domain()].id : domain(),
        profileEvidence: null,
        modelVersions: {
          detector: window.FishCore && window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus().detectorMode : null,
          classifier: "fishial-cls-v9.2-fc",
          fishvisHead: window.FISHFISH_FISHVIS_HEAD ? window.FISHFISH_FISHVIS_HEAD.modelVersion : null,
          length: window.FISHFISH_FISHVIS_LENGTH ? window.FISHFISH_FISHVIS_LENGTH.modelVersion : null
        },
        modelHashes: null,
        executionProvider: window.FishCore && window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus().executionProvider : "unknown",
        cacheStatus: null,
        predictionSource: "on_device"
      },
      entities,
      summary: {
        ...s,
        tracksFound: s.entities != null ? s.entities : null,
        stableEntities: s.confirmedEntityCount != null ? s.confirmedEntityCount : null,
        acceptedSpecies: entities.filter(e => e.species && e.species.decision === "accepted").length,
        eligibleEntities: s.entities != null ? s.entities : null,
        weighedEntities: s.weighed != null ? s.weighed : null,
        subtotalG: s.subtotal != null ? s.subtotal : null,
        completeTotalG: s.complete != null ? s.complete : null,
        unresolvedIds: s.pending != null ? s.pending : null,
        status: s.status || "empty"
      },
      summaryLegacy: s,
      samples: S.sample,
      selected: current() ? resultFor(current()) : null
    };
  }

  function toCSV() {
    const ents = (S.kind === "video" && S.entities.length ? S.entities.map(tr => tr.result) : S.dets.map(d => resultFor(d)));
    const rows = [["entity_id", "scientific_name", "species_decision", "species_score", "detection_valid", "identity_status", "length_mm", "length_definition", "length_status", "calibration_revision", "mass_g", "mass_status", "mass_method", "mass_lo90", "mass_hi90", "reasons"]];
    for (const e of ents) rows.push([e.entityId || "", e.species.scientificName || "", e.species.decision, e.species.score == null ? "" : e.species.score, e.detectionValid === false ? "false" : "true", e.identityStatus || "", e.length.mm == null ? "" : e.length.mm, e.length.definition, e.length.status, e.length.calibrationRevision == null ? "" : e.length.calibrationRevision, e.mass.g == null ? "" : e.mass.g, e.mass.status, e.mass.method, e.mass.lo == null ? "" : e.mass.lo, e.mass.hi == null ? "" : e.mass.hi, (e.mass.reasons || []).join("|")]);
    const s = S.summary || {};
    rows.push([]); rows.push(["summary_entities", s.entities, "weighed", s.weighed, "pending", s.pending, "subtotal_g", s.subtotal, "complete_total_g", s.complete, "weight_coverage", s.observedWeightCoverage]);
    if (S.run) rows.push(["run_id", S.run.runId, "pipeline", S.run.pipelineVersion, "frames", S.run.framesProcessed + "/" + S.run.framesPlanned, "fps", S.run.trackingFps]);
    return rows.map(r => r.map(v => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`).join(",")).join("\n");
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
    async loadFromUrl(url, name) {
      status("正在载入公开样例…");
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(url + " HTTP " + resp.status);
      const blob = await resp.blob();
      const f = new File([blob], name || url.split("/").pop(), { type: blob.type && blob.type.startsWith("video/") ? blob.type : "video/mp4" });
      await loadFile(f);
      if (/fishvis/i.test(url) || /fishvis/i.test(name || "")) {
        const dom = $("#uw-domain"); if (dom) { dom.value = "fishvis"; dom.dispatchEvent(new Event("change")); }
      }
      status("公开样例已载入 · 点击“分析整段”自动分析");
    }
  };

  initSpecies();
})();
