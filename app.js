/* FishFish 静态演示原型 */
(function () {
  "use strict";
  const D = window.FISHFISH_DEMO;

  const $ = (s) => document.querySelector(s);
  const tabs = $(".tabs");
  const views = { demo: $("#view-demo"), upload: $("#view-upload"), method: $("#view-method"), about: $("#view-about") };
  const video = $("#video"), still = $("#still"), overlay = $("#overlay");
  const stage = $(".stage");
  const playBtn = $("#play-btn"), scrub = $("#scrub"), timePill = $("#time-pill");
  const framePill = $("#frame-pill"), sceneTag = $("#scene-tag"), sceneStrip = $("#scene-strip");
  const imageStrip = $("#image-strip");
  const resultPanel = $("#result-panel"), rpBody = $("#rp-body"), rpEmpty = $("#rp-empty"), rpClose = $("#rp-close");
  const stageHint = $("#stage-hint"), footNote = $("#foot-note");
  const rerunBtn = $("#rerun-live");

  let currentScene = null;
  let selected = null;      // {scene, fish, current, frames, stats} for video
  let galleryIndex = 0;     // current image index for gallery scenes
  let playing = false;
  let overlayTime = 0, rvfcHandle = null, rafHandle = null;

  // ---------- helpers ----------
  const fmt = (n, d = 1) => (n == null || !isFinite(n)) ? "—" : Number(n).toFixed(d);
  function quantile(sorted, q) { const pos = (sorted.length - 1) * q; const lo = Math.floor(pos), hi = Math.ceil(pos); return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo); }
  function median(a) { const s = [...a].sort((x, y) => x - y); return quantile(s, 0.5); }
  function lwrWeight(species, lenCm) { const m = window.FISHFISH_LWR.find(x => x.sci === species); if (!m || lenCm == null) return null; return m.a * Math.pow(lenCm, m.b); }
  function lwrOf(species) { return window.FISHFISH_LWR.find(x => x.sci === species) || null; }
  function uncOf(W, b, sL, sRes) {
    if (!window.FishUncertainty || !(W > 0) || b == null) return null;
    return window.FishUncertainty.interval(W, b, sL, sRes);
  }
  function uncLine(u) { return u ? `90% 区间 ${u.lo.toFixed(0)}–${u.hi.toFixed(0)} g · 测长 ${(u.shareLen*100).toFixed(0)}% · 个体差异 ${((1-u.shareLen)*100).toFixed(0)}%` : ""; }

  // ---------- tabs ----------
  tabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".tab"); if (!btn) return;
    tabs.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
    btn.classList.add("active");
    Object.keys(views).forEach(k => views[k].classList.add("hidden"));
    views[btn.dataset.view].classList.remove("hidden");
    if (btn.dataset.view !== "demo") { stopOverlayLoop(); video.pause(); }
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
    currentScene = sc; selected = null; galleryIndex = 0;
    stopOverlayLoop(); overlayTime = 0;
    if (rerunBtn) rerunBtn.style.display = sc.type === "gallery" ? "none" : "";
    clearOverlay();   // 切换场景时立刻清掉上一个场景的框，避免“别的图片的框卡住”
    if (sc.type === "gallery" && sc.id === "deepfish" && window.DEEPFISH_DATA) sc.images = window.DEEPFISH_DATA;
    sceneStrip.querySelectorAll(".scene-card").forEach(c => c.classList.remove("active"));
    if (el) el.classList.add("active");
    sceneTag.textContent = sc.tag;
    rpBody.innerHTML = "";
    stageHint.classList.remove("fade");

    if (sc.type === "gallery") {
      // 静图场景：隐藏视频与播放条，显示图片
      video.pause();
      video.style.display = "none";
      still.style.display = "block";
      still.onload = () => drawOverlay();   // 先挂 onload，再设 src，避免缓存命中时漏画
      still.src = sc.images[0].src;
      $("#stage-controls").style.display = "none";
      buildImageStrip(sc);
      imageStrip.style.display = "flex";
      framePill.textContent = "图 1 / " + sc.images.length;
      if (sc.id === "deepfish") {
        rpEmpty.textContent = "DeepFish 公开数据集 · 托盘定标体长真值";
        stageHint.textContent = "颜色框为数据集标注（鱼种 + 体长）；展示多鱼种与多鱼检测，鱼种识别与估重见上传页";
      } else if (sc.id === "trout") {
        rpEmpty.textContent = "单目 + 刻度尺参照 · 同尾实称对照";
        stageHint.textContent = "底部刻度尺 → 像素跨度换算 → 体长 / 体重，与同尾实称对照";
      } else {
        rpEmpty.textContent = "单目 + 参照物自动测长";
        stageHint.textContent = "画面内参照物 → 换算像素比例尺 → 自动测长 → 长重估重";
      }
      renderGalleryPanel(sc.images[0]);
      drawOverlay();
    } else {
      // 视频场景（video 或 multi）
      if (sc.type === "multi") {
        const md = window.fishfishMultifish;
        Object.assign(sc, { src: md.video, poster: md.poster, fps: md.fps, width: md.width, height: md.height,
          duration: md.frames.length / md.fps,
          species: md.species, speciesZh: md.speciesZh, frames: md.frames, fish: md.fish, note: md.note });
        currentScene = sc;
      }
      still.style.display = "none";
      video.style.display = "block";
      $("#stage-controls").style.display = "flex";
      imageStrip.style.display = "none";
      imageStrip.innerHTML = "";
      video.src = sc.src; video.poster = sc.poster; video.currentTime = 0;
      rpEmpty.textContent = "← 点击画面中的鱼，锁定该帧并测重";
      stageHint.textContent = sc.type === "multi" ? "两尾海鲈同框：点击其中一条查看识别与估重" : "点击画面中的鱼：锁定当前帧，输出鱼种与体重";
      video.muted = true;
      video.play().catch(() => {});
      drawOverlay();
    }
  }

  function buildImageStrip(sc) {
    imageStrip.innerHTML = "";
    sc.images.forEach((img, i) => {
      const t = document.createElement("div");
      t.className = "image-thumb" + (i === 0 ? " active" : "");
      t.innerHTML = `<img src="${img.src}" alt="">`;
      t.addEventListener("click", () => {
        galleryIndex = i;
        imageStrip.querySelectorAll(".image-thumb").forEach(x => x.classList.remove("active"));
        t.classList.add("active");
        still.src = img.src;
        framePill.textContent = "图 " + (i + 1) + " / " + sc.images.length;
        renderGalleryPanel(img);
      });
      imageStrip.appendChild(t);
    });
  }

  // ---------- overlay frame loop ----------
  function startOverlayLoop() {
    stopOverlayLoop();
    if (typeof video.requestVideoFrameCallback === "function") {
      const onFrame = (now, meta) => {
        overlayTime = meta.mediaTime;
        drawOverlay();
        rvfcHandle = video.requestVideoFrameCallback(onFrame);
      };
      rvfcHandle = video.requestVideoFrameCallback(onFrame);
    } else {
      const tick = () => {
        overlayTime = video.currentTime;
        drawOverlay();
        rafHandle = requestAnimationFrame(tick);
      };
      rafHandle = requestAnimationFrame(tick);
    }
  }
  function stopOverlayLoop() {
    if (rvfcHandle != null && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(rvfcHandle);
    if (rafHandle != null) cancelAnimationFrame(rafHandle);
    rvfcHandle = rafHandle = null;
  }

  // ---------- playback (video only) ----------
  playBtn.addEventListener("click", () => {
    if (!currentScene || (currentScene.type !== "video" && currentScene.type !== "multi")) return;
    if (video.paused) { clearSelection(); video.play().catch(() => {}); }
    else video.pause();
  });
  video.addEventListener("play", () => { playing = true; playBtn.textContent = "⏸ 暂停"; stageHint.classList.add("fade"); startOverlayLoop(); });
  video.addEventListener("pause", () => { playing = false; playBtn.textContent = "▶ 播放"; stopOverlayLoop(); overlayTime = video.currentTime; drawOverlay(); });
  video.addEventListener("ended", () => { stopOverlayLoop(); overlayTime = video.currentTime; drawOverlay(); });
  video.addEventListener("timeupdate", () => {
    if (!currentScene || (currentScene.type !== "video" && currentScene.type !== "multi")) return;
    timePill.textContent = video.currentTime.toFixed(2) + "s";
    const fi = currentFrameIndex();
    if (scrub.max > 0) scrub.value = Math.min(fi, Number(scrub.max));
  });
  video.addEventListener("loadedmetadata", () => {
    // 有些 WebM 没有时长元数据，video.duration 为 Infinity；用场景里已知的帧数/时长兜底
    const fps = currentScene?.fps || 5;
    const dur = isFinite(video.duration) ? video.duration : (currentScene?.duration || 0);
    scrub.max = Math.max(0, Math.round(dur * fps) - 1);
    overlayTime = 0;
    drawOverlay();
  });
  scrub.addEventListener("input", () => {
    if (!currentScene || (currentScene.type !== "video" && currentScene.type !== "multi")) return;
    video.currentTime = (Number(scrub.value) + 0.5) / currentScene.fps;
    overlayTime = video.currentTime;
    drawOverlay();
  });
  function currentFrameIndex() { return Math.floor((playing || overlayTime ? overlayTime : video.currentTime) * (currentScene?.fps || 5) + 1e-3); }
  function sourceFrame() { const i = currentFrameIndex(); return (currentScene && currentScene.id === "bass-stereo") ? 1833 + i : null; }

  // ---------- fit / mapping ----------
  function fitRect() {
    const vw = currentScene && currentScene.type === "gallery" ? still.naturalWidth : video.videoWidth;
    const vh = currentScene && currentScene.type === "gallery" ? still.naturalHeight : video.videoHeight;
    if (!vw || !vh) return null;
    const r = stage.getBoundingClientRect();
    const s = Math.min(r.width / vw, r.height / vh);
    return { scale: s, dx: (r.width - vw * s) / 2, dy: (r.height - vh * s) / 2, vw, vh, rw: r.width, rh: r.height };
  }
  function n2p(nx, ny, f) { return [f.dx + nx * f.vw * f.scale, f.dy + ny * f.vh * f.scale]; }
  function i2p(px, py, f) { return [f.dx + px * f.scale, f.dy + py * f.scale]; }

  // ---------- overlay ----------
  function clearOverlay() {
    if (!overlay.width || !overlay.height) return;
    const c = overlay.getContext("2d");
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, overlay.width, overlay.height);
  }
  function drawOverlay() {
    const f = fitRect();
    if (!f || !currentScene) { clearOverlay(); return; }
    const dpr = window.devicePixelRatio || 1;
    // 只在尺寸变化时重设 canvas，避免每次 timeupdate 都重建缓冲区导致卡顿
    const cw = Math.round(f.rw * dpr), ch = Math.round(f.rh * dpr);
    if (overlay.width !== cw) overlay.width = cw;
    if (overlay.height !== ch) overlay.height = ch;
    const ctx = overlay.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, f.rw, f.rh);

    if (currentScene.type === "gallery") {
      drawGalleryOverlay(ctx, f);
    } else if (currentScene.type === "multi") {
      drawMultiOverlay(ctx, f);
    } else {
      drawVideoOverlay(ctx, f);
    }
  }

  function drawVideoOverlay(ctx, f) {
    framePill.textContent = currentScene.id === "bass-stereo" ? `源帧 ${sourceFrame()}` : "帧快照";
    const fi = currentScene.fish;
    const m = currentScene.frames[sourceFrame()];
    // mask
    ctx.beginPath();
    fi.polygon.forEach(([nx, ny], i) => { const [x, y] = n2p(nx, ny, f); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.closePath();
    ctx.fillStyle = "rgba(61,214,195,.16)"; ctx.fill();
    ctx.strokeStyle = "rgba(61,214,195,.9)"; ctx.lineWidth = 1.5; ctx.stroke();
    // keypoints polyline
    ctx.beginPath();
    fi.keypoints.forEach(([nx, ny], i) => { const [x, y] = n2p(nx, ny, f); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.strokeStyle = "rgba(79,156,255,.9)"; ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
    fi.keypoints.forEach(([nx, ny]) => { const [x, y] = n2p(nx, ny, f); ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fillStyle = "#4f9cff"; ctx.fill(); });
    const [bx, by] = n2p(fi.bbox[0], fi.bbox[1], f);
    const frozen = selected && selected.scene.id === "bass-stereo";
    const label = (frozen && m) ? `${currentScene.speciesZh} · ${fmt(m.wt)} g` : `${currentScene.speciesZh} · 点击测重`;
    chip(ctx, bx, by - 26, label, (frozen && m) ? "rgba(61,214,195,.95)" : "rgba(61,214,195,.5)");
  }

  function drawMultiOverlay(ctx, f) {
    const fps = currentScene.fps || 5;
    const n = currentScene.frames.length;
    const t = Math.max(0, overlayTime * fps);
    const i = Math.min(n - 1, Math.floor(t + 1e-3));
    const alpha = Math.max(0, Math.min(1, t - i));
    framePill.textContent = `帧 ${i}`;
    const frame = currentScene.frames[i];
    if (!frame) return;
    const next = currentScene.frames[Math.min(i + 1, n - 1)];
    const center = b => [b[0] + b[2] / 2, b[1] + b[3] / 2];
    const matchFish = (fish) => {
      if (!next || next === frame) return null;
      if (fish.trackId != null) return next.fishes.find(x => x.trackId === fish.trackId) || null;
      const [cx, cy] = center(fish.bbox);
      let best = null, bd = Infinity;
      next.fishes.forEach(x => {
        const [nx, ny] = center(x.bbox);
        const d = Math.hypot(nx - cx, ny - cy);
        if (d < bd) { bd = d; best = x; }
      });
      return bd < 0.2 ? best : null;
    };
    frame.fishes.forEach((fish, idx) => {
      const meta = currentScene.fish[idx % currentScene.fish.length];
      const frozen = selected && selected.type === "multi" && selected.multiIdx === idx;
      const m = matchFish(fish);
      let dx = 0, dy = 0, bbox = fish.bbox;
      if (m) {
        const [cx, cy] = center(fish.bbox), [nx, ny] = center(m.bbox);
        dx = (nx - cx) * alpha; dy = (ny - cy) * alpha;
        bbox = fish.bbox.map((v, k) => v + (m.bbox[k] - v) * alpha);
      }
      if (fish.polygon && fish.polygon.length > 3) {
        ctx.beginPath();
        fish.polygon.forEach(([nx0, ny0], k) => { const [x, y] = n2p(nx0 + dx, ny0 + dy, f); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        ctx.closePath();
        ctx.fillStyle = frozen ? "rgba(245,184,77,.30)" : "rgba(245,184,77,.13)";
        ctx.fill();
        ctx.strokeStyle = frozen ? "rgba(245,184,77,.95)" : "rgba(245,184,77,.45)";
        ctx.lineWidth = frozen ? 2 : 1.1;
        ctx.stroke();
      }
      const [bx, by] = n2p(bbox[0], bbox[1], f);
      chip(ctx, bx, by - 26, meta ? meta.name : "海鲈",
        frozen ? "rgba(245,184,77,.98)" : "rgba(245,184,77,.6)");
    });
  }

  function drawGalleryOverlay(ctx, f) {
    const img = currentScene.images[galleryIndex];
    if (!img) return;
    if (currentScene.id === "deepfish") {
      const fishes = img.fishes || [];
      const focus = fishes.filter(x => x.cls === img.focus);
      fishes.forEach((fish) => {
        const [bx, by, bw, bh] = fish.box;
        const [x0, y0] = n2p(bx, by, f), [x1, y1] = n2p(bx + bw, by + bh, f);
        const isFocus = fish.cls === img.focus;
        ctx.strokeStyle = isFocus ? "rgba(79,156,255,.95)" : "rgba(245,184,77,.55)";
        ctx.lineWidth = isFocus ? 2 : 1.1;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      });
      // 只给重点鱼种加标签，避免 10+ 尾时文字重叠
      focus.slice(0, 3).forEach((fish) => {
        const [bx, by, bw, bh] = fish.box;
        const [x0, y0] = n2p(bx, by, f);
        chip(ctx, x0, Math.max(4, y0 - 26), `${fish.cls.replace(/_/g, " ")} · ${fish.size} cm`, "rgba(79,156,255,.95)");
      });
      chip(ctx, 8, 8, `DeepFish 标注 · ${fishes.length} 尾 / ${new Set(fishes.map(x => x.cls)).size} 种`, "rgba(245,184,77,.95)");
      return;
    }
    if (currentScene.id === "trout") {
      // 虹鳟：测长线（吻端→尾端）
      const [[ax, ay], [bx2, by2]] = img.measure;
      const [sx, sy] = n2p(ax, ay, f), [tx, ty] = n2p(bx2, by2, f);
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(tx, ty);
      ctx.strokeStyle = "rgba(79,156,255,.95)"; ctx.lineWidth = 2; ctx.stroke();
      [[ax, ay], [bx2, by2]].forEach(([px, py]) => { const [x, y] = n2p(px, py, f); ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fillStyle = "#4f9cff"; ctx.fill(); });
      const [bx0, by0] = n2p(img.bbox[0], img.bbox[1], f);
      chip(ctx, bx0, by0 - 26, `${img.name} · ${img.length_cm} cm · 实称 ${img.actual_g} g`, "rgba(79,156,255,.95)");
      return;
    }
    // ArUco 标定卡四角
    ctx.beginPath();
    img.marker_corners.forEach(([px, py], i) => { const [x, y] = i2p(px, py, f); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.closePath();
    ctx.fillStyle = "rgba(245,184,77,.18)"; ctx.fill();
    ctx.strokeStyle = "rgba(245,184,77,.95)"; ctx.lineWidth = 2; ctx.stroke();
    // 测长线（吻端 → 尾端）
    const [sx, sy] = i2p(img.snout[0], img.snout[1], f);
    const [tx, ty] = i2p(img.tail[0], img.tail[1], f);
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(tx, ty);
    ctx.strokeStyle = "rgba(79,156,255,.95)"; ctx.lineWidth = 2; ctx.stroke();
    [img.snout, img.tail].forEach(([px, py]) => { const [x, y] = i2p(px, py, f); ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fillStyle = "#4f9cff"; ctx.fill(); });
    // 标签
    const err = Math.abs(img.homography_mm - img.ref_mm);
    const [mx, my] = i2p(img.marker_corners[0][0], img.marker_corners[0][1], f);
    chip(ctx, mx, my - 26, `ArUco 标定卡`, "rgba(245,184,77,.95)");
    chip(ctx, sx, sy - 28, `${currentScene.speciesZh} · 实测 ${img.ref_mm}mm · 测算 ${fmt(img.homography_mm, 0)}mm（差 ${fmt(err, 1)}mm）`, "rgba(79,156,255,.95)");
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

  // 悬停时把可点击的鱼变成手型光标
  overlay.addEventListener("mousemove", (e) => {
    if (!currentScene || currentScene.type !== "multi") { overlay.style.cursor = "crosshair"; return; }
    const f = fitRect(); if (!f) return;
    const rect = overlay.getBoundingClientRect();
    const nx = (e.clientX - rect.left - f.dx) / (f.vw * f.scale), ny = (e.clientY - rect.top - f.dy) / (f.vh * f.scale);
    const fi = Math.min(currentFrameIndex(), currentScene.frames.length - 1);
    const frame = currentScene.frames[fi];
    const hit = frame && frame.fishes.some(fish => {
      const [bx, by, bw, bh] = fish.bbox;
      return nx >= bx && nx <= bx + bw && ny >= by && ny <= by + bh;
    });
    overlay.style.cursor = hit ? "pointer" : "crosshair";
  });

  // ---------- click (video) ----------
  overlay.addEventListener("click", (e) => {
    if (!currentScene || (currentScene.type !== "video" && currentScene.type !== "multi")) return;
    const f = fitRect(); if (!f) return;
    const rect = overlay.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const nx = (px - f.dx) / (f.vw * f.scale), ny = (py - f.dy) / (f.vh * f.scale);
    if (currentScene.type === "multi") {
      const fi = Math.min(currentFrameIndex(), currentScene.frames.length - 1);
      const frame = currentScene.frames[fi];
      if (!frame) return;
      const idx = frame.fishes.findIndex(fish => {
        const [bx, by, bw, bh] = fish.bbox;
        return nx >= bx && nx <= bx + bw && ny >= by && ny <= by + bh;
      });
      if (idx >= 0) selectMultiFish(currentScene, idx);
      return;
    }
    if (currentScene.id === "bass-stereo") {
      const m = currentScene.frames[sourceFrame()];
      selectFish(currentScene, currentScene.fish, m ? { len: m.len, wt: m.wt } : null);
    }
  });
  rpClose.addEventListener("click", clearSelection);

  // 用上传页的真实算法重跑当前演示视频
  if (rerunBtn) rerunBtn.addEventListener("click", () => {
    if (!currentScene || currentScene.type === "gallery") return;
    const src = currentScene.type === "multi" ? window.fishfishMultifish.video : currentScene.src;
    const uploadTab = document.querySelector('button[data-view="upload"]');
    if (uploadTab) uploadTab.click();
    if (window.FishUpload) window.FishUpload.loadFromUrl(src);
  });

  function clearSelection() {
    selected = null;
    rpEmpty.textContent = currentScene && currentScene.type === "gallery" ? "单目 + ArUco 参照物自动测长" : "← 点击画面中的鱼，锁定该帧并测重";
    rpBody.innerHTML = "";
    if (currentScene && currentScene.type === "gallery") renderGalleryPanel(currentScene.images[galleryIndex]);
  }

  // ---------- selection + panels ----------
  function selectFish(scene, fish, current) {
    video.pause(); // 锁定当前帧
    const frames = [];
    if (scene.id === "bass-stereo") Object.entries(scene.frames).forEach(([sf, m]) => frames.push({ sf: +sf, len: m.len, wt: m.wt }));
    selected = { scene, fish, current, frames };
    rpEmpty.textContent = "已选中 · " + (fish.displayId || scene.speciesZh);
    renderPanel();
  }

  function selectMultiFish(scene, idx) {
    video.pause(); // 锁定当前帧
    const meta = scene.fish[idx % scene.fish.length];
    selected = { scene, type: "multi", multiIdx: idx, fish: meta };
    rpEmpty.textContent = "已选中 · " + meta.name;
    renderMultiPanel();
  }

  function renderMultiPanel() {
    if (!selected || selected.type !== "multi") return;
    const { scene, fish } = selected;
    const lwr = lwrOf(scene.species);
    rpBody.innerHTML = "";
    rpBody.appendChild(card("鱼种识别", `
      <div class="spec-row"><span class="rank">#1</span><span class="name">${scene.speciesZh}<small>${scene.species}</small></span><span class="conf">数据集标签</span></div>
      <div class="conf-bar"><i style="width:85%"></i></div>
      <div class="tagline">FishSizing Dataset B 受控水池，两尾带标签海鲈同框，分割模型自动检出。</div>`));
    rpBody.appendChild(card("体长", `
      <div class="big">${fish.ref_cm}<span class="unit">cm</span></div>
      <div class="sub">参考尺量（${fish.name}）</div>
      <div class="tagline">该片段自由游动、两鱼常重叠，自动立体测长仍不可靠，故采用数据集参考尺量，已如实标注。</div>`));
    const wMulti = lwr ? lwr.a * Math.pow(fish.ref_cm, lwr.b) : fish.weight_g;
    const uMulti = lwr ? uncOf(wMulti, lwr.b, 0.01, lwr.sigmaRes) : null;
    rpBody.appendChild(card("体重估计", `
      <div class="big">${fmt(wMulti, 0)}<span class="unit">g</span></div>
      <div class="sub">由参考尺量经 ${lwr ? "W=" + lwr.a + "·L^" + lwr.b : "长重公式"} 换算</div>
      ${kv("长重公式", "W = " + (lwr ? lwr.a : "a") + "·L^" + (lwr ? lwr.b : "b"))}
      ${uMulti ? kv("90% 区间", uMulti.lo.toFixed(0) + "–" + uMulti.hi.toFixed(0) + " g") : ""}
      <div class="tagline">${lwr ? "参数来源：" + lwr.src + "（" + lwr.status + "）。" : ""}长度来自数据集参考尺量（σ_L=1%），区间包含测长误差与长重公式个体差异。</div>`));
    rpBody.appendChild(card("说明", `<div class="tagline">${scene.note}</div>`));
  }

  function card(title, inner) { const c = document.createElement("div"); c.className = "card"; c.innerHTML = `<h3>${title}</h3>` + inner; return c; }
  function kv(k, v, extra) { return `<div class="kv"><span class="k">${k}</span><span class="v" ${extra || ""}>${v}</span></div>`; }

  function renderPanel() {
    if (!selected) return;
    const { scene, fish, frames, current } = selected;
    rpBody.innerHTML = "";
    const wts = frames.map(f => f.wt).sort((a, b) => a - b);
    const lens = frames.map(f => f.len);
    const medW = median(wts), q1 = quantile(wts, 0.25), q3 = quantile(wts, 0.75);
    const medL = median(lens);
    const maeL = scene.refLength ? lens.reduce((s, l) => s + Math.abs(l - scene.refLength), 0) / lens.length : null;
    const lwr = lwrOf(scene.species);

    rpBody.appendChild(card("鱼种识别", `
      <div class="spec-row"><span class="rank">#1</span><span class="name">${scene.speciesZh}<small>${scene.species}</small></span><span class="conf">参考标签</span></div>
      <div class="conf-bar"><i style="width:60%"></i></div>
      <div class="tagline">识别模型接入中。旧 Fishial 模型水下帧首选命中 9/15，本演示以数据集参考标签为准。</div>`));

    rpBody.appendChild(card("体长测量", `
      <div class="stat-tiles">
        <div class="stat"><div class="label">当前帧体长</div><div class="value">${fmt(current?.len)}<small class="unit">cm</small></div></div>
        <div class="stat"><div class="label">多帧中位数</div><div class="value">${fmt(medL)}<small class="unit">cm</small></div></div>
      </div>
      ${kv("同尾尺量参考", fmt(scene.refLength) + " cm")}
      <div class="tagline">三点折线全长近似（吻端—体中点—尾鳍，论文 B 思路）。尺度来自双目三角化。源片为约 0.94 秒内的连续 15 帧，按 5 fps 慢放，鱼体近悬停，所以画面看起来几乎静止。</div>`));

    rpBody.appendChild(card("尺度来源", `
      ${kv("类型", scene.scale.label)}${kv("说明", scene.scale.detail, `style="text-align:right;max-width:60%"`)}
      <div class="tagline">上传路径三档兜底见「上传视频」页：ArUco / 银行卡 / 手动两点。</div>`));

    const wNow = current ? current.wt : medW;
    const sLen = window.FishUncertainty ? window.FishUncertainty.lenSigmaFromFrames(lens, 0.03) : 0.03;
    const uNow = lwr ? uncOf(wNow, lwr.b, sLen, lwr.sigmaRes) : null;
    rpBody.appendChild(card("体重估计", `
      <div class="big">${fmt(wNow, 0)}<span class="unit">g</span></div>
      <div class="sub">本帧锁定值 · 多帧中位数 ${fmt(medW, 0)} g</div>
      ${kv("长重公式", "W = " + (lwr ? lwr.a : "a") + "·L^" + (lwr ? lwr.b : "b"))}
      ${uNow ? kv("90% 区间", uNow.lo.toFixed(0) + "–" + uNow.hi.toFixed(0) + " g") : ""}
      ${uNow ? kv("误差来源", "测长 " + (uNow.shareLen*100).toFixed(0) + "% · 个体差异 " + ((1-uNow.shareLen)*100).toFixed(0) + "%") : ""}
      <div class="tagline">${lwr ? "参数来源：" + lwr.src + "（" + lwr.status + "）。" : ""}σ_L 由逐帧体长波动（稳健标准差/√n）与 3% 比例尺误差合成；区间包含长重公式个体差异。</div>`));

    rpBody.appendChild(card("多帧聚合 · 体重 vs 帧", weightChart(frames, medW, q1, q3) +
      `<div class="tagline">同一尾鱼（tracker ${fish.trackerId}）跨 ${frames.length} 帧取中位数，自动剔除低质量帧。小样本（${frames.length} 帧），区间仅展示波动。</div>`));

    rpBody.appendChild(card("严谨性与误差", `
      ${scene.refLength != null ? kv("体长 MAE（vs 尺量 " + fmt(scene.refLength) + " cm）", fmt(maeL, 2) + " cm") + kv("体长 MAPE", fmt(maeL / scene.refLength * 100, 1) + "%") : ""}
      ${kv("体重真值", scene.refWeight != null ? fmt(scene.refWeight, 1) + " g" : "无同尾实称")}
      <div class="tagline">单目+参照物路线的文献精度：体长 ~3–5%，体重 ~10–20%。</div>`));
  }

  function renderGalleryPanel(img) {
    if (!currentScene || currentScene.type !== "gallery") return;
    rpBody.innerHTML = "";
    const s = currentScene;
    if (s.id === "trout") {
      const lerr = img.length_cm - img.ruler_cm;
      const werr = img.weight_g - img.actual_g;
      const werrPct = Math.abs(werr) / img.actual_g * 100;
      rpBody.appendChild(card("鱼种识别", `
        <div class="spec-row"><span class="rank">#1</span><span class="name">${s.speciesZh}<small>${s.species}</small></span><span class="conf">数据集标签</span></div>
        <div class="conf-bar"><i style="width:77%"></i></div>
        <div class="tagline">固定机位侧面照，Fishial 首选命中。体长与体重均与同尾实测对照。</div>`));
      rpBody.appendChild(card("体长 · 尺量对照", `
        <div class="stat-tiles">
          <div class="stat"><div class="label">算法测长</div><div class="value">${img.length_cm}<small class="unit">cm</small></div></div>
          <div class="stat"><div class="label">尺量</div><div class="value">${img.ruler_cm}<small class="unit">cm</small></div></div>
        </div>
        ${kv("体长误差", (lerr >= 0 ? "+" : "") + fmt(lerr, 2) + " cm")}
        <div class="tagline">固定机位像素跨度换算，误差来自尺度标定与端点选取。</div>`));
      const lwrT = lwrOf(s.species);
      const uT = lwrT ? uncOf(img.weight_g, lwrT.b, 0.01, lwrT.sigmaRes) : null;
      rpBody.appendChild(card("体重 · 同尾实称对照", `
        <div class="stat-tiles">
          <div class="stat"><div class="label">估重</div><div class="value">${fmt(img.weight_g, 1)}<small class="unit">g</small></div></div>
          <div class="stat"><div class="label">实称</div><div class="value pos">${fmt(img.actual_g, 1)}<small class="unit">g</small></div></div>
        </div>
        ${kv("估重误差", (werr >= 0 ? "+" : "") + fmt(werr, 1) + " g · " + fmt(werrPct, 1) + "%")}
        ${uT ? kv("90% 区间", uT.lo.toFixed(0) + "–" + uT.hi.toFixed(0) + " g") : ""}
        <div class="tagline">估重由体长经长重公式换算（σ_L=1% 尺量误差）；本尾有同尾实称，可给出真实误差。</div>`));
      rpBody.appendChild(card("严谨性", `<div class="tagline">${s.summary.source}。</div>`));
      return;
    }
    if (currentScene.id === "deepfish") {
      const fishes = img.fishes || [];
      const byCls = {};
      fishes.forEach(x => { (byCls[x.cls] = byCls[x.cls] || []).push(x.size); });
      const rows = Object.entries(byCls).sort((a, b) => b[1].length - a[1].length).map(([cls, sizes]) => {
        const lo = Math.min(...sizes), hi = Math.max(...sizes);
        const lw = lwrOf(cls);
        const sorted = [...sizes].sort((a, b) => a - b);
        const med = quantile(sorted, 0.5);
        const wMed = lw ? lw.a * Math.pow(med, lw.b) : null;
        const u = lw ? uncOf(wMed, lw.b, 0.01, lw.sigmaRes) : null;
        const wtxt = lw ? ` · 估重 ${fmt(wMed, 0)} g${u ? "（90% " + u.lo.toFixed(0) + "–" + u.hi.toFixed(0) + " g）" : ""}` : "";
        return kv(cls.replace(/_/g, " "), `${sizes.length} 尾 · ${lo.toFixed(1)}–${hi.toFixed(1)} cm${wtxt}`);
      }).join("");
      rpBody.appendChild(card("数据集 · 这一帧", `
        <div class="stat-tiles">
          <div class="stat"><div class="label">标注鱼数</div><div class="value">${fishes.length}<small class="unit">尾</small></div></div>
          <div class="stat"><div class="label">鱼种</div><div class="value">${Object.keys(byCls).length}<small class="unit">种</small></div></div>
        </div>
        ${kv("重点鱼种", img.focus.replace(/_/g, " "))}
        <div class="tagline">体长来自 DeepFish 托盘尺寸定标（数据集真值），不是本页模型输出。</div>`));
      rpBody.appendChild(card("逐种体长（数据集真值）", rows +
        `<div class="tagline">同一帧内多尾鱼的逐尾体长；颜色框为数据集标注。</div>`));
      rpBody.appendChild(card("关于这组素材", `
        <div class="tagline">DeepFish（García-d'Urso et al. 2022, Zenodo 6475675, CC BY 4.0），
        西班牙阿利坎特鱼市托盘图像，59 类、7,339 尾；本页只取 9 张有体长标注的图，已裁剪/缩放。
        体长为数据集托盘定标真值；估重由 FishBase 贝叶斯 LWR（W=a·L^b，TL）推导，仅估计值，
        超出该种适用体长范围时仅供参考。</div>`));
      return;
    }
    const lwr = lwrOf(s.species);
    const err = img.homography_mm - img.ref_mm;
    const errPct = Math.abs(err) / img.ref_mm * 100;
    const wMeasured = lwrWeight(s.species, img.homography_mm / 10);
    const wRef = lwrWeight(s.species, img.ref_mm / 10);

    rpBody.appendChild(card("鱼种识别", `
      <div class="spec-row"><span class="rank">#1</span><span class="name">${s.speciesZh}<small>${s.species}</small></span><span class="conf">标注真值</span></div>
      <div class="conf-bar"><i style="width:90%"></i></div>
      <div class="tagline">Monkman 2019 公开数据集，物种为欧洲海鲈；此处展示参照物测长与估重。</div>`));

    rpBody.appendChild(card("体长测量 · 真值对照", `
      <div class="stat-tiles">
        <div class="stat"><div class="label">实测真值</div><div class="value">${img.ref_mm}<small class="unit">mm</small></div></div>
        <div class="stat"><div class="label">ArUco 测算</div><div class="value">${fmt(img.homography_mm, 1)}<small class="unit">mm</small></div></div>
      </div>
      ${kv("误差", (err >= 0 ? "+" : "") + fmt(err, 1) + " mm · " + fmt(errPct, 1) + "%")}
      ${kv("局部比例法对照", fmt(img.local_mm, 1) + " mm（差 " + fmt(img.local_mm - img.ref_mm, 1) + " mm）")}
      <div class="tagline">单应法用 ArUco 四角透视纠正，自动消除斜拍带来的畸变，精度更高。</div>`));

    rpBody.appendChild(card("尺度来源", `
      ${kv("类型", "ArUco 标定卡")}
      ${kv("边长", img.marker_side_mm + " mm 方格")}
      <div class="tagline">检测四角 → 透视变换 → 像素→毫米比例尺。无需固定机位或双目。</div>`));

    rpBody.appendChild(card("体重估计（由测长换算）", `
      <div class="big">${fmt(wMeasured, 0)}<span class="unit">g</span></div>
      <div class="sub">由测算长度 ${fmt(img.homography_mm / 10, 1)} cm 经 ${lwr ? "W=" + lwr.a + "·L^" + lwr.b : "长重公式"} 换算</div>
      ${kv("按真值长度换算", fmt(wRef, 0) + " g")}
      <div class="tagline">${lwr ? "参数来源：" + lwr.src + "（" + lwr.status + "）。" : ""}长度有真值，体重为长重公式推导值（无同尾实称）。</div>`));

    rpBody.appendChild(card("严谨性 · 6 尾汇总", `
      ${kv("单应法 MAE", s.summary.homography_mae_mm + " mm · " + s.summary.homography_mape + "%")}
      ${kv("局部比例法 MAE", s.summary.local_mae_mm + " mm · " + s.summary.local_mape + "%")}
      <div class="tagline">${s.summary.source}。单目 + 画面内参照物，体长误差可压到约 3%。</div>`));
  }

  // ---------- SVG chart ----------
  function weightChart(frames, med, q1, q3) {
    const W = 360, H = 150, padL = 34, padR = 8, padT = 10, padB = 22;
    const xs = frames.map(f => f.sf), ys = frames.map(f => f.wt);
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
    let first = null;
    D.referenceTiers.forEach(t => {
      const el = document.createElement("div");
      el.className = "ref-tier";
      el.innerHTML = `<div class="t-name">${t.name}</div><div class="t-desc">${t.desc}</div>`;
      el.addEventListener("click", () => {
        box.querySelectorAll(".ref-tier").forEach(x => x.classList.remove("sel"));
        el.classList.add("sel");
        document.querySelector(".marker-size").style.display = (t.id === "aruco") ? "" : "none";
        document.getElementById("manual-scale").style.display = (t.id === "manual") ? "" : "none";
        document.getElementById("rect-scale").style.display = (t.id === "rect") ? "" : "none";
        document.getElementById("ruler-scale").style.display = (t.id === "ruler") ? "" : "none";
        document.getElementById("laser-scale").style.display = (t.id === "laser") ? "" : "none";
      });
      box.appendChild(el);
      if (!first) first = el;
    });
    // 默认选中第一项（ArUco），但初始不隐藏手动面板：两个控件都可见
    if (first) first.classList.add("sel");
  }
  // ---------- 验证报告 ----------
  (function loadValidationReport() {
    const box = document.getElementById("validation-table");
    if (!box) return;
    fetch("validation/report.json").then(r => r.json()).then(rep => {
      const pct = v => v == null ? "—" : (v * 100).toFixed(1) + "%";
      const rows = (rep.datasets || []).map(d => `<tr><td>${d.name}</td><td>${d.license || ""}</td><td>${d.n || "—"}</td><td>${pct(d.hit_rate)}</td><td>${pct(d.length_mape)}</td><td>${pct(d.weight_mape)}</td><td>${d.blocked || 0}</td><td>${d.notes || ""}</td></tr>`).join("");
      let extra = "";
      const fsd = (rep.datasets || []).find(d => /FishScale/i.test(d.name) && d.experiments);
      if (fsd) {
        const pct = v => v == null ? "—" : (v * 100).toFixed(1) + "%";
        const er = ["E1", "E2", "E3", "E4"].filter(k => fsd.experiments[k]).map(k => {
          const e = fsd.experiments[k];
          return `<tr><td>${k}</td><td>${e.n || 0}</td><td>${pct(e.hit_rate)}</td><td>${pct(e.len_bias)}</td><td>${pct(e.len_mape)}</td><td>${pct(e.edge_bias)}（n=${e.edge_n || 0}）</td><td>${pct(e.center_bias)}（n=${e.center_n || 0}）</td></tr>`;
        }).join("");
        extra += `<h3>FishScale 四组实验</h3><table class="doc-table"><thead><tr><th>实验</th><th>n</th><th>命中率</th><th>体长平均偏差</th><th>体长 MAPE</th><th>边缘偏差</th><th>中心偏差</th></tr></thead><tbody>${er}</tbody></table>`;
        if (fsd.weight) {
          const w = fsd.weight;
          const p = v => v == null ? "—" : (v * 100).toFixed(1) + "%";
          const mr = (w.models || []).map(m => `<tr><td>模型 ${m.type}</td><td>${p(m.mape)}</td><td>${m.sigma_ln != null ? m.sigma_ln.toFixed(3) : "—"}</td><td>${m.n || ""}</td></tr>`).join("");
          extra += `<h3>体重验证（留一尾鱼）</h3><table class="doc-table"><thead><tr><th>模型</th><th>体重 MAPE</th><th>σ_ln</th><th>n</th></tr></thead><tbody>${mr}</tbody></table>
            <p class="muted small">90% 区间覆盖率 ${p(w.coverage90)}；真值自身 LWR 的 σ_res = ${w.truth_only && w.truth_only.sigma_ln != null ? w.truth_only.sigma_ln.toFixed(3) : "—"}（圆虾虎鱼）。</p>`;
        }
      }
      box.innerHTML = `<table class="doc-table"><thead><tr><th>数据集</th><th>许可</th><th>n</th><th>命中率</th><th>体长 MAPE</th><th>体重 MAPE</th><th>未出具</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table>` + extra + `<p class="muted small">报告生成：${rep.generated || ""}。${rep.method || ""}</p>`;
    }).catch(e => { box.textContent = "验证报告加载失败：" + e.message; });
  })();

  // ---------- 当前结论（R7）----------
  (function loadConclusions() {
    const box = document.getElementById("conclusion-block");
    if (!box) return;
    Promise.all([
      fetch("validation/report.json").then(r => r.json()).catch(() => null),
      fetch("validation/detection-report.json").then(r => r.json()).catch(() => null)
    ]).then(([rep, det]) => {
      const fs = rep && (rep.datasets || []).find(d => /FishScale/i.test(d.name) && d.weight);
      const w = fs && fs.weight;
      const bestModel = w && w.models ? (w.models.find(m => m.type === w.best) || w.models[0]) : null;
      const wMape = bestModel ? bestModel.mape : (w && w.mape);
      const e3 = fs && fs.experiments && fs.experiments.E3;
      const e4 = fs && fs.experiments && fs.experiments.E4;
      const pct = v => v == null ? "—" : (v * 100).toFixed(1) + "%";
      const recalls = det && det.summary && det.summary.recall ? det.summary.recall : null;
      const lim = (rep && rep.limitations) || [];
      box.innerHTML = `
        <ul>
          <li><b>估重精度</b>：${w ? "FishScale 留一尾鱼交叉验证体重 MAPE " + pct(wMape) + "（模型 " + (w.best || "") + "），90% 区间覆盖率 " + pct(w.coverage90) : "尚未完成（等待 R4 验证结果）"}</li>
          <li><b>测长精度</b>：${e3 || e4 ? "去畸变 + 本站分割 MAPE " + pct(e3 && e3.len_mape) + "；原始 GoPro 画面 MAPE " + pct(e4 && e4.len_mape) : "尚未完成（等待 R4 验证结果）"}</li>
          <li><b>检测可靠性</b>：${recalls ? "召回率 " + pct(recalls.min) + "–" + pct(recalls.max) + "（多鱼种视频测试）" : "尚未完成（等待 R6 多鱼种测试）"}</li>
          <li><b>已知局限</b>：${lim.length ? lim.map(x => "• " + x).join("<br>") : "广角/鱼眼镜头、鱼体靠近画面边缘、鱼与参照物不共面、浑浊水体、鱼体过小或重叠时，结果不可信"}</li>
        </ul>`;
    }).catch(e => { box.textContent = "结论加载失败：" + e.message; });
  })();

  // ---------- init ----------
  document.getElementById("brand-name").textContent = D.brand;
  document.getElementById("brand-sub").textContent = D.title;
  footNote.textContent = "FishFish · 静态演示原型 · 数据来自真实公开数据与算法输出 · 参照物兜底：ArUco / 银行卡 / 手动两点";
  buildScenes();
  buildRefTiers();
  loadScene(D.scenes[0], sceneStrip.querySelector(".scene-card"));
})();
