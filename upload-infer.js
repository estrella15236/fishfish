/* FishFish 上传管线：Fishial 检测+分割（主）→ 旧模型（fallback）→ ArUco 比例尺 → 体长 → 选种 → 估重 */
(function () {
  "use strict";
  const IMG = 1024, NM = 32, CONF = 0.25, IOU = 0.45;
  const DET_IMG = 640, SEG_IMG = 416, DET_CONF = 0.25, DET_IOU = 0.45;
  const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

  // ---- 15 种鱼长重参数（FishBase 贝叶斯估计，Froese et al. 2014）----
  const LWR = [
    { zh: "欧洲海鲈", sci: "Dicentrarchus labrax", a: 0.00933, b: 3.02 },
    { zh: "金头鲷", sci: "Sparus aurata", a: 0.01202, b: 3.02 },
    { zh: "虹鳟", sci: "Oncorhynchus mykiss", a: 0.00933, b: 3.03 },
    { zh: "尼罗罗非鱼", sci: "Oreochromis niloticus", a: 0.01778, b: 2.99 },
    { zh: "鲤", sci: "Cyprinus carpio", a: 0.01778, b: 2.95 },
    { zh: "鲫", sci: "Carassius carassius", a: 0.01349, b: 3.04 },
    { zh: "金鱼", sci: "Carassius auratus", a: 0.01148, b: 3.04 },
    { zh: "草鱼", sci: "Ctenopharyngodon idella", a: 0.00933, b: 3.09 },
    { zh: "大口黑鲈", sci: "Micropterus salmoides", a: 0.01047, b: 3.08 },
    { zh: "大西洋鲑", sci: "Salmo salar", a: 0.01023, b: 3.03 },
    { zh: "斑点叉尾鮰", sci: "Ictalurus punctatus", a: 0.00525, b: 3.13 },
    { zh: "大西洋鲭", sci: "Scomber scombrus", a: 0.00631, b: 3.07 },
    { zh: "真鲷", sci: "Pagrus major", a: 0.01288, b: 3.03 },
    { zh: "红笛鲷", sci: "Lutjanus campechanus", a: 0.01479, b: 2.96 },
    { zh: "欧洲鳗鲡", sci: "Anguilla anguilla", a: 0.00095, b: 3.17 },
    // DeepFish 地中海鱼种（FishBase Bayesian, TL, Ref 93245）
    { zh: "纹首鮨", sci: "Serranus scriba", a: 0.00977, b: 3.04, range: "1.5–24.1 cm TL" },
    { zh: "腋斑小鲷", sci: "Pagellus acarne", a: 0.01122, b: 3.05, range: "1.7–36.5 cm TL" },
    { zh: "绯小鲷", sci: "Pagellus erythrinus", a: 0.01000, b: 3.01, range: "1.2–58.0 cm TL" },
    { zh: "赤鲷", sci: "Pagrus pagrus", a: 0.01318, b: 3.02, range: "4.0–90.0 cm TL" },
    { zh: "尾斑重牙鲷", sci: "Diplodus annularis", a: 0.01230, b: 3.06, range: "1.1–28.0 cm TL" },
    { zh: "黑斑棒鲈", sci: "Spicara maena", a: 0.01096, b: 3.02, range: "3.2–26.0 cm TL" },
    { zh: "丁卡扁隆头鱼", sci: "Symphodus tinca", a: 0.00933, b: 3.03, range: "2.1–42.5 cm TL" },
    { zh: "石鲉", sci: "Scorpaena porcus", a: 0.01349, b: 3.02, range: "3.0–40.5 cm TL" },
    { zh: "欧洲魣", sci: "Sphyraena sphyraena", a: 0.00759, b: 2.92, range: "8.5–93.2 cm TL" }
  ];

  const $ = (s) => document.querySelector(s);
  const dropzone = $("#dropzone"), fileInput = $("#file-input");
  const workspace = $("#upload-workspace"), video = $("#upload-video"), canvas = $("#upload-canvas");
  const scrub = $("#upload-scrub"), detectBtn = $("#upload-detect"), status = $("#upload-status");
  const speciesSelect = $("#species-select"), speciesLwr = $("#species-lwr");
  const results = $("#upload-results"), scaleInfo = $("#scale-info");
  const manualScale = $("#manual-scale"), manualMm = $("#manual-mm"), manualApply = $("#manual-apply");
  const markerMmInput = $("#marker-mm");

  let detSession = null, segSession = null, legacySession = null;
  let arDetectors = [];   // 同时支持 DICT_ARUCO_ORIGINAL（demo/文献卡）与 ARUCO_MIP_36h12
  let detections = [];        // {x1,y1,x2,y2,score,mask,bw,bh,pxPerProto,maskX0,maskY0}
  let scaleMmPerPx = null;    // 像素 -> 毫米（无 homography 时的兜底）
  let arucoH = null;          // 3×3 单应矩阵（原图像素 → 标定卡平面 mm）
  let arucoInfo = "";
  let selectedFish = null;
  let manualPts = [];         // 手动定标两点（像素）
  let manualMode = false;     // 仅「开始标定」后，点击才被当作定标点
  const manualStart = $("#manual-start");

  // ---------- 模型加载 ----------
  async function loadOnnx(path, label) {
    const resp = await fetch(path);
    if (!resp.ok) throw new Error(path + " HTTP " + resp.status);
    const buf = await resp.arrayBuffer();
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
      status.textContent = "模型就绪（Fishial 检测+分割）";
    } catch (e) {
      console.warn("Fishial 模型加载失败，改用旧模型", e);
      status.textContent = "Fishial 加载失败，回退旧模型…";
      try { await ensureLegacy(); } catch (e2) { status.textContent = "模型加载失败：" + e2.message; console.error(e2); }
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
      speciesLwr.textContent = s ? "W = " + s.a + "·L^" + s.b + "（L=cm, W=g）" : "";
      if (selectedFish != null) renderResult(selectedFish);
    });
  }

  // ---------- 文件上传 ----------
  dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("drag"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault(); dropzone.classList.remove("drag");
    const f = e.dataTransfer.files[0]; if (f) loadVideo(f);
  });
  fileInput.addEventListener("change", (e) => { if (e.target.files[0]) loadVideo(e.target.files[0]); });

  function loadVideo(file) {
    ensureModels();
    // 换视频时清空上一段的状态，避免旧比例尺/旧选框/旧鱼种串到新视频
    detections = []; selectedFish = null; manualPts = []; manualMode = false;
    scaleMmPerPx = null; arucoH = null; results.innerHTML = ""; scaleInfo.textContent = "";
    manualApply.style.display = "none"; manualStart.textContent = "开始标定";
    video.src = URL.createObjectURL(file);
    video.onloadedmetadata = () => {
      workspace.style.display = "block";
      scrub.max = Math.max(0, Math.round(video.duration * 30) - 1);
      drawFrame();
    };
  }

  // ---------- 取帧 ----------
  function drawFrame() {
    const w = video.videoWidth, h = video.videoHeight;
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, w, h);
  }
  scrub.addEventListener("input", () => {
    video.currentTime = (Number(scrub.value) + 0.5) / 30;
    video.onseeked = () => { drawFrame(); clearDetections(); };
  });
  video.addEventListener("seeked", () => { drawFrame(); clearDetections(); });

  function clearDetections() { detections = []; selectedFish = null; results.innerHTML = ""; drawOverlay(); }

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
      } catch (e) { console.warn("Fishial 推理失败，回退旧模型", e); }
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
    if (!detSession && !legacySession) {
      await ensureModels();
      if (!detSession && !legacySession) { status.textContent = "模型加载失败，请刷新重试"; return; }
    }
    status.textContent = "推理中…";
    const { dets, engine, imageData } = await runDetection();
    status.textContent = dets.length ? ("检测到 " + dets.length + " 条鱼（" + engine + "）") : "未检测到鱼（Fishial + 旧模型）";

    detections = dets;
    detectScale(imageData, canvas.width, canvas.height);
    drawOverlay();
  }
  detectBtn.addEventListener("click", detect);

  // ---------- 多帧分析：均匀采样 → IoU 关联 → 中位数/IQR ----------
  const analyzeBtn = $("#upload-analyze");
  const analyzeTrack = $("#upload-analyze-track") || null;

  function seekTo(t) {
    return new Promise((resolve) => {
      const v = video;
      const done = () => { v.removeEventListener("seeked", done); setTimeout(resolve, 60); };
      v.addEventListener("seeked", done);
      v.currentTime = Math.min(Math.max(0, t), Math.max(0, v.duration - 0.05));
    });
  }

  function detLengthPx(d) {
    if (!d._feret) d._feret = maskFeretPx(d.mask, d.bw, d.bh);
    return d._feret.len * d.pxPerProto;
  }

  function detLengthMm(d) {
    const f = d._feret || (d._feret = maskFeretPx(d.mask, d.bw, d.bh));
    let mm = null;
    if (arucoH && f.a && f.b) {
      const toOrig = (p) => [d.maskX0 + p[0] * d.pxPerProto, d.maskY0 + p[1] * d.pxPerProto];
      const p1 = applyHomography(arucoH, ...toOrig(f.a));
      const p2 = applyHomography(arucoH, ...toOrig(f.b));
      if (p1 && p2) mm = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
    }
    if (mm == null && scaleMmPerPx) mm = f.len * d.pxPerProto * scaleMmPerPx;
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

  async function analyzeVideo() {
    if (!detSession && !legacySession) {
      await ensureModels();
      if (!detSession && !legacySession) { status.textContent = "模型加载失败，请刷新重试"; return; }
    }
    if (!video.duration || !isFinite(video.duration)) { status.textContent = "视频还没加载完"; return; }
    analyzeBtn.disabled = true; detectBtn.disabled = true;
    video.pause();
    const N = 20, dur = video.duration;
    // 只在当前时刻附近取窗：避免整段视频里机位/焦距/姿态变化让比例尺失效
    const center = Math.min(Math.max(video.currentTime || dur / 2, 0), dur);
    const win = Math.min(6, Math.max(2, dur * 0.25));
    const t0 = Math.max(0, center - win / 2), t1 = Math.min(dur, center + win / 2);
    const samples = [];
    try {
      for (let i = 0; i < N; i++) {
        const t = t0 + (t1 - t0) * (N === 1 ? 0 : i / (N - 1));
        status.textContent = "多帧分析 " + (i + 1) + "/" + N + "…";
        await seekTo(t);
        const { dets } = await runDetection();
        samples.push({ t, dets });
      }
      status.textContent = "关联多帧轨迹…";
      const tracks = [];
      samples.forEach((s, fi) => {
        for (const d of s.dets) {
          let best = null, bestScore = 0;
          for (const tr of tracks) {
            if (fi - tr.lastFrame > 2) continue;
            const score = boxIoU(tr.box, d);
            if (score > bestScore) { bestScore = score; best = tr; }
          }
          if (best && bestScore >= 0.3) {
            best.lengths.push(detLengthPx(d));
            best.mms.push(detLengthMm(d));
            best.box = d; best.lastFrame = fi; best.hits++;
          } else {
            tracks.push({ lengths: [detLengthPx(d)], mms: [detLengthMm(d)], box: d, lastFrame: fi, hits: 1, firstFrame: fi });
          }
        }
      });
      const minHits = Math.max(2, Math.ceil(N * 0.2));
      const keep = tracks.filter(t => t.hits >= minHits).sort((a, b) => b.hits - a.hits);
      // MAD 离群帧剔除：只保留 |x-中位数| ≤ 2×MAD 的帧（lengths 与 mms 同步）
      for (const tr of keep) {
        const pairs = tr.lengths.map((v, i) => ({ v, m: tr.mms[i] }));
        const med = quantile(pairs.map(p => p.v), 0.5);
        const mad = quantile(pairs.map(p => Math.abs(p.v - med)), 0.5);
        if (mad > 1e-6) {
          const inl = pairs.filter(p => Math.abs(p.v - med) <= 2 * mad);
          if (inl.length >= Math.max(2, Math.ceil(pairs.length * 0.5))) {
            tr.lengths = inl.map(p => p.v);
            tr.mms = inl.map(p => p.m);
          }
        }
      }
      window.__fishTracks = keep.map(tr => ({ hits: tr.hits, lengths: tr.lengths.slice() }));
      renderTracks(keep, N);
      status.textContent = keep.length ? ("多帧分析完成：" + keep.length + " 条轨迹（采样 " + N + " 帧）") : "多帧分析：没有稳定的鱼轨迹";
    } catch (e) {
      console.error(e); status.textContent = "多帧分析失败：" + e.message;
    } finally {
      analyzeBtn.disabled = false; detectBtn.disabled = false;
    }
  }
  if (analyzeBtn) analyzeBtn.addEventListener("click", analyzeVideo);

  function renderTracks(tracks, N) {
    const s = LWR.find(x => x.sci === speciesSelect.value);
    if (!tracks.length) { results.innerHTML = ""; return; }
    let html = `<div class="card"><h3>多帧分析</h3><div class="tagline">采样当前时刻附近 ${N} 帧；按 IoU≥0.3 关联同一尾鱼；长度取中位数，区间为 IQR。要求机位/焦距固定、鱼与参照物共面，否则比例尺会失效。</div></div>`;
    tracks.forEach((tr, i) => {
      const px = tr.lengths;
      const medPx = quantile(px, 0.5), q1Px = quantile(px, 0.25), q3Px = quantile(px, 0.75);
      const usable = tr.mms.filter(v => v != null);
      const medMm = usable.length ? quantile(usable, 0.5) : null;
      const q1Mm = usable.length ? quantile(usable, 0.25) : null;
      const q3Mm = usable.length ? quantile(usable, 0.75) : null;
      const medCm = medMm != null ? medMm / 10 : null;
      const medW = (medCm && s) ? s.a * Math.pow(medCm, s.b) : null;
      const wLo = (q1Mm != null && s) ? s.a * Math.pow(q1Mm / 10, s.b) : null;
      const wHi = (q3Mm != null && s) ? s.a * Math.pow(q3Mm / 10, s.b) : null;
      html += `<div class="card"><h3>轨迹 #${i + 1} · ${tr.hits}/${N} 帧</h3>
        <div class="stat-tiles">
          <div class="stat"><div class="label">体长中位数</div><div class="value">${medCm != null ? medCm.toFixed(2) : "—"}<small class="unit">cm</small></div></div>
          <div class="stat"><div class="label">单帧中位像素</div><div class="value">${medPx.toFixed(0)}<small class="unit">px</small></div></div>
        </div>
        ${q1Mm != null ? kv("体长 IQR", (q1Mm / 10).toFixed(2) + "–" + (q3Mm / 10).toFixed(2) + " cm") : ""}
        ${medW ? kv("估重中位数", medW.toFixed(1) + " g") : ""}
        ${wLo && wHi ? kv("估重 IQR", wLo.toFixed(1) + "–" + wHi.toFixed(1) + " g") : ""}
        ${kv("鱼种", s ? s.zh : "未选")}
        <div class="tagline">${tr.mms.some(v => v == null) ? "部分帧无比例尺，仅统计有效帧。" : ""}体重由 W=a·L^b 推导，仅为估计值。</div>
      </div>`;
    });
    results.innerHTML = html;
  }

  // ---------- 比例尺（ArUco homography + 手动）----------
  function detectScale(imageData, w, h) {
    scaleMmPerPx = null; arucoH = null; arucoInfo = ""; scaleInfo.textContent = "";
    // 检测完成/无 marker 时，手动面板都应可见（修复“有 marker 帧上仍被当定标点”的旧 bug）
    manualScale.style.display = "block";
    if (!arDetectors.length) {
      scaleInfo.textContent = "ArUco 检测器不可用 —— 请手动两点定标";
      return;
    }
    // 只接受低汉明距离、尺寸合理的 marker，避免把纹理/文字误判成标定卡（ARUCO_MIP_36h12 默认 tau=12 过于宽松）
    const markers = arDetectors.flatMap(d => d.detect(imageData)).filter((m) => {
      const c = sortCorners(m.corners);
      const sides = [dist(c[0], c[1]), dist(c[1], c[2]), dist(c[2], c[3]), dist(c[3], c[0])];
      const minSide = Math.min(...sides), maxSide = Math.max(...sides);
      return (m.hammingDistance == null || m.hammingDistance <= 2) && minSide >= 24 && maxSide / minSide <= 1.6;
    });
    if (markers.length) {
      const m = markers[0];
      const markerMm = Number(markerMmInput.value) || 50;
      const c = sortCorners(m.corners);
      const square = [[0, 0], [markerMm, 0], [markerMm, markerMm], [0, markerMm]];
      const H = solveHomography(c.map(p => [p.x, p.y]), square);
      if (H) {
        arucoH = H;
        const side = (dist(c[0], c[1]) + dist(c[1], c[2]) + dist(c[2], c[3]) + dist(c[3], c[0])) / 4;
        scaleMmPerPx = markerMm / side;   // 仅作显示与兜底
        arucoInfo = "ArUco id=" + m.id;
        scaleInfo.textContent = "✅ 检测到 ArUco 标定卡 id=" + m.id + "（边长 " + markerMm + " mm）：已用四角单应把鱼体端点映射到标定卡平面，斜拍会做透视纠正。";
      } else {
        scaleInfo.textContent = "检测到 ArUco 标定卡，但四角单应求解失败 —— 请手动两点定标";
      }
    } else {
      scaleInfo.textContent = "未检测到 ArUco 标定卡 —— 可手动两点定标，或跳过（只出相对尺寸）";
    }
  }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function sortCorners(c) {
    const s = c.map(p => ({ x: p.x, y: p.y, sum: p.x + p.y, diff: p.y - p.x }));
    const tl = s.reduce((a, b) => b.sum < a.sum ? b : a);
    const br = s.reduce((a, b) => b.sum > a.sum ? b : a);
    const tr = s.reduce((a, b) => b.diff < a.diff ? b : a);
    const bl = s.reduce((a, b) => b.diff > a.diff ? b : a);
    return [tl, tr, br, bl].map(p => ({ x: p.x, y: p.y }));
  }

  // 手动两点定标：只有「开始标定」后，点击才被当作定标点
  manualStart.addEventListener("click", () => {
    manualMode = true; manualPts = []; manualApply.style.display = "none";
    manualStart.textContent = "点击画面两个点…";
    scaleInfo.textContent = "手动定标中：请在画面里点两个已知距离的点（再点一次「开始标定」可取消）。";
    drawOverlay();
  });
  canvas.addEventListener("click", (e) => {
    if (!manualMode) { clickFish(e); return; }
    const r = canvas.getBoundingClientRect();
    const px = (e.clientX - r.left) * canvas.width / r.width, py = (e.clientY - r.top) * canvas.height / r.height;
    manualPts.push({ x: px, y: py });
    if (manualPts.length >= 2) { manualApply.style.display = "inline-block"; manualMode = false; manualStart.textContent = "重新标定"; }
    drawOverlay();
  });
  manualApply.addEventListener("click", () => {
    const mm = Number(manualMm.value);
    if (!mm || manualPts.length < 2) return;
    const px = dist(manualPts[0], manualPts[1]);
    scaleMmPerPx = mm / px;
    arucoH = null;
    scaleInfo.textContent = "✅ 手动定标：比例尺 " + scaleMmPerPx.toFixed(4) + " mm/像素（" + mm + " mm / " + px.toFixed(0) + " px）。重新点击「检测」可重新定标。";
    manualPts = [];
    manualMode = false;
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

  // ---------- 结果 ----------
  function renderResult(idx) {
    const d = detections[idx];
    const s = LWR.find(x => x.sci === speciesSelect.value);
    // 掩膜在裁切/网格坐标上，按检测时记录的换算系数换回原图像素
    const feret = maskFeretPx(d.mask, d.bw, d.bh);
    const lenPx = feret.len * d.pxPerProto;
    const lenMm = detLengthMm(d);
    const usedH = !!(arucoH && feret.a && feret.b);
    const scaleNote = usedH ? ("四角单应（" + arucoInfo + "）把鱼体端点映射到标定卡平面。")
      : (scaleMmPerPx ? "手动两点定标（单点比例尺，斜拍会有误差）。" : "");
    const lenCm = lenMm ? lenMm / 10 : null;
    const weight = (lenCm && s) ? s.a * Math.pow(lenCm, s.b) : null;
    results.innerHTML = `
      <div class="card"><h3>检测结果</h3>
        ${kv("鱼种", (s ? s.zh + " <small>(" + s.sci + ")</small>" : "未选"))}
        ${kv("掩膜全长像素", lenPx.toFixed(0) + " px")}
        ${kv("体长", lenCm ? lenCm.toFixed(2) + " cm" : (scaleMmPerPx || arucoH ? "—" : "无比例尺，无法换算"))}
        ${kv("估重", weight ? weight.toFixed(1) + " g" : "—")}
        ${kv("置信度", (d.score * 100).toFixed(0) + "%")}
        <div class="tagline">${lenMm ? scaleNote + " 体长为掩膜 Feret 全长近似；体重为长重公式换算。" : "画面内未提供参照物，只给出像素相对尺寸，无法算绝对体重。"}</div>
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
        const f = maskFeretPx(d.mask, d.bw, d.bh);
        if (f.a && f.b) {
          const ax = d.maskX0 + f.a[0] * d.pxPerProto, ay = d.maskY0 + f.a[1] * d.pxPerProto;
          const bx = d.maskX0 + f.b[0] * d.pxPerProto, by = d.maskY0 + f.b[1] * d.pxPerProto;
          ctx.strokeStyle = "rgba(245,184,77,.95)"; ctx.lineWidth = 2;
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
  }

  // ---------- 初始化 ----------
  buildSpecies();
  // 不在首页预加载模型：首次点击「上传视频」或选择文件时再加载（ensureModels）
  arDetectors = [
    new AR.Detector({ dictionaryName: "ARUCO", maxHammingDistance: 2 }),
    new AR.Detector({ dictionaryName: "ARUCO_MIP_36h12", maxHammingDistance: 2 }),
  ];
})();
