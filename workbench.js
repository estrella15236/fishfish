/* FishFish workbench — real scene data, AquaMetric-style shell. */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const canvas = $("#inspectionCanvas"), ctx = canvas.getContext("2d");
  const stageVideo = $("#stageVideo"), stageImage = $("#stageImage");
  const state = { scenes: [], scene: null, data: null, idx: 0, selected: null, playing: false, eval: null, lastT: 0 };
  let mediaRect = { x: 0, y: 0, w: 1, h: 1 }, mediaW = 16, mediaH = 9, raf = 0;

  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (v, n = 1) => v == null || !isFinite(v) ? "—" : Number(v).toFixed(n);
  const pct = v => v == null || !isFinite(v) ? "—" : (v * 100).toFixed(1) + "%";
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function toast(msg) {
    const el = $("#toast"); $("#toastMsg").textContent = msg;
    el.style.opacity = 1; el.style.transform = "translateY(0)";
    clearTimeout(toast._t); toast._t = setTimeout(() => { el.style.opacity = 0; el.style.transform = "translateY(8px)"; }, 2600);
  }

  function sceneTag(s) {
    if (s.id === "ifremer") return { text: "REAL · 无尺度", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    if (s.id === "fdwe") return { text: "AUTO · WEIGHT GT", cls: "bg-sky-50 text-sky-700 border-sky-200" };
    if (s.id === "synthetic") return { text: "ARUCO · GT", cls: "bg-violet-50 text-violet-700 border-violet-200" };
    if (s.id === "fishvis") return { text: "MULTI · REF LEN", cls: "bg-violet-50 text-violet-700 border-violet-200" };
    if (s.id === "griidc") return { text: "TANK · COUNT", cls: "bg-amber-50 text-amber-700 border-amber-200" };
    return { text: "UNDERWATER", cls: "bg-amber-50 text-amber-700 border-amber-200" };
  }

  function buildPresets() {
    const list = $("#presetList"); list.innerHTML = "";
    state.scenes.forEach((s, i) => {
      const tag = sceneTag(s);
      const b = document.createElement("button");
      b.type = "button"; b.className = "preset-btn w-full text-left p-2.5 rounded-lg border border-slate-200 hover:border-sky-300 transition";
      b.dataset.id = s.id;
      b.innerHTML = `<div class="flex items-center justify-between gap-1.5"><span class="text-xs font-semibold text-slate-900">${esc(s.name)}</span><span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border ${tag.cls}">${tag.text}</span></div><p class="text-[11px] text-slate-500 mt-1 leading-snug">${esc(s.tag || "")}</p>`;
      b.addEventListener("click", () => loadScene(s.id));
      list.appendChild(b);
    });
    $("#presetCount").textContent = state.scenes.length + " 个";
  }

  function duration() {
    if (!state.data) return 0;
    if (state.scene.type === "gallery") return state.data.images.length;
    return state.data.duration || (state.data.frames.length / (state.data.fps || 15));
  }

  function currentFrame() {
    if (!state.data) return null;
    if (state.scene.type === "gallery") return state.data.images[state.idx];
    const fps = state.data.fps || 15;
    const i = clamp(Math.floor((stageVideo.currentTime || 0) * fps), 0, state.data.frames.length - 1);
    state.idx = i; return state.data.frames[i];
  }

  async function loadScene(id) {
    const meta = state.scenes.find(x => x.id === id); if (!meta) return;
    const data = window.__FISHFISH_READY ? window.__FISHFISH_READY[meta.sceneKey] : null;
    if (!data) { toast("场景数据未加载"); return; }
    state.scene = meta; state.data = data; state.idx = 0; state.selected = null; state.eval = null;
    document.querySelectorAll(".preset-btn").forEach(b => b.classList.toggle("sel", b.dataset.id === id));
    $("#canvasTitle").textContent = meta.name;
    $("#canvasScale").textContent = meta.id === "ifremer" ? "无物理尺度 · 不显示绝对体重" : meta.id === "synthetic" ? "50 mm ArUco · DLT 单应" : meta.id === "fishvis" ? "8 fps · 官方标签参考 · 无重量真值" : meta.id === "griidc" ? "封闭水池库存 · 参考 16 尾 / 5473.6 g" : meta.id === "fdwe" ? "固定机位 · 自动鱼种 + 直接估重（FDWE 域）" : "无尺度 · 检测/跟踪";
    if (meta.note) { $("#sceneNote").classList.remove("hidden"); $("#sceneNote").textContent = meta.note; }
    else { $("#sceneNote").classList.add("hidden"); $("#sceneNote").textContent = ""; }
    const liveBtn = $("#btnFdweLive"), liveStatus = $("#fdweLiveStatus");
    if (liveBtn) liveBtn.classList.toggle("hidden", id !== "fdwe");
    if (liveStatus) { liveStatus.classList.toggle("hidden", id !== "fdwe"); liveStatus.textContent = id === "fdwe" ? "预计算结果来自同一算法；点击上方按钮会在本机重新跑检测/鱼种/估重。" : ""; }

    stageVideo.pause(); stageVideo.removeAttribute("src"); stageImage.removeAttribute("src");
    if (meta.type === "gallery") {
      $("#btnPlay").classList.add("opacity-40", "pointer-events-none");
      stageImage.src = data.images[0].src;
      await new Promise(r => { if (stageImage.complete) r(); else { stageImage.onload = r; stageImage.onerror = r; } });
    } else {
      $("#btnPlay").classList.remove("opacity-40", "pointer-events-none");
      stageVideo.src = meta.src;
      stageVideo.load(); stageVideo.currentTime = 0; stageVideo.muted = true;
      try { await stageVideo.play(); state.playing = true; } catch (e) { state.playing = false; }
      updatePlayIcon();
    }
    if (meta.id === "ifremer") fetch("assets/demo-videos/ifremer-scene-eval.json").then(r => r.ok ? r.json() : null).then(j => { state.eval = j; renderSummary(); }).catch(() => {});
    renderAll();
  }

  function updatePlayIcon() {
    $("#iconPlay").classList.toggle("hidden", state.playing);
    $("#iconPause").classList.toggle("hidden", !state.playing);
  }

  function fit() {
    const cw = canvas.clientWidth, ch = canvas.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const iw = mediaW || 16, ih = mediaH || 9;
    const s = Math.min(cw / iw, ch / ih);
    mediaRect = { x: (cw - iw * s) / 2, y: (ch - ih * s) / 2, w: iw * s, h: ih * s, cw, ch };
  }

  function n2p(x, y) { return [mediaRect.x + x * mediaRect.w, mediaRect.y + y * mediaRect.h]; }

  function draw() {
    raf = requestAnimationFrame(draw);
    if (!state.data) return;
    fit();
    ctx.clearRect(0, 0, mediaRect.cw, mediaRect.ch);
    const media = state.scene.type === "gallery" ? stageImage : stageVideo;
    if (state.scene.type === "gallery") { mediaW = stageImage.naturalWidth || 900; mediaH = stageImage.naturalHeight || 900; }
    else { mediaW = stageVideo.videoWidth || 16; mediaH = stageVideo.videoHeight || 9; }
    fit();
    try { ctx.drawImage(media, mediaRect.x, mediaRect.y, mediaRect.w, mediaRect.h); } catch (e) {}

    const fr = currentFrame(); if (!fr) return;
    if ($("#layerSafe").checked) {
      ctx.save(); ctx.setLineDash([6, 5]); ctx.strokeStyle = "rgba(244,63,94,.55)"; ctx.lineWidth = 1;
      const inset = 0.06;
      const a = n2p(inset, inset), b = n2p(1 - inset, 1 - inset);
      ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); ctx.restore();
    }

    if (state.scene.id === "fdwe") {
      const fishList = fr.fishes || [];
      fishList.forEach((f, i) => {
        const sel = state.selected && state.selected.kind === "fdwe" && state.selected.img === state.idx && state.selected.fish === i;
        if ($("#layerMask").checked && f.contour && f.contour.length > 2) {
          ctx.beginPath(); f.contour.forEach(([x, y], k) => { const [px, py] = n2p(x, y); k ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }); ctx.closePath();
          ctx.fillStyle = sel ? "rgba(14,165,233,.28)" : "rgba(14,165,233,.10)"; ctx.fill();
          ctx.strokeStyle = sel ? "rgba(2,132,199,.95)" : "rgba(2,132,199,.55)"; ctx.lineWidth = sel ? 2 : 1.2; ctx.stroke();
        }
        if ($("#layerBox").checked) {
          const [x, y] = n2p(f.bbox[0], f.bbox[1]);
          ctx.strokeStyle = sel ? "rgba(2,132,199,.95)" : "rgba(2,132,199,.35)"; ctx.lineWidth = sel ? 2 : 1;
          ctx.strokeRect(x, y, f.bbox[2] * mediaRect.w, f.bbox[3] * mediaRect.h);
        }
        const [lx, ly] = n2p(f.bbox[0], f.bbox[1]);
        chip(`${f.speciesZh || f.species} · ${f.estW != null ? Math.round(f.estW) + " g" : "—"}`, lx, Math.max(4, ly - 22), sel);
      });
      return;
    }

    const fishList = fr.fishes || [];
    fishList.forEach(f => {
      const selId = state.selected && state.selected.trackId === f.trackId;
      if ($("#layerMask").checked && f.polygon && f.polygon.length > 2) {
        ctx.beginPath(); f.polygon.forEach(([x, y], k) => { const [px, py] = n2p(x, y); k ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }); ctx.closePath();
        ctx.fillStyle = selId ? "rgba(14,165,233,.30)" : "rgba(14,165,233,.10)"; ctx.fill();
        ctx.strokeStyle = selId ? "rgba(2,132,199,.95)" : "rgba(2,132,199,.55)"; ctx.lineWidth = selId ? 2 : 1.2; ctx.stroke();
      }
      if ($("#layerBox").checked) {
        const b = f.bbox; const [x, y] = n2p(b[0], b[1]);
        ctx.strokeStyle = selId ? "rgba(2,132,199,.95)" : "rgba(16,185,129,.55)"; ctx.lineWidth = selId ? 2 : 1;
        ctx.strokeRect(x, y, b[2] * mediaRect.w, b[3] * mediaRect.h);
      }
      if ($("#layerFeret").checked && f.line && f.line.length >= 2) {
        const [x1, y1] = n2p(f.line[0][0], f.line[0][1]), [x2, y2] = n2p(f.line[1][0], f.line[1][1]);
        ctx.strokeStyle = "rgba(245,158,11,.95)"; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.fillStyle = "#f59e0b"; [[x1, y1], [x2, y2]].forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 3, 0, 7); ctx.fill(); });
      }
      let label = `#${f.trackId}`;
      if (state.scene.id === "synthetic" && f.lenMm != null) label = `${fmt(f.lenMm / 10, 1)} cm`;
      if (state.scene.id === "ifremer") {
        const sp = f.species && f.species.accepted ? f.species.name : null;
        label = sp ? `${sp}` : `鱼 #${f.trackId}`;
      }
      const [lx, ly] = n2p(f.bbox[0], f.bbox[1]);
      chip(label, lx, Math.max(4, ly - 22), selId);
    });

    if (state.scene.id === "synthetic" && state.data.tracks && state.data.tracks[0] && state.data.tracks[0].lenMmMedian != null) {
      const t = state.data.tracks[0]; const truth = state.scene.truthLenCm;
      const txt = `中位 ${fmt(t.lenMmMedian / 10, 2)} cm · 真值 ${fmt(truth, 1)} cm · 误差 ${t.lenMmMedian / 10 >= truth ? "+" : ""}${fmt((t.lenMmMedian / 10 - truth) / truth * 100, 1)}%`;
      chip(txt, 8, 8, true);
    }
  }

  function chip(text, x, y, sel) {
    ctx.font = "600 11px 'JetBrains Mono', monospace";
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = sel ? "rgba(2,132,199,.94)" : "rgba(255,255,255,.92)";
    ctx.strokeStyle = sel ? "rgba(2,132,199,.94)" : "rgba(148,163,184,.75)";
    ctx.lineWidth = 1; ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, 17, 4); else ctx.rect(x, y, w, 17);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = sel ? "#fff" : "#0f172a"; ctx.fillText(text, x + 5, y + 12);
  }

  function currentFish() {
    if (!state.data) return null;
    const fr = currentFrame(); if (!fr) return null;
    if (state.scene.id === "fdwe") {
      if (!state.selected || state.selected.kind !== "fdwe") return null;
      return fr.fishes[state.selected.fish] || null;
    }
    if (!state.selected || state.selected.trackId == null) return null;
    const id = state.selected.trackId;
    const inFr = (fr.fishes || []).find(f => f.trackId === id);
    if (inFr) return inFr;
    for (let i = (state.data.frames || []).length - 1; i >= 0; i--) {
      const f = (state.data.frames[i].fishes || []).find(x => x.trackId === id);
      if (f) return f;
    }
    return null;
  }

  function selectAt(clientX, clientY) {
    if (!state.data) return;
    const r = canvas.getBoundingClientRect();
    const x = (clientX - r.left), y = (clientY - r.top);
    if (x < mediaRect.x || x > mediaRect.x + mediaRect.w || y < mediaRect.y || y > mediaRect.y + mediaRect.h) return;
    const nx = (x - mediaRect.x) / mediaRect.w, ny = (y - mediaRect.y) / mediaRect.h;
    const fr = currentFrame(); if (!fr) return;
    let best = null, bestD = 1e9;
    fr.fishes.forEach((f, i) => {
      const b = f.bbox; const inside = nx >= b[0] && nx <= b[0] + b[2] && ny >= b[1] && ny <= b[1] + b[3];
      const d = Math.hypot(nx - (b[0] + b[2] / 2), ny - (b[1] + b[3] / 2));
      if ((inside || d < 0.08) && d < bestD) { best = { f, i, inside }; bestD = d; }
    });
    if (!best) return;
    state.selected = state.scene.id === "fdwe" ? { kind: "fdwe", img: state.idx, fish: best.i } : { trackId: best.f.trackId };
    renderEntity(); renderSummary(); renderGate();
  }

  function trackSummary() {
    if (!state.data || !state.selected || state.selected.trackId == null) return null;
    const id = state.selected.trackId;
    const tr = (state.data.tracks || []).find(t => t.trackId === id);
    if (tr) return tr;
    let n = 0, first = null, last = null, minS = 1, maxS = 0;
    (state.data.frames || []).forEach((fr, i) => { (fr.fishes || []).forEach(f => { if (f.trackId === id) { n++; first = first == null ? i : first; last = i; minS = Math.min(minS, f.score || 0); maxS = Math.max(maxS, f.score || 0); } }); });
    return { trackId: id, frames: n, firstFrame: first, lastFrame: last, scoreMin: minS, scoreMax: maxS };
  }

  function renderAll() { renderSummary(); renderEntity(); renderGate(); renderTimeline(); renderTransport(); }

  function renderTransport() {
    const isGallery = state.scene.type === "gallery";
    const n = duration();
    const scrub = $("#scrub");
    if (isGallery) { scrub.max = String(Math.max(0, n - 1)); scrub.value = String(state.idx); $("#timeLabel").textContent = `${state.idx + 1} / ${n}`; $("#frameLabel").textContent = "图像"; }
    else {
      scrub.max = "1000"; scrub.value = String(Math.round((stageVideo.currentTime || 0) / (n || 1) * 1000));
      $("#timeLabel").textContent = `${fmt(stageVideo.currentTime || 0, 2)} s`;
      $("#frameLabel").textContent = `帧 ${state.idx}`;
    }
  }

  function renderSummary() {
    const d = state.data; if (!d) return;
    const body = $("#summaryBody"), badge = $("#summaryBadge");
    let html = "", status = "—", cls = "bg-slate-100 text-slate-600 border-slate-200";
    if (state.scene.id === "ifremer") {
      const tracks = d.tracks || [], ents = tracks.filter(t => (t.frames || 0) >= 3);
      const dets = d.frames.reduce((a, f) => a + f.fishes.length, 0);
      status = "NO SCALE"; cls = "bg-amber-50 text-amber-700 border-amber-200";
      html = kv("帧数", d.frames.length) + kv("轨迹 / 候选实体（≥3帧）", `${tracks.length} / ${ents.length}`) + kv("逐帧检测合计", dets) + kv("已估重 / 待确认", `0 / ${ents.length}`) + kv("完整批次总重量", "待确认（无物理尺度）");
      if (state.eval) html += kv("对 CSV 标注：召回 / 精度", `${pct(state.eval.detection_recall)} / ${pct(state.eval.detection_precision)}`);
      html += `<p class="text-[11px] text-slate-500 leading-relaxed pt-1">每个实体只贡献一次；未识别、无尺度、遮挡或身份不确定不按 0。鱼种自动接受 0；低置信保留未知。</p>`;
    } else if (state.scene.id === "fdwe") {
      let nf = 0, errs = [], totP = 0, totT = 0;
      d.images.forEach(im => im.fishes.forEach(f => { nf++; totP += f.estW || 0; totT += f.trueW || 0; if (f.trueW > 0) errs.push(Math.abs(f.estW - f.trueW) / f.trueW); }));
      const mape = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null;
      status = "AUTO · WEIGHT GT"; cls = "bg-sky-50 text-sky-700 border-sky-200";
      html = kv("图像 / 自动实体", `${d.images.length} / ${nf}`) + kv("逐鱼 MAPE（本页有实称）", pct(mape)) + kv("条件", "固定机位 + 自动鱼种 + 直接回归") + kv("本页总重 / 实称总重", `${fmt(totP, 0)} / ${fmt(totT, 0)} g`) + `<p class="text-[11px] text-slate-500 leading-relaxed pt-1">真值鱼种/实称只用于评分，不进入推理；固定机位模型不适用于任意水域。</p>`;
    } else if (state.scene.id === "griidc") {
      const tracks = d.tracks || [];
      const counts = d.frames.map(fr => fr.fishes.length);
      const med = counts.length ? [...counts].sort((a,b)=>a-b)[Math.floor(counts.length/2)] : 0;
      const refC = d.reference.count, refT = d.reference.total_g, mean = refT / refC;
      const fixedMed = mean * med, fixedTracks = mean * tracks.length;
      status = "COUNT BASELINE"; cls = "bg-amber-50 text-amber-700 border-amber-200";
      html = kv("分析帧 / 中位检出 / 唯一轨迹", `${d.frames.length} / ${med} / ${tracks.length}`) + kv("参考库存 / 参考总重", `${refC} 尾 / ${fmt(refT,1)} g`) + kv("固定均值×中位检出", `${fmt(fixedMed,1)} g（${pct((fixedMed-refT)/refT)}）`) + kv("固定均值×唯一轨迹", `${fmt(fixedTracks,1)} g（${pct((fixedTracks-refT)/refT)}）`) + kv("已测数量 / 覆盖率", `${med} / ${refC}（${pct(med/refC)}）`) + kv("物种自动接受 / 重量输出", "0 / 0（无尺度，物种分类器失效）") + `<p class="text-[11px] text-slate-500 leading-relaxed pt-1">计数语义为封闭水池库存；中位检出是已测数量，唯一轨迹因断轨而偏多。5473.6 g 只作评估参考，推理不读取。未测到全部鱼时不输出完整总量。</p>`;
    } else if (state.scene.id === "fishvis") {
      const tracks = d.tracks || [];
      const matched = tracks.filter(t => t.refSpecies).length;
      const map = {"European flounder":"Platichthys flesus","European plaice":"Pleuronectes platessa","Atlantic cod":"Gadus morhua","Whiting":"Merlangius merlangus","European hake":"Merluccius merluccius","Common dab":"Limanda limanda","Atlantic herring":"Clupea harengus","European squid":"Loligo vulgaris"};
      const correct = tracks.filter(t => t.refSpecies && t.speciesTop5 && t.speciesTop5[0] && t.speciesTop5[0].name === map[t.refSpecies]).length;
      const refSpecies = [...new Set((d.frames || []).flatMap(fr => (fr.reference || []).map(r => r.species)))];
      status = "MODEL vs REF"; cls = "bg-violet-50 text-violet-700 border-violet-200";
      html = kv("帧 / 模型轨迹 / 官方对象", `${d.frames.length} / ${tracks.length} / 14`) + kv("官方鱼种 / 鱿鱼", `${refSpecies.filter(x => x !== "European squid").length} / ${refSpecies.includes("European squid") ? 1 : 0}`) + kv("参考匹配 / 模型 Top-1 正确", `${matched} / ${correct}`) + kv("模型自动接受鱼种", "0（支持矩阵未覆盖）") + kv("重量", "无重量真值 / 无物理尺度，不输出模型体重") + `<p class="text-[11px] text-slate-500 leading-relaxed pt-1">官方标签只作参考层；模型物种候选显示在框上。该窗口用于多物种展示，不是随机准确率测试集。</p>`;
    } else if (state.scene.id === "synthetic") {
      const t = (d.tracks || [])[0];
      status = "PASS"; cls = "bg-emerald-50 text-emerald-700 border-emerald-200";
      html = kv("帧 / 实体", `${d.frames.length} / ${(d.tracks || []).length}`) + kv("多帧中位体长", t && t.lenMmMedian != null ? fmt(t.lenMmMedian / 10, 2) + " cm" : "—") + kv("真值", fmt(state.scene.truthLenCm, 1) + " cm") + kv("估重 / 90% 区间", t && t.weightG != null ? `${fmt(t.weightG, 0)} g / ${fmt(t.interval90[0], 0)}–${fmt(t.interval90[1], 0)} g` : "—") + `<p class="text-[11px] text-slate-500 leading-relaxed pt-1">合成视频是误差下限，不代表自然场景。</p>`;
    } else {
      const dets = d.frames.reduce((a, f) => a + f.fishes.length, 0);
      status = "NO SCALE"; cls = "bg-amber-50 text-amber-700 border-amber-200";
      html = kv("帧 / 检测合计", `${d.frames.length} / ${dets}`) + kv("本段检出率", "75.6%") + kv("已估重 / 完整批次", "0 / 待确认") + `<p class="text-[11px] text-slate-500 leading-relaxed pt-1">无体长/体重真值；不同帧检测为空时不沿用上一帧。</p>`;
    }
    body.innerHTML = html; badge.textContent = status; badge.className = `px-2.5 py-1 rounded-md text-xs font-mono font-bold border ${cls}`;
  }

  function kv(k, v) { return `<div class="flex items-start justify-between gap-3 border-b border-slate-100 last:border-0 pb-1.5"><span class="text-slate-500">${esc(k)}</span><span class="font-mono text-slate-900 text-right">${esc(v)}</span></div>`; }

  function renderEntity() {
    const body = $("#entityBody"), badge = $("#entityBadge");
    const f = currentFish();
    if (!f) { badge.textContent = "未选中"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-slate-100 text-slate-600 border border-slate-200"; body.innerHTML = `<p class="text-slate-400 text-[11px]">点击画面中的鱼查看体长、面积、鱼种候选、重量与门禁原因。</p>`; return; }
    if (state.scene.id === "fdwe") {
      const err = f.trueW > 0 ? (f.estW - f.trueW) / f.trueW : null;
      badge.textContent = f.speciesAccepted === false ? "REVIEW" : "AUTO"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold " + (f.speciesAccepted === false ? "bg-amber-50 text-amber-700 border border-amber-200" : "bg-sky-50 text-sky-700 border border-sky-200");
      body.innerHTML = `<div><div class="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">自动鱼种 · top-1</div><div class="font-semibold text-slate-900 text-sm">${esc(f.speciesZh || f.species)} <span class="font-mono text-[11px] text-slate-500">${f.species}</span></div><div class="text-[10px] text-slate-500">${pct(f.speciesProb)} · ${f.speciesAccepted === false ? "低于自动接受阈值，保留候选" : "自动接受（FDWE 域）"}</div></div>
        <div class="grid grid-cols-2 gap-2"><div class="p-2 rounded-lg bg-slate-50 border"><div class="text-[10px] text-slate-400">自动估重</div><div class="font-mono font-bold">${fmt(f.estW, 0)} g</div></div><div class="p-2 rounded-lg bg-slate-50 border"><div class="text-[10px] text-slate-400">实称（仅评分）</div><div class="font-mono font-bold">${fmt(f.trueW, 0)} g</div></div></div>
        ${kv("误差（仅评分）", err == null ? "—" : (err >= 0 ? "+" : "") + pct(err))}
        ${kv("90% 区间", `${fmt(f.lo, 0)} – ${fmt(f.hi, 0)} g`)}
        ${kv("检测框 / 检测分", `${fmt(f.bbox[2] * 1280, 0)} × ${fmt(f.bbox[3] * 1280, 0)} px / ${fmt(f.score, 2)}`)}
        ${kv("模型", f.model)}${f.iou != null ? kv("与标注框 IoU（仅评分）", fmt(f.iou, 3)) : ""}`;
      return;
    }
    const tr = trackSummary();
    if (state.scene.id === "ifremer") {
      const sp = f.species;
      badge.textContent = "NO SCALE"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-amber-50 text-amber-700 border border-amber-200";
      body.innerHTML = `<div><div class="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">轨迹 #${f.trackId}</div><div class="font-semibold text-slate-900 text-sm">${sp ? esc(sp.name) : "鱼种未识别"}</div><div class="text-[11px] text-slate-500 mt-0.5">自动候选 · 未接受（无支持矩阵/置信不足）</div></div>
        ${kv("出现帧数", tr ? tr.frames : "—")}
        ${kv("top-1 / top-2", sp && sp.top ? `${pct(sp.prob)} / ${pct(sp.top[1] && sp.top[1].prob)}` : "—")}
        ${kv("体长", "待确认（无物理尺度）")}
        ${kv("重量", "待确认")}
        <p class="text-[11px] text-slate-500 leading-relaxed">该视频只验证检测、跟踪与鱼种候选；没有标定卡/已知尺度，不输出绝对体长或体重。</p>`;
      return;
    }
    if (state.scene.id === "griidc") {
      const sp = f.species, top = sp ? `${sp.name} ${pct(sp.prob)}` : "未分类";
      badge.textContent = "COUNT ONLY"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-amber-50 text-amber-700 border border-amber-200";
      body.innerHTML = `<div><div class="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">轨迹 #${f.trackId}</div><div class="font-semibold text-slate-900 text-sm">物种候选：${esc(top)}</div><div class="text-[11px] text-slate-500">俯拍鲯鳅分类器失效，保留候选/未知</div></div>
        ${kv("检测分数", fmt(f.score, 2))}
        ${kv("出现帧数", tr ? tr.frames : "—")}
        ${kv("参考群体总重", "5473.6 g / 16 尾（仅评估）")}
        ${kv("逐鱼模型重量", "无可靠尺度/分割，不输出")}
        <p class="text-[11px] text-slate-500 leading-relaxed">封闭水池库存计数；断轨/重复轨迹不自动计重。</p>`;
      return;
    }
    if (state.scene.id === "fishvis") {
      const sp = f.species, top = sp ? `${sp.name} ${pct(sp.prob)}` : "未分类";
      badge.textContent = "REFERENCE ONLY"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-violet-50 text-violet-700 border border-violet-200";
      body.innerHTML = `<div><div class="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">轨迹 #${f.trackId}</div><div class="font-semibold text-slate-900 text-sm">模型候选：${esc(top)}</div><div class="text-[11px] text-slate-500">未自动接受；不支持类/低置信保留候选</div></div>
        ${kv("官方参考鱼种", f.refSpecies || "未匹配")}
        ${kv("官方参考长度", f.refLengthMm != null ? fmt(f.refLengthMm, 1) + " mm" : "—")}
        ${kv("模型-参考框 IoU", f.refIou != null ? fmt(f.refIou, 3) : "—")}
        ${kv("出现帧数", tr ? tr.frames : "—")}
        ${kv("重量", "无重量真值 / 无物理尺度")}
        <p class="text-[11px] text-slate-500 leading-relaxed">官方标签仅用于参考/评估，不进入推理。</p>`;
      return;
    }
    if (state.scene.id === "synthetic") {
      const t = tr || {};
      const truth = state.scene.truthLenCm;
      badge.textContent = "PASS"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-emerald-50 text-emerald-700 border border-emerald-200";
      body.innerHTML = `<div><div class="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">轨迹 #${f.trackId}</div><div class="font-semibold text-slate-900 text-sm">欧洲海鲈（合成真值）</div></div>
        ${kv("多帧中位体长", t.lenMmMedian != null ? fmt(t.lenMmMedian / 10, 2) + " cm" : "—")}
        ${kv("真值 / 误差", `${fmt(truth, 1)} cm / ${t.lenMmMedian != null ? (t.lenMmMedian / 10 >= truth ? "+" : "") + fmt((t.lenMmMedian / 10 - truth) / truth * 100, 2) + "%" : "—"}`)}
        ${kv("估重 / 90% 区间", t.weightG != null ? `${fmt(t.weightG, 0)} g / ${fmt(t.interval90[0], 0)}–${fmt(t.interval90[1], 0)} g` : "—")}
        ${kv("像素 / 面积中位", `${fmt(f.lenMm == null ? null : f.lenMm, 1)} mm / ${fmt(f.areaMm2, 0)} mm²`)}`;
      return;
    }
    badge.textContent = "NO SCALE"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-amber-50 text-amber-700 border border-amber-200";
    body.innerHTML = `<div><div class="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">轨迹 #${f.trackId}</div><div class="font-semibold text-slate-900 text-sm">水下鱼（未识别）</div></div>
      ${kv("出现帧数", tr ? tr.frames : "—")}
      ${kv("检测分数", fmt(f.score, 2))}
      ${kv("体长 / 重量", "待确认（无尺度）")}
      <p class="text-[11px] text-slate-500 leading-relaxed">Brackish 只展示检测/跟踪；同一大鱼可能被拆成多条轨迹。</p>`;
  }

  function renderGate() {
    const body = $("#gateBody"), badge = $("#gateBadge"), f = currentFish();
    const rows = [];
    if (!f) {
      badge.textContent = "—"; badge.className = "px-2.5 py-1 rounded-md text-xs font-mono font-bold bg-slate-100 text-slate-600 border border-slate-200";
      body.innerHTML = `<p class="text-slate-400 text-[11px]">选中一条鱼查看门禁。</p>`; return;
    }
    const score = f.score != null ? f.score : (f.iou != null ? f.iou : null);
    const margin = Math.min(f.bbox[0], f.bbox[1], 1 - f.bbox[0] - f.bbox[2], 1 - f.bbox[1] - f.bbox[3]);
    const hasScale = f.lenMm != null || state.scene.id === "fdwe";
    const accepted = f.species && f.species.accepted;
    const spKnown = state.scene.id === "fdwe" || state.scene.id === "synthetic" || accepted;
    const gate = (label, value, level, detail) => {
      const color = level === "pass" ? "bg-emerald-500" : level === "warn" ? "bg-amber-500" : "bg-rose-500";
      const width = level === "pass" ? 92 : level === "warn" ? 55 : 25;
      rows.push(`<div><div class="flex justify-between mb-1"><span class="font-medium text-slate-700">${esc(label)}</span><span class="font-mono font-semibold text-slate-900 tabular-nums">${esc(value)}</span></div><div class="w-full h-2 bg-slate-100 rounded-full overflow-hidden"><div class="h-full ${color} rounded-full" style="width:${width}%"></div></div><div class="text-[10px] text-slate-400 mt-1">${esc(detail)}</div></div>`);
    };
    if (score != null) gate("1. 检测置信度", fmt(score, 2), score >= 0.5 ? "pass" : score >= 0.25 ? "warn" : "block", score >= 0.5 ? "稳定检测" : "低置信，需人工确认");
    else gate("1. 检测置信度", "—", "warn", "无分数");
    gate("2. 边界安全余量", pct(margin), margin >= 0.03 ? "pass" : margin >= 0.005 ? "warn" : "block", margin >= 0.03 ? "远离画面边缘" : "靠近边缘，透视/畸变风险");
    gate("3. 尺度 / 标定", hasScale ? "有效" : "缺失", hasScale ? "pass" : "warn", hasScale ? "有物理尺度" : "无物理尺度：体长/重量为待确认");
    gate("4. 鱼种 / 身份", spKnown ? (accepted ? "自动接受" : (state.scene.id === "fdwe" ? "自动鱼种" : "有真值/条件性")) : "未知", spKnown ? "pass" : "warn", spKnown ? "可用于估重模型" : "分类置信不足，不猜成已知鱼种");
    const anyBlock = rows.some(x => x.includes("bg-rose-500"));
    const anyWarn = rows.some(x => x.includes("bg-amber-500"));
    const status = anyBlock ? "BLOCKED" : anyWarn ? "WARN" : "PASS";
    badge.textContent = status;
    badge.className = `px-2.5 py-1 rounded-md text-xs font-mono font-bold border ${status === "PASS" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : status === "WARN" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-rose-50 text-rose-700 border-rose-200"}`;
    body.innerHTML = rows.join("");
  }

  function renderTimeline() {
    const cont = $("#timelineBars"), d = state.data; if (!d) return;
    cont.innerHTML = "";
    if (state.scene.type === "gallery") {
      const vals = d.images.map(im => { const es = im.fishes.map(f => f.trueW > 0 ? Math.abs(f.estW - f.trueW) / f.trueW : 0); return es.length ? es.reduce((a, b) => a + b, 0) / es.length : 0; });
      const max = Math.max(...vals, 1e-6);
      vals.forEach((v, i) => {
        const b = document.createElement("button"); b.type = "button"; b.className = "w-full rounded-sm";
        b.style.height = Math.max(12, v / max * 100) + "%"; b.style.background = v > 0.2 ? "#fb7185" : "#38bdf8";
        b.title = `图 ${i + 1}: MAE ${pct(v)}`; b.addEventListener("click", () => { state.idx = i; state.selected = null; stageImage.src = d.images[i].src; renderAll(); });
        cont.appendChild(b);
      });
      $("#tlLabelA").textContent = "图数"; $("#tlValueA").textContent = d.images.length; $("#tlLabelB").textContent = "平均 MAE"; $("#tlValueB").textContent = pct(vals.reduce((a, b) => a + b, 0) / vals.length);
      $("#timelineBadge").textContent = "9 图 · 批次误差"; $("#tlStart").textContent = "图 1"; $("#tlEnd").textContent = "图 " + d.images.length;
      return;
    }
    const frames = d.frames, n = frames.length;
    const trackId = state.selected && state.selected.trackId;
    const vals = [];
    for (let i = 0; i < 20; i++) {
      const fr = frames[Math.min(n - 1, Math.floor(i / 20 * n))];
      if (trackId != null) { const f = fr.fishes.find(x => x.trackId === trackId); vals.push(f && f.lenMm != null ? f.lenMm : null); }
      else vals.push(fr.fishes.length);
    }
    const nums = vals.filter(v => v != null); const max = Math.max(...nums, 1e-6), min = Math.min(...nums);
    vals.forEach((v, i) => {
      const b = document.createElement("button"); b.type = "button"; b.className = "w-full rounded-sm";
      const bad = v == null || (trackId == null && state.scene.id === "ifremer" && v < 3) || (trackId == null && state.scene.id === "brackish" && v === 0);
      b.style.height = (v == null ? 20 : 20 + (v - min) / (max - min || 1) * 80) + "%";
      b.style.background = bad ? "#fb7185" : "#38bdf8";
      b.title = trackId != null ? `帧 ${Math.floor(i / 20 * n)}: ${v == null ? "无有效测量" : fmt(v / 10, 1) + " cm"}` : `帧 ${Math.floor(i / 20 * n)}: ${v} 尾检测`;
      b.addEventListener("click", () => { pause(); stageVideo.currentTime = (i + 0.5) / 20 * (d.duration || n / (d.fps || 15)); renderTransport(); });
      cont.appendChild(b);
    });
    if (trackId != null) {
      const med = median(nums); $("#tlLabelA").textContent = "中位体长"; $("#tlValueA").textContent = med == null ? "—" : fmt(med / 10, 2) + " cm";
      $("#tlLabelB").textContent = "有效帧"; $("#tlValueB").textContent = `${nums.length}/20`;
    } else {
      const counts = frames.map(f => f.fishes.length); const med = median(counts);
      $("#tlLabelA").textContent = "逐帧检测中位"; $("#tlValueA").textContent = med == null ? "—" : fmt(med, 0) + " 尾";
      $("#tlLabelB").textContent = "总检测"; $("#tlValueB").textContent = counts.reduce((a, b) => a + b, 0);
    }
    $("#timelineBadge").textContent = state.scene.id === "synthetic" ? "75 帧 · 单实体" : state.scene.id === "ifremer" ? "100 帧 · 多实体" : state.scene.id === "fishvis" ? "80 帧 · 多物种" : state.scene.id === "griidc" ? "15 帧 · 封闭水池" : "90 帧 · 多目标";
    $("#tlStart").textContent = "0.0 s"; $("#tlEnd").textContent = fmt(d.duration || n / (d.fps || 15), 1) + " s";
  }

  function median(a) { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); const m = Math.floor(b.length / 2); return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; }

  function pause() { stageVideo.pause(); state.playing = false; updatePlayIcon(); }
  function play() { stageVideo.play().then(() => { state.playing = true; updatePlayIcon(); }).catch(() => {}); }

  $("#btnPlay").addEventListener("click", () => { if (state.scene && state.scene.type === "gallery") return; state.playing ? pause() : play(); });
  $("#scrub").addEventListener("input", () => {
    if (!state.data) return;
    if (state.scene.type === "gallery") { state.idx = Number($("#scrub").value); state.selected = null; stageImage.src = state.data.images[state.idx].src; renderAll(); }
    else { pause(); const dur = duration(); stageVideo.currentTime = Number($("#scrub").value) / 1000 * dur; renderTransport(); }
  });
  stageVideo.addEventListener("play", () => { state.playing = true; updatePlayIcon(); });
  stageVideo.addEventListener("pause", () => { state.playing = false; updatePlayIcon(); });
  stageVideo.addEventListener("timeupdate", renderTransport);
  canvas.addEventListener("mousemove", e => {
    const r = canvas.getBoundingClientRect(); const x = (e.clientX - r.left), y = (e.clientY - r.top);
    if (x < mediaRect.x || x > mediaRect.x + mediaRect.w || y < mediaRect.y || y > mediaRect.y + mediaRect.h) { $("#cursorCoord").textContent = "x: —, y: —"; return; }
    $("#cursorCoord").textContent = `x: ${Math.round((x - mediaRect.x) / mediaRect.w * 100)}%, y: ${Math.round((y - mediaRect.y) / mediaRect.h * 100)}%`;
  });
  canvas.addEventListener("click", e => selectAt(e.clientX, e.clientY));
  ["layerMask", "layerBox", "layerFeret", "layerSafe"].forEach(id => $("#" + id).addEventListener("change", draw));

  $("#btnExport").addEventListener("click", () => {
    if (!state.data) return;
    const out = { exported: new Date().toISOString(), scene: state.scene.id, metadata: { name: state.scene.name, tag: state.scene.tag, note: state.scene.note }, selected: state.selected, currentFrame: state.scene.type === "gallery" ? state.idx : state.idx, summary: {} };
    if (state.scene.id === "ifremer") out.summary = { frames: state.data.frames.length, tracks: state.data.tracks.length, entities_ge3: state.data.tracks.filter(t => t.frames >= 3).length, weighed: 0, complete_total_g: null };
    if (state.scene.id === "synthetic") out.summary = state.data.tracks[0] || null;
    if (state.scene.id === "fdwe") out.summary = { images: state.data.images.length, note: "conditional on true species" };
    if (state.scene.id === "brackish") out.summary = { frames: state.data.frames.length, detections: state.data.frames.reduce((a, f) => a + f.fishes.length, 0), scale: null };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `fishfish-${state.scene.id}.json`; a.click(); URL.revokeObjectURL(a.href); toast("已导出当前场景 JSON");
  });

  // Modals
  function open(el) { el.classList.remove("hidden"); }
  function close(el) { el.classList.add("hidden"); }
  $("#btnOpenBenchmark").addEventListener("click", () => { open($("#benchmarkModal")); loadBenchmark(); });
  $("#btnCloseBenchmark").addEventListener("click", () => close($("#benchmarkModal")));
  $("#btnOpenApi").addEventListener("click", () => open($("#apiModal")));
  $("#btnCloseApi").addEventListener("click", () => close($("#apiModal")));
  $("#benchmarkModal").addEventListener("click", e => { if (e.target.id === "benchmarkModal") close($("#benchmarkModal")); });
  $("#apiModal").addEventListener("click", e => { if (e.target.id === "apiModal") close($("#apiModal")); });

  let benchLoaded = false;
  async function loadBenchmark() {
    if (benchLoaded) return; benchLoaded = true;
    const body = $("#benchmarkBody");
    try {
      const [rep, det, r3, r4] = await Promise.all([
        fetch("validation/report.json").then(r => r.json()).catch(() => null),
        fetch("validation/detection-report.json").then(r => r.json()).catch(() => null),
        fetch("validation/round3-report.json").then(r => r.json()).catch(() => null),
        fetch("validation/round4-report.json").then(r => r.json()).catch(() => null)
      ]);
      let rows = "";
      if (rep && rep.datasets) {
        rows = rep.datasets.map(d => `<tr class="hover:bg-slate-50"><td class="py-2.5 px-3 font-semibold text-slate-900">${esc(d.name)}</td><td class="py-2.5 px-3 font-mono">${esc(d.n)}</td><td class="py-2.5 px-3 font-mono">${pct(d.hit_rate)}</td><td class="py-2.5 px-3 font-mono">${pct(d.length_mape)}</td><td class="py-2.5 px-3 font-mono">${pct(d.weight_mape)}</td><td class="py-2.5 px-3 text-slate-600">${esc(d.notes || "")}</td></tr>`).join("");
      }
      const third = r3 ? `<div><h3 class="font-bold text-slate-800 uppercase tracking-wider text-[11px] mb-2">第三轮 · 真实视频与失败项</h3><div class="grid gap-2">${(r3.user_requirements || []).map(x => `<div class="p-2.5 rounded-lg border border-slate-200 bg-slate-50"><div class="flex justify-between gap-2"><strong>${esc(x.name)}</strong><span class="font-mono text-[10px]">${esc(x.status)}</span></div><div class="text-[11px] text-slate-600 mt-1">${esc(x.evidence)}</div></div>`).join("")}</div><div class="mt-3 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-900"><strong>未通过项</strong><ul class="list-disc pl-5 mt-1 space-y-1">${(r3.failures || []).map(x => `<li>${esc(x)}</li>`).join("")}</ul></div></div>` : "";
      const detHtml = det && det.datasets && det.datasets[0] ? `<div class="p-3 rounded-xl bg-slate-50 border border-slate-200"><strong>检测补充</strong><p class="text-[11px] text-slate-600 mt-1">Brackish n=${det.datasets[0].n_images} 图、${det.datasets[0].n_annotations} 标注；鱼类召回 ${pct((det.datasets[0].recall_by_class || {}).fish_all && det.datasets[0].recall_by_class.fish_all.recall)}。检测只做难度参考，不代表分类/重量精度。</p></div>` : "";
      const fourth = r4 ? `<div><h3 class="font-bold text-slate-800 uppercase tracking-wider text-[11px] mb-2">第四轮 · B01–B07 修复与 FDWE 自动流程</h3>
        <div class="grid gap-2 sm:grid-cols-3">
          <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200"><div class="text-[10px] uppercase text-emerald-700 font-semibold">回归</div><div class="font-mono font-bold text-emerald-900">${r4.metrics.regressions.allPassed ? "8/8 PASS" : "FAIL"}</div><div class="text-[10px] text-emerald-800">B01–B07 + 鱼种/LWR 解耦</div></div>
          <div class="p-3 rounded-xl bg-sky-50 border border-sky-200"><div class="text-[10px] uppercase text-sky-700 font-semibold">FDWE GT 框</div><div class="font-mono font-bold text-sky-900">${pct(r4.metrics.fdwe_gt_boxes.species_top1)} / ${pct(r4.metrics.fdwe_gt_boxes.weight_mape)}</div><div class="text-[10px] text-sky-800">鱼种 top1 / 逐鱼 MAPE</div></div>
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-200"><div class="text-[10px] uppercase text-amber-700 font-semibold">FDWE 端到端</div><div class="font-mono font-bold text-amber-900">${pct(r4.metrics.fdwe_end_to_end_fishial_detector.recall)} / ${pct(r4.metrics.fdwe_end_to_end_fishial_detector.batch_mae_rel)}</div><div class="text-[10px] text-amber-800">检测召回 / 完整批次 MAE</div></div>
        </div>
        <div class="mt-3 grid gap-2 sm:grid-cols-2">
          <div class="p-3 rounded-lg bg-slate-50 border border-slate-200"><strong class="text-emerald-700">已完成</strong><ul class="list-disc pl-5 mt-1 space-y-1 text-[11px] text-slate-700">${(r4.completed || []).slice(0, 8).map(x => `<li>${esc(x.id)} · ${esc(x.status)}</li>`).join("")}</ul></div>
          <div class="p-3 rounded-lg bg-rose-50 border border-rose-200"><strong class="text-rose-700">未达到 / 仍需解决</strong><ul class="list-disc pl-5 mt-1 space-y-1 text-[11px] text-rose-900">${(r4.not_met || []).map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>
        </div>
        <p class="text-[10px] text-slate-500 mt-2">新增诊断：Ifremer 竹荚鱼原始 FC top1 0/100（错误集中于鲹科近缘种；同会话目标域线性头 top1 90.4%，非跨会话）；Ifremer 身份 IDF1 30.1% / MOTA 9.1% / 53 IDSW；FDWE 批次误差主因是漏检 89.3 g/批（28.4%）。详见 validation/ifremer-zero49-diagnostic.json、ifremer-identity-report.json、fdwe-error-decomposition.json。</p>
      </div>` : "";
      body.innerHTML = `<div><h3 class="font-bold text-slate-800 uppercase tracking-wider text-[11px] mb-2">表 1 · 公开数据集体长/体重验证（历史）</h3><p class="text-[10px] text-slate-500 mb-2">本表保留历史条件性结果；第四轮 FDWE 自动流程（自动鱼种、GT 框 21.4% MAPE / 端到端 26.9%）见下方“第四轮”卡片。</p><div class="overflow-x-auto border border-slate-200 rounded-xl"><table class="w-full text-left border-collapse"><thead><tr class="bg-slate-100 text-slate-600 font-semibold"><th class="py-2.5 px-3">数据集</th><th class="py-2.5 px-3 font-mono">n</th><th class="py-2.5 px-3">命中率</th><th class="py-2.5 px-3">体长 MAPE</th><th class="py-2.5 px-3">体重 MAPE</th><th class="py-2.5 px-3">说明</th></tr></thead><tbody class="divide-y divide-slate-200 tabular-nums">${rows || '<tr><td class="p-3 text-slate-400" colspan="6">report.json 未加载</td></tr>'}</tbody></table></div></div>${fourth}${detHtml}${third}`;
    } catch (e) { body.innerHTML = `<p class="text-rose-600">验证报告加载失败：${esc(e.message)}</p>`; }
  }

  // public hook for the homepage live demo
  window.FishWorkbench = { get state() { return state; }, loadScene, renderAll, toast };

  const liveBtn = $("#btnFdweLive");
  if (liveBtn) liveBtn.addEventListener("click", async () => {
    if (!window.FDWE_LIVE) { toast("实时分析模块未加载"); return; }
    liveBtn.disabled = true;
    try { await window.FDWE_LIVE.analyzeCurrent(); }
    catch (e) { toast("实时分析失败：" + e.message); }
    finally { liveBtn.disabled = false; }
  });

  // boot
  (async function boot() {
    try {
      const ready = await window.FISHFISH_SCENE_READY;
      window.__FISHFISH_READY = ready;
      state.scenes = (window.FISHFISH_DEMO.scenes || []).filter(s => ready[s.sceneKey]);
      if (!state.scenes.length) { $("#canvasTitle").textContent = "场景数据缺失"; return; }
      buildPresets();
      const first = state.scenes[0];
      await loadScene(first.id);
      draw();
    } catch (e) { $("#canvasTitle").textContent = "加载失败：" + e.message; console.error(e); }
  })();
})();
