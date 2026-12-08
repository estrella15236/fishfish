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
  let sceneData = {};       // scene-*.json from scene-data.js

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
    const scenes = D.scenes.filter(sc => !sc.sceneKey || sceneData[sc.sceneKey]);
    scenes.forEach((sc, i) => {
      const el = document.createElement("div");
      el.className = "scene-card" + (i === 0 ? " active" : "");
      el.innerHTML = `<img src="${sc.poster}" alt=""><div class="sc-meta"><div class="sc-name">${sc.name}</div><div class="sc-tag">${sc.tag}</div></div>`;
      el.addEventListener("click", () => loadScene(sc, el));
      sceneStrip.appendChild(el);
    });
    return scenes;
  }

  function setVideoSources(sc) {
    video.pause();
    video.querySelectorAll("source").forEach(s => s.remove());
    video.removeAttribute("src");
    video.poster = sc.poster || "";
    const add = (src, type) => {
      if (!src) return;
      const s = document.createElement("source");
      s.src = src; s.type = type; video.appendChild(s);
    };
    add(sc.src, "video/mp4");
    add(sc.webm, "video/webm");
    video.load();
  }

  function loadScene(sc, el) {
    // 首页的逐帧数据来自 scene-*.json（离线跑本站 FishCore 得到）
    if (sc.sceneKey && sceneData[sc.sceneKey]) {
      const sd = sceneData[sc.sceneKey];
      sc.sceneJson = sd;
      if (sc.type === "gallery") sc.images = sd.images || [];
      if (sc.type === "frames") {
        sc.frames = sd.frames || [];
        sc.width = sd.width; sc.height = sd.height;
        sc.tracks = sd.tracks || [];
        sc.generatedBy = sd.generatedBy;
        sc.scaleInfo = sd.scale;
        sc._targetId = null;
        const withLen = (sc.tracks || []).filter(t => t.lenMmMedian != null);
        if (withLen.length) {
          withLen.sort((a, b) => b.lenMmMedian - a.lenMmMedian);
          sc._targetId = withLen[0].trackId;
        }
      }
    }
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
      if (!sc.images || !sc.images.length) { rpEmpty.textContent = "场景数据缺失"; return; }
      still.onload = () => drawOverlay();   // 先挂 onload，再设 src，避免缓存命中时漏画
      still.src = sc.images[0].src;
      $("#stage-controls").style.display = "none";
      buildImageStrip(sc);
      imageStrip.style.display = "flex";
      framePill.textContent = "图 1 / " + sc.images.length;
      if (sc.id === "fdwe") {
        rpEmpty.textContent = "FDWE 测试集 · 估重、90% 区间与实称体重";
        stageHint.textContent = "画面为本站检测/分割输出；每尾鱼标注估重与 90% 区间，括号内为实称体重";
      } else if (sc.id === "deepfish") {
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
      // 视频场景（video / multi / frames）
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
      setVideoSources(sc);
      video.currentTime = 0;
      if (sc.type === "frames") {
        const n = (sc.frames || []).length;
        rpEmpty.textContent = sc.id === "synthetic"
          ? "合成 ArUco 视频 · 逐帧测长与真值对照"
          : sc.id === "ifremer"
            ? "拖网甲板真实视频 · 逐帧检测、跟踪与鱼种候选"
            : "水下检测与跟踪 · 该数据集无体长/体重真值";
        stageHint.textContent = sc.id === "synthetic"
          ? "画面中的卡尺与鱼同平面；逐帧单应纠正透视，标签为算法测长"
          : sc.id === "ifremer"
            ? "逐帧检测与 trackId 跟踪；无物理尺度，不显示体重；鱼种低置信保留未知"
            : "逐帧检测与 trackId 跟踪；不显示体重（无真值）";
        renderFramesPanel(sc);
        if (!n) { rpEmpty.textContent = "场景数据缺失"; return; }
      } else {
        rpEmpty.textContent = "← 点击画面中的鱼，锁定该帧并测重";
        stageHint.textContent = sc.type === "multi" ? "两尾海鲈同框：点击其中一条查看识别与估重" : "点击画面中的鱼：锁定当前帧，输出鱼种与体重";
      }
      video.muted = true;
      const kick = () => video.play().catch(() => {});
      if (video.readyState >= 2) kick();
      else video.addEventListener("loadeddata", kick, { once: true });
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
    if (!currentScene || !["video","multi","frames"].includes(currentScene.type)) return;
    if (video.paused) { clearSelection(); video.play().catch(() => {}); }
    else video.pause();
  });
  video.addEventListener("play", () => { playing = true; playBtn.textContent = "⏸ 暂停"; stageHint.classList.add("fade"); startOverlayLoop(); });
  video.addEventListener("pause", () => { playing = false; playBtn.textContent = "▶ 播放"; stopOverlayLoop(); overlayTime = video.currentTime; drawOverlay(); });
  video.addEventListener("ended", () => { stopOverlayLoop(); overlayTime = video.currentTime; drawOverlay(); });
  video.addEventListener("timeupdate", () => {
    if (!currentScene || !["video","multi","frames"].includes(currentScene.type)) return;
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
    if (!currentScene || !["video","multi","frames"].includes(currentScene.type)) return;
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
    } else if (currentScene.type === "frames") {
      drawFramesOverlay(ctx, f);
    } else {
      drawVideoOverlay(ctx, f);
    }
  }

  function drawFramesOverlay(ctx, f) {
    const n = currentScene.frames.length;
    const t = Math.max(0, overlayTime * currentScene.fps);
    const i = Math.min(n - 1, Math.floor(t + 1e-3));
    const alpha = Math.max(0, Math.min(1, t - i));
    const frame = currentScene.frames[i];
    const next = currentScene.frames[Math.min(i + 1, n - 1)];
    framePill.textContent = `帧 ${i}`;
    if (!frame) return;
    const ctr = b => [b[0] + b[2] / 2, b[1] + b[3] / 2];
    const target = currentScene._targetId;
    frame.fishes.forEach(fish => {
      let dx = 0, dy = 0, bbox = fish.bbox;
      const m = (next && next !== frame) ? next.fishes.find(x => x.trackId === fish.trackId) : null;
      if (m) {
        const [cx, cy] = ctr(fish.bbox), [nx, ny] = ctr(m.bbox);
        dx = (nx - cx) * alpha; dy = (ny - cy) * alpha;
        bbox = fish.bbox.map((v, k) => v + (m.bbox[k] - v) * alpha);
      }
      const isTarget = target != null && fish.trackId === target;
      if (fish.polygon && fish.polygon.length > 3) {
        ctx.beginPath();
        fish.polygon.forEach(([nx0, ny0], k) => { const [x, y] = n2p(nx0 + dx, ny0 + dy, f); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        ctx.closePath();
        ctx.fillStyle = isTarget ? "rgba(61,214,195,.26)" : "rgba(79,156,255,.12)";
        ctx.fill();
        ctx.strokeStyle = isTarget ? "rgba(61,214,195,.95)" : "rgba(79,156,255,.7)";
        ctx.lineWidth = isTarget ? 2 : 1.2;
        ctx.stroke();
      } else {
        const [x0, y0] = n2p(bbox[0], bbox[1], f);
        const [x1, y1] = n2p(bbox[0] + bbox[2], bbox[1] + bbox[3], f);
        ctx.strokeStyle = isTarget ? "rgba(61,214,195,.95)" : "rgba(79,156,255,.75)";
        ctx.lineWidth = isTarget ? 2 : 1.4;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      }
      const [bx, by] = n2p(bbox[0], bbox[1], f);
      let label;
      if (currentScene.id === "brackish") label = `#${fish.trackId}`;
      else if (currentScene.id === "ifremer") {
        const sp = fish.species && fish.species.accepted ? fish.species.name : null;
        label = sp ? sp : `鱼 #${fish.trackId}（未识别）`;
      }
      else if (fish.lenMm != null) label = `${isTarget ? "目标 · " : ""}${fmt(fish.lenMm / 10, 1)} cm`;
      else label = `#${fish.trackId}`;
      chip(ctx, bx, Math.max(4, by - 24), label, isTarget ? "rgba(61,214,195,.98)" : "rgba(79,156,255,.82)");
    });
    if (currentScene.id === "synthetic") {
      const tgt = (currentScene.tracks || []).find(x => x.trackId === target);
      const med = tgt && tgt.lenMmMedian != null ? tgt.lenMmMedian / 10 : null;
      const truth = currentScene.truthLenCm;
      const txt = med != null
        ? `多帧中位数 ${fmt(med, 1)} cm · 真值 ${fmt(truth, 1)} cm · 误差 ${((med - truth) / truth * 100 >= 0 ? "+" : "")}${fmt((med - truth) / truth * 100, 1)}%`
        : `真值 ${fmt(truth, 1)} cm`;
      chip(ctx, 8, 8, txt, "rgba(245,184,77,.96)");
    } else {
      const ids = new Set(); (currentScene.frames || []).forEach(fr => (fr.fishes || []).forEach(x => ids.add(x.trackId)));
      chip(ctx, 8, 8, `检测 ${frame.fishes.length} 尾 · 轨迹 ${ids.size} 条`, "rgba(79,156,255,.9)");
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
    if (currentScene.id === "fdwe") {
      const fishes = img.fishes || [];
      fishes.forEach((fish) => {
        if (fish.contour && fish.contour.length > 3) {
          ctx.beginPath();
          fish.contour.forEach(([nx, ny], i) => { const [x, y] = n2p(nx, ny, f); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
          ctx.closePath();
          ctx.fillStyle = fish.inside ? "rgba(61,214,195,.16)" : "rgba(245,184,77,.16)";
          ctx.fill();
          ctx.strokeStyle = fish.inside ? "rgba(61,214,195,.95)" : "rgba(245,184,77,.95)";
          ctx.lineWidth = 1.6; ctx.stroke();
        }
        const [bx, by] = n2p(fish.bbox[0], fish.bbox[1], f);
        const label = `${fish.speciesZh || fish.species} · 估 ${fish.estW} g（90% ${fish.lo}–${fish.hi}）· 实称 ${fish.trueW} g`;
        chip(ctx, bx, Math.max(4, by - 26), label, fish.inside ? "rgba(61,214,195,.95)" : "rgba(245,184,77,.95)");
      });
      const inside = fishes.filter(x => x.inside).length;
      chip(ctx, 8, 8, `FDWE · ${fishes.length} 尾 · 区间命中 ${inside}/${fishes.length} · 测试集随机抽样`, "rgba(79,156,255,.92)");
      return;
    }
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
    if (!currentScene || !["video","multi","frames"].includes(currentScene.type)) return;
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

  function renderFramesPanel(sc) {
    rpBody.innerHTML = "";
    if (sc.id === "synthetic") {
      const t = (sc.tracks || []).find(x => x.trackId === sc._targetId);
      const med = t && t.lenMmMedian != null ? t.lenMmMedian / 10 : null;
      const truth = sc.truthLenCm;
      const sig = t && t.lenSigmaFrac != null ? t.lenSigmaFrac : 0.03;
      const lo = med ? med * Math.exp(-1.645 * sig) : null;
      const hi = med ? med * Math.exp(1.645 * sig) : null;
      rpBody.appendChild(card("合成视频 · 逐帧测长", `
        <div class="stat-tiles">
          <div class="stat"><div class="label">多帧中位数</div><div class="value">${fmt(med, 2)}<small class="unit">cm</small></div></div>
          <div class="stat"><div class="label">真实体长</div><div class="value pos">${fmt(truth, 1)}<small class="unit">cm</small></div></div>
        </div>
        ${med ? kv("误差", `${med - truth >= 0 ? "+" : ""}${fmt(med - truth, 2)} cm · ${fmt((med - truth) / truth * 100, 1)}%`) : ""}
        ${lo ? kv("90% 区间（长度）", `${fmt(lo, 2)}–${fmt(hi, 2)} cm`) : ""}
        ${kv("颜色", "青色 = 多帧中位数对应的最大个体；蓝色 = 其余检测")}
        <div class="tagline">逐帧检测 → ArUco 四角单应 → 体长；区间由逐帧波动与 3% 比例尺误差合成。显示为预计算结果，不是实时推理。</div>`));
      rpBody.appendChild(card("尺度来源", `
        ${kv("类型", "ArUco 50 mm 标定卡（每帧检测）")}
        ${kv("预处理", "数字合成透视 + 手持抖动；鱼与卡在同一平面")}
        <div class="tagline">这是合成测试：无镜头畸变、无鱼体厚度，结果是误差下限，不代表真实手机拍摄精度。</div>`));
      rpBody.appendChild(card("为什么用合成视频", `<div class="tagline">${sc.note || ""} 标签已写明“合成视频：真实鱼图像 + 数字合成的标定卡”。</div>`));
    } else if (sc.id === "ifremer") {
      const n = (sc.frames || []).length;
      const dets = (sc.frames || []).reduce((a, f) => a + (f.fishes || []).length, 0);
      const tracks = sc.tracks || [];
      const entities = tracks.filter(t => (t.frames || 0) >= 3);
      const spCount = {};
      let accepted = 0;
      for (const t of tracks) if (t.species && t.species.accepted) { spCount[t.species.name] = (spCount[t.species.name] || 0) + (t.frames || 0); accepted++; }
      const spText = Object.keys(spCount).length ? Object.entries(spCount).map(([k, v]) => k + " " + v + " 帧").join(" · ") : "无高置信鱼种（均为待确认）";
      rpBody.appendChild(card("整段分析汇总", `
        <div class="stat-tiles">
          <div class="stat"><div class="label">帧数</div><div class="value">${n}</div></div>
          <div class="stat"><div class="label">候选实体（≥3 帧）</div><div class="value">${entities.length}</div></div>
          <div class="stat"><div class="label">轨迹碎片</div><div class="value">${tracks.length - entities.length}</div></div>
          <div class="stat"><div class="label">逐帧检测合计</div><div class="value">${dets}</div></div>
        </div>
        ${kv("分析范围", `0.0–${((sc.duration || (n / (sc.fps || 15))) || 0).toFixed(1)} s`)}
        ${kv("已估重 / 待确认", `0 / ${entities.length}`)}
        ${kv("已估算部分重量", "待确认")}
        ${kv("完整批次总重量", "待确认（无物理尺度）")}
        ${kv("高置信鱼种", spText)}
        <div class="tagline">本场景只展示检测、跟踪与自动鱼种；无参照物/标定，绝对体长和重量为待确认。数据集标注单独的 CSV 不会被喂给模型；高置信鱼种按 top1/top2 间隔规则接受，其余保留未知。</div>`));
      rpBody.appendChild(card("关于这段素材", `<div class="tagline">${sc.note || ""} 来源与许可见 CREDITS。</div>`));
    } else if (sc.id === "brackish") {
      const n = (sc.frames || []).length;
      const dets = (sc.frames || []).reduce((s, f) => s + (f.fishes || []).length, 0);
      rpBody.appendChild(card("检测与跟踪", `
        <div class="stat-tiles">
          <div class="stat"><div class="label">帧数</div><div class="value">${n}</div></div>
          <div class="stat"><div class="label">轨迹数</div><div class="value">${new Set((sc.frames||[]).flatMap(f => (f.fishes||[]).map(x => x.trackId))).size}</div></div>
          <div class="stat"><div class="label">逐帧检测合计</div><div class="value">${dets}</div></div>
        </div>
        <div class="tagline">同一尾鱼用 trackId 关联，帧间按 bbox 中心差插值。该数据集无体长、体重真值，因此本场景不显示体重。</div>`));
      rpBody.appendChild(card("关于这段素材", `<div class="tagline">${sc.note || ""} 来源与许可见 CREDITS。水下浑浊/夜间场景对检测极具挑战；方法验证页给出该数据集上的召回率。</div>`));
    }
  }

  function renderGalleryPanel(img) {
    if (!currentScene || currentScene.type !== "gallery") return;
    rpBody.innerHTML = "";
    const s = currentScene;
    if (s.id === "fdwe") {
      const fishes = img.fishes || [];
      const all = (s.sceneJson && s.sceneJson.images || []).flatMap(x => x.fishes || []);
      const insideAll = all.filter(x => x.inside).length;
      const species = new Set(fishes.map(x => x.species));
      const rows = fishes.map(f => {
        const u = window.FishUncertainty ? window.FishUncertainty.interval(f.estW, f.b, 0, f.sigmaRes) : null;
        const lo = u ? Math.round(u.lo) : f.lo, hi = u ? Math.round(u.hi) : f.hi;
        return `<tr><td>${f.speciesZh || f.species}</td><td>${f.estW} g</td><td>${lo}–${hi} g</td><td>${f.trueW} g</td><td class="${f.inside ? "pos" : "neg"}">${f.inside ? "在区间内" : "在区间外"}</td></tr>`;
      }).join("");
      rpBody.appendChild(card("数据集 · 这一帧", `
        <div class="stat-tiles">
          <div class="stat"><div class="label">匹配鱼数</div><div class="value">${fishes.length}<small class="unit">尾</small></div></div>
          <div class="stat"><div class="label">鱼种</div><div class="value">${species.size}<small class="unit">种</small></div></div>
        </div>
        <div class="tagline">检测框与 FDWE 标注 IoU≥0.5 匹配；未匹配的鱼不展示。图像为原图缩放，轮廓来自本站分割。</div>`));
      rpBody.appendChild(card("逐尾估重 · 90% 区间 · 实称", `
        <table class="doc-table"><thead><tr><th>鱼种</th><th>估重</th><th>90% 区间</th><th>实称</th><th>结果</th></tr></thead><tbody>${rows || "<tr><td colspan=5>本帧无匹配鱼</td></tr>"}</tbody></table>
        <div class="tagline">估重用模型 B（W=a·侧面积^b，按鱼种在 train+val 拟合）；区间用统一公式，σ_res 为该鱼种按图 5 折交叉验证的 ln 残差标准差（σ_L=0）。</div>`));
      rpBody.appendChild(card("这组图怎么来的", `
        ${kv("抽样", "测试集分层随机：种子 20261207，先随机 5 个鱼种各 1 张，再随机 5 张")}
        ${kv("本组区间命中", `${insideAll}/${all.length} 尾（小样本，仅作展示）`)}
        ${kv("数据", "FDWE（Wageningen UR）· CC BY 4.0 · 固定机位传送带 · 逐尾实称体重")}
        <div class="tagline">测试集从未参与模型拟合。随机抽样可能包含误差较大的鱼，未按结果挑选。这是分段验证：图像→体重，不含手机拍摄的参照物换算。</div>`));
      return;
    }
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
        if (window.FishCore && window.FishCore.resetCalibration) window.FishCore.resetCalibration();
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
    Promise.all([
      fetch("validation/report.json").then(r => r.json()),
      fetch("validation/detection-report.json").then(r => r.json()).catch(() => null),
      fetch("validation/round3-report.json").then(r => r.json()).catch(() => null)
    ]).then(([rep, det, r3]) => {
      const pct = v => v == null ? "—" : (v * 100).toFixed(1) + "%";
      const blockedText = v => v == null ? "—" : (v <= 1 ? pct(v) : Math.round(v) + " 张");
      const rows = (rep.datasets || []).map(d => `<tr><td>${d.name}</td><td>${d.license || ""}</td><td>${d.n || "—"}</td><td>${pct(d.hit_rate)}</td><td>${pct(d.length_mape)}</td><td>${pct(d.weight_mape)}</td><td>${blockedText(d.blocked)}</td><td>${d.notes || ""}</td></tr>`).join("");
      let extra = "";
      const fsd = (rep.datasets || []).find(d => /FishScale/i.test(d.name) && d.experiments);
      if (fsd) {
        const er = ["E1", "E2", "E3", "E4"].filter(k => fsd.experiments[k]).map(k => {
          const e = fsd.experiments[k];
          return `<tr><td>${k}</td><td>${e.n || 0}</td><td>${pct(e.hit_rate)}</td><td>${pct(e.len_bias)}</td><td>${pct(e.len_mape)}</td><td>${pct(e.edge_bias)}（n=${e.edge_n || 0}）</td><td>${pct(e.center_bias)}（n=${e.center_n || 0}）</td></tr>`;
        }).join("");
        extra += `<h3>FishScale 四组实验</h3><table class="doc-table"><thead><tr><th>实验</th><th>n</th><th>命中率</th><th>体长平均偏差</th><th>体长 MAPE</th><th>边缘偏差</th><th>中心偏差</th></tr></thead><tbody>${er}</tbody></table>`;
        if (fsd.weight) {
          const w = fsd.weight;
          const mr = (w.models || []).map(m => `<tr><td>模型 ${m.type}</td><td>${pct(m.mape)}</td><td>${m.sigma_ln != null ? m.sigma_ln.toFixed(3) : "—"}</td><td>${m.n || ""}</td></tr>`).join("");
          extra += `<h3>体重验证（留一尾鱼）</h3><table class="doc-table"><thead><tr><th>模型</th><th>体重 MAPE</th><th>σ_ln</th><th>n</th></tr></thead><tbody>${mr}</tbody></table>
            <p class="muted small">90% 区间覆盖率 ${pct(w.coverage90)}；真值自身 LWR 的 σ_res = ${w.truth_only && w.truth_only.sigma_ln != null ? w.truth_only.sigma_ln.toFixed(3) : "—"}（圆虾虎鱼）。</p>`;
        }
      }
      // R6：多鱼种/多水体检测测试
      let detHtml = "";
      if (det && det.datasets) {
        const ds = det.datasets.map(d => `<tr><td>${d.name}</td><td>${d.n_images}</td><td>${d.n_annotations}</td><td>${pct(d.precision_fish)}</td><td>${d.recall_by_class && d.recall_by_class.fish_all ? pct(d.recall_by_class.fish_all.recall) : "—"}</td><td>${pct(d.blocked_fraction)}</td><td>${d.stability_cv && d.stability_cv.median != null ? pct(d.stability_cv.median) : "—"}</td></tr>`).join("");
        const tableFrom = obj => Object.entries(obj || {}).map(([k, v]) => `<tr><td>${k}</td><td>${v.hit}/${v.anns}</td><td>${pct(v.recall)}</td></tr>`).join("");
        const br = det.datasets.find(d => /Brackish/i.test(d.name));
        const aq = det.datasets.find(d => /Aquarium/i.test(d.name));
        detHtml = `<h3>多鱼种检测测试</h3>
          <table class="doc-table"><thead><tr><th>数据集</th><th>图</th><th>标注</th><th>精确率（检测中真是鱼）</th><th>鱼召回率</th><th>被拦下</th><th>测长 CV 中位数</th></tr></thead><tbody>${ds}</tbody></table>
          <p class="muted small">本表只测检测与测长稳定性，不代表估重精度。召回率只统计 fish / small_fish（Brackish）或各鱼种（水族箱）。</p>`;
        if (br) {
          detHtml += `<h4>Brackish · 按水体条件</h4><table class="doc-table"><thead><tr><th>条件</th><th>命中/标注</th><th>召回</th></tr></thead><tbody>${tableFrom(br.recall_by_visibility)}</tbody></table>
            <h4>Brackish · 按鱼体大小（占画面宽度）</h4><table class="doc-table"><thead><tr><th>大小</th><th>命中/标注</th><th>召回</th></tr></thead><tbody>${tableFrom(br.recall_by_size)}</tbody></table>
            <p class="muted small">水体条件：夜间（19:00–05:59）记为 dark；白天按首帧对比度 &lt;48 记为 turbid，否则 clear。</p>`;
        }
        if (aq) {
          detHtml += `<h4>Aquarium · 按鱼种（13 种）</h4><table class="doc-table"><thead><tr><th>鱼种</th><th>命中/标注</th><th>召回</th></tr></thead><tbody>${tableFrom(aq.recall_by_class)}</tbody></table>`;
        }
        if (det.legacy_fallback) {
          detHtml += `<p class="muted small">旧模型抽查（${det.legacy_fallback.tested}）：${det.legacy_fallback.result}。${det.legacy_fallback.note}</p>`;
        }
      }
      let r3Html = "";
      if (r3) {
        const req = (r3.user_requirements || []).map(x => `<tr><td>${x.id}</td><td>${x.name}</td><td>${x.status}</td><td>${x.evidence}</td></tr>`).join("");
        const fail = (r3.failures || []).map(x => `<li>${x}</li>`).join("");
        const cls = r3.classifier && r3.classifier.validation;
        r3Html = `<h3>第三轮：真实视频与自动识别（${r3.overall_status}）</h3>
          <table class="doc-table"><thead><tr><th>#</th><th>原始要求</th><th>状态</th><th>证据</th></tr></thead><tbody>${req}</tbody></table>
          ${cls ? `<p class="muted small">分类器：海鲈 top1 ${pct(cls.bass_crops.top1_accuracy)}（n=${cls.bass_crops.n}），自动接受覆盖 ${pct(cls.bass_crops.accept_coverage)}；IFREMER top1 ${pct(cls.ifremer_crops.top1_accuracy)}（n=${cls.ifremer_crops.n}）。</p>` : ""}
          <h4>未通过项</h4><ul class="muted small">${fail}</ul>`;
      }
      box.innerHTML = `<table class="doc-table"><thead><tr><th>数据集</th><th>许可</th><th>n</th><th>命中率</th><th>体长 MAPE</th><th>体重 MAPE</th><th>未出具</th><th>说明</th></tr></thead><tbody>${rows}</tbody></table>`
        + `<p class="muted small">σ_res：默认 0.15（圆虾虎鱼实测）；有逐种训练数据时用逐种交叉验证值。FishScale E2 全部 298 图 / 92 尾：模型 B 体重 MAPE 17.4%、σ_ln=0.218、90% 覆盖率 88.9%；统一用 0.15 时只有 76.2%。FDWE 若统一用 0.15，覆盖率只有 72.2%。因此不能用一个默认值覆盖所有鱼种。个体差异 σ_res 目前只有圆虾虎鱼一个鱼种的实测值；使用 FishBase 公式估重时，个体差异可能大于默认值，区间可能偏窄。</p>`
        + extra + detHtml + r3Html + `<p class="muted small">报告生成：${rep.generated || ""}。${rep.method || ""}</p>`;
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
      const pct = v => v == null ? "—" : (v * 100).toFixed(1) + "%";
      const find = re => rep && (rep.datasets || []).find(d => re.test(d.name));
      const fs = find(/FishScale/i), fdwe = find(/FDWE/), af = find(/AutoFish/), sy = find(/Synthetic/);
      const w = fs && fs.weight;
      const bestModel = w && w.models ? (w.models.find(m => m.type === w.best) || w.models[0]) : null;
      const refit = w && w.refit_E2_298;
      const wMape = refit ? refit.models[refit.best].mape : (bestModel ? bestModel.mape : (w && w.mape));
      const wCov = refit ? refit.models[refit.best].cov90 : (w && w.coverage90);
      const e3 = fs && fs.experiments && fs.experiments.E3;
      const e4 = fs && fs.experiments && fs.experiments.E4;
      // R10 的 ArUco 图像误差（按各档 n 加权）
      let synRef = null;
      if (sy && sy.images && sy.images.aruco) {
        const arr = Object.values(sy.images.aruco);
        const num = arr.reduce((s, x) => s + x.n * x.mape, 0), den = arr.reduce((s, x) => s + x.n, 0);
        if (den) synRef = num / den;
      }
      const lenAuto = af && af.length_mape;
      const sigL = (lenAuto != null && synRef != null) ? Math.hypot(lenAuto, synRef) : null;
      const B_EXP = 3.2908, SIG_RES = 0.1526;   // 圆虾虎鱼真值拟合 + 留一尾鱼 σ_res
      const sigTot = sigL != null ? Math.sqrt((B_EXP * sigL) ** 2 + SIG_RES ** 2) : null;
      const hiPct = sigTot != null ? (Math.exp(1.645 * sigTot) - 1) : null;
      const loPct = sigTot != null ? (Math.exp(-1.645 * sigTot) - 1) : null;
      const br = det && det.datasets && det.datasets.find(d => /Brackish/i.test(d.name));
      const aq = det && det.datasets && det.datasets.find(d => /Aquarium/i.test(d.name));
      const aqRecalls = aq && aq.recall_by_class ? Object.values(aq.recall_by_class).map(x => x.recall).filter(x => x != null) : [];
      const lim = (rep && rep.limitations) || [];
      box.innerHTML = `
        <ul>
          <li><b>估重精度</b>：${w ? "FishScale " + (refit ? "E2 298 图/92 尾" : "留一尾鱼") + "体重 MAPE " + pct(wMape) + "（模型 " + (w.best || "") + "），90% 区间覆盖率 " + pct(wCov) : "—"}${fdwe ? "；FDWE 测试集体重 MAPE " + pct(fdwe.weight_mape) + "（区间覆盖 " + pct(fdwe.weight && fdwe.weight.test_cov90) + "），论文基线 23.78%" : ""}</li>
          <li><b>测长精度</b>：${e3 || e4 ? "FishScale 去畸变 " + pct(e3 && e3.len_mape) + "（E3 alpha=0 裁黑边 4.9%），原始 GoPro " + pct(e4 && e4.len_mape) + "（E4 1920 主模型 11.3%）" : "—"}${lenAuto != null ? "；AutoFish 传送带 " + pct(lenAuto) + "（Set1/2）" : ""}</li>
          <li><b>参照物 / 透视</b>：${sy ? "ArUco 单帧体长 MAPE " + pct(synRef) + "（图像）；四角矩形 Feret 0.23–0.37%（角点由脚本精确给出，代表误差下限）" : "—"}</li>
          <li><b>检测可靠性</b>：${fdwe ? "FDWE 九鱼种召回 " + pct(fdwe.hit_rate) : "—"}${br ? "；Brackish 水下鱼召回 " + pct(br.recall_by_class && br.recall_by_class.fish_all && br.recall_by_class.fish_all.recall) : ""}${aqRecalls.length ? "；观赏鱼 13 种召回 " + pct(Math.min(...aqRecalls)) + "–" + pct(Math.max(...aqRecalls)) : ""}</li>
          <li><b>端到端误差（手机拍摄任意场景）</b>：<b>这是分段验证，不是端到端验证</b>；手机任意场景的总误差尚未直接测量。按各环节误差合成（以 MAPE 近似标准差；前提：非广角镜头、鱼在画面中央、平铺、侧面朝上）：σ_L = √(${pct(lenAuto)}² + ${pct(synRef)}²) = ${pct(sigL)}；σ_lnW = √((b·σ_L)² + σ_res²)，b=${B_EXP}（圆虾虎鱼真值 LWR 拟合）、σ_res=${SIG_RES} → ${sigTot != null ? sigTot.toFixed(3) : "—"}；90% 区间约 <b>${loPct != null ? (loPct * 100).toFixed(0) : "—"}% / +${hiPct != null ? (hiPct * 100).toFixed(0) : "—"}%</b>。若使用广角/鱼眼镜头，还要额外叠加 E4 的系统偏差（原图 +15.6%，1920 主模型 +9.0%），此时上述区间不成立。</li>
          <li><b>已知局限</b>：${lim.length ? lim.map(x => "• " + x).join("<br>") : "广角/鱼眼镜头、鱼体靠近画面边缘、鱼与参照物不共面、浑浊水体、鱼体过小或重叠时，结果不可信"}</li>
        </ul>`;
    }).catch(e => { box.textContent = "结论加载失败：" + e.message; });
  })();

  // ---------- init ----------
  document.getElementById("brand-name").textContent = D.brand;
  document.getElementById("brand-sub").textContent = D.title;
  footNote.textContent = "FishFish · 静态演示原型 · 数据来自真实公开数据与算法输出 · 参照物兜底：ArUco / 银行卡 / 手动两点";
  (async function init() {
    try { sceneData = await (window.FISHFISH_SCENE_READY || Promise.resolve({})); }
    catch (e) { console.warn("scene data", e); sceneData = {}; }
    const scenes = buildScenes();
    buildRefTiers();
    if (scenes.length) loadScene(scenes[0], sceneStrip.querySelector(".scene-card"));
  })();
})();
