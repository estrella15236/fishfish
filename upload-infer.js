/* FishFish 上传管线：Fishial 检测+分割（主）→ 旧模型（fallback）→ ArUco 比例尺 → 体长 → 选种 → 估重 */
(function () {
  "use strict";
  if (window.ort && ort.env && ort.env.wasm) {
    const assetBase = window.FISHFISH_ASSET_BASE || "";
    ort.env.wasm.wasmPaths = new URL(assetBase + "vendor/ort/", document.baseURI).href;
  }
  const IMG = 1024, NM = 32, CONF = 0.25, IOU = 0.45;
  const DET_IMG = 640, SEG_IMG = 416, DET_CONF = 0.25, DET_IOU = 0.45;
  let tiledMode = false;
  const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

  // 唯一的长重参数表在 lwr-data.js（window.FISHFISH_LWR）
  const LWR = window.FISHFISH_LWR;

  function rangeWarning(s, lenCm) {
    if (!s || lenCm == null) return "";
    if (s.minCm != null && lenCm < s.minCm) return `体长 ${lenCm.toFixed(1)} cm 低于该公式适用下限 ${s.minCm} cm，体重不可信`;
    if (s.maxCm != null && lenCm > s.maxCm) return `体长 ${lenCm.toFixed(1)} cm 超过该公式适用上限 ${s.maxCm} cm，体重不可信`;
    return "";
  }

  const $ = (s) => document.querySelector(s);
  const dropzone = $("#dropzone"), fileInput = $("#file-input");
  const workspace = $("#upload-workspace"), video = $("#upload-video"), canvas = $("#upload-canvas");
  const scrub = $("#upload-scrub"), detectBtn = $("#upload-detect"), status = $("#upload-status");
  const speciesSelect = $("#species-select"), speciesLwr = $("#species-lwr");
  const weightModel = $("#weight-model"), customLwr = $("#custom-lwr"), customA = $("#custom-a"),
    customB = $("#custom-b"), weightModelNote = $("#weight-model-note");
  const calibAdd = $("#calib-add"), calibExport = $("#calib-export"), calibImport = $("#calib-import"),
    calibInfo = $("#calib-info"), calibList = $("#calib-list");
  const results = $("#upload-results"), scaleInfo = $("#scale-info");
  const manualScale = $("#manual-scale"), manualMm = $("#manual-mm"), manualApply = $("#manual-apply");
  const markerMmInput = $("#marker-mm");
  const rectScale = $("#rect-scale"), rectPreset = $("#rect-preset"), rectW = $("#rect-w"), rectH = $("#rect-h"),
    rectStart = $("#rect-start"), rectInfo = $("#rect-info");
  const rulerScale = $("#ruler-scale"), rulerStart = $("#ruler-start"), rulerDone = $("#ruler-done"),
    rulerList = $("#ruler-list"), rulerInfo = $("#ruler-info");
  const laserScale = $("#laser-scale"), laserMm = $("#laser-mm"), laserAuto = $("#laser-auto"),
    laserManual = $("#laser-manual"), laserInfo = $("#laser-info");

  let detSession = null, segSession = null, legacySession = null;
  let clsSession = null, clsLabels = null, clsLoading = null;
  // R5: optional target-domain detector for the FishVIS rectified domain.
  let fvSession = null, fvLoading = null, detectorMode = "fishial";
  function setDetectorMode(m) { detectorMode = m === "fishvis" ? "fishvis" : "fishial"; }
  function ensureFishvisDetector() {
    if (fvSession) return Promise.resolve(true);
    if (!fvLoading) {
      fvLoading = loadOnnx("models/fishvis-det-r5.onnx", "FishVIS 检测")
        .then(s => { fvSession = s; return true; })
        .catch(e => { console.warn("FishVIS 检测模型加载失败", e); fvLoading = null; return false; });
    }
    return fvLoading;
  }
  let clsError = null, modelError = null;
  let arDetectors = [];   // 同时支持 DICT_ARUCO_ORIGINAL（demo/文献卡）与 ARUCO_MIP_36h12
  let detections = [];        // {x1,y1,x2,y2,score,mask,bw,bh,pxPerProto,maskX0,maskY0}
  let scaleMmPerPx = null;    // 像素 -> 毫米（无 homography 时的兜底）
  let arucoH = null;          // 3×3 单应矩阵（原图像素 → 标定卡平面 mm）
  let arucoInfo = "";
  let scaleSource = null;   // "aruco" | "manual" | "rect" | "ruler" | "laser" | null
  let refCenter = null;
  let analyzing = false;
  let detecting = false;
  let lastTracks = null, lastTrackN = 0;
  let lastQuality = null;
  let videoNotes = "";
  let selectedFish = null;
  let manualPts = [];         // 手动定标两点（像素）
  let manualMode = false;     // 仅「开始标定」后，点击才被当作定标点
  const manualStart = $("#manual-start");
  let rectMode = false, rectPts = [], rectPresetName = "";
  let rulerMode = false, rulerPts = [], rulerFit = null;
  let laserMode = false, laserPts = [];

  function customParams() {
    const a = Number(customA.value), b = Number(customB.value);
    return (a > 0 && b > 0) ? { a, b } : null;
  }
  function weightParams(s) {
    if (weightModel.value === "custom") {
      const p = customParams();
      return p ? { a: p.a, b: p.b, label: "自定义 a·L^b", warnRange: false } : null;
    }
    if (weightModel.value === "calibrated") return null; // T16 接入
    if (!s) return null;
    return { a: s.a, b: s.b, label: "长重公式", warnRange: true };
  }
  weightModel.addEventListener("change", () => {
    customLwr.style.display = weightModel.value === "custom" ? "" : "none";
    weightModelNote.textContent = weightModel.value === "custom"
      ? "从 FishBase 物种页的 Length-weight 部分查 a、b（注意长度类型 TL/FL/SL）" : "";
    if (selectedFish != null) renderResult(selectedFish);
    else if (lastTracks) renderTracks(lastTracks, lastTrackN);
  });
  [customA, customB].forEach(el => el.addEventListener("input", () => {
    if (selectedFish != null) renderResult(selectedFish);
    else if (lastTracks) renderTracks(lastTracks, lastTrackN);
  }));

  // ---------- 本地标定（T16）----------
  const CALIB_KEY = "fishfish-calib-v1";
  let calibSamples = [];
  let calibModel = null;

  function solveLinear(A, b) {
    const n = A.length;
    const M = A.map((r, i) => r.concat([b[i]]));
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      if (Math.abs(M[piv][col]) < 1e-12) return null;
      [M[col], M[piv]] = [M[piv], M[col]];
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r][col] / M[col][col];
        for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  function ols(rows, y) {
    if (!rows.length) return null;
    const k = rows[0].length;
    const M = Array.from({ length: k }, () => new Array(k).fill(0)), v = new Array(k).fill(0);
    for (let i = 0; i < rows.length; i++) {
      for (let a = 0; a < k; a++) {
        v[a] += rows[i][a] * y[i];
        for (let b = 0; b < k; b++) M[a][b] += rows[i][a] * rows[i][b];
      }
    }
    return solveLinear(M, v);
  }
  function fitOne(type, samples) {
    if (type === "A") {
      const rows = [], y = [];
      for (const s of samples) { if (!(s.lenCm > 0) || !(s.weightG > 0)) continue; rows.push([1, Math.log(s.lenCm)]); y.push(Math.log(s.weightG)); }
      if (rows.length < 5) return null;
      const p = ols(rows, y); if (!p) return null;
      return { type, params: p, predict: (s) => (s.lenCm > 0 ? Math.exp(p[0]) * Math.pow(s.lenCm, p[1]) : null) };
    }
    if (type === "B") {
      const rows = [], y = [];
      for (const s of samples) { if (!(s.areaCm2 > 0) || !(s.weightG > 0)) continue; rows.push([1, Math.log(s.areaCm2)]); y.push(Math.log(s.weightG)); }
      if (rows.length < 5) return null;
      const p = ols(rows, y); if (!p) return null;
      return { type, params: p, predict: (s) => (s.areaCm2 > 0 ? Math.exp(p[0]) * Math.pow(s.areaCm2, p[1]) : null) };
    }
    if (type === "C") {
      const rows = [], y = [];
      for (const s of samples) { if (!(s.lenCm > 0) || !(s.heightCm > 0) || !(s.weightG > 0)) continue; rows.push([1, Math.log(s.lenCm), Math.log(s.heightCm)]); y.push(Math.log(s.weightG)); }
      if (rows.length < 8) return null;
      const p = ols(rows, y); if (!p) return null;
      return { type, params: p, predict: (s) => (s.lenCm > 0 && s.heightCm > 0 ? Math.exp(p[0] + p[1] * Math.log(s.lenCm) + p[2] * Math.log(s.heightCm)) : null) };
    }
    return null;
  }
  function looMape(fit) {
    const errs = [];
    for (let i = 0; i < calibSamples.length; i++) {
      const rest = calibSamples.filter((_, j) => j !== i);
      const m = fit.type === "A" ? fitOne("A", rest) : fit.type === "B" ? fitOne("B", rest) : fitOne("C", rest);
      if (!m) continue;
      const p = m.predict(calibSamples[i]);
      if (p != null && calibSamples[i].weightG > 0) errs.push(Math.abs(p / calibSamples[i].weightG - 1) * 100);
    }
    if (!errs.length) return null;
    const lnRes = [];
    for (let i = 0; i < calibSamples.length; i++) {
      const rest = calibSamples.filter((_, j) => j !== i);
      const m = fit.type === "A" ? fitOne("A", rest) : fit.type === "B" ? fitOne("B", rest) : fitOne("C", rest);
      if (!m) continue;
      const p = m.predict(calibSamples[i]);
      if (p != null && p > 0 && calibSamples[i].weightG > 0) lnRes.push(Math.log(calibSamples[i].weightG) - Math.log(p));
    }
    const lnSd = lnRes.length > 1 ? Math.sqrt(lnRes.reduce((a, b) => a + b * b, 0) / (lnRes.length - 1)) : null;
    return { mape: errs.reduce((a, b) => a + b, 0) / errs.length, lnSd };
  }
  function refitCalib() {
    calibModel = null;
    if (calibSamples.length >= 5) {
      const candidates = [];
      for (const type of ["A", "B", "C"]) {
        const m = fitOne(type, calibSamples);
        if (!m) continue;
        const cv = looMape(m);
        if (cv) candidates.push({ ...m, mape: cv.mape, sigmaRes: cv.lnSd });
      }
      candidates.sort((a, b) => a.mape - b.mape);
      calibModel = candidates[0] || null;
    }
    const opt = weightModel.querySelector('option[value="calibrated"]');
    if (calibModel) {
      opt.disabled = false;
      opt.textContent = "本地标定（模型" + calibModel.type + "，MAPE " + calibModel.mape.toFixed(1) + "%）";
      const p = calibModel.params;
      const eq = calibModel.type === "A" ? `a=${Math.exp(p[0]).toFixed(5)}, b=${p[1].toFixed(3)}`
        : calibModel.type === "B" ? `a=${Math.exp(p[0]).toFixed(5)}, b=${p[1].toFixed(3)}`
          : `c0=${p[0].toFixed(3)}, c1=${p[1].toFixed(3)}, c2=${p[2].toFixed(3)}`;
      calibInfo.textContent = "已拟合模型 " + calibModel.type + "（" + eq + "），留一交叉验证 MAPE " + calibModel.mape.toFixed(1) + "%";
    } else {
      opt.disabled = true;
      opt.textContent = "本地标定（还差 " + Math.max(0, 5 - calibSamples.length) + " 个样本）";
      if (weightModel.value === "calibrated") { weightModel.value = "lwr"; customLwr.style.display = "none"; }
      calibInfo.textContent = calibSamples.length ? "样本不足 5 个，暂不拟合" : "";
    }
    renderCalibList();
  }
  function renderCalibList() {
    calibList.innerHTML = calibSamples.map((s, i) =>
      `<li>#${i + 1}: L=${s.lenCm != null ? s.lenCm.toFixed(2) : "—"} cm` +
      (s.areaCm2 != null ? ` · A=${s.areaCm2.toFixed(1)} cm²` : "") +
      (s.heightCm != null ? ` · H=${s.heightCm.toFixed(2)} cm` : "") +
      ` · W=${s.weightG} g · ${s.species || "—"} <button class="ghost calib-del" data-i="${i}">删除</button></li>`
    ).join("");
    calibList.querySelectorAll(".calib-del").forEach(btn => btn.addEventListener("click", () => {
      calibSamples.splice(Number(btn.dataset.i), 1);
      saveCalib(); refitCalib();
      if (selectedFish != null) renderResult(selectedFish);
    }));
  }
  function saveCalib() { try { localStorage.setItem(CALIB_KEY, JSON.stringify(calibSamples)); } catch (e) { console.warn("标定样本保存失败", e); } }
  function loadCalib() {
    try {
      const raw = localStorage.getItem(CALIB_KEY);
      calibSamples = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(calibSamples)) calibSamples = [];
    } catch (e) { calibSamples = []; }
  }
  calibAdd.addEventListener("click", () => {
    if (selectedFish == null || !detections[selectedFish]) { calibInfo.textContent = "请先检测并点选一条鱼"; return; }
    const d = detections[selectedFish];
    const lenMm = detLengthMm(d);
    if (!lenMm) { calibInfo.textContent = "这条鱼还没有体长（缺比例尺）"; return; }
    const sh = shapeMetrics(d);
    const v = prompt("这条鱼的实称体重（g）？");
    if (v == null) return;
    const w = Number(v);
    if (!w || w <= 0) { calibInfo.textContent = "体重输入无效"; return; }
    calibSamples.push({
      lenCm: lenMm / 10,
      areaCm2: sh.areaMm2 ? sh.areaMm2 / 100 : null,
      heightCm: sh.heightMm ? sh.heightMm / 10 : null,
      weightG: w,
      species: speciesSelect.value,
      time: new Date().toISOString()
    });
    saveCalib(); refitCalib();
    const fitA = calibInfo.textContent;
    calibInfo.textContent = "已加入样本（" + calibSamples.length + " 个）" + (fitA ? "；" + fitA : "") + "。标定样本必须与待测鱼同一鱼种、同一养殖条件";
    if (selectedFish != null) renderResult(selectedFish);
  });
  calibExport.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(calibSamples, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "fishfish-calib.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  calibImport.addEventListener("change", (e) => {
    const f = e.target.files[0]; if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const arr = JSON.parse(reader.result);
        if (!Array.isArray(arr)) throw new Error("not array");
        calibSamples = arr.filter(s => s && s.weightG > 0);
        saveCalib(); refitCalib();
        const fitI = calibInfo.textContent;
        calibInfo.textContent = "已导入 " + calibSamples.length + " 个样本" + (fitI ? "；" + fitI : "");
        if (selectedFish != null) renderResult(selectedFish);
      } catch (err) { calibInfo.textContent = "导入失败：" + err.message; }
    };
    reader.readAsText(f);
  });
  function predictCalib(lenCm, areaCm2, heightCm) {
    if (!calibModel) return null;
    return calibModel.predict({ lenCm, areaCm2, heightCm });
  }
  function calibRangeCheck(lenCm) {
    const lens = calibSamples.map(s => s.lenCm).filter(v => v != null);
    if (!lens.length || lenCm == null) return null;
    const lo = Math.min(...lens), hi = Math.max(...lens);
    if (lenCm < lo * 0.9 || lenCm > hi * 1.1) return `体长 ${lenCm.toFixed(1)} cm 超出标定样本范围（${lo.toFixed(1)}–${hi.toFixed(1)} cm ±10%），外推不可靠`;
    return null;
  }


  // ---------- 模型加载 ----------
  // The cache key carries the bundle version *and* the manifest hash, so a new
  // bundle can never be served from an old cache entry, and a corrupted entry
  // fails verification instead of silently feeding wrong weights.
  const CACHE = "fishfish-models-v2";
  let manifestPromise = null;
  function loadModelManifest() {
    if (!manifestPromise) {
      manifestPromise = fetch("models/model-manifest.json", { cache: "no-store" })
        .then(r => r.ok ? r.json() : null)
        .catch(() => null)
        .then(m => { if (m) window.FISHFISH_MODEL_MANIFEST = m; return m; });
    }
    return manifestPromise;
  }
  function manifestEntry(path) {
    const m = window.FISHFISH_MODEL_MANIFEST;
    if (!m || !m.models) return null;
    for (const k of Object.keys(m.models)) if (m.models[k] && m.models[k].path === path) return m.models[k];
    return null;
  }
  function cacheKey(path) {
    const m = window.FISHFISH_MODEL_MANIFEST;
    const e = manifestEntry(path);
    return path + "?bundle=" + encodeURIComponent((m && m.bundleVersion) || "unversioned") + "&sha=" + encodeURIComponent((e && e.sha256) || "none");
  }
  async function sha256Hex(buf) {
    if (!(window.crypto && crypto.subtle && crypto.subtle.digest)) return null;
    try {
      const d = await crypto.subtle.digest("SHA-256", buf);
      return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
    } catch (e) { return null; }
  }
  async function verifyModel(path, buf) {
    const e = manifestEntry(path);
    if (!e) return;
    if (e.byteSize && buf.byteLength !== e.byteSize) throw new Error(`${path} 大小不符：${buf.byteLength} ≠ ${e.byteSize}`);
    const h = await sha256Hex(buf);
    if (e.sha256 && h && h !== e.sha256) throw new Error(`${path} SHA-256 不符（${h.slice(0, 12)}…）`);
  }

  async function fetchWithProgress(path, label) {
    await loadModelManifest();
    const key = cacheKey(path);
    if ("caches" in window && !window.FISHFISH_NO_CACHE) {
      try {
        const hit = await (await caches.open(CACHE)).match(key);
        if (hit) {
          status.textContent = `从缓存载入${label}…`;
          const buf = await hit.arrayBuffer();
          try { await verifyModel(path, buf); return buf; }
          catch (e) { console.warn("缓存校验失败，重新下载", e); }
        }
      } catch (e) { console.warn("读取模型缓存失败", e); }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 180000);
    try {
      const resp = await fetch(path, { signal: ctrl.signal });
      if (!resp.ok) throw new Error(path + " HTTP " + resp.status);
      const total = Number(resp.headers.get("content-length")) || 0;
      const reader = resp.body.getReader();
      const chunks = []; let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); got += value.length;
        status.textContent = `加载${label}：${(got / 1048576).toFixed(1)}${total ? " / " + (total / 1048576).toFixed(1) : ""} MB`;
      }
      const buf = new Uint8Array(got); let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.length; }
      await verifyModel(path, buf.buffer);
      if ("caches" in window && !window.FISHFISH_NO_CACHE) {
        try { await (await caches.open(CACHE)).put(key, new Response(buf.slice(0), { headers: { "content-type": "application/octet-stream" } })); }
        catch (e) { console.warn("模型缓存失败", e); }
      }
      return buf.buffer;
    } finally { clearTimeout(timer); }
  }

  function showRetryButton() {
    if (document.getElementById("retry-models")) return;
    const b = document.createElement("button");
    b.id = "retry-models"; b.className = "ctrl"; b.textContent = "重试加载模型";
    b.addEventListener("click", () => { b.remove(); ensureModels(); });
    // status 在 #upload-workspace 里，未选视频时不可见；把按钮放到始终可见的上传卡片底部
    const anchor = document.getElementById("upload-note") || status;
    anchor.parentNode.insertBefore(b, anchor.nextSibling);
  }

  async function loadOnnx(path, label) {
    const base = window.FISHFISH_MODEL_BASE || "";
    const buf = await fetchWithProgress(base + path, label);
    try {
      return await ort.InferenceSession.create(buf, { executionProviders: ["webgpu", "wasm"] });
    } catch (e) {
      console.warn(label + " WebGPU 失败，回退 WASM", e);
      return await ort.InferenceSession.create(buf, { executionProviders: ["wasm"] });
    }
  }

  let modelsPromise = null;
  // 模型只在进入「上传视频」页时加载，避免首页播放时被 45MB 推理模型阻塞主线程
  function ensureModels() {
    if (!modelsPromise) modelsPromise = loadModel();
    return modelsPromise;
  }
  const uploadTabBtn = document.querySelector('button[data-view="upload"]');
  if (uploadTabBtn) uploadTabBtn.addEventListener("click", ensureModels);

  async function loadModel() {
    try {
      status.textContent = "加载 Fishial 检测模型（约 19MB）…";
      detSession = await loadOnnx("models/fishial-det-fp16.onnx", "Fishial 检测");
      status.textContent = "加载 Fishial 分割模型（约 26MB）…";
      segSession = await loadOnnx("models/fishial-seg-fp16.onnx", "Fishial 分割");
      status.textContent = "模型预热中…";
      await detSession.run({ [detSession.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * DET_IMG * DET_IMG), [1, 3, DET_IMG, DET_IMG]) });
      await segSession.run({ [segSession.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * SEG_IMG * SEG_IMG), [1, 3, SEG_IMG, SEG_IMG]) });
      status.textContent = "模型就绪（Fishial 检测+分割）" + (videoNotes ? "；" + videoNotes : "");
    } catch (e) {
      modelError = e && e.message ? e.message : String(e);
      console.warn("Fishial 模型加载失败，改用旧模型", e);
      status.textContent = "Fishial 加载失败，回退旧模型…";
      try {
        await ensureLegacy();
        status.textContent = "已回退旧分割模型（Fishial 加载失败）";
      } catch (e2) {
        modelError = e2 && e2.message ? e2.message : String(e2);
        status.textContent = "模型加载失败：" + e2.message;
        console.error(e2);
        modelsPromise = null;
        showRetryButton();
      }
    }
  }

  async function ensureLegacy() {
    if (legacySession) return legacySession;
    status.textContent = "加载旧分割模型（约 43MB，fallback）…";
    legacySession = await loadOnnx("models/fish-seg.onnx", "旧分割");
    await legacySession.run({ [legacySession.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * IMG * IMG), [1, 3, IMG, IMG]) });
    return legacySession;
  }

  // ---------- 鱼种下拉 ----------
  function buildSpecies() {
    speciesSelect.innerHTML = "";
    LWR.forEach((s) => {
      const o = document.createElement("option");
      o.value = s.sci; o.textContent = s.zh + "（" + s.sci + "）";
      speciesSelect.appendChild(o);
    });
    speciesSelect.addEventListener("change", () => {
      const s = LWR.find(x => x.sci === speciesSelect.value);
      speciesLwr.textContent = s
        ? `W = ${s.a}·L^${s.b}（L=cm ${s.lengthType}，W=g）· 来源：${s.src} · ${s.status}`
        : "";
      if (selectedFish != null) renderResult(selectedFish);
      else if (lastTracks) renderTracks(lastTracks, lastTrackN);
    });
    speciesSelect.dispatchEvent(new Event("change"));
  }

  // ---------- 文件上传 ----------
  dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("drag"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault(); dropzone.classList.remove("drag");
    const f = e.dataTransfer.files[0]; if (f) loadVideo(f);
  });
  fileInput.addEventListener("change", (e) => { if (e.target.files[0]) loadVideo(e.target.files[0]); });
  video.addEventListener("error", () => {
    status.textContent = "浏览器无法解码该视频（常见于 HEVC/H.265 编码的 iPhone 视频），请转成 H.264 mp4 后重试";
  });

  function loadVideo(file) {
    if (!file.type || !file.type.startsWith("video/")) { status.textContent = "请上传视频文件"; return; }
    ensureModels();
    // 换视频时清空上一段的状态，避免旧比例尺/旧选框/旧鱼种串到新视频
    detections = []; selectedFish = null; resetCalibration();
    scaleMmPerPx = null; arucoH = null; scaleSource = null; refCenter = null; lastTracks = null; lastTrackN = 0;
    results.innerHTML = ""; scaleInfo.textContent = "";
    manualApply.style.display = "none"; manualStart.textContent = "开始标定";
    if (video.src && video.src.startsWith("blob:")) URL.revokeObjectURL(video.src);
    video.src = URL.createObjectURL(file);
    video.onloadedmetadata = () => {
      workspace.style.display = "block";
      scrub.max = Math.max(0, Math.floor(video.duration * 100));
      const base = [];
      if (video.videoHeight < 720 && video.videoWidth < 720) base.push("分辨率低于 720p，体长误差会增大");
      if (video.duration > 60) base.push("视频超过 60 秒，多帧分析只取当前时刻附近 6 秒");
      if (video.duration < 1) base.push("视频过短");
      videoNotes = base.join("；");
      status.textContent = videoNotes || "视频已载入";
      // 等第一帧真正解码后再算清晰度，否则 canvas 还是空白
      const computeQ = () => {
        drawFrame();
        lastQuality = frameQuality(canvas);
        window.__lastQuality = lastQuality;
        const qn = [];
        if (lastQuality.sharp < 30) qn.push("画面模糊或水体浑浊，体长误差会增大");
        if (lastQuality.contrast < 20) qn.push("画面对比度过低");
        if (qn.length) {
          videoNotes = base.concat(qn).join("；");
          status.textContent = videoNotes;
        }
      };
      if (video.readyState >= 2) setTimeout(computeQ, 200);
      else video.addEventListener("loadeddata", () => setTimeout(computeQ, 200), { once: true });
    };
  }

  // 清晰度/对比度：320 宽缩略图上的拉普拉斯方差与灰度标准差
  function frameQuality(srcCanvas) {
    const W = 320, H = Math.round(srcCanvas.height * W / srcCanvas.width);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(srcCanvas, 0, 0, W, H);
    const p = g.getImageData(0, 0, W, H).data, gray = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) gray[i] = 0.299 * p[4 * i] + 0.587 * p[4 * i + 1] + 0.114 * p[4 * i + 2];
    let sum = 0, sum2 = 0, n = 0, gs = 0, gs2 = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const lap = gray[i - 1] + gray[i + 1] + gray[i - W] + gray[i + W] - 4 * gray[i];
      sum += lap; sum2 += lap * lap; n++; gs += gray[i]; gs2 += gray[i] * gray[i];
    }
    const sharp = sum2 / n - (sum / n) ** 2;
    const contrast = Math.sqrt(gs2 / n - (gs / n) ** 2);
    return { sharp, contrast };
  }

  // ---------- 取帧 ----------
  function drawFrame() {
    const w = video.videoWidth, h = video.videoHeight;
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, w, h);
  }
  scrub.addEventListener("input", () => {
    video.currentTime = Number(scrub.value) / 100;
  });
  video.addEventListener("seeked", () => { if (analyzing) return; drawFrame(); clearDetections(); });

  function clearDetections() { detections = []; selectedFish = null; lastTracks = null; lastTrackN = 0; results.innerHTML = ""; drawOverlay(); }

  // ---------- 推理 ----------
  function letterbox(imageData, w, h) {
    const scale = Math.min(IMG / w, IMG / h);
    const nw = Math.round(w * scale), nh = Math.round(h * scale);
    const cv = document.createElement("canvas"); cv.width = IMG; cv.height = IMG;
    const c2 = cv.getContext("2d", { willReadFrequently: true });
    c2.fillStyle = "#727272"; c2.fillRect(0, 0, IMG, IMG);
    // 把原图 data 画上去
    const tmp = document.createElement("canvas"); tmp.width = w; tmp.height = h;
    tmp.getContext("2d").putImageData(imageData, 0, 0);
    c2.drawImage(tmp, 0, 0, nw, nh);
    const px = c2.getImageData(0, 0, IMG, IMG).data;
    const d = new Float32Array(3 * IMG * IMG);
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      d[p] = px[i] / 255; d[IMG * IMG + p] = px[i + 1] / 255; d[2 * IMG * IMG + p] = px[i + 2] / 255;
    }
    return { data: d, scale };
  }

  function iou(a, b) {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy, uni = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return uni > 0 ? inter / uni : 0;
  }
  function nms(dets) {
    dets.sort((a, b) => b.score - a.score); const keep = [];
    while (dets.length) { const best = dets.shift(); keep.push(best); dets = dets.filter(d => iou(best, d) < IOU); }
    return keep;
  }

  // Fishial 检测：640 letterbox（黑边、居中、RGB /255）
  function letterboxRGB(imageData, w, h, size) {
    const scale = Math.min(size / w, size / h);
    const nw = Math.round(w * scale), nh = Math.round(h * scale);
    const padX = (size - nw) / 2, padY = (size - nh) / 2;
    const cv = document.createElement("canvas"); cv.width = size; cv.height = size;
    const c2 = cv.getContext("2d", { willReadFrequently: true });
    c2.fillStyle = "#000"; c2.fillRect(0, 0, size, size);
    const tmp = document.createElement("canvas"); tmp.width = w; tmp.height = h;
    tmp.getContext("2d").putImageData(imageData, 0, 0);
    c2.drawImage(tmp, 0, 0, w, h, padX, padY, nw, nh);
    const px = c2.getImageData(0, 0, size, size).data;
    const d = new Float32Array(3 * size * size);
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      d[p] = px[i] / 255; d[size * size + p] = px[i + 1] / 255; d[2 * size * size + p] = px[i + 2] / 255;
    }
    return { data: d, scale, padX, padY };
  }

  async function detectFishial(imageData, w, h) {
    const { data, scale, padX, padY } = letterboxRGB(imageData, w, h, DET_IMG);
    const out = await detSession.run({ [detSession.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, DET_IMG, DET_IMG]) });
    const t = out[detSession.outputNames[0]] || out.output0;
    const N = t.dims[2], d = t.data, boxes = [];
    for (let i = 0; i < N; i++) {
      const score = d[4 * N + i];
      if (score < DET_CONF) continue;
      const cx = d[i], cy = d[N + i], bw = d[2 * N + i], bh = d[3 * N + i];
      const x1 = (cx - bw / 2 - padX) / scale, y1 = (cy - bh / 2 - padY) / scale;
      const x2 = (cx + bw / 2 - padX) / scale, y2 = (cy + bh / 2 - padY) / scale;
      if (x2 - x1 < 8 || y2 - y1 < 8) continue;
      boxes.push({ x1: Math.max(0, x1), y1: Math.max(0, y1), x2: Math.min(w, x2), y2: Math.min(h, y2), score });
    }
    boxes.sort((a, b) => b.score - a.score);
    const keep = [];
    for (const b of boxes) {
      if (keep.every(k => iou(k, b) < DET_IOU)) keep.push(b);
      if (keep.length >= 10) break;
    }
    return keep;
  }

  // R5 target-domain detector (YOLO11n, 1 class "fish"). Same [1,5,N] layout
  // as the Fishial head, so the rest of the pipeline is unchanged.
  async function detectYolo(imageData, w, h) {
    const { data, scale, padX, padY } = letterboxRGB(imageData, w, h, DET_IMG);
    const out = await fvSession.run({ [fvSession.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, DET_IMG, DET_IMG]) });
    const t = out[fvSession.outputNames[0]] || out.output0;
    const N = t.dims[2], d = t.data, boxes = [];
    for (let i = 0; i < N; i++) {
      const score = d[4 * N + i];
      if (score < DET_CONF) continue;
      const cx = d[i], cy = d[N + i], bw = d[2 * N + i], bh = d[3 * N + i];
      const x1 = (cx - bw / 2 - padX) / scale, y1 = (cy - bh / 2 - padY) / scale;
      const x2 = (cx + bw / 2 - padX) / scale, y2 = (cy + bh / 2 - padY) / scale;
      if (x2 - x1 < 8 || y2 - y1 < 8) continue;
      boxes.push({ x1: Math.max(0, x1), y1: Math.max(0, y1), x2: Math.min(w, x2), y2: Math.min(h, y2), score });
    }
    boxes.sort((a, b) => b.score - a.score);
    const keep = [];
    for (const b of boxes) {
      if (keep.every(k => iou(k, b) < DET_IOU)) keep.push(b);
      if (keep.length >= 30) break;
    }
    return keep;
  }

  // Fishial 分割：按检测框裁切 → 416 → 掩膜回填到裁切原尺寸
  async function segmentFishial(box, srcCanvas, w, h) {
    const pad = Math.round(0.12 * Math.max(box.x2 - box.x1, box.y2 - box.y1));
    const cx1 = Math.max(0, Math.floor(box.x1 - pad)), cy1 = Math.max(0, Math.floor(box.y1 - pad));
    const cx2 = Math.min(w, Math.ceil(box.x2 + pad)), cy2 = Math.min(h, Math.ceil(box.y2 + pad));
    const cw = cx2 - cx1, ch = cy2 - cy1;
    if (cw < 8 || ch < 8) return null;

    const crop = document.createElement("canvas"); crop.width = cw; crop.height = ch;
    crop.getContext("2d").drawImage(srcCanvas, cx1, cy1, cw, ch, 0, 0, cw, ch);

    const seg = document.createElement("canvas"); seg.width = SEG_IMG; seg.height = SEG_IMG;
    const sc = seg.getContext("2d", { willReadFrequently: true });
    sc.drawImage(crop, 0, 0, cw, ch, 0, 0, SEG_IMG, SEG_IMG);
    const px = sc.getImageData(0, 0, SEG_IMG, SEG_IMG).data;
    const data = new Float32Array(3 * SEG_IMG * SEG_IMG);
    for (let i = 0, p = 0; i < px.length; i += 4, p++) {
      data[p] = (px[i] / 255 - MEAN[0]) / STD[0];
      data[SEG_IMG * SEG_IMG + p] = (px[i + 1] / 255 - MEAN[1]) / STD[1];
      data[2 * SEG_IMG * SEG_IMG + p] = (px[i + 2] / 255 - MEAN[2]) / STD[2];
    }
    const out = await segSession.run({ [segSession.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, SEG_IMG, SEG_IMG]) });
    const logits = (out[segSession.outputNames[0]] || out.output0).data;

    // logits > 0 等价 sigmoid > 0.5；最近邻回填到裁切尺寸
    const mask = new Uint8Array(cw * ch);
    let area = 0;
    for (let y = 0; y < ch; y++) {
      const sy = Math.min(SEG_IMG - 1, Math.floor(y * SEG_IMG / ch));
      for (let x = 0; x < cw; x++) {
        const sx = Math.min(SEG_IMG - 1, Math.floor(x * SEG_IMG / cw));
        if (logits[sy * SEG_IMG + sx] > 0) { mask[y * cw + x] = 1; area++; }
      }
    }
    if (area < 40) return null;
    // 只保留最大连通域，避免把手指/标尺/背景碎块算进鱼体长度
    const keep = largestComponent(mask, cw, ch);
    if (!keep || keep.area < 40) return null;
    return { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2, score: box.score, mask: keep.mask, bw: cw, bh: ch, pxPerProto: 1,
      maskX0: cx1, maskY0: cy1 };
  }

  // 保留 8 连通最大连通域
  function largestComponent(mask, w, h) {
    const label = new Int32Array(w * h).fill(-1);
    let bestLabel = -1, bestArea = 0, next = 0;
    const stack = new Int32Array(w * h);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || label[i] >= 0) continue;
      let top = 0, count = 0;
      stack[top++] = i; label[i] = next;
      while (top) {
        const p = stack[--top]; count++;
        const x = p % w, y = (p / w) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (mask[q] && label[q] < 0) { label[q] = next; stack[top++] = q; }
        }
      }
      if (count > bestArea) { bestArea = count; bestLabel = next; }
      next++;
    }
    if (bestArea === 0) return null;
    const out = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) if (label[i] === bestLabel) out[i] = 1;
    return { mask: out, area: bestArea };
  }

  // 旧模型（水下小目标 fallback）
  async function detectLegacy(imageData, w, h) {
    const { data, scale } = letterbox(imageData, w, h);
    const out = await legacySession.run({ [legacySession.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, IMG, IMG]) });
    const det = out.output0, proto = out.output1;
    const N = det.dims[2], MH = proto.dims[2], MW = proto.dims[3];
    const d = det.data, pr = proto.data;
    const boxes = [];
    for (let i = 0; i < N; i++) {
      const score = d[(4 + 0) * N + i];
      if (score < CONF) continue;
      const cx = d[i], cy = d[N + i], bw = d[2 * N + i], bh = d[3 * N + i];
      const coeffs = new Float32Array(NM);
      for (let k = 0; k < NM; k++) coeffs[k] = d[(4 + 1 + k) * N + i];
      boxes.push({ x1: cx - bw / 2, y1: cy - bh / 2, x2: cx + bw / 2, y2: cy + bh / 2, score, coeffs });
    }
    const kept = nms(boxes);
    return kept.map(b => {
      const bx1 = Math.max(0, Math.floor(b.x1 * MW / IMG)), by1 = Math.max(0, Math.floor(b.y1 * MH / IMG));
      const bx2 = Math.min(MW, Math.ceil(b.x2 * MW / IMG)), by2 = Math.min(MH, Math.ceil(b.y2 * MH / IMG));
      const mw = bx2 - bx1, mh = by2 - by1, mask = new Uint8Array(mw * mh);
      for (let y = by1; y < by2; y++) for (let x = bx1; x < bx2; x++) {
        const p = y * MW + x; let v = 0;
        for (let k = 0; k < NM; k++) v += b.coeffs[k] * pr[k * MH * MW + p];
        mask[(y - by1) * mw + (x - bx1)] = v > 0 ? 1 : 0;
      }
      return { x1: b.x1 / scale, y1: b.y1 / scale, x2: b.x2 / scale, y2: b.y2 / scale, score: b.score, mask, bw: mw, bh: mh,
        pxPerProto: ((IMG / MW) + (IMG / MH)) / 2 / scale,
        maskX0: bx1 * (IMG / MW) / scale, maskY0: by1 * (IMG / MH) / scale };
    });
  }

  // 对当前画布做一次检测（Fishial 优先，0 条时回退旧模型），不改 UI 状态
  async function runDetection() {
    drawFrame();
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    const imageData = ctx.getImageData(0, 0, w, h);

    let dets = [], engine = "Fishial";
    if (detSession && segSession) {
      try {
        const boxes = await detectFishial(imageData, w, h);
        for (const b of boxes) {
          const d = await segmentFishial(b, canvas, w, h);
          if (d) dets.push(d);
        }
      } catch (e) {
        console.warn("Fishial 推理失败，回退旧模型", e);
        status.textContent = "Fishial 推理失败，尝试旧模型…（" + e.message + "）";
      }
    }

    if (dets.length === 0) {
      try {
        await ensureLegacy();
        dets = await detectLegacy(imageData, w, h);
        engine = dets.length ? "旧模型 fallback" : "无";
      } catch (e) {
        console.error(e);
        engine = "失败：" + e.message;
      }
    }
    return { dets, engine, imageData, w, h };
  }

  async function detect() {
    if (analyzing || detecting) return;
    if (!detSession && !legacySession) {
      await ensureModels();
      if (!detSession && !legacySession) { status.textContent = "模型加载失败，请刷新重试"; return; }
    }
    detecting = true; detectBtn.disabled = true; analyzeBtn.disabled = true; scrub.disabled = true;
    try {
      status.textContent = "推理中…";
      drawFrame();
      lastQuality = frameQuality(canvas);
      const { dets, engine, imageData } = await runDetection();
      status.textContent = dets.length ? ("检测到 " + dets.length + " 条鱼（" + engine + "）") : "未检测到鱼（Fishial + 旧模型）";

      detections = dets;
      detectScale(imageData, canvas.width, canvas.height);
      drawOverlay();
    } finally {
      detecting = false; detectBtn.disabled = false; analyzeBtn.disabled = false; scrub.disabled = false;
    }
  }
  detectBtn.addEventListener("click", detect);

  // ---------- 多帧分析：均匀采样 → IoU 关联 → 中位数/IQR ----------
  const analyzeBtn = $("#upload-analyze");
  const analyzeTrack = $("#upload-analyze-track") || null;

  function seekTo(t) {
    return new Promise((resolve) => {
      const v = video;
      const target = Math.min(Math.max(0, t), Math.max(0, v.duration - 0.05));
      const finish = () => {
        if (typeof v.requestVideoFrameCallback === "function") v.requestVideoFrameCallback(() => resolve());
        else setTimeout(resolve, 120);
        // 兜底：2 秒内没有回调也要 resolve，避免卡死
        setTimeout(resolve, 2000);
      };
      if (Math.abs(v.currentTime - target) < 1e-3) { finish(); return; }
      const done = () => { v.removeEventListener("seeked", done); finish(); };
      v.addEventListener("seeked", done);
      v.currentTime = target;
    });
  }

  function detLengthPx(d) {
    const g = fishGeometry(d);
    return (g.useMid ? g.mid.len : g.feret.len) * d.pxPerProto;
  }

  function detLengthMm(d, scale) {
    const g = fishGeometry(d);
    const line = g.useMid ? g.mid : g.feret;
    const H = scale ? (scale.H || null) : arucoH;
    const mmPerPx = scale ? (scale.mmPerPx || null) : scaleMmPerPx;
    const ruler = scale ? (scale.ruler || null) : rulerFit;
    let mm = null;
    const toOrig = (p) => [d.maskX0 + p[0] * d.pxPerProto, d.maskY0 + p[1] * d.pxPerProto];
    if (H && line.a && line.b) {
      if (g.useMid && line.path && line.path.length > 1) {
        let sum = 0, ok = true;
        for (let i = 1; i < line.path.length; i++) {
          const p1 = applyHomography(H, ...toOrig(line.path[i - 1]));
          const p2 = applyHomography(H, ...toOrig(line.path[i]));
          if (!p1 || !p2) { ok = false; break; }
          sum += Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
        }
        if (ok) mm = sum;
      } else {
        const p1 = applyHomography(H, ...toOrig(line.a));
        const p2 = applyHomography(H, ...toOrig(line.b));
        if (p1 && p2) mm = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
      }
    }
    if (mm == null && ruler && line.a && line.b) {
      if (g.useMid && line.path && line.path.length > 1) {
        // 弯曲鱼：用鱼体中点附近的局部比例尺
        const mid = line.path[Math.floor(line.path.length / 2)];
        const [mx, my] = toOrig(mid);
        const m1 = ruler.toMm(mx - 10 * ruler.ux, my - 10 * ruler.uy);
        const m2 = ruler.toMm(mx + 10 * ruler.ux, my + 10 * ruler.uy);
        if (m1 != null && m2 != null) {
          const local = Math.abs(m2 - m1) / 20;
          mm = line.len * d.pxPerProto * local;
        }
      } else {
        const m1 = ruler.toMm(...toOrig(line.a));
        const m2 = ruler.toMm(...toOrig(line.b));
        if (m1 != null && m2 != null) mm = Math.abs(m2 - m1);
      }
    }
    if (mm == null && mmPerPx) mm = line.len * d.pxPerProto * mmPerPx;
    return mm;
  }

  function boxIoU(a, b) {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy;
    const ua = (a.x2 - a.x1) * (a.y2 - a.y1), ub = (b.x2 - b.x1) * (b.y2 - b.y1);
    return ua + ub - inter > 0 ? inter / (ua + ub - inter) : 0;
  }

  function quantile(a, q) {
    const s = [...a].sort((x, y) => x - y);
    const pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }

  async function ensureClassifier() {
    if (clsSession) return true;
    if (clsLoading) return clsLoading;
    clsLoading = (async () => {
      try {
        status.textContent = "加载鱼种分类模型（约 56MB）…";
        const base = window.FISHFISH_MODEL_BASE || "";
        if (!clsLabels) clsLabels = await (await fetch(base + "models/fishial-cls-v9.2-labels.json")).json();
        clsSession = await loadOnnx("models/fishial-cls-v9.2-fp16.onnx", "Fishial 鱼种分类");
        clsError = null;
        return true;
      } catch (e) { console.warn("鱼种分类模型加载失败", e); clsSession = null; clsError = e && e.message ? e.message : String(e); return false; }
      finally { clsLoading = null; }
    })();
    return clsLoading;
  }
  function softmax(a) {
    let m = -Infinity; for (const v of a) if (v > m) m = v;
    let s = 0; const e = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) { e[i] = Math.exp(a[i] - m); s += e[i]; }
    for (let i = 0; i < a.length; i++) e[i] /= s;
    return e;
  }
  async function runClassifierLogits(cv, box, margin = 0) {
    if (!clsSession || !clsLabels) return null;
    const pad = margin * Math.max(box.x2 - box.x1, box.y2 - box.y1);
    const x1 = Math.max(0, Math.round(box.x1 - pad)), y1 = Math.max(0, Math.round(box.y1 - pad));
    const x2 = Math.min(cv.width, Math.round(box.x2 + pad)), y2 = Math.min(cv.height, Math.round(box.y2 + pad));
    if (x2 - x1 < 40 || y2 - y1 < 24) return null;
    const c = document.createElement("canvas"); c.width = 224; c.height = 224;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(cv, x1, y1, x2 - x1, y2 - y1, 0, 0, 224, 224);
    const px = g.getImageData(0, 0, 224, 224).data;
    const data = new Float32Array(3 * 224 * 224);
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    for (let i = 0; i < 224 * 224; i++) {
      data[i] = (px[4*i] / 255 - mean[0]) / std[0];
      data[224*224 + i] = (px[4*i+1] / 255 - mean[1]) / std[1];
      data[2*224*224 + i] = (px[4*i+2] / 255 - mean[2]) / std[2];
    }
    try {
      const out = await clsSession.run({ input: new ort.Tensor("float32", data, [1, 3, 224, 224]) });
      return out[Object.keys(out)[0]].data;
    } catch (e) { console.warn("鱼种分类推理失败", e); return null; }
  }
  async function classifyLogits(cv, box) { return runClassifierLogits(cv, box); }
  async function classifyCrop(cv, box) {
    // Training used a 4% official-box margin.  The deployed detector boxes
    // were tested with 0% and 4%; 0% gave higher correct coverage on the two
    // validation videos, so keep 0 for the deployed model-box protocol.
    const logits = await runClassifierLogits(cv, box, 0);
    if (!logits) return null;
    const p = softmax(logits);
    const idx = Array.from(p.keys()).sort((a, b) => p[b] - p[a]).slice(0, 5);
    const out = idx.map(i => ({ name: clsLabels[String(i)] || String(i), prob: p[i] }));
    out.logits = logits;
    return out;
  }
  async function classifyDet(d) { return classifyCrop(canvas, d); }
  function speciesDecision(probs) {
    if (!probs || !probs.length) return null;
    const a = probs[0], b = probs[1] || { prob: 0 };
    // 物种判断与「是否有长重公式」解耦：分类是否接受只看模型输出；
    // supported/weightEligible 只描述后续估重是否具备模型，不再反过来抹掉鱼种。
    const lw = LWR.find(x => x.sci === a.name);
    const support = window.FISHFISH_SPECIES_SUPPORT && window.FISHFISH_SPECIES_SUPPORT.entries
      ? window.FISHFISH_SPECIES_SUPPORT.entries[a.name] : null;
    // Species acceptance is gated by an independently validated support entry,
    // not by the existence of an LWR row. No general FC class currently meets
    // the precision target, so most results stay candidates.
    const accept = !!(support && support.autoAccept)
      && a.prob >= (support.minProb != null ? support.minProb : 0.05)
      && a.prob >= (support.minMargin != null ? support.minMargin : 1.7) * (b.prob || 0);
    return {
      name: a.name, prob: a.prob, margin: a.prob - (b.prob || 0),
      accepted: accept, supported: !!lw, weightEligible: !!lw,
      support: support || null, supportStatus: support ? (support.autoAccept ? "validated_auto" : "validated_review") : "unlisted",
      scoreMeaning: "raw_softmax", modelVersion: "fishial-cls-v9.2-fc",
      top: probs
    };
  }

  async function analyzeVideo(local = false) {
    if (analyzing || detecting) return;
    if (!detSession && !legacySession) {
      await ensureModels();
      if (!detSession && !legacySession) { status.textContent = "模型加载失败，请刷新重试"; return; }
    }
    if (!video.duration || !isFinite(video.duration)) { status.textContent = "视频还没加载完"; return; }
    analyzing = true;
    analyzeBtn.disabled = true; detectBtn.disabled = true; scrub.disabled = true;
    video.pause();
    const startTime = video.currentTime;
    const dur = video.duration;
    // 主按钮分析整段；local=true 才用当前时刻附近的快速预览
    const N = local ? 30 : Math.min(80, Math.max(12, Math.round(dur * 2)));
    let t0, t1, rangeLabel;
    if (local) {
      const center = Math.min(Math.max(Number.isFinite(video.currentTime) ? video.currentTime : dur / 2, 0), dur);
      const win = Math.min(6, Math.max(2, dur * 0.25));
      t0 = Math.max(0, center - win / 2); t1 = Math.min(dur, center + win / 2);
      rangeLabel = `局部 ${t0.toFixed(1)}–${t1.toFixed(1)} s`;
    } else {
      t0 = 0; t1 = dur; rangeLabel = `整段 0.0–${dur.toFixed(1)} s`;
    }
    const samples = [];
    const clsOk = await ensureClassifier();
    try {
      for (let i = 0; i < N; i++) {
        const t = t0 + (t1 - t0) * (N === 1 ? 0 : i / (N - 1));
        status.textContent = (local ? "局部预览 " : "整段分析 ") + rangeLabel + " · " + (i + 1) + "/" + N + "…";
        await seekTo(t);
        const { dets, imageData, w, h } = await runDetection();
        // 每帧用自己的标定；手动定标跨帧沿用，不重复检测
        if (scaleSource !== "manual") detectScale(imageData, w, h, true);
        for (let di = 0; di < dets.length; di++) {
          const d = dets[di];
          const checks = qualityChecksFor(d, di, dets, w, h);
          d._blocked = checks.some(c => c.level === "block");
          d._checks = checks;
          d._px = d._blocked ? null : detLengthPx(d);
          d._mm = d._blocked ? null : detLengthMm(d);
          const sh = shapeMetrics(d);
          d._h = d._blocked ? null : sh.heightMm; d._a = d._blocked ? null : sh.areaMm2;
        }
        if (clsOk && i % 5 === 0) {
          for (const d of dets) if (!d._blocked) { const c = await classifyDet(d); if (c) d._cls = c; }
        }
        samples.push({ t, dets, hasScale: dets.length ? dets.some(d => d._mm != null) : null });
      }
      status.textContent = "关联多帧轨迹…";
      const tracks = [];
      samples.forEach((s, fi) => {
        const pairs = [];
        tracks.forEach((tr, ti) => {
          if (fi - tr.lastFrame > 3) return;
          s.dets.forEach((d, di) => {
            const iouV = boxIoU(tr.box, d);
            const cdist = Math.hypot((tr.box.x1 + tr.box.x2) / 2 - (d.x1 + d.x2) / 2, (tr.box.y1 + tr.box.y2) / 2 - (d.y1 + d.y2) / 2);
            const diag = Math.hypot(tr.box.x2 - tr.box.x1, tr.box.y2 - tr.box.y1);
            const near = cdist < 0.5 * diag;
            if (iouV >= 0.2 || near) pairs.push({ ti, di, score: iouV + (near ? 0.1 : 0) });
          });
        });
        pairs.sort((a, b) => b.score - a.score);
        const usedT = new Set(), usedD = new Set();
        for (const p of pairs) {
          if (usedT.has(p.ti) || usedD.has(p.di)) continue;
          usedT.add(p.ti); usedD.add(p.di);
          const tr = tracks[p.ti], d = s.dets[p.di];
          if (d._px != null) { tr.lengths.push(d._px); tr.mms.push(d._mm); tr.heights.push(d._h); tr.areas.push(d._a); tr.hitsValid++; }
          if (d._blocked) tr.blocked = (tr.blocked || 0) + 1;
          if (d._cls) { tr.clsProbs = tr.clsProbs || new Map(); for (const x of d._cls) tr.clsProbs.set(x.name, (tr.clsProbs.get(x.name) || 0) + x.prob); tr.clsN = (tr.clsN || 0) + 1; }
          tr.box = d; tr.lastFrame = fi; tr.hits++;
        }
        s.dets.forEach((d, di) => {
          if (!usedD.has(di)) tracks.push({ lengths: d._px != null ? [d._px] : [], mms: d._px != null ? [d._mm] : [], heights: d._px != null ? [d._h] : [], areas: d._px != null ? [d._a] : [], box: d, lastFrame: fi, hits: 1, hitsValid: d._px != null ? 1 : 0, blocked: d._blocked ? 1 : 0, firstFrame: fi, clsProbs: d._cls ? new Map(d._cls.map(x => [x.name, x.prob])) : null, clsN: d._cls ? 1 : 0 });
        });
      });
      const minHits = Math.max(2, Math.ceil(N * 0.2));
      const keep = tracks.filter(t => t.hits >= minHits && t.hitsValid >= Math.max(1, Math.ceil(minHits / 2))).sort((a, b) => b.hitsValid - a.hitsValid);
      // MAD 离群帧剔除：只保留 |x-中位数| ≤ 2×MAD 的帧（lengths 与 mms 同步）
      for (const tr of keep) {
        const pairs = tr.lengths.map((v, i) => ({ v, m: tr.mms[i], h: tr.heights[i], a: tr.areas[i] }));
        const med = quantile(pairs.map(p => p.v), 0.5);
        const mad = quantile(pairs.map(p => Math.abs(p.v - med)), 0.5);
        if (mad > 1e-6) {
          const inl = pairs.filter(p => Math.abs(p.v - med) <= 2 * mad);
          if (inl.length >= Math.max(2, Math.ceil(pairs.length * 0.5))) {
            tr.lengths = inl.map(p => p.v);
            tr.mms = inl.map(p => p.m);
            tr.heights = inl.map(p => p.h);
            tr.areas = inl.map(p => p.a);
          }
        }
      }
      for (const tr of keep) {
        if (tr.clsProbs && tr.clsProbs.size) {
          const n = tr.clsN || 1;
          const arr = [...tr.clsProbs.entries()].map(([name, prob]) => ({ name, prob: prob / n })).sort((a, b) => b.prob - a.prob).slice(0, 5);
          tr.species = speciesDecision(arr);
          if (tr.species && tr.hits < 3) tr.species.accepted = false;
        } else tr.species = null;
      }
      window.__fishTracks = keep.map(tr => ({ hits: tr.hits, lengths: tr.lengths.slice(), species: tr.species }));
      lastTracks = keep; lastTrackN = N;
      renderTracks(keep, N, rangeLabel, local);
      status.textContent = keep.length ? ((local ? "局部预览完成：" : "整段分析完成：") + keep.length + " 条轨迹（" + rangeLabel + "，采样 " + N + " 帧）") : "没有稳定的鱼轨迹";
    } catch (e) {
      console.error(e); status.textContent = "多帧分析失败：" + e.message;
    } finally {
      // 回跳期间保持 analyzing=true，避免全局 seeked 监听器清空刚算出的轨迹和结果
      await seekTo(startTime);
      analyzing = false;
      analyzeBtn.disabled = false; detectBtn.disabled = false; scrub.disabled = false;
      drawFrame(); drawOverlay();
    }
  }
  if (analyzeBtn) analyzeBtn.addEventListener("click", () => analyzeVideo(false));
  const analyzeLocalBtn = $("#upload-analyze-local");
  if (analyzeLocalBtn) analyzeLocalBtn.addEventListener("click", () => analyzeVideo(true));

  function renderTracks(tracks, N, rangeLabel, local) {
    if (!tracks.length) { results.innerHTML = ""; return; }
    const lwrBy = name => name ? LWR.find(x => x.sci === name) : null;
    const ents = tracks.map((tr, i) => {
      const px = tr.lengths.filter(v => v != null);
      const usable = tr.mms.filter(v => v != null);
      const medMm = usable.length ? quantile(usable, 0.5) : null;
      const medCm = medMm != null ? medMm / 10 : null;
      const hs = tr.heights.filter(v => v != null), as = tr.areas.filter(v => v != null);
      const medH = hs.length ? quantile(hs, 0.5) : null;
      const medA = as.length ? quantile(as, 0.5) : null;
      const manual = tr.speciesOverride || null;
      const auto = tr.species && tr.species.accepted ? tr.species.name : null;
      const spName = manual || auto;
      const lw = lwrBy(spName);
      let medW = null, modelB = null, sigmaRes = null, modelLabel = "—", sigmaLen = 0, unc = null;
      if (!lw && !manual && tr.species) {
        // 自动结果存在但未达接受阈值：保留候选，不用于估重
      }
      if (weightModel.value === "custom" && medCm) {
        const cp = weightParams(null);
        if (cp) { medW = cp.a * Math.pow(medCm, cp.b); modelB = cp.b; sigmaRes = null; sigmaLen = scaleErrorFrac(); modelLabel = "自定义 a·L^b"; }
      } else if (weightModel.value === "calibrated" && calibModel && medCm) {
        medW = predictCalib(medCm, medA != null ? medA / 100 : null, medH != null ? medH / 10 : null);
        if (medW) { modelB = calibModel.params[1]; sigmaRes = calibModel.sigmaRes; sigmaLen = scaleErrorFrac(); if (calibModel.type === "B") sigmaLen *= 2; modelLabel = "本地标定（模型" + calibModel.type + "）"; }
      } else if (medCm && lw) {
        medW = lw.a * Math.pow(medCm, lw.b); modelB = lw.b; sigmaRes = lw.sigmaRes; sigmaLen = scaleErrorFrac(); modelLabel = "长重公式 · " + lw.zh;
      }
      if (medW && modelB != null) unc = FishUncertainty.interval(medW, modelB, sigmaLen, sigmaRes);
      let status = "待确认";
      if (medW) status = "已估重";
      else if (!medCm) status = "缺少尺度";
      else if (manual) status = "已人工修正，但无适用长重模型";
      else if (tr.species && !tr.species.accepted) status = "鱼种不确定";
      else if (!spName) status = "鱼种未识别";
      else if (!lw) status = "已识别，无适用长重模型";
      return { tr, i, medCm, medMm, medH, medA, medW, unc, spName, lw, status, modelLabel, sigmaLen };
    });
    const weighed = ents.filter(e => e.medW != null);
    const subtotal = weighed.length ? weighed.reduce((a, e) => a + e.medW, 0) : null;
    const complete = ents.length > 0 && weighed.length === ents.length ? subtotal : null;
    const fmtG = v => v == null ? "待确认" : v.toFixed(0) + " g";
    const spSummary = {};
    for (const e of ents) { const k = e.spName || "未知/待确认"; spSummary[k] = (spSummary[k] || 0) + 1; }
    const spText = Object.entries(spSummary).map(([k, v]) => k + " " + v + " 尾").join(" · ");
    let html = `<div class="card"><h3>整段分析汇总</h3>
      ${kv("分析范围", rangeLabel || ("采样 " + N + " 帧"))}
      ${kv("已跟踪候选实体", ents.length + " 条")}
      ${kv("已估重 / 待确认", weighed.length + " / " + (ents.length - weighed.length))}
      ${kv("已估算部分重量", fmtG(subtotal))}
      ${kv("完整批次总重量", complete == null ? "待确认（有实体未识别/无尺度/被拦截）" : fmtG(complete))}
      ${kv("按鱼种", spText || "—")}
      <div class="tagline">统计模式：封闭批次（当前视频范围）。每个实体只贡献一次；未识别、无尺度、遮挡严重或身份不确定的实体保留为待确认，不当作 0。没有实称真值时，这不是准确率。</div></div>`;
    const allNoScale = tracks.every(tr => tr.mms.every(v => v == null));
    if (allNoScale) html += `<div class="card"><div class="warn">⚠ 所有采样帧都没有比例尺：绝对体长与重量为待确认；检测/分类/跟踪仍有效。</div></div>`;
    if (weightModel.value === "custom" && !weightParams(lwrBy(speciesSelect.value))) html += `<div class="card"><div class="warn">⚠ 自定义 a、b 未填写或不合法，无法用自定义模型估重</div></div>`;
    ents.forEach(e => {
      const tr = e.tr, i = e.i;
      const q1Mm = tr.mms.filter(v => v != null).length ? quantile(tr.mms.filter(v => v != null), 0.25) : null;
      const q3Mm = tr.mms.filter(v => v != null).length ? quantile(tr.mms.filter(v => v != null), 0.75) : null;
      const h1 = tr.heights.filter(v => v != null).length ? quantile(tr.heights.filter(v => v != null), 0.25) : null;
      const h3 = tr.heights.filter(v => v != null).length ? quantile(tr.heights.filter(v => v != null), 0.75) : null;
      const a1 = tr.areas.filter(v => v != null).length ? quantile(tr.areas.filter(v => v != null), 0.25) : null;
      const a3 = tr.areas.filter(v => v != null).length ? quantile(tr.areas.filter(v => v != null), 0.75) : null;
      const autoText = tr.species ? `自动：${tr.species.name}（p=${(tr.species.prob * 100).toFixed(1)}%，${tr.species.accepted ? "接受" : "不确定"}；top2 ${tr.species.top && tr.species.top[1] ? (tr.species.top[1].name + " " + (tr.species.top[1].prob * 100).toFixed(1) + "%") : "—"}）` : "自动：无";
      const selected = e.spName || "";
      const opts = [`<option value="">未知/待确认</option>`]
        .concat(e.spName && !LWR.find(x => x.sci === e.spName) ? [`<option value="${e.spName}" selected>自动候选：${e.spName}（无长重模型）</option>`] : [])
        .concat(LWR.map(x => `<option value="${x.sci}" ${selected === x.sci ? "selected" : ""}>${x.zh}（${x.sci}）</option>`)).join("");
      html += `<div class="card"><h3>实体 #${i + 1} · ${tr.hitsValid || 0}/${N} 有效帧${tr.blocked ? " · 拦截 " + tr.blocked : ""} · ${e.status}</h3>
        <div class="stat-tiles">
          <div class="stat"><div class="label">体长中位数</div><div class="value">${e.medCm != null ? e.medCm.toFixed(2) : "—"}<small class="unit">cm</small></div></div>
          <div class="stat"><div class="label">单帧中位像素</div><div class="value">${tr.lengths.filter(v=>v!=null).length ? quantile(tr.lengths.filter(v=>v!=null),0.5).toFixed(0) : "—"}<small class="unit">px</small></div></div>
        </div>
        ${q1Mm != null ? kv("体长 IQR", (q1Mm / 10).toFixed(2) + "–" + (q3Mm / 10).toFixed(2) + " cm") : ""}
        ${e.medH != null ? kv("体高中位数", (e.medH / 10).toFixed(2) + " cm" + (h1 != null ? "（IQR " + (h1 / 10).toFixed(2) + "–" + (h3 / 10).toFixed(2) + "）" : "")) : ""}
        ${e.medA != null ? kv("侧面积中位数", (e.medA / 100).toFixed(2) + " cm²" + (a1 != null ? "（IQR " + (a1 / 100).toFixed(2) + "–" + (a3 / 100).toFixed(2) + "）" : "")) : ""}
        ${e.medW ? kv("估重中位数", e.medW.toFixed(1) + " g") : kv("估重", "—")}
        ${e.unc ? kv("90% 区间", e.unc.lo.toFixed(0) + " – " + e.unc.hi.toFixed(0) + " g") : ""}
        ${kv("鱼种", `<select class="track-species" data-i="${i}">${opts}</select> <span class="muted small">${autoText}</span>`)}
        ${kv("估重模型", e.modelLabel)}
        <div class="tagline">画面中虚线框 #${i + 1} 为该轨迹最后一次出现的位置。${tr.mms.some(v => v == null) ? "部分帧无比例尺或被质量门禁拦截，仅统计有效帧。" : ""}体重由模型推导，仅为估计值。</div>
      </div>`;
    });
    results.innerHTML = html;
    results.querySelectorAll(".track-species").forEach(sel => sel.addEventListener("change", () => {
      const idx = Number(sel.dataset.i);
      tracks[idx].speciesOverride = sel.value || null;
      renderTracks(tracks, N, rangeLabel, local);
    }));
  }

  function findAruco(imageData, markerMm) {
    if (!arDetectors.length) return null;
    const markers = arDetectors.flatMap(d => d.detect(imageData)).filter((m) => {
      const c = sortCorners(m.corners);
      const sides = [dist(c[0], c[1]), dist(c[1], c[2]), dist(c[2], c[3]), dist(c[3], c[0])];
      const minSide = Math.min(...sides), maxSide = Math.max(...sides);
      return (m.hammingDistance == null || m.hammingDistance <= 2) && minSide >= 24 && maxSide / minSide <= 1.6;
    });
    if (!markers.length) return null;
    // 画面里可能同时出现伪标记；取面积最大的那个，而不是数组第一个。
    const m = markers.reduce((best, x) => {
      const area = (mm) => {
        const c = sortCorners(mm.corners);
        let s = 0;
        for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4]; s += a.x * b.y - b.x * a.y; }
        return Math.abs(s) / 2;
      };
      return area(x) > area(best) ? x : best;
    });
    const rect = homographyFromRect(m.corners, markerMm, markerMm);
    if (!rect) return null;
    const cs = sortCorners(m.corners);
    return { H: rect.H, mmPerPx: rect.mmPerPx, id: m.id,
      center: { x: cs.reduce((a, p) => a + p.x, 0) / 4, y: cs.reduce((a, p) => a + p.y, 0) / 4 } };
  }

  async function detectTiled(cv, tiles = 3, overlap = 0.1) {
    const W = cv.width, H = cv.height, all = [];
    for (let iy = 0; iy < tiles; iy++) {
      for (let ix = 0; ix < tiles; ix++) {
        let x0 = Math.floor(ix * W / tiles), y0 = Math.floor(iy * H / tiles);
        let x1 = Math.ceil((ix + 1) * W / tiles), y1 = Math.ceil((iy + 1) * H / tiles);
        const ox = overlap * W / tiles, oy = overlap * H / tiles;
        x0 = Math.max(0, Math.floor(x0 - ox)); y0 = Math.max(0, Math.floor(y0 - oy));
        x1 = Math.min(W, Math.ceil(x1 + ox)); y1 = Math.min(H, Math.ceil(y1 + oy));
        const tw = x1 - x0, th = y1 - y0;
        if (tw < 16 || th < 16) continue;
        const tc = document.createElement("canvas"); tc.width = tw; tc.height = th;
        const tg = tc.getContext("2d", { willReadFrequently: true });
        tg.drawImage(cv, x0, y0, tw, th, 0, 0, tw, th);
        const im = tg.getImageData(0, 0, tw, th);
        const boxes = await detectFishial(im, tw, th);
        for (const b of boxes) all.push({ x1: b.x1 + x0, y1: b.y1 + y0, x2: b.x2 + x0, y2: b.y2 + y0, score: b.score });
      }
    }
    all.sort((a, b) => b.score - a.score);
    const keep = [];
    for (const b of all) {
      if (keep.every(k => iou(k, b) < DET_IOU)) keep.push(b);
      if (keep.length >= 40) break;
    }
    return keep;
  }

  async function detectOnCanvas(cv) {
    const w = cv.width, h = cv.height;
    const imageData = cv.getContext("2d").getImageData(0, 0, w, h);
    let dets = [];
    if (detectorMode === "fishvis" && fvSession) {
      try {
        const boxes = await detectYolo(imageData, w, h);
        for (const b of boxes) {
          const d = await segmentFishial(b, cv, w, h);
          if (d) dets.push(d);
        }
      } catch (e) { console.warn("FishVIS 检测推理失败", e); }
    } else if (detSession && segSession) {
      try {
        const boxes = tiledMode ? await detectTiled(cv, 3, 0.1) : await detectFishial(imageData, w, h);
        for (const b of boxes) {
          const d = await segmentFishial(b, cv, w, h);
          if (d) dets.push(d);
        }
      } catch (e) { console.warn("Fishial 推理失败，回退旧模型", e); }
    }
    if (dets.length === 0 && !window.FISHFISH_NO_FALLBACK) {
      await ensureLegacy();
      dets = await detectLegacy(imageData, w, h);
    }
    return dets;
  }

  async function detectBoxesOnCanvas(cv) {
    const w = cv.width, h = cv.height;
    const imageData = cv.getContext("2d").getImageData(0, 0, w, h);
    if (detectorMode === "fishvis" && fvSession) {
      try { return await detectYolo(imageData, w, h); }
      catch (e) { console.warn("FishVIS 检测推理失败", e); }
    }
    if (detSession) {
      try { return tiledMode ? await detectTiled(cv, 3, 0.1) : await detectFishial(imageData, w, h); }
      catch (e) { console.warn("Fishial 检测失败，回退旧模型", e); }
    }
    await ensureLegacy();
    return await detectLegacy(imageData, w, h);
  }

  function measure(d, scale) {
    const g = fishGeometry(d);
    const mm = detLengthMm(d, scale || null);
    const sh = shapeMetrics(d, scale || null);
    return {
      lenMm: mm,
      lenPx: detLengthPx(d),
      method: g.useMid ? "midline" : "feret",
      heightMm: sh.heightMm,
      areaMm2: sh.areaMm2,
      flags: []
    };
  }

  // ---------- 比例尺（ArUco homography + 手动）----------
  function setTiled(v) { tiledMode = !!v; }

  function pipelineStatus() {
    return {
      detector: detectorMode === "fishvis" ? !!fvSession : !!(detSession || legacySession),
      fvDetector: !!fvSession,
      detectorMode,
      classifier: !!clsSession,
      classifierError: clsError,
      modelError: modelError,
      classifierVersion: "fishial-cls-v9.2-fc",
      modelBundleVersion: (window.FISHFISH_MODEL_MANIFEST && window.FISHFISH_MODEL_MANIFEST.bundleVersion) || null,
      executionProvider: "wasm/webgpu"
    };
  }

  function resetCalibration() {
    arucoH = null; scaleMmPerPx = null; scaleSource = null; rulerFit = null; refCenter = null;
    manualPts = []; manualMode = false; rectPts = []; rulerPts = []; laserPts = [];
    if (manualApply) manualApply.style.display = "none";
    if (manualStart) manualStart.textContent = "开始标定";
    if (results) results.innerHTML = "";
    if (scaleInfo) scaleInfo.textContent = "标定已清除；请重新选择参照物。";
  }
  function detectScale(imageData, w, h, quiet) {
    // 只有 ArUco 定标需要逐帧重找；矩形/刻度尺/激光/手动定标跨帧沿用
    if (scaleSource === "aruco") { arucoH = null; arucoInfo = ""; }
    if (!arDetectors.length) {
      if (!quiet) scaleInfo.textContent = "ArUco 检测器不可用 —— 请手动两点定标";
      return;
    }
    const markerRaw = markerMmInput.value.trim();
    const markerMm = Number(markerRaw);
    if (!markerRaw || !isFinite(markerMm) || markerMm <= 0) {
      if (scaleSource === "aruco") { arucoH = null; scaleMmPerPx = null; scaleSource = null; }
      if (!quiet) scaleInfo.textContent = "请先填写 ArUco 标定卡的实际边长（mm）；未确认物理尺寸时不会给出绝对体长/体重。";
      return;
    }
    const found = findAruco(imageData, markerMm);
    if (found) {
      arucoH = found.H;
      scaleMmPerPx = found.mmPerPx;
      scaleSource = "aruco";
      arucoInfo = "ArUco id=" + found.id;
      if (!quiet) scaleInfo.textContent = "✅ 检测到 ArUco 标定卡 id=" + found.id + "（边长 " + markerMm + " mm）：已用四角单应把鱼体端点映射到标定卡平面，斜拍会做透视纠正。";
    } else if (scaleSource === "rect") {
      if (!quiet) scaleInfo.textContent = "本帧未检测到 ArUco，沿用矩形参照物定标（四点单应）";
    } else if (scaleSource === "ruler" && rulerFit) {
      if (!quiet) scaleInfo.textContent = "沿用刻度尺定标（拟合误差 " + rulerFit.maxResid.toFixed(1) + " mm）";
    } else if (scaleSource === "laser") {
      if (!quiet) scaleInfo.textContent = "沿用激光标尺 " + scaleMmPerPx.toFixed(4) + " mm/像素";
    } else if (scaleSource === "manual") {
      if (!quiet) scaleInfo.textContent = "本帧未检测到 ArUco，沿用手动定标 " + scaleMmPerPx.toFixed(4) + " mm/像素";
    } else {
      scaleMmPerPx = null; scaleSource = null;
      if (!quiet) scaleInfo.textContent = "未检测到 ArUco 标定卡 —— 可手动两点定标，或跳过（只出相对尺寸）";
    }
  }
  if (markerMmInput) markerMmInput.addEventListener("input", () => {
    if (scaleSource === "aruco") {
      arucoH = null; scaleMmPerPx = null; scaleSource = null;
      scaleInfo.textContent = "标定卡边长已修改，请重新检测比例尺；旧的绝对长度/体重已失效。";
      if (detections.length) { renderTracks(lastTracks || [], lastTrackN || 0, "已失效", false); }
    }
  });
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function sortCorners(c) {
    // 按质心角度排序，再从左上角开始。旧实现用 x+y / y-x 猜四角，
    // 当矩形/ArUco 旋转超过约 45° 时会排错顺序，导致单应矩阵错位。
    const pts = c.map(p => ({ x: p.x, y: p.y }));
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    pts.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    let k = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i].x + pts[i].y < pts[k].x + pts[k].y) k = i;
    const out = pts.slice(k).concat(pts.slice(0, k));
    // y 轴向下时，顺时针 TL→TR→BR→BL 的叉积为正；若为负则反转
    const cr = (out[1].x - out[0].x) * (out[2].y - out[1].y) - (out[1].y - out[0].y) * (out[2].x - out[1].x);
    return cr < 0 ? [out[0], out[3], out[2], out[1]] : out;
  }

  // 手动两点定标：只有「开始标定」后，点击才被当作定标点
  manualStart.addEventListener("click", () => {
    if (manualMode) {
      manualMode = false; manualPts = []; manualApply.style.display = "none";
      manualStart.textContent = "开始标定";
      scaleInfo.textContent = "已取消手动定标；原有比例尺不受影响。";
      drawOverlay(); return;
    }
    resetCalibration(); manualMode = true; manualPts = []; manualApply.style.display = "none";
    manualStart.textContent = "取消标定";
    scaleInfo.textContent = "手动定标中：请在画面里点两个已知距离的点；再点一次「取消标定」可退出。";
    drawOverlay();
  });
  function canvasPoint(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height };
  }

  // ---- 已知尺寸矩形（T13a）----
  function rectDims() {
    if (rectPreset.value === "custom") return [Number(rectW.value), Number(rectH.value)];
    const [w, h] = rectPreset.value.split("x").map(Number);
    return [w, h];
  }
  function validQuad(pts) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4];
      const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cr) < 1e-6) return false;
      const s = Math.sign(cr);
      if (sign && s !== sign) return false;
      sign = s;
    }
    const side = (i) => Math.hypot(pts[i].x - pts[(i + 1) % 4].x, pts[i].y - pts[(i + 1) % 4].y);
    const s0 = side(0), s1 = side(1), s2 = side(2), s3 = side(3);
    if (Math.min(s0, s1, s2, s3) < 30) return false;
    const r1 = s0 / s2, r2 = s1 / s3;
    return r1 >= 0.5 && r1 <= 2 && r2 >= 0.5 && r2 <= 2;
  }
  rectPreset.addEventListener("change", () => {
    const custom = rectPreset.value === "custom";
    rectW.style.display = custom ? "" : "none";
    rectH.style.display = custom ? "" : "none";
  });
  rectStart.addEventListener("click", () => {
    resetCalibration(); rectMode = true; rectPts = []; manualMode = false; rulerMode = false; laserMode = false;
    rectInfo.textContent = "已点击 0/4 个角";
    scaleInfo.textContent = "矩形定标中：请依次点击参照物四个角（顺序不限）";
    drawOverlay();
  });
  function handleRectClick(e) {
    rectPts.push(canvasPoint(e));
    rectInfo.textContent = "已点击 " + rectPts.length + "/4 个角";
    drawOverlay();
    if (rectPts.length < 4) return;
    const [wMm, hMm] = rectDims();
    if (!wMm || !hMm) { rectInfo.textContent = "请先填写矩形的长和宽（mm）"; rectPts = []; drawOverlay(); return; }
    if (!validQuad(rectPts)) { rectInfo.textContent = "四点不构成合理凸四边形（或边太短），请重新点击"; rectPts = []; drawOverlay(); return; }
    const r = homographyFromRect(rectPts, wMm, hMm);
    if (!r) { rectInfo.textContent = "单应求解失败，请重新点击"; rectPts = []; return; }
    arucoH = r.H; scaleMmPerPx = r.mmPerPx; scaleSource = "rect"; arucoInfo = "矩形参照物";
    refCenter = { x: rectPts.reduce((a, q) => a + q.x, 0) / 4, y: rectPts.reduce((a, q) => a + q.y, 0) / 4 };
    rectPresetName = rectPreset.options[rectPreset.selectedIndex].text.split("（")[0];
    rectMode = false;
    rectInfo.textContent = "✅ 矩形定标完成：" + wMm + "×" + hMm + " mm，比例尺 " + r.mmPerPx.toFixed(4) + " mm/像素";
    scaleInfo.textContent = "✅ 矩形参照物定标：四点单应，斜拍会做透视纠正";
    if (selectedFish != null) renderResult(selectedFish);
    drawOverlay();
  }

  // ---- 刻度尺 / 量鱼板（T13b）----
  rulerStart.addEventListener("click", () => {
    resetCalibration(); rulerMode = true; rulerPts = []; rulerList.innerHTML = ""; rulerDone.disabled = true;
    manualMode = false; rectMode = false; laserMode = false;
    rulerInfo.textContent = "已点 0 个刻度";
    scaleInfo.textContent = "刻度尺定标中：沿尺子点击刻度并输入读数（mm）";
    drawOverlay();
  });
  function handleRulerClick(e) {
    const p = canvasPoint(e);
    const v = prompt("这个刻度的读数（mm）？");
    if (v == null) return;
    const mm = Number(v);
    if (!v.trim() || !isFinite(mm)) { rulerInfo.textContent = "读数无效，已忽略这个点"; return; }
    rulerPts.push({ x: p.x, y: p.y, mm });
    rulerList.innerHTML = rulerPts.map((q, i) => `<li>#${i + 1}: ${q.mm} mm @ (${q.x.toFixed(0)}, ${q.y.toFixed(0)})</li>`).join("");
    rulerDone.disabled = rulerPts.length < 3;
    rulerInfo.textContent = "已点 " + rulerPts.length + " 个刻度";
    drawOverlay();
  }
  rulerDone.addEventListener("click", () => {
    if (rulerPts.length < 3) return;
    const fit = fitRuler(rulerPts);
    if (!fit) { rulerInfo.textContent = "拟合失败：请检查刻度读数"; return; }
    rulerFit = fit; scaleSource = "ruler"; arucoH = null; scaleMmPerPx = null; rulerMode = false;
    refCenter = { x: rulerPts.reduce((a, q) => a + q.x, 0) / rulerPts.length, y: rulerPts.reduce((a, q) => a + q.y, 0) / rulerPts.length };
    rulerInfo.textContent = "✅ 刻度尺定标完成，最大拟合残差 " + fit.maxResid.toFixed(2) + " mm" + (fit.maxResid > 3 ? "（建议重新点选）" : "");
    scaleInfo.textContent = rulerInfo.textContent;
    if (selectedFish != null) renderResult(selectedFish);
    drawOverlay();
  });

  // ---- 平行激光标尺（T13c）----
  function findLaserSpots(imageData) {
    const W = 320, H = Math.round(imageData.height * W / imageData.width);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d", { willReadFrequently: true });
    const tmp = document.createElement("canvas"); tmp.width = imageData.width; tmp.height = imageData.height;
    tmp.getContext("2d").putImageData(imageData, 0, 0);
    g.drawImage(tmp, 0, 0, W, H);
    const p = g.getImageData(0, 0, W, H).data;
    const mask = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      const r = p[4 * i], gg = p[4 * i + 1], b = p[4 * i + 2];
      if ((r > 200 && r - gg > 80 && r - b > 80) || (gg > 200 && gg - r > 80 && gg - b > 60)) mask[i] = 1;
    }
    const label = new Int32Array(W * H).fill(-1), stack = new Int32Array(W * H), comps = [];
    let next = 0;
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i] || label[i] >= 0) continue;
      let top = 0, count = 0, sx = 0, sy = 0;
      stack[top++] = i; label[i] = next;
      while (top) {
        const q = stack[--top]; count++; sx += q % W; sy += (q / W) | 0;
        const x = q % W, y = (q / W) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const k = ny * W + nx;
          if (mask[k] && label[k] < 0) { label[k] = next; stack[top++] = k; }
        }
      }
      comps.push({ area: count, x: sx / count, y: sy / count });
      next++;
    }
    comps.sort((a, b) => b.area - a.area);
    return comps.slice(0, 2).filter(cp => cp.area >= 3).map(cp => ({ x: cp.x * imageData.width / W, y: cp.y * imageData.height / H }));
  }
  laserAuto.addEventListener("click", () => {
    drawFrame();
    const im = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const spots = findLaserSpots(im);
    const mm = Number(laserMm.value) || 100;
    if (spots.length < 2) { laserInfo.textContent = "没有找到两个光点，请点「手动点光点」"; return; }
    const dPx = Math.hypot(spots[0].x - spots[1].x, spots[0].y - spots[1].y);
    if (dPx < 5) { laserInfo.textContent = "两个光点太近，无法定标"; return; }
    scaleMmPerPx = mm / dPx; scaleSource = "laser"; arucoH = null;
    refCenter = { x: (spots[0].x + spots[1].x) / 2, y: (spots[0].y + spots[1].y) / 2 };
    laserInfo.textContent = "✅ 激光标尺：间距 " + mm + " mm / " + dPx.toFixed(0) + " px = " + scaleMmPerPx.toFixed(4) + " mm/像素";
    scaleInfo.textContent = laserInfo.textContent;
    if (selectedFish != null) renderResult(selectedFish);
  });
  laserManual.addEventListener("click", () => {
    resetCalibration(); laserMode = true; laserPts = []; manualMode = false; rectMode = false; rulerMode = false;
    laserInfo.textContent = "请点击两个激光光点（0/2）";
  });
  function handleLaserClick(e) {
    laserPts.push(canvasPoint(e));
    laserInfo.textContent = "请点击两个激光光点（" + laserPts.length + "/2）";
    drawOverlay();
    if (laserPts.length < 2) return;
    const mm = Number(laserMm.value) || 100;
    const dPx = Math.hypot(laserPts[0].x - laserPts[1].x, laserPts[0].y - laserPts[1].y);
    laserMode = false;
    if (dPx < 5) { laserInfo.textContent = "两点太近，请重新点"; laserPts = []; return; }
    scaleMmPerPx = mm / dPx; scaleSource = "laser"; arucoH = null;
    refCenter = { x: (laserPts[0].x + laserPts[1].x) / 2, y: (laserPts[0].y + laserPts[1].y) / 2 };
    laserInfo.textContent = "✅ 激光标尺：间距 " + mm + " mm / " + dPx.toFixed(0) + " px = " + scaleMmPerPx.toFixed(4) + " mm/像素";
    scaleInfo.textContent = laserInfo.textContent;
    if (selectedFish != null) renderResult(selectedFish);
    drawOverlay();
  }

  canvas.addEventListener("click", (e) => {
    if (rectMode) { handleRectClick(e); return; }
    if (rulerMode) { handleRulerClick(e); return; }
    if (laserMode) { handleLaserClick(e); return; }
    if (!manualMode) { clickFish(e); return; }
    const p = canvasPoint(e);
    manualPts.push(p);
    if (manualPts.length >= 2) { manualApply.style.display = "inline-block"; manualMode = false; manualStart.textContent = "重新标定"; }
    drawOverlay();
  });

  // 切换参照物方案时清除未完成的点
  document.querySelectorAll("#ref-tiers .ref-tier").forEach(el => el.addEventListener("click", () => {
    rectMode = false; rectPts = []; rulerMode = false; rulerPts = []; laserMode = false; laserPts = [];
    rectInfo.textContent = ""; rulerInfo.textContent = ""; laserInfo.textContent = ""; rulerDone.disabled = true;
    drawOverlay();
  }));
  manualApply.addEventListener("click", () => {
    const mm = Number(manualMm.value);
    if (!mm || mm <= 0 || manualPts.length < 2) { scaleInfo.textContent = "请输入正数实际距离，并选择两个点。"; return; }
    const px = dist(manualPts[0], manualPts[1]);
    if (px < 8) { scaleInfo.textContent = "两点太近（<8 px），请重新选择。"; return; }
    scaleMmPerPx = mm / px;
    arucoH = null;
    scaleSource = "manual";
    refCenter = { x: (manualPts[0].x + manualPts[1].x) / 2, y: (manualPts[0].y + manualPts[1].y) / 2 };
    scaleInfo.textContent = "✅ 手动定标：比例尺 " + scaleMmPerPx.toFixed(4) + " mm/像素（" + mm + " mm / " + px.toFixed(0) + " px）。换帧后仍沿用此定标；点「重新标定」可修改。";
    manualPts = [];
    manualMode = false;
    manualStart.textContent = "重新标定";
    if (selectedFish != null) renderResult(selectedFish);
    drawOverlay();
  });

  // ---------- 体长（掩膜最大外接距离 Feret）----------
  // 等效椭圆主轴（4σ）对长条鱼形会系统性偏大；Feret 直径（掩膜点集最大两点距离）
  // 更接近“吻端→尾鳍末端”的全长，且与朝向无关。返回端点用于 homography 映射。
  function maskFeretPx(mask, w, h) {
    const pts = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) pts.push([x, y]);
    if (pts.length < 10) return { len: 0, a: null, b: null };
    // 凸包（Andrew monotone chain）
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    let best = 0, pa = null, pb = null;
    for (let i = 0; i < hull.length; i++) for (let j = i + 1; j < hull.length; j++) {
      const dx = hull[i][0] - hull[j][0], dy = hull[i][1] - hull[j][1];
      const d = dx * dx + dy * dy;
      if (d > best) { best = d; pa = hull[i]; pb = hull[j]; }
    }
    return { len: Math.sqrt(best), a: pa, b: pb };
  }

  // ---------- 中轴长度（弯曲鱼体，T14）----------
  function zhangSuen(bin, w, h) {
    const img = new Uint8Array(bin);
    let changed = true;
    const at = (x, y) => img[y * w + x];
    while (changed) {
      changed = false;
      for (let step = 0; step < 2; step++) {
        const del = [];
        for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
          if (!at(x, y)) continue;
          const p2 = at(x, y - 1), p3 = at(x + 1, y - 1), p4 = at(x + 1, y), p5 = at(x + 1, y + 1),
            p6 = at(x, y + 1), p7 = at(x - 1, y + 1), p8 = at(x - 1, y), p9 = at(x - 1, y - 1);
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
          let A = 0; for (let k = 0; k < 8; k++) if (!seq[k] && seq[k + 1]) A++;
          if (A !== 1) continue;
          if (step === 0) { if (p2 * p4 * p6 || p4 * p6 * p8) continue; }
          else { if (p2 * p4 * p8 || p2 * p6 * p8) continue; }
          del.push(y * w + x);
        }
        if (del.length) { for (const i of del) img[i] = 0; changed = true; }
      }
    }
    return img;
  }

  function skeletonDiameter(sk, w, h) {
    const pts = [];
    for (let i = 0; i < sk.length; i++) if (sk[i]) pts.push(i);
    if (pts.length < 10) return null;
    const nbrs = (i) => {
      const x = i % w, y = (i / w) | 0, out = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (sk[q]) out.push(q);
      }
      return out;
    };
    // BFS 找最远点
    const bfsFar = (start) => {
      const dist = new Map([[start, 0]]), q = [start];
      let far = start;
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi];
        for (const v of nbrs(u)) {
          if (!dist.has(v)) { dist.set(v, dist.get(u) + 1); q.push(v); if (dist.get(v) > dist.get(far)) far = v; }
        }
      }
      return far;
    };
    const A = bfsFar(pts[0]);
    // Dijkstra（斜向 √2），同时记录路径
    const dist = new Map([[A, 0]]), prev = new Map(), pq = [[0, A]];
    while (pq.length) {
      pq.sort((a, b) => a[0] - b[0]);
      const [d, u] = pq.shift();
      if (d > dist.get(u)) continue;
      const ux = u % w, uy = (u / w) | 0;
      for (const v of nbrs(u)) {
        const wgt = Math.hypot((v % w) - ux, ((v / w) | 0) - uy);
        const nd = d + wgt;
        if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); prev.set(v, u); pq.push([nd, v]); }
      }
    }
    let B = A;
    for (const [k, v] of dist) if (v > (dist.get(B) ?? -1)) B = k;
    const path = []; let cur = B;
    while (cur !== undefined) { path.push(cur); if (cur === A) break; cur = prev.get(cur); }
    path.reverse(); // A → B
    return { path, len: dist.get(B) || 0 };
  }

  function maskMidlinePx(mask, w, h) {
    let m = mask, mw = w, mh = h, k = 1;
    if (w * h > 250000) {
      k = Math.max(w, h) / 500;
      mw = Math.max(4, Math.round(w / k)); mh = Math.max(4, Math.round(h / k));
      const small = new Uint8Array(mw * mh);
      for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
        small[y * mw + x] = mask[Math.min(h - 1, Math.floor(y * k)) * w + Math.min(w - 1, Math.floor(x * k))];
      }
      m = small; w = mw; h = mh;
    }
    const sk = zhangSuen(m, w, h);
    const res = skeletonDiameter(sk, w, h);
    if (!res) return { len: 0, a: null, b: null, path: [] };
    const path = res.path;
    const extend = (fromStart) => {
      const idxs = fromStart ? path : [...path].reverse();
      const p0 = idxs[0], p1 = idxs[Math.min(10, idxs.length - 1)];
      let x0 = p0 % w, y0 = (p0 / w) | 0, x1 = p1 % w, y1 = (p1 / w) | 0;
      let dx = x0 - x1, dy = y0 - y1; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
      let x = x0, y = y0, ext = 0;
      for (let s = 0; s < 200; s++) {
        x += dx; y += dy;
        const xi = Math.round(x), yi = Math.round(y);
        if (xi < 0 || yi < 0 || xi >= w || yi >= h || !m[yi * w + xi]) break;
        ext++;
      }
      return { x, y, ext };
    };
    const eA = extend(true), eB = extend(false);
    // 平滑：每 5 个点取一次
    const pts = [];
    for (let i = 0; i < path.length; i += 5) pts.push([path[i] % w, (path[i] / w) | 0]);
    const last = path[path.length - 1];
    pts.push([last % w, (last / w) | 0]);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    len += eA.ext + eB.ext;
    const scale = (p) => [p[0] * k, p[1] * k];
    const a = scale([eA.x, eA.y]), b = scale([eB.x, eB.y]);
    const chord = Math.hypot(a[0] - b[0], a[1] - b[1]);
    return { len: len * k, chord, curved: len * k > chord * 1.10, a, b, path: pts.map(scale) };
  }

  // 轮廓追踪（Moore 邻域，顺时针）
  function traceContour(mask, w, h) {
    let sx = -1, sy = -1;
    for (let y = 0; y < h && sx < 0; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { sx = x; sy = y; break; }
    if (sx < 0) return [];
    const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    const pts = [];
    let x = sx, y = sy, dir = 0, guard = 0;
    do {
      pts.push([x, y]);
      let found = false;
      for (let k = 0; k < 8; k++) {
        const d = (dir + 6 + k) % 8;
        const nx = x + dirs[d][0], ny = y + dirs[d][1];
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && mask[ny * w + nx]) { x = nx; y = ny; dir = d; found = true; break; }
      }
      if (!found) break;
    } while ((x !== sx || y !== sy) && ++guard < 200000);
    return pts;
  }
  function polygonArea(pts) {
    if (pts.length < 3) return 0;
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(s) / 2;
  }

  // 体高 / 侧面积（mm、mm²）
  function shapeMetrics(d, scale) {
    if (!scale && d._shape) return d._shape;
    const H = scale ? (scale.H || null) : arucoH;
    const mmPerPx = scale ? (scale.mmPerPx || null) : scaleMmPerPx;
    let mask = d.mask, mw = d.bw, mh = d.bh, k = 1;
    if (mw * mh > 1000000) {
      k = Math.sqrt(mw * mh / 1000000);
      mw = Math.max(8, Math.round(mw / k)); mh = Math.max(8, Math.round(mh / k));
      mask = new Uint8Array(mw * mh);
      for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
        mask[y * mw + x] = d.mask[Math.min(d.bh - 1, Math.floor(y * k)) * d.bw + Math.min(d.bw - 1, Math.floor(x * k))];
      }
    }
    const g = fishGeometry(d);
    const line = g.useMid ? g.mid : g.feret;
    if (!line.a || !line.b) { d._shape = { heightMm: null, areaMm2: null }; return d._shape; }
    const ax = line.a[0] / k, ay = line.a[1] / k, bx = line.b[0] / k, by = line.b[1] / k;
    const ux = bx - ax, uy = by - ay, L = Math.hypot(ux, uy) || 1;
    const vx = ux / L, vy = uy / L;
    const B = 50, mins = new Float64Array(B).fill(Infinity), maxs = new Float64Array(B).fill(-Infinity);
    for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
      if (!mask[y * mw + x]) continue;
      const dx = x - ax, dy = y - ay;
      const t = dx * vx + dy * vy;
      const bi = Math.floor(t / L * B);
      if (bi < 0 || bi >= B) continue;
      const s = -dx * vy + dy * vx;
      if (s < mins[bi]) mins[bi] = s;
      if (s > maxs[bi]) maxs[bi] = s;
    }
    let best = 0, bestTs = 0, bestS0 = 0, bestS1 = 0;
    for (let bi = 0; bi < B; bi++) {
      if (mins[bi] === Infinity) continue;
      const r = maxs[bi] - mins[bi];
      if (r > best) { best = r; bestTs = (bi + 0.5) / B; bestS0 = mins[bi]; bestS1 = maxs[bi]; }
    }
    const contour = traceContour(mask, mw, mh);
    const areaPx = polygonArea(contour) * k * k;
    const heightPx = best * k;
    const toOrig = (p) => [d.maskX0 + p[0] * k * d.pxPerProto, d.maskY0 + p[1] * k * d.pxPerProto];
    let heightMm = null, areaMm2 = null;
    if (H && contour.length > 3) {
      const q0 = [ax + bestTs * ux + bestS0 * (-vy), ay + bestTs * uy + bestS0 * vx];
      const q1 = [ax + bestTs * ux + bestS1 * (-vy), ay + bestTs * uy + bestS1 * vx];
      const p0 = applyHomography(H, ...toOrig(q0));
      const p1 = applyHomography(H, ...toOrig(q1));
      if (p0 && p1) heightMm = Math.hypot(p0[0] - p1[0], p0[1] - p1[1]);
      const mapped = [];
      let ok = true;
      for (const p of contour) {
        const q = applyHomography(H, ...toOrig(p));
        if (!q) { ok = false; break; }
        mapped.push(q);
      }
      if (ok) areaMm2 = polygonArea(mapped);
    } else if (mmPerPx) {
      const s = d.pxPerProto * mmPerPx;
      heightMm = heightPx * s;
      areaMm2 = areaPx * s * s;
    }
    const out = { heightMm, areaMm2 };
    if (!scale) d._shape = out;
    return out;
  }

  // 中轴法暂时停用：R9/R10/E2 三处实测高估 25–37%，实现有 bug。
  // 代码保留，线索见 notes/11-midline-bug.md；修复后把 USE_MIDLINE 改回 true。
  const USE_MIDLINE = false;
  function fishGeometry(d) {
    if (d._geom) return d._geom;
    const t0 = performance.now();
    const feret = maskFeretPx(d.mask, d.bw, d.bh);
    const mid = USE_MIDLINE ? maskMidlinePx(d.mask, d.bw, d.bh)
      : { len: 0, chord: 0, curved: false, a: null, b: null, path: [] };
    const useMid = USE_MIDLINE && mid.curved && mid.len > feret.len * 1.05;
    d._geom = { feret, mid, useMid };
    d._geomMs = performance.now() - t0;
    window.__geomMs = d._geomMs;
    window.__lastGeom = { feret: feret.len, mid: mid.len, chord: mid.chord, curved: mid.curved, useMid };
    return d._geom;
  }

  // ---------- 四角单应（ArUco 平面 → mm）----------
  function solveHomography(src, dst) {
    // src/dst: 4 个 [x,y]；解 8×8 线性系统
    const A = [], B = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v);
    }
    const n = 8;
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      if (Math.abs(A[piv][col]) < 1e-12) return null;
      [A[col], A[piv]] = [A[piv], A[col]]; [B[col], B[piv]] = [B[piv], B[col]];
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = A[r][col] / A[col][col];
        if (!f) continue;
        for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
        B[r] -= f * B[col];
      }
    }
    const h = B.map((b, i) => b / A[i][i]);
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }
  function applyHomography(H, x, y) {
    const d = H[6] * x + H[7] * y + H[8];
    if (Math.abs(d) < 1e-12) return null;
    return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d];
  }

  // 四点矩形 → 单应（图像像素 → 真实 mm 平面）
  function homographyFromRect(imgPts, wMm, hMm) {
    const c = sortCorners(imgPts.map(p => ({ x: p.x ?? p[0], y: p.y ?? p[1] })));
    // 用两组对边的平均长度判断长边；只看 top/left 在透视或旋转时会判反。
    const top = dist(c[0], c[1]), right = dist(c[1], c[2]), bottom = dist(c[2], c[3]), left = dist(c[3], c[0]);
    const topAvg = (top + bottom) / 2, leftAvg = (left + right) / 2;
    const [W, Hh] = (topAvg >= leftAvg) === (wMm >= hMm) ? [wMm, hMm] : [hMm, wMm];
    const H = solveHomography(c.map(p => [p.x, p.y]), [[0, 0], [W, 0], [W, Hh], [0, Hh]]);
    if (!H) return null;
    const perim = top + right + bottom + left;
    return { H, mmPerPx: 2 * (W + Hh) / perim };
  }

  function solve3(M, v) {
    const A = M.map((r, i) => r.concat([v[i]]));
    for (let col = 0; col < 3; col++) {
      let piv = col;
      for (let r = col + 1; r < 3; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      if (Math.abs(A[piv][col]) < 1e-12) return null;
      [A[col], A[piv]] = [A[piv], A[col]];
      for (let r = 0; r < 3; r++) {
        if (r === col) continue;
        const f = A[r][col] / A[col][col];
        for (let c = col; c < 4; c++) A[r][c] -= f * A[col][c];
      }
    }
    return [A[0][3] / A[0][0], A[1][3] / A[1][1], A[2][3] / A[2][2]];
  }

  // 刻度尺多点拟合：s = (p·t + q) / (r·t + 1)
  function fitRuler(pts) {
    if (pts.length < 3) return null;
    const a = pts[0], b = pts[pts.length - 1];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 1e-6) return null;
    const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
    const proj = (x, y) => (x - a.x) * ux + (y - a.y) * uy;
    const rows = pts.map(P => { const t = proj(P.x, P.y); return [t, 1, -t * P.mm, P.mm]; });
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [0, 0, 0];
    for (const [t, one, ts, s] of rows) {
      const r = [t, one, ts];
      for (let i = 0; i < 3; i++) { v[i] += r[i] * s; for (let j = 0; j < 3; j++) M[i][j] += r[i] * r[j]; }
    }
    const sol = solve3(M, v); if (!sol) return null;
    const [p, q, rr] = sol;
    const toMm = (x, y) => { const t = proj(x, y), d = rr * t + 1; return Math.abs(d) < 1e-9 ? null : (p * t + q) / d; };
    const resid = pts.map(P => Math.abs(toMm(P.x, P.y) - P.mm));
    return { toMm, ux, uy, maxResid: Math.max(...resid) };
  }

  // ---------- 点击选鱼 ----------
  function clickFish(e) {
    const r = canvas.getBoundingClientRect();
    const px = (e.clientX - r.left) * canvas.width / r.width, py = (e.clientY - r.top) * canvas.height / r.height;
    selectedFish = null;
    for (let i = 0; i < detections.length; i++) {
      const d = detections[i];
      if (px >= d.x1 && px <= d.x2 && py >= d.y1 && py <= d.y2) { selectedFish = i; break; }
    }
    drawOverlay();
    if (selectedFish != null) renderResult(selectedFish);
    else results.innerHTML = "";
  }

  // ---------- 可信度检查 ----------
  function qualityChecksFor(d, idx, dets, W, H) {
    const out = [];
    if (d.score < 0.5) out.push({ level: "warn", kind: "score", text: `检测置信度较低（${(d.score * 100).toFixed(0)}%）` });
    // 掩膜触碰裁切边界 → 鱼体可能被截断或连到画面外
    if (d.mask && d.bw && d.bh) {
      let touch = 0;
      for (let x = 0; x < d.bw; x++) { if (d.mask[x]) touch++; if (d.mask[(d.bh - 1) * d.bw + x]) touch++; }
      for (let y = 0; y < d.bh; y++) { if (d.mask[y * d.bw]) touch++; if (d.mask[y * d.bw + d.bw - 1]) touch++; }
      if (touch > 0.05 * (d.bw + d.bh)) out.push({ level: "block", kind: "boundary", text: "鱼体掩膜触到裁切边界：可能被画面截断或与其他物体粘连" });
    }
    // 与其他检测框重叠
    for (let j = 0; j < dets.length; j++) {
      if (j !== idx && dets[j] !== d && boxIoU(d, dets[j]) > 0.30) { out.push({ level: "block", kind: "overlap", text: "与其他鱼重叠，长度不可信，请让鱼分开摆放" }); break; }
    }
    // 鱼体贴着画面边缘
    const m = 3;
    if (d.x1 <= m || d.y1 <= m || d.x2 >= W - m || d.y2 >= H - m) out.push({ level: "block", kind: "edge", text: "鱼体贴到画面边缘，可能不完整" });
    if (d.pxPerProto != null && d.pxPerProto !== 1) out.push({ level: "warn", kind: "fallback", text: "使用旧模型（fallback），掩膜分辨率较低" });
    if (lastQuality) {
      if (lastQuality.sharp < 30) out.push({ level: "warn", kind: "blur", text: "画面模糊或水体浑浊，体长误差会增大" });
      if (lastQuality.contrast < 20) out.push({ level: "warn", kind: "contrast", text: "画面对比度过低" });
    }
    const cx = (d.x1 + d.x2) / 2, cy = (d.y1 + d.y2) / 2;
    const diag = Math.hypot(W, H);
    if (Math.hypot(cx - W / 2, cy - H / 2) > 0.35 * diag) {
      out.push({ level: "warn", kind: "center", text: "鱼体靠近画面边缘，镜头畸变可能使体长偏差增大" });
    }
    if (refCenter) {
      const refDist = Math.hypot(cx - refCenter.x, cy - refCenter.y);
      const lenPx = detLengthPx(d);
      if (lenPx > 0 && refDist > 2 * lenPx) {
        out.push({ level: "warn", kind: "scale", text: "参照物离鱼较远，比例尺可能不适用于鱼所在位置" });
      }
    }
    return out;
  }
  function qualityChecks(d, idx) { return qualityChecksFor(d, idx, detections, canvas.width, canvas.height); }

  function scaleErrorFrac() {
    if (scaleSource === "aruco") return 0.03;
    if (scaleSource === "rect") return 0.04;
    if (scaleSource === "ruler" || scaleSource === "laser") return 0.03;
    if (scaleSource === "manual") return 0.05;
    return 0.05;
  }

  // ---------- 结果 ----------
  function renderResult(idx) {
    const d = detections[idx];
    const s = LWR.find(x => x.sci === speciesSelect.value);
    // 掩膜在裁切/网格坐标上，按检测时记录的换算系数换回原图像素
    const g = fishGeometry(d);
    const line = g.useMid ? g.mid : g.feret;
    const lenPx = line.len * d.pxPerProto;
    const lenMm = detLengthMm(d);
    const usedH = !!(arucoH && line.a && line.b);
    const scaleNote = usedH
      ? (scaleSource === "rect" ? ("四点矩形参照物（" + rectPresetName + "）单应纠正。") : ("四角单应（" + arucoInfo + "）把鱼体端点映射到标定卡平面。"))
      : (scaleSource === "ruler" ? "刻度尺多点拟合定标。"
        : (scaleSource === "laser" ? "平行激光标尺定标。"
          : (scaleMmPerPx ? "手动两点定标（单点比例尺，斜拍会有误差）。" : "")));
    const lenCm = lenMm ? lenMm / 10 : null;
    const shape = shapeMetrics(d);
    const wp = weightParams(s);
    let weight = null, modelLabel = "—", modelB = null, sigmaRes = null, areaModel = false;
    let sigmaLen = scaleErrorFrac();
    if (weightModel.value === "calibrated") {
      if (calibModel && lenCm) {
        weight = predictCalib(lenCm, shape.areaMm2 ? shape.areaMm2 / 100 : null, shape.heightMm ? shape.heightMm / 10 : null);
        if (weight) {
          modelLabel = "本地标定（模型" + calibModel.type + "）";
          modelB = calibModel.params[1];
          sigmaRes = calibModel.sigmaRes;
          areaModel = calibModel.type === "B";
          if (areaModel) sigmaLen *= 2;
        }
      }
      if (!weight) modelLabel = "本地标定（样本不足）";
    } else if (weightModel.value === "custom") {
      if (wp && lenCm) {
        weight = wp.a * Math.pow(lenCm, wp.b);
        modelLabel = wp.label;
        modelB = wp.b;
        sigmaRes = null;
      }
    } else if (wp && lenCm) {
      weight = wp.a * Math.pow(lenCm, wp.b);
      modelLabel = wp.label;
      modelB = wp.b;
      sigmaRes = s ? s.sigmaRes : null;
    }

    const checks = qualityChecks(d, idx);
    if (weightModel.value === "calibrated" && calibModel) {
      const cw = calibRangeCheck(lenCm);
      if (cw) checks.push({ level: "warn", text: cw });
    }
    if (weightModel.value === "custom" && !wp) checks.push({ level: "warn", text: "自定义 a、b 未填写或不合法，无法用自定义模型估重" });
    if (scaleSource === "ruler" && rulerFit && line.a && line.b) {
      if (g.useMid) {
        checks.push({ level: "warn", text: "鱼体弯曲，刻度尺定标仅沿尺子方向准确" });
      } else {
        const toOrig = (p) => [d.maskX0 + p[0] * d.pxPerProto, d.maskY0 + p[1] * d.pxPerProto];
        const a1 = toOrig(line.a), b1 = toOrig(line.b);
        const dx = b1[0] - a1[0], dy = b1[1] - a1[1];
        const ang = Math.acos(Math.min(1, Math.abs(dx * rulerFit.ux + dy * rulerFit.uy) / (Math.hypot(dx, dy) || 1))) * 180 / Math.PI;
        if (ang > 15) checks.push({ level: "block", text: "鱼体与尺子不平行，刻度尺定标不适用" });
      }
    }
    const blocked = checks.some(c => c.level === "block");
    const warn = (wp && wp.warnRange && weightModel.value !== "custom") ? rangeWarning(s, lenCm) : "";
    const unc = (weight && !blocked && modelB != null)
      ? FishUncertainty.interval(weight, modelB, sigmaLen, sigmaRes) : null;
    let weightText = "—";
    if (weight) weightText = blocked ? "不出具（见下方原因）" : weight.toFixed(1) + " g";
    else if (weightModel.value === "calibrated") weightText = "未标定";
    const warnHtml = checks.map(c => `<div class="warn">${c.level === "block" ? "⛔" : "⚠"} ${c.text}</div>`).join("")
      + (warn ? `<div class="warn">⚠ ${warn}</div>` : "");
    const uncDetails = unc ? `<details class="unc"><summary>区间是怎么算的</summary>
      <p class="tagline">测长相对误差 σ_L = ${(unc.sigmaLenFrac * 100).toFixed(1)}%，长重公式个体误差 σ_res = ${(unc.sigmaRes * 100).toFixed(1)}%。
      按 ln 空间合成 σ = √((b·σ_L)² + σ_res²) = ${unc.sigma.toFixed(3)}，90% 区间 = W·exp(±1.645·σ)。
      区间假设鱼与参照物在同一平面；不满足时区间不成立。${weightModel.value === "custom" ? "自定义参数的个体误差未知，按默认 15% 计。" : ""}</p></details>` : "";
    results.innerHTML = `
      <div class="card"><h3>检测结果</h3>
        ${kv("鱼种", (s ? s.zh + " <small>(" + s.sci + ")</small>" : "未选"))}
        ${kv("掩膜全长像素", lenPx.toFixed(0) + " px")}
        ${kv("测长方式", g.useMid ? "中轴（弯曲鱼体）" : "Feret 直线")}
        ${kv("体长", lenCm ? lenCm.toFixed(2) + " cm" : (scaleMmPerPx || arucoH ? "—" : "无比例尺，无法换算"))}
        ${kv("体高", shape.heightMm ? (shape.heightMm / 10).toFixed(2) + " cm" : "—")}
        ${kv("侧面积", shape.areaMm2 ? (shape.areaMm2 / 100).toFixed(2) + " cm²" : "—")}
        ${kv("估重模型", weightModel.value === "custom" && !wp ? "自定义（参数无效）" : modelLabel)}
        ${kv("估重", weightText)}
        ${unc ? kv("90% 区间", unc.lo.toFixed(0) + " – " + unc.hi.toFixed(0) + " g") : ""}
        ${unc ? kv("误差来源", "测长 " + (unc.shareLen * 100).toFixed(0) + "% · 个体差异 " + ((1 - unc.shareLen) * 100).toFixed(0) + "%") : ""}
        ${kv("检测置信度", (d.score * 100).toFixed(0) + "%")}
        ${warnHtml}
        ${uncDetails}
        <div class="tagline">${lenMm ? scaleNote + " " + "体长为掩膜 Feret 直线全长，鱼体请平直摆放。" : "画面内未提供参照物，只给出像素相对尺寸，无法算绝对体重。"}</div>
      </div>`;
  }
  function kv(k, v) { return `<div class="kv"><span class="k">${k}</span><span class="v">${v}</span></div>`; }

  // ---------- 覆盖层绘制 ----------
  function drawOverlay() {
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    drawFrame();
    const scaleX = w / IMG; // 覆盖层用原始尺寸，直接画
    // 鱼框
    detections.forEach((d, i) => {
      const sel = i === selectedFish;
      ctx.strokeStyle = sel ? "rgba(61,214,195,1)" : "rgba(61,214,195,.6)";
      ctx.lineWidth = sel ? 3 : 2;
      ctx.strokeRect(d.x1, d.y1, d.x2 - d.x1, d.y2 - d.y1);
      if (sel) {
        const g = fishGeometry(d);
        const line = g.useMid ? g.mid : g.feret;
        const toOrig = (p) => [d.maskX0 + p[0] * d.pxPerProto, d.maskY0 + p[1] * d.pxPerProto];
        ctx.strokeStyle = "rgba(245,184,77,.95)"; ctx.lineWidth = 2;
        if (g.useMid && line.path && line.path.length > 1) {
          ctx.beginPath();
          line.path.forEach((p, i) => { const [x, y] = toOrig(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
          ctx.stroke();
          [line.path[0], line.path[line.path.length - 1]].forEach((p) => {
            const [x, y] = toOrig(p);
            ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = "#f5b84d"; ctx.fill();
          });
        } else if (line.a && line.b) {
          const [ax, ay] = toOrig(line.a), [bx, by] = toOrig(line.b);
          ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
          [[ax, ay], [bx, by]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = "#f5b84d"; ctx.fill(); });
        }
      }
    });
    // 手动定标点
    manualPts.forEach(p => { ctx.fillStyle = "#f5b84d"; ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fill(); });
    if (manualPts.length === 2) {
      ctx.strokeStyle = "#f5b84d"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(manualPts[0].x, manualPts[0].y); ctx.lineTo(manualPts[1].x, manualPts[1].y); ctx.stroke();
    }
    // 矩形四点 / 刻度尺点 / 激光点
    const drawPts = (pts, color, close) => {
      pts.forEach(p => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fill(); });
      if (pts.length > 1) {
        ctx.strokeStyle = color; ctx.lineWidth = 2;
        ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
        if (close && pts.length === 4) ctx.closePath();
        ctx.stroke();
      }
    };
    if (rectPts.length) drawPts(rectPts, "#4f9cff", true);
    if (rulerPts.length) drawPts(rulerPts, "#f5b84d", false);
    if (laserPts.length) drawPts(laserPts, "#ff6b6b", false);
    // 多帧轨迹最后一次出现的位置
    if (lastTracks && lastTracks.length) {
      const fs = Math.max(14, Math.round(canvas.width / 60));
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "#f5b84d";
      ctx.lineWidth = 2;
      ctx.fillStyle = "#f5b84d";
      ctx.font = fs + "px -apple-system, Segoe UI, sans-serif";
      lastTracks.forEach((tr, i) => {
        const b = tr.box;
        ctx.strokeRect(b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
        ctx.fillText("#" + (i + 1), b.x1 + 4, Math.max(fs, b.y1 - 4));
      });
      ctx.restore();
      ctx.setLineDash([]);
    }
  }

  // 供演示页“用实时算法重跑”调用
  window.FishCore = { ensureModels, ensureClassifier, classifyCrop, classifyLogits, classifyDet, speciesDecision, pipelineStatus, setTiled, setDetectorMode, ensureFishvisDetector, qualityChecksFor, resetCalibration, detectOnCanvas, detectBoxesOnCanvas, segmentFishial, findAruco, homographyFromRect, measure, LWR, applyHomography, solveHomography, fitRuler, traceContour, fishGeometry, shapeMetrics, detLengthMm, scaleErrorFrac };
  window.FishUpload = {
    async loadFromUrl(url, name) {
      status.textContent = "正在载入演示视频…";
      try {
        const blob = await (await fetch(url)).blob();
        loadVideo(new File([blob], name || url.split("/").pop(), { type: blob.type || "video/webm" }));
      } catch (e) {
        status.textContent = "演示视频载入失败：" + e.message;
      }
    }
  };

  // ---------- 初始化 ----------
  loadCalib();
  refitCalib();
  buildSpecies();
  // 不在首页预加载模型：首次点击「上传视频」或选择文件时再加载（ensureModels）
  arDetectors = [
    new AR.Detector({ dictionaryName: "ARUCO", maxHammingDistance: 2 }),
    new AR.Detector({ dictionaryName: "ARUCO_MIP_36h12", maxHammingDistance: 2 }),
  ];
})();
