/* FishFish 静态演示原型 */
(function () {
  "use strict";
  const D = window.FISHFISH_DEMO;

  // ---------- DOM ----------
  const $ = (s) => document.querySelector(s);
  const tabs = $(".tabs");
  const views = { demo: $("#view-demo"), upload: $("#view-upload"), method: $("#view-method"), about: $("#view-about") };
  const video = $("#video"), overlay = $("#overlay");
  const stage = $(".stage");
  const playBtn = $("#play-btn"), scrub = $("#scrub"), timePill = $("#time-pill");
  const framePill = $("#frame-pill"), sceneTag = $("#scene-tag"), sceneStrip = $("#scene-strip");
  const resultPanel = $("#result-panel"), rpBody = $("#rp-body"), rpEmpty = $("#rp-empty"), rpClose = $("#rp-close");
  const stageHint = $("#stage-hint"), footNote = $("#foot-note");

  let currentScene = null;
  let selected = null; // {scene, fish, frames[], stats}
  let playing = false;

  // ---------- helpers ----------
  const fmt = (n, d = 1) => (n == null || !isFinite(n)) ? "—" : Number(n).toFixed(d);

  function quantile(sorted, q) {
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  function median(a) { const s = [...a].sort((x, y) => x - y); return quantile(s, 0.5); }

  // ---------- tab switching ----------
  tabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".tab"); if (!btn) return;
    tabs.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    btn.classList.add("active");
    Object.keys(views).forEach(k => views[k].classList.add("hidden"));
    views[btn.dataset.view].classList.remove("hidden");
    if (btn.dataset.view !== "demo") video.pause();
  });

  // ---------- scene strip ----------
  function buildScenes() {
    sceneStrip.innerHTML = "";
    D.scenes.forEach((sc, i) => {
      const el = document.createElement("div");
      el.className = "scene-card" + (i === 0 ? " active" : "");
      el.innerHTML = `<img src="${sc.poster}" alt=""><div class="sc-meta"><div class="sc-name">${sc.name}</div><div class="sc-tag">${sc.tag}</div></div>`;
      el.addEventListener("click", () => loadScene(sc, el));
      sceneStrip.appendChild(el);
    });
  }
  function loadScene(sc, el) {
    currentScene = sc; selected = null;
    sceneStrip.querySelectorAll(".scene-card").forEach(c => c.classList.remove("active"));
    if (el) el.classList.add("active");
    sceneTag.textContent = sc.tag;
    video.src = sc.src; video.poster = sc.poster; video.currentTime = 0;
    rpEmpty.textContent = "← 点击画面中的鱼，锁定该帧并测重";
    rpBody.innerHTML = "";
    stageHint.classList.remove("fade");
    video.muted = true;
    video.play().catch(() => {});
    drawOverlay();
  }

  // ---------- playback ----------
  playBtn.addEventListener("click", () => {
    if (!currentScene) return;
    if (video.paused) { clearSelection(); video.play().catch(() => {}); }
    else video.pause();
  });
  video.addEventListener("play", () => { playing = true; playBtn.textContent = "⏸ 暂停"; stageHint.classList.add("fade"); });
  video.addEventListener("pause", () => { playing = false; playBtn.textContent = "▶ 播放"; });
  video.addEventListener("timeupdate", () => {
    timePill.textContent = video.currentTime.toFixed(2) + "s";
    const fi = currentFrameIndex();
    if (scrub.max > 0) scrub.value = Math.min(fi, Number(scrub.max));
    drawOverlay();
  });
  video.addEventListener("loadedmetadata", () => {
    scrub.max = Math.max(0, Math.round(video.duration * (currentScene?.fps || 5)) - 1);
    drawOverlay();
  });
  scrub.addEventListener("input", () => {
    if (!currentScene) return;
    const f = currentScene.fps;
    video.currentTime = (Number(scrub.value) + 0.5) / f;
    drawOverlay();
  });

  function currentFrameIndex() {
    return Math.round(video.currentTime * (currentScene?.fps || 5));
  }
  function sourceFrame() {
    const i = currentFrameIndex();
    if (currentScene && currentScene.id === "bass-stereo") return 1833 + i;
    return null;
  }

  // ---------- overlay drawing ----------
  function fitRect() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return null;
    const r = stage.getBoundingClientRect();
    const s = Math.min(r.width / vw, r.height / vh);
    return { scale: s, dx: (r.width - vw * s) / 2, dy: (r.height - vh * s) / 2, vw, vh, rw: r.width, rh: r.height };
  }
  function n2p(nx, ny, f) { return [f.dx + nx * f.vw * f.scale, f.dy + ny * f.vh * f.scale]; }

  function drawOverlay() {
    const f = fitRect();
    if (!f) return;
    const dpr = window.devicePixelRatio || 1;
    overlay.width = f.rw * dpr; overlay.height = f.rh * dpr;
    const ctx = overlay.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, f.rw, f.rh);
    if (!currentScene) return;

    framePill.textContent = currentScene.id === "bass-stereo" ? `源帧 ${sourceFrame()}` : "帧快照";

    if (currentScene.id === "bass-stereo") {
      const fi = currentScene.fish;
      const m = currentScene.frames[sourceFrame()];
      // mask polygon
      ctx.beginPath();
      fi.polygon.forEach(([nx, ny], i) => { const [x, y] = n2p(nx, ny, f); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.closePath();
      ctx.fillStyle = "rgba(61,214,195,.16)";
      ctx.fill();
      ctx.strokeStyle = "rgba(61,214,195,.9)"; ctx.lineWidth = 1.5; ctx.stroke();
      // keypoints + polyline (论文 B 三点)
      ctx.beginPath();
      fi.keypoints.forEach(([nx, ny], i) => { const [x, y] = n2p(nx, ny, f); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.strokeStyle = "rgba(79,156,255,.9)"; ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
      fi.keypoints.forEach(([nx, ny]) => { const [x, y] = n2p(nx, ny, f); ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = "#4f9cff"; ctx.fill(); });
      // label chip
      const [bx, by] = n2p(fi.bbox[0], fi.bbox[1], f);
      const frozen = selected && selected.scene.id === "bass-stereo";
      const label = (frozen && m) ? `${currentScene.speciesZh} · ${fmt(m.wt)} g` : `${currentScene.speciesZh} · 点击测重`;
      chip(ctx, bx, by - 26, label, (frozen && m) ? "rgba(61,214,195,.95)" : "rgba(61,214,195,.5)");
    } else if (currentScene.id === "tilapia-ras") {
      (currentScene.snapshot || []).forEach(sf => {
        const [nx, ny, nw, nh] = sf.bbox;
        const [x, y] = n2p(nx, ny, f); const [x2, y2] = n2p(nx + nw, ny + nh, f);
        ctx.strokeStyle = "rgba(245,184,77,.9)"; ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, x2 - x, y2 - y);
        sf.keypoints.forEach(([kx, ky]) => { const [px, py] = n2p(kx, ky, f); ctx.beginPath(); ctx.arc(px, py, 3.5, 0, Math.PI * 2); ctx.fillStyle = "#f5b84d"; ctx.fill(); });
        const frozen = selected && selected.scene.id === "tilapia-ras" && selected.fish.id === sf.id;
        chip(ctx, x, y - 24, frozen ? `${sf.speciesZh} · 无尺度` : `${sf.speciesZh} · 点击测重`, frozen ? "rgba(245,184,77,.95)" : "rgba(245,184,77,.55)");
      });
    }
  }
  function chip(ctx, x, y, text, bg) {
    ctx.font = "12.5px -apple-system, Segoe UI, sans-serif";
    const w = ctx.measureText(text).width + 18, h = 22;
    x = Math.max(4, Math.min(x, stage.getBoundingClientRect().width - w - 4));
    ctx.fillStyle = bg; ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, 11); else ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.fillStyle = "#04130f"; ctx.textBaseline = "middle"; ctx.fillText(text, x + 9, y + h / 2 + 0.5);
  }

  window.addEventListener("resize", drawOverlay);

  // ---------- click hit-test ----------
  overlay.addEventListener("click", (e) => {
    if (!currentScene) return;
    const f = fitRect(); if (!f) return;
    const rect = overlay.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const nx = (px - f.dx) / (f.vw * f.scale), ny = (py - f.dy) / (f.vh * f.scale);

    if (currentScene.id === "bass-stereo") {
      selectFish(currentScene, currentScene.fish, { len: sourceFrame() ? currentScene.frames[sourceFrame()]?.len : null,
        wt: sourceFrame() ? currentScene.frames[sourceFrame()]?.wt : null });
    } else {
      const hit = (currentScene.snapshot || []).find(sf => {
        const [bx, by, bw, bh] = sf.bbox;
        return nx >= bx && nx <= bx + bw && ny >= by && ny <= by + bh;
      });
      if (hit) selectFish(currentScene, hit, null);
      else clearSelection();
    }
  });
  rpClose.addEventListener("click", clearSelection);

  function clearSelection() {
    selected = null;
    rpEmpty.textContent = "← 点击画面中的鱼开始";
    rpBody.innerHTML = "";
  }

  // ---------- selection + panel ----------
  function selectFish(scene, fish, current) {
    video.pause(); // 锁定当前帧
    const frames = [];
    if (scene.id === "bass-stereo") {
      Object.entries(scene.frames).forEach(([sf, m]) => frames.push({ sf: +sf, len: m.len, wt: m.wt }));
    }
    selected = { scene, fish, current, frames };
    rpEmpty.textContent = "已选中 · " + (fish.displayId || scene.speciesZh);
    renderPanel();
  }

  function renderPanel() {
    if (!selected) return;
    const { scene, fish, frames, current } = selected;
    const el = rpBody;
    el.innerHTML = "";
    const W = frames.length;
    const wts = frames.map(f => f.wt).sort((a, b) => a - b);
    const lens = frames.map(f => f.len);
    const medW = median(wts), q1 = quantile(wts, 0.25), q3 = quantile(wts, 0.75);
    const medL = median(lens);
    const maeL = scene.refLength ? lens.reduce((s, l) => s + Math.abs(l - scene.refLength), 0) / lens.length : null;

    // --- 物种卡 ---
    const specCard = document.createElement("div"); specCard.className = "card";
    specCard.innerHTML = `
      <h3>鱼种识别</h3>
      <div class="spec-row">
        <span class="rank">#1</span>
        <span class="name">${scene.speciesZh}<small>${scene.species}</small></span>
        <span class="conf">参考标签</span>
      </div>
      <div class="conf-bar"><i style="width:${scene.id === "bass-stereo" ? "60" : "55"}%"></i></div>
      <div class="tagline">识别模型接入中。旧 Fishial 模型在水下帧首选命中仅 9/15，故本演示以数据集参考标签为准；接入后将展示 Top-K 候选与置信度。</div>`;

    // --- 测量卡 ---
    const mCard = document.createElement("div"); mCard.className = "card";
    const curLen = current && current.len != null ? current.len : (scene.refLength != null ? null : null);
    mCard.innerHTML = `
      <h3>体长测量</h3>
      <div class="stat-tiles">
        <div class="stat"><div class="label">当前帧体长</div><div class="value">${fmt(current?.len)} <small class="unit">cm</small></div></div>
        <div class="stat"><div class="label">多帧中位数</div><div class="value">${fmt(medL)} <small class="unit">cm</small></div></div>
      </div>
      <div class="kv"><span class="k">同尾尺量参考</span><span class="v">${fmt(scene.refLength)} cm</span></div>
      <div class="tagline">三点折线全长近似（吻端—体中点—尾鳍，论文 B 思路）。${scene.id === "bass-stereo" ? "尺度来自双目三角化。" : "无厘米尺度，仅相对尺寸。"}</div>`;

    // --- 尺度卡 ---
    const sCard = document.createElement("div"); sCard.className = "card";
    sCard.innerHTML = scene.scale ? `
      <h3>尺度来源</h3>
      <div class="kv"><span class="k">类型</span><span class="v">${scene.scale.label}</span></div>
      <div class="kv"><span class="k">说明</span><span class="v" style="text-align:right;max-width:60%">${scene.scale.detail}</span></div>
      <div class="tagline">上传路径的参照物三档兜底见「上传视频」页：ArUco / 银行卡 / 手动两点。</div>`
      : `
      <h3>尺度来源</h3>
      <div class="kv"><span class="k">状态</span><span class="v warn">无参照物</span></div>
      <div class="tagline">画面内未检测到可用比例尺，因此不给出绝对体重，仅识别鱼种与相对尺寸。</div>`;

    // --- 估重卡 ---
    const wCard = document.createElement("div"); wCard.className = "card";
    if (scene.scale && W) {
      const lwr = D.lwr.find(x => x.species === scene.species);
      wCard.innerHTML = `
        <h3>体重估计</h3>
        <div class="big">${fmt(current ? current.wt : medW, 0)}<span class="unit">g</span></div>
        <div class="sub">本帧锁定值 · 多帧中位数 ${fmt(medW, 0)} g · 四分位区间 [${fmt(q1, 0)}–${fmt(q3, 0)}] g</div>
        <div class="kv"><span class="k">单帧范围</span><span class="v">${fmt(Math.min(...wts), 0)} – ${fmt(Math.max(...wts), 0)} g</span></div>
        <div class="kv"><span class="k">长重公式</span><span class="v">W = ${lwr ? lwr.a : "a"}·L^${lwr ? lwr.b : "b"}</span></div>
        <div class="tagline">${lwr ? `参数来源：${lwr.src}（${lwr.status}）。` : ""}本尾无同尾实称，无法验证绝对误差，以下区间为逐帧波动。</div>`;
    } else {
      wCard.innerHTML = `<h3>体重估计</h3><div class="big">—<span class="unit">g</span></div><div class="sub">无尺度，无法估计绝对体重</div><div class="tagline">画面内提供 ArUco / 银行卡 / 手动两点定标后即可换算。</div>`;
    }

    // --- 多帧卡 ---
    const fCard = document.createElement("div"); fCard.className = "card";
    fCard.innerHTML = `<h3>多帧聚合 · 体重 vs 帧</h3>`;
    if (scene.scale && W) {
      const svg = weightChart(frames, medW, q1, q3);
      fCard.innerHTML += svg;
      fCard.innerHTML += `<div class="tagline">同一尾鱼（tracker ${fish.trackerId}）跨 ${W} 帧，取中位数并自动剔除低质量帧。小样本（${W} 帧），区间仅供展示波动，非 95% 置信区间。</div>`;
    } else {
      fCard.innerHTML += `<div class="tagline">本场景无逐帧尺度，未启用多帧聚合。</div>`;
    }

    // --- 严谨性卡 ---
    const rCard = document.createElement("div"); rCard.className = "card";
    rCard.innerHTML = `
      <h3>严谨性与误差</h3>
      ${scene.refLength != null ? `<div class="kv"><span class="k">体长 MAE（vs 尺量 ${fmt(scene.refLength)} cm）</span><span class="v">${fmt(maeL, 2)} cm</span></div>
      <div class="kv"><span class="k">体长 MAPE</span><span class="v">${fmt(maeL / scene.refLength * 100, 1)}%</span></div>` : ""}
      <div class="kv"><span class="k">体重真值</span><span class="v">${scene.refWeight != null ? fmt(scene.refWeight, 1) + " g" : "无同尾实称"}</span></div>
      <div class="tagline">单目+参照物路线的文献精度：体长 ~3–5%，体重 ~10–20%。权重真值缺失时，仅能展示体长误差与逐帧波动。</div>`;

    [specCard, mCard, sCard, wCard, fCard, rCard].forEach(c => el.appendChild(c));
  }

  // ---------- SVG chart ----------
  function weightChart(frames, med, q1, q3) {
    const W = 360, H = 150, padL = 34, padR = 8, padT = 10, padB = 22;
    const xs = frames.map(f => f.sf); const ys = frames.map(f => f.wt);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const y0 = Math.min(...ys) * 0.92, y1 = Math.max(...ys) * 1.05;
    const X = v => padL + (v - x0) / (x1 - x0 || 1) * (W - padL - padR);
    const Y = v => padT + (1 - (v - y0) / (y1 - y0 || 1)) * (H - padT - padB);
    let g = "";
    for (let i = 0; i <= 3; i++) { const v = y0 + (y1 - y0) * i / 3; const yy = Y(v); g += `<line class="grid" x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}"/><text class="axis" x="${padL - 5}" y="${yy + 3}" text-anchor="end">${fmt(v, 0)}</text>`; }
    const pts = frames.map(f => `${X(f.sf)},${Y(f.wt)}`).join(" ");
    const band = `<rect class="band" x="${padL}" y="${Y(q3)}" width="${W - padL - padR}" height="${Y(q1) - Y(q3)}"/>`;
    const medLine = `<line class="median" x1="${padL}" y1="${Y(med)}" x2="${W - padR}" y2="${Y(med)}"/>`;
    const dots = frames.map(f => `<circle class="dot" cx="${X(f.sf)}" cy="${Y(f.wt)}" r="2.6"/>`).join("");
    const line = `<polyline class="line" points="${pts}"/>`;
    const leg = `<text class="legend" x="${padL}" y="${H - 6}">中位数 ${fmt(med, 0)} g · IQR 带 ${fmt(q1, 0)}–${fmt(q3, 0)} g</text>`;
    return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${g}${band}${line}${medLine}${dots}${leg}</svg></div>`;
  }

  // ---------- upload view ----------
  function buildRefTiers() {
    const box = $("#ref-tiers");
    box.innerHTML = "";
    D.referenceTiers.forEach(t => {
      const el = document.createElement("div");
      el.className = "ref-tier";
      el.innerHTML = `<div class="t-name">${t.name}</div><div class="t-desc">${t.desc}</div>`;
      el.addEventListener("click", () => box.querySelectorAll(".ref-tier").forEach(x => x.classList.remove("sel")) || el.classList.add("sel"));
      box.appendChild(el);
    });
  }
  const dz = $("#dropzone");
  dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("drag"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag"));
  dz.addEventListener("drop", e => { e.preventDefault(); dz.classList.remove("drag"); $("#upload-note").textContent = "已接收文件（原型阶段不上传，模型推理接入中）。"; });
  $("#file-input").addEventListener("change", e => { if (e.target.files[0]) $("#upload-note").textContent = "已选择：" + e.target.files[0].name + "（原型阶段不处理，模型接入中）。"; });

  // ---------- init ----------
  document.getElementById("brand-name").textContent = D.brand;
  document.getElementById("brand-sub").textContent = D.title;
  footNote.textContent = "FishFish · 静态演示原型 · 数据来自本机真实算法输出 · 参照物兜底：ArUco / 银行卡 / 手动两点";
  buildScenes();
  buildRefTiers();
  loadScene(D.scenes[0], sceneStrip.querySelector(".scene-card"));
})();
