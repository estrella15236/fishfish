/* FishFish upload workbench — light UI on top of the same FishCore. */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const video = $("#upload-video"), canvas = $("#upload-canvas"), ctx = canvas.getContext("2d");
  const S = { file: null, kind: null, img: null, dets: [], selected: -1, scale: null, manual: [], entities: [], sample: [], busy: false, playing: false, summary: null };
  const fmt = (v, n = 1) => v == null || !isFinite(v) ? "—" : Number(v).toFixed(n);
  const pct = v => v == null || !isFinite(v) ? "—" : (v * 100).toFixed(1) + "%";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const kv = (k, v) => `<div class="flex items-start justify-between gap-3 border-b border-slate-100 last:border-0 pb-1.5"><span class="text-slate-500">${esc(k)}</span><span class="font-mono text-slate-900 text-right">${esc(v)}</span></div>`;
  const status = msg => { $("#uw-status").textContent = msg; };

  function initSpecies() {
    const sel = $("#uw-species");
    for (const x of (window.FISHFISH_LWR || [])) {
      const o = document.createElement("option"); o.value = x.sci; o.textContent = `${x.zh}（${x.sci}）`; sel.appendChild(o);
    }
    sel.addEventListener("change", () => { if (S.selected >= 0) { S.dets[S.selected]._override = sel.value || null; drawOverlay(); renderSelected(); renderSummary(); renderGate(); } });
  }

  async function loadFile(file) {
    S.file = file; S.dets = []; S.selected = -1; S.scale = null; S.manual = []; S.entities = []; S.sample = []; S.summary = null;
    $("#uw-file-badge").classList.remove("hidden"); $("#uw-file-badge").textContent = file.name;
    $("#uw-empty").classList.add("hidden");
    $("#uw-species").value = "";
    const isVideo = file.type.startsWith("video/");
    S.kind = isVideo ? "video" : "image";
    $("#uw-play").classList.toggle("opacity-40", !isVideo);
    if (isVideo) {
      video.src = URL.createObjectURL(file); video.load();
      await new Promise(res => { video.onloadedmetadata = res; video.onerror = res; setTimeout(res, 4000); });
      canvas.width = video.videoWidth || 1280; canvas.height = video.videoHeight || 720;
      $("#uw-title").textContent = file.name; $("#uw-scale-label").textContent = `${canvas.width}×${canvas.height} · ${fmt(video.duration, 1)} s`;
      video.currentTime = 0.01; await new Promise(r => { video.onseeked = r; setTimeout(r, 500); });
      drawFrame();
      status("已载入视频 · 检测当前帧");
    } else {
      S.img = new Image(); S.img.src = URL.createObjectURL(file);
      await new Promise(res => { S.img.onload = res; S.img.onerror = res; });
      canvas.width = S.img.naturalWidth; canvas.height = S.img.naturalHeight;
      $("#uw-title").textContent = file.name; $("#uw-scale-label").textContent = `${canvas.width}×${canvas.height}`;
      drawFrame(); status("已载入图片 · 检测当前帧");
    }
    renderSummary(); renderSelected(); renderGate(); renderTimeline();
  }

  function drawFrame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (S.kind === "video" && video.readyState >= 2) ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    else if (S.kind === "image" && S.img && S.img.complete) ctx.drawImage(S.img, 0, 0, canvas.width, canvas.height);
  }

  function drawOverlay() {
    drawFrame();
    const W = canvas.width, H = canvas.height, fs = Math.max(12, W / 80);
    if (S.scale && S.scale.mmPerPx) {
      ctx.save(); ctx.strokeStyle = "rgba(2,132,199,.4)"; ctx.setLineDash([8, 6]); ctx.strokeRect(W * 0.03, H * 0.03, W * 0.94, H * 0.94); ctx.restore();
    }
    S.dets.forEach((d, i) => {
      const sel = i === S.selected;
      const x = d.x1, y = d.y1, w = d.x2 - d.x1, h = d.y2 - d.y1;
      if (d.mask && !d._blocked) {
        // polygon optional: draw bbox for clarity
      }
      ctx.strokeStyle = sel ? "rgba(2,132,199,.98)" : "rgba(16,185,129,.8)"; ctx.lineWidth = sel ? Math.max(2, W / 500) : Math.max(1, W / 900);
      ctx.strokeRect(x, y, w, h);
      let label = `#${i + 1}`;
      if (d._m && d._m.lenMm != null) label = `${fmt(d._m.lenMm / 10, 1)} cm`;
      if (d._sp) label = `${d._sp.accepted ? d._sp.name : "候选 " + d._sp.name}`;
      ctx.font = `600 ${fs}px 'JetBrains Mono', monospace`;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = sel ? "rgba(2,132,199,.95)" : "rgba(255,255,255,.92)";
      ctx.fillRect(x, Math.max(0, y - fs - 6), tw, fs + 6);
      ctx.fillStyle = sel ? "#fff" : "#0f172a"; ctx.fillText(label, x + 5, Math.max(fs, y - 6));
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

  async function getScale() {
    const mode = $("#uw-scale-mode").value;
    if (mode === "none") { S.scale = null; $("#uw-scale-info").textContent = "无尺度：只输出像素体长；重量待确认。"; $("#uw-scale-label").textContent = "无物理尺度"; return null; }
    if (mode === "manual") {
      if (S.scale && S.scale.mmPerPx) { $("#uw-scale-info").textContent = `手动两点：${fmt(S.scale.mmPerPx, 4)} mm/px`; return S.scale; }
      $("#uw-scale-info").textContent = "请先在画面上点两个点，并填写它们之间的实际长度。";
      return null;
    }
    const raw = $("#uw-marker").value.trim(), mm = Number(raw);
    if (!raw || !isFinite(mm) || mm <= 0) { S.scale = null; $("#uw-scale-info").textContent = "请填写 ArUco 标定卡的实际边长（mm）；不确认尺寸不会输出绝对长度。"; return null; }
    const im = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const a = window.FishCore.findAruco(im, mm);
    if (!a) { S.scale = null; $("#uw-scale-info").textContent = "未检测到 ArUco；请换清晰画面或改用手动两点。"; return null; }
    S.scale = { H: a.H, mmPerPx: a.mmPerPx };
    $("#uw-scale-info").textContent = `ArUco 四角单应：${fmt(a.mmPerPx, 4)} mm/px`;
    $("#uw-scale-label").textContent = `ArUco ${mm} mm · ${fmt(a.mmPerPx, 4)} mm/px`;
    return S.scale;
  }

  async function detectCurrent() {
    if (S.busy || !S.file) return;
    S.busy = true; status("加载模型 / 检测…");
    try {
      await window.FishCore.ensureModels();
      drawFrame();
      const dets = await window.FishCore.detectOnCanvas(canvas);
      const scale = await getScale();
      for (let i = 0; i < dets.length; i++) {
        const d = dets[i];
        const q = window.FishCore.qualityChecksFor(d, i, dets, canvas.width, canvas.height);
        d._q = q; d._blocked = q.some(x => x.level === "block");
        d._m = window.FishCore.measure(d, scale);
      }
      S.dets = dets; S.selected = dets.length ? 0 : -1;
      if (dets.length) await classifyAll();
      status(`当前帧：${dets.length} 条检测`);
      drawOverlay(); renderSelected(); renderGate(); renderSummary(); renderTimeline();
    } catch (e) { console.error(e); status("检测失败：" + e.message); }
    finally { S.busy = false; }
  }

  async function classifyAll() {
    if (!S.dets.length) return;
    $("#uw-species-status").textContent = "加载分类器 / 自动分类…";
    try { await window.FishCore.ensureClassifier(); } catch (e) {}
    for (const d of S.dets) {
      try {
        const probs = await window.FishCore.classifyDet(d);
        d._probs = probs;
        d._sp = window.FishCore.speciesDecision(probs);
      } catch (e) { d._sp = null; }
    }
    const acc = S.dets.filter(d => d._sp && d._sp.accepted).length;
    $("#uw-species-status").textContent = `自动分类完成：${acc}/${S.dets.length} 高置信接受；其余保留未知/候选。`;
  }

  function current() { return S.selected >= 0 ? S.dets[S.selected] : null; }

  function speciesFor(d) {
    if (d._override) return { name: d._override, accepted: true, manual: true, top: null };
    return d._sp || null;
  }

  function weightFor(d) {
    const sp = speciesFor(d); if (!sp || !sp.name || !(sp.accepted || sp.manual) || d._m == null || d._m.lenMm == null) return null;
    const lw = (window.FISHFISH_LWR || []).find(x => x.sci === sp.name); if (!lw) return null;
    const L = d._m.lenMm / 10; const W = lw.a * Math.pow(L, lw.b);
    const sig = Math.sqrt(Math.pow(0.05, 2) + Math.pow(lw.sigmaRes || 0.15, 2));
    return { W, lo: W * Math.exp(-1.645 * sig), hi: W * Math.exp(1.645 * sig), lw };
  }

  function renderSelected() {
    const d = current(), body = $("#uw-entity"), badge = $("#uw-entity-badge");
    if (!d) { badge.textContent = "未选中"; badge.className = "px-2 py-1 rounded text-[10px] font-mono bg-slate-100 border border-slate-200 text-slate-500"; body.innerHTML = `<p class="text-slate-400 text-[11px]">检测后点击画面中的鱼。</p>`; return; }
    const sp = speciesFor(d), w = weightFor(d);
    const statusText = d._blocked ? "BLOCKED" : w ? "PASS" : "PENDING";
    badge.textContent = statusText;
    badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${statusText === "PASS" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : statusText === "BLOCKED" ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-amber-50 text-amber-700 border-amber-200"}`;
    let html = `<div><div class="text-[10px] uppercase text-slate-400 font-semibold">检测 #${S.selected + 1}</div><div class="font-semibold text-slate-900 text-sm">${sp ? esc(sp.name) : "鱼种未识别"}</div>${sp && sp.top ? `<div class="text-[10px] text-slate-500">top-1 ${pct(sp.prob)} · top-2 ${pct(sp.top[1] && sp.top[1].prob)}</div>` : ""}</div>`;
    html += kv("像素体长", d._m && d._m.lenPx != null ? fmt(d._m.lenPx, 1) + " px" : "—");
    html += kv("绝对体长", d._m && d._m.lenMm != null ? fmt(d._m.lenMm / 10, 2) + " cm" : "待确认（缺尺度）");
    html += kv("估重", w ? `${fmt(w.W, 1)} g` : "待确认");
    html += w ? kv("90% 区间", `${fmt(w.lo, 0)} – ${fmt(w.hi, 0)} g`) : "";
    html += sp && sp.accepted ? kv("鱼种来源", sp.manual ? "人工修正" : "自动接受") : kv("鱼种状态", sp ? "候选，未接受" : "未知");
    body.innerHTML = html;
    const sel = $("#uw-species"); if (sp && sp.name && [...sel.options].some(o => o.value === sp.name)) sel.value = sp.name; else if (!d._override) sel.value = "";
  }

  function renderGate() {
    const d = current(), body = $("#uw-gate"), badge = $("#uw-gate-badge");
    if (!d) { badge.textContent = "—"; badge.className = "px-2 py-1 rounded text-[10px] font-mono bg-slate-100 border border-slate-200 text-slate-500"; body.innerHTML = `<p class="text-slate-400 text-[11px]">选中鱼后显示。</p>`; return; }
    const rows = (d._q || []).map(x => `<div class="flex items-start gap-2"><span class="mt-1 w-2 h-2 rounded-full ${x.level === "block" ? "bg-rose-500" : x.level === "warn" ? "bg-amber-500" : "bg-emerald-500"} shrink-0"></span><span class="text-[11px] ${x.level === "block" ? "text-rose-700" : x.level === "warn" ? "text-amber-700" : "text-slate-600"}">${esc(x.text)}</span></div>`).join("");
    const extras = [];
    if (!S.scale) extras.push(`<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-amber-500"></span><span class="text-[11px] text-amber-700">无物理尺度：绝对体长/重量待确认</span></div>`);
    if (!speciesFor(d)) extras.push(`<div class="flex items-center gap-2"><span class="w-2 h-2 rounded-full bg-amber-500"></span><span class="text-[11px] text-amber-700">鱼种未接受：不套用长重公式</span></div>`);
    body.innerHTML = (rows + extras.join("")) || `<p class="text-[11px] text-emerald-700">未发现门禁问题。</p>`;
    const st = d._blocked ? "BLOCKED" : (rows.includes("bg-amber-500") || extras.length) ? "WARN" : "PASS";
    badge.textContent = st;
    badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${st === "PASS" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : st === "WARN" ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-rose-50 text-rose-700 border-rose-200"}`;
  }

  function renderSummary() {
    const body = $("#uw-summary"), badge = $("#uw-summary-badge");
    if (S.summary) {
      const s = S.summary;
      badge.textContent = s.complete ? "COMPLETE" : "PARTIAL"; badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${s.complete ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-amber-50 text-amber-700 border-amber-200"}`;
      body.innerHTML = kv("采样帧 / 实体", `${s.frames} / ${s.entities}`) + kv("已估重 / 待确认", `${s.weighed} / ${s.pending}`) + kv("已估算部分重量", s.subtotal == null ? "待确认" : fmt(s.subtotal, 0) + " g") + kv("完整批次总重量", s.complete == null ? "待确认" : fmt(s.complete, 0) + " g") + `<p class="text-[10px] text-slate-400 leading-snug">每个实体只算一次；无尺度/未识别/遮挡保留待确认，不按 0。没有实称真值时这不是准确率。</p>`;
      return;
    }
    if (S.dets.length) {
      const ws = S.dets.map(weightFor).filter(Boolean); const sum = ws.length ? ws.reduce((a, b) => a + b.W, 0) : null;
      badge.textContent = ws.length === S.dets.length ? "COMPLETE" : "PARTIAL"; badge.className = `px-2 py-1 rounded text-[10px] font-mono font-bold border ${ws.length === S.dets.length ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-amber-50 text-amber-700 border-amber-200"}`;
      body.innerHTML = kv("当前帧实体", S.dets.length) + kv("已估重 / 待确认", `${ws.length} / ${S.dets.length - ws.length}`) + kv("本帧可估部分重量", sum == null ? "待确认" : fmt(sum, 0) + " g") + kv("完整批次", ws.length === S.dets.length ? fmt(sum, 0) + " g" : "待确认");
      return;
    }
    badge.textContent = "—"; badge.className = "px-2 py-1 rounded text-[10px] font-mono bg-slate-100 border border-slate-200 text-slate-500";
    body.innerHTML = `<p class="text-slate-400 text-[11px]">尚未分析。</p>`;
  }

  function renderTimeline() {
    const cont = $("#uw-timeline"); cont.innerHTML = "";
    const hasLen = S.sample.some(x => x.lenMm != null) || S.dets.some(d => d._m && d._m.lenMm != null);
    const vals = S.sample.length ? (hasLen ? S.sample.map(x => x.lenMm) : S.sample.map(x => x.n)) : S.dets.map(d => d._m && d._m.lenMm);
    const n = Math.max(1, vals.length); const max = Math.max(...vals.filter(v => v != null), 1);
    cont.style.gridTemplateColumns = `repeat(${Math.min(20, n)}, minmax(0,1fr))`;
    for (let i = 0; i < n; i++) {
      const v = vals[i];
      const b = document.createElement("div"); b.className = "w-full rounded-sm"; b.style.height = (v == null ? 22 : 25 + v / max * 75) + "%"; b.style.background = (v == null || (hasLen === false && v === 0)) ? "#fb7185" : "#38bdf8"; cont.appendChild(b);
    }
    $("#uw-tl-badge").textContent = S.sample.length ? `${S.sample.length} 采样帧` : S.dets.length ? "当前帧" : "—";
  }

  async function analyzeVideo() {
    if (S.busy || !S.file) return;
    if (S.kind !== "video") { await detectCurrent(); return; }
    S.busy = true; S.summary = null;
    try {
      await window.FishCore.ensureModels();
      const dur = video.duration || 1; const N = Math.min(12, Math.max(6, Math.round(dur * 2)));
      const tracks = []; let nextId = 1; S.sample = [];
      for (let k = 0; k < N; k++) {
        const t = (k + 0.5) / N * dur;
        video.currentTime = t; await new Promise(r => { video.onseeked = r; setTimeout(r, 800); });
        drawFrame(); status(`整段采样 ${k + 1}/${N}…`);
        const dets = await window.FishCore.detectOnCanvas(canvas);
        const scale = await getScale();
        S.dets = dets; S.selected = dets.length ? 0 : -1;
        S.sample.push({ t, n: dets.length, lenMm: null });
        const used = new Set();
        for (const d of dets) {
          const m = window.FishCore.measure(d, scale);
          const q = window.FishCore.qualityChecksFor(d, 0, dets, canvas.width, canvas.height);
          const blocked = q.some(x => x.level === "block");
          let tr = tracks.find(x => t - x.last <= dur / N * 2 && !used.has(x.id) && near(x.box, d));
          if (!tr) { tr = { id: nextId++, box: d, last: t, mms: [], blocked: 0, bestScore: 0 }; tracks.push(tr); }
          used.add(tr.id); tr.last = t; tr.box = d;
          if (m.lenMm != null) tr.mms.push(m.lenMm);
          if (blocked) tr.blocked++;
          if (!tr.bestScore || d.score > tr.bestScore) { tr.bestScore = d.score; tr.bestT = t; tr.bestBox = d; }
        }
      }
      // classify tracks at their best frame
      for (const tr of tracks) {
        if (!tr.bestT && tr.bestT !== 0) continue;
        video.currentTime = tr.bestT; await new Promise(r => { video.onseeked = r; setTimeout(r, 500); }); drawFrame();
        try { const pr = await window.FishCore.classifyDet(tr.bestBox); tr.sp = window.FishCore.speciesDecision(pr); } catch (e) { tr.sp = null; }
      }
      const ents = tracks.filter(tr => tr.bestBox);
      let subtotal = 0, weighed = 0;
      for (const tr of ents) {
        const len = median(tr.mms); const sp = tr.sp && tr.sp.accepted ? tr.sp : null;
        const lw = sp ? (window.FISHFISH_LWR || []).find(x => x.sci === sp.name) : null;
        if (len != null && lw) { subtotal += lw.a * Math.pow(len / 10, lw.b); weighed++; }
      }
      S.entities = ents;
      S.summary = { frames: N, entities: ents.length, weighed, pending: ents.length - weighed, subtotal: weighed ? subtotal : null, complete: ents.length && weighed === ents.length ? subtotal : null };
      S.sample[S.sample.length - 1].lenMm = ents.length ? median(ents[0].mms) : null;
      status(`整段完成：${ents.length} 个实体，${weighed} 个可估重`);
      drawOverlay(); renderSummary(); renderTimeline();
    } catch (e) { console.error(e); status("整段分析失败：" + e.message); }
    finally { S.busy = false; }
  }

  function near(a, b) {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy, u = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    if (u > 0 && inter / u >= 0.2) return true;
    const ca = [(a.x1 + a.x2) / 2, (a.y1 + a.y2) / 2], cb = [(b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2];
    return Math.hypot(ca[0] - cb[0], ca[1] - cb[1]) < 0.5 * Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
  }
  function median(a) { if (!a.length) return null; const b = [...a].sort((x, y) => x - y), m = Math.floor(b.length / 2); return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; }

  // events
  $("#uw-file").addEventListener("change", e => { const f = e.target.files[0]; if (f) loadFile(f); });
  $("#uw-detect").addEventListener("click", detectCurrent);
  $("#uw-analyze").addEventListener("click", analyzeVideo);
  $("#uw-play").addEventListener("click", () => { if (S.kind !== "video") return; if (video.paused) { video.play(); } else { video.pause(); } });
  video.addEventListener("play", () => { S.playing = true; $("#uw-play").textContent = "❚❚"; S.dets = []; drawLoop(); });
  video.addEventListener("pause", () => { S.playing = false; $("#uw-play").textContent = "▶"; drawFrame(); });
  video.addEventListener("timeupdate", () => { $("#uw-time").textContent = fmt(video.currentTime, 2) + " s"; $("#uw-scrub").value = String(Math.round(video.currentTime / (video.duration || 1) * 1000)); if (!S.playing) drawFrame(); });
  $("#uw-scrub").addEventListener("input", () => { if (S.kind !== "video") return; video.pause(); video.currentTime = Number($("#uw-scrub").value) / 1000 * (video.duration || 1); drawFrame(); });
  function drawLoop() { if (!S.playing) return; drawFrame(); requestAnimationFrame(drawLoop); }

  $("#uw-scale-mode").addEventListener("change", () => {
    const m = $("#uw-scale-mode").value;
    $("#uw-aruco-box").classList.toggle("hidden", m !== "aruco");
    $("#uw-manual-box").classList.toggle("hidden", m !== "manual");
    S.scale = null; S.manual = [];
    $("#uw-scale-info").textContent = m === "none" ? "无尺度：只输出像素体长；重量待确认。" : m === "aruco" ? "填写标定卡实际边长后检测。" : "点两个点并填写实际长度。";
    drawOverlay();
  });
  $("#uw-manual-start").addEventListener("click", () => { S.manual = []; S.scale = null; $("#uw-manual-info").textContent = "点击起点…"; });
  canvas.addEventListener("click", e => {
    if ($("#uw-scale-mode").value === "manual" && S.manual.length < 2) {
      const r = canvas.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      S.manual.push([x, y]);
      if (S.manual.length === 1) $("#uw-manual-info").textContent = "再点击终点…";
      if (S.manual.length === 2) {
        const mm = Number($("#uw-mm").value); const dx = (S.manual[0][0] - S.manual[1][0]) * canvas.width, dy = (S.manual[0][1] - S.manual[1][1]) * canvas.height;
        const px = Math.hypot(dx, dy); S.scale = px > 8 && mm > 0 ? { mmPerPx: mm / px } : null;
        $("#uw-manual-info").textContent = S.scale ? `两点 ${fmt(px, 1)} px / ${fmt(mm, 1)} mm → ${fmt(S.scale.mmPerPx, 4)} mm/px；重新检测以应用。` : "两点太近或长度无效。";
      }
      drawOverlay(); return;
    }
    // select detection
    const r = canvas.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width * canvas.width, y = (e.clientY - r.top) / r.height * canvas.height;
    let best = -1, bd = 1e9;
    S.dets.forEach((d, i) => { if (x >= d.x1 && x <= d.x2 && y >= d.y1 && y <= d.y2) { const c = Math.hypot(x - (d.x1 + d.x2) / 2, y - (d.y1 + d.y2) / 2); if (c < bd) { bd = c; best = i; } } });
    if (best >= 0) { S.selected = best; drawOverlay(); renderSelected(); renderGate(); }
  });

  $("#uw-export").addEventListener("click", () => {
    const d = current();
    const out = { exported: new Date().toISOString(), file: S.file && S.file.name, kind: S.kind, scale: S.scale, selected: d ? { bbox: [d.x1, d.y1, d.x2, d.y2], lenPx: d._m && d._m.lenPx, lenMm: d._m && d._m.lenMm, species: speciesFor(d), weight: weightFor(d), checks: d._q } : null, summary: S.summary };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "fishfish-upload.json"; a.click(); URL.revokeObjectURL(a.href);
  });

  initSpecies();
})();
