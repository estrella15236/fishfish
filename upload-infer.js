/* FishFish 上传管线：浏览器内分割 → ArUco 比例尺 → 体长 → 选种 → 估重 */
(function () {
  "use strict";
  const IMG = 1024, NM = 32, CONF = 0.25, IOU = 0.45;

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
    { zh: "欧洲鳗鲡", sci: "Anguilla anguilla", a: 0.00095, b: 3.17 }
  ];

  const $ = (s) => document.querySelector(s);
  const dropzone = $("#dropzone"), fileInput = $("#file-input");
  const workspace = $("#upload-workspace"), video = $("#upload-video"), canvas = $("#upload-canvas");
  const scrub = $("#upload-scrub"), detectBtn = $("#upload-detect"), status = $("#upload-status");
  const speciesSelect = $("#species-select"), speciesLwr = $("#species-lwr");
  const results = $("#upload-results"), scaleInfo = $("#scale-info");
  const manualScale = $("#manual-scale"), manualMm = $("#manual-mm"), manualApply = $("#manual-apply");
  const markerMmInput = $("#marker-mm");

  let session = null, arDetector = null;
  let detections = [];        // {x1,y1,x2,y2,score,mask,bw,bh}
  let scaleMmPerPx = null;    // 像素 -> 毫米
  let selectedFish = null;
  let manualPts = [];         // 手动定标两点（像素）

  // ---------- 模型加载 ----------
  async function loadModel() {
    status.textContent = "加载模型（约 85MB，首次较慢）…";
    try {
      const resp = await fetch("models/fish-seg.onnx");
      const buf = await resp.arrayBuffer();
      let ep = ["webgpu", "wasm"];
      try {
        session = await ort.InferenceSession.create(buf, { executionProviders: ep });
        status.textContent = "模型就绪（WebGPU）";
      } catch (e) {
        session = await ort.InferenceSession.create(buf, { executionProviders: ["wasm"] });
        status.textContent = "模型就绪（WASM，速度较慢）";
      }
      await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * IMG * IMG), [1, 3, IMG, IMG]) });
    } catch (e) {
      status.textContent = "模型加载失败：" + e.message;
      console.error(e);
    }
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

  async function detect() {
    if (!session) { status.textContent = "模型还没加载完，请稍等"; return; }
    status.textContent = "推理中…";
    drawFrame();
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    const imageData = ctx.getImageData(0, 0, w, h);
    const { data, scale } = letterbox(imageData, w, h);
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, IMG, IMG]) });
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
    detections = kept.map(b => {
      const bx1 = Math.max(0, Math.floor(b.x1 * MW / IMG)), by1 = Math.max(0, Math.floor(b.y1 * MH / IMG));
      const bx2 = Math.min(MW, Math.ceil(b.x2 * MW / IMG)), by2 = Math.min(MH, Math.ceil(b.y2 * MH / IMG));
      const mw = bx2 - bx1, mh = by2 - by1, mask = new Uint8Array(mw * mh);
      for (let y = by1; y < by2; y++) for (let x = bx1; x < bx2; x++) {
        const p = y * MW + x; let v = 0;
        for (let k = 0; k < NM; k++) v += b.coeffs[k] * pr[k * MH * MW + p];
        mask[(y - by1) * mw + (x - bx1)] = v > 0 ? 1 : 0;
      }
      return { x1: b.x1 / scale, y1: b.y1 / scale, x2: b.x2 / scale, y2: b.y2 / scale, score: b.score, mask, bw: mw, bh: mh };
    });
    status.textContent = "检测到 " + detections.length + " 条鱼";
    detectScale(imageData, w, h);
    drawOverlay();
  }
  detectBtn.addEventListener("click", detect);

  // ---------- 比例尺（ArUco + 手动）----------
  function detectScale(imageData, w, h) {
    scaleMmPerPx = null; scaleInfo.textContent = "";
    if (!arDetector) return;
    const markers = arDetector.detect(imageData);
    if (markers.length) {
      const m = markers[0];
      const markerMm = Number(markerMmInput.value) || 50;
      const c = sortCorners(m.corners);
      const side = (dist(c[0], c[1]) + dist(c[1], c[2]) + dist(c[2], c[3]) + dist(c[3], c[0])) / 4;
      scaleMmPerPx = markerMm / side;
      scaleInfo.textContent = "✅ 检测到 ArUco 标定卡 id=" + m.id + "，比例尺 " + scaleMmPerPx.toFixed(4) + " mm/像素（边长 " + markerMm + " mm）";
    } else {
      scaleInfo.textContent = "未检测到 ArUco 标定卡 —— 可手动两点定标，或跳过（只出相对尺寸）";
      manualScale.style.display = "block";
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

  // 手动两点定标
  canvas.addEventListener("click", (e) => {
    if (manualScale.style.display !== "block" || detections.length === 0) { clickFish(e); return; }
    const r = canvas.getBoundingClientRect();
    const px = (e.clientX - r.left) * canvas.width / r.width, py = (e.clientY - r.top) * canvas.height / r.height;
    manualPts.push({ x: px, y: py });
    if (manualPts.length >= 2) { manualApply.style.display = "inline-block"; drawOverlay(); }
  });
  manualApply.addEventListener("click", () => {
    const mm = Number(manualMm.value);
    if (!mm || manualPts.length < 2) return;
    const px = dist(manualPts[0], manualPts[1]);
    scaleMmPerPx = mm / px;
    scaleInfo.textContent = "✅ 手动定标：比例尺 " + scaleMmPerPx.toFixed(4) + " mm/像素（" + mm + " mm / " + px.toFixed(0) + " px）";
    manualPts = [];
    if (selectedFish != null) renderResult(selectedFish);
    drawOverlay();
  });

  // ---------- 体长（掩膜主轴）----------
  function maskLengthPx(mask, w, h) {
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { n++; sx += x; sy += y; }
    if (n < 10) return 0;
    const cx = sx / n, cy = sy / n;
    let cxx = 0, cxy = 0, cyy = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) {
      const dx = x - cx, dy = y - cy; cxx += dx * dx; cxy += dx * dy; cyy += dy * dy;
    }
    const tr = cxx + cyy, det = cxx * cyy - cxy * cxy;
    const lam = (tr + Math.sqrt(Math.max(0, tr * tr - 4 * det))) / 2 / n; // 最大特征值
    return 4 * Math.sqrt(lam); // 椭圆主轴长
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
    const lenPx = maskLengthPx(d.mask, d.bw, d.bh);
    const lenMm = scaleMmPerPx ? lenPx * scaleMmPerPx : null;
    const lenCm = lenMm ? lenMm / 10 : null;
    const weight = (lenCm && s) ? s.a * Math.pow(lenCm, s.b) : null;
    results.innerHTML = `
      <div class="card"><h3>检测结果</h3>
        ${kv("鱼种", (s ? s.zh + " <small>(" + s.sci + ")</small>" : "未选"))}
        ${kv("掩膜主轴像素长", lenPx.toFixed(0) + " px")}
        ${kv("体长", lenCm ? lenCm.toFixed(2) + " cm" : (scaleMmPerPx ? "—" : "无比例尺，无法换算"))}
        ${kv("估重", weight ? weight.toFixed(1) + " g" : "—")}
        ${kv("置信度", (d.score * 100).toFixed(0) + "%")}
        <div class="tagline">${scaleMmPerPx ? "比例尺来自 ArUco/手动定标；体长为掩膜主轴近似；体重为长重公式换算。" : "画面内未提供参照物，只给出像素相对尺寸，无法算绝对体重。"}</div>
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
  loadModel();
  arDetector = new AR.Detector();
})();
