/* Homepage FDWE live demo.
 *
 * Runs the same real detector/classifier as the upload page on the currently
 * displayed FDWE image, then applies the linear species/weight heads that were
 * fitted on the official FDWE train+val split. Ground-truth weights are copied
 * only after inference and only for display/scoring; they never enter the
 * detector, classifier or regression inputs.
 */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);

  function softmax(a) {
    let m = -Infinity; for (const v of a) if (v > m) m = v;
    let s = 0; const e = new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) { e[i] = Math.exp(a[i] - m); s += e[i]; }
    for (let i = 0; i < a.length; i++) e[i] /= s;
    return e;
  }

  function speciesFromLogits(logits, heads) {
    const C = heads.speciesHead.coef, b = heads.speciesHead.bias;
    const z = new Float64Array(C.length);
    for (let k = 0; k < C.length; k++) {
      let s = b[k];
      const row = C[k];
      for (let j = 0; j < row.length; j++) s += row[j] * logits[j];
      z[k] = s;
    }
    const p = softmax(z);
    let best = 0; for (let k = 1; k < p.length; k++) if (p[k] > p[best]) best = k;
    return { cls: best, prob: p[best], probs: Array.from(p) };
  }

  function weightFromLogits(logits, w1280, h1280, heads) {
    const coef = heads.weightHead.coef, geo = [Math.log(w1280), Math.log(h1280), Math.log(w1280 * h1280)];
    let z = heads.weightHead.bias;
    for (let j = 0; j < logits.length; j++) z += coef[j] * logits[j];
    for (let j = 0; j < 3; j++) z += coef[logits.length + j] * geo[j];
    const W = Math.exp(z) * 1000.0; // heads predict log(kg); site displays grams
    const sig = (heads.interval && heads.interval.q90Log != null) ? heads.interval.q90Log : (heads.weightHead.sigmaLog || 0.22);
    return { W, lo: W * Math.exp(-1.645 * sig), hi: W * Math.exp(1.645 * sig) };
  }

  function iouBox(a, b) {
    const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]);
    const x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const ua = (a[2] - a[0]) * (a[3] - a[1]), ub = (b[2] - b[0]) * (b[3] - b[1]);
    return inter / (ua + ub - inter + 1e-9);
  }

  function setStatus(msg) {
    const el = $("#fdweLiveStatus"); if (el) { el.classList.remove("hidden"); el.textContent = msg; }
  }

  async function analyzeCurrent() {
    const wb = window.FishWorkbench;
    if (!wb) throw new Error("workbench 未就绪");
    const state = wb.state;
    if (!state || !state.scene || state.scene.id !== "fdwe") throw new Error("当前不是 FDWE 场景");
    if (!window.FishCore) throw new Error("FishCore 未加载");
    if (!window.FISHFISH_FDWE_HEADS) throw new Error("FDWE 线性头未加载");
    const heads = window.FISHFISH_FDWE_HEADS;
    const idx = state.idx;
    const rec = state.data.images[idx];
    if (!rec) throw new Error("当前图无数据");

    setStatus("加载 Fishial 检测/分类模型（首次约 45–100 MB，之后走缓存）…");
    await window.FishCore.ensureModels();
    const st = window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus() : {};
    if (!st.detector && !st.classifier) throw new Error("检测/分类模型加载失败：" + (st.modelError || st.classifierError || "未知错误"));
    setStatus("加载 Fishial v9.2 分类器…");
    const clsOk = await window.FishCore.ensureClassifier();
    const st2 = window.FishCore.pipelineStatus ? window.FishCore.pipelineStatus() : {};
    if (!clsOk) throw new Error("分类器加载失败：" + (st2.classifierError || "未知错误"));

    // The site asset is 900×900; the FDWE heads were fitted with 1280 px boxes.
    const img = new Image();
    img.src = rec.src;
    await new Promise((res, rej) => { if (img.complete && img.naturalWidth) return res(); img.onload = res; img.onerror = () => rej(new Error("图片加载失败：" + rec.src)); });
    const cv = document.createElement("canvas"); cv.width = img.naturalWidth || 900; cv.height = img.naturalHeight || 900;
    cv.getContext("2d", { willReadFrequently: true }).drawImage(img, 0, 0, cv.width, cv.height);
    const sx = 1280 / cv.width, sy = 1280 / cv.height;

    setStatus("检测当前图…");
    const dets = await window.FishCore.detectBoxesOnCanvas(cv);
    const prior = rec.fishes || [];
    const out = [];
    for (let i = 0; i < dets.length; i++) {
      const d = dets[i];
      setStatus(`分类/估重 ${i + 1}/${dets.length}…`);
      const logits = await window.FishCore.classifyLogits(cv, d);
      if (!logits) continue;
      const sp = speciesFromLogits(logits, heads);
      const bw = (d.x2 - d.x1) * sx, bh = (d.y2 - d.y1) * sy;
      const wt = weightFromLogits(logits, bw, bh, heads);
      // Copy truth only for scoring, matched after the prediction is made.
      let truth = null, truthSp = null, bestIou = 0;
      for (const p of prior) {
        const pb = [p.bbox[0], p.bbox[1], p.bbox[0] + p.bbox[2], p.bbox[1] + p.bbox[3]];
        const v = iouBox([d.x1 / cv.width, d.y1 / cv.height, d.x2 / cv.width, d.y2 / cv.height], pb);
        if (v > bestIou) { bestIou = v; truth = p.trueW != null ? p.trueW : null; truthSp = p.trueSpecies || null; }
      }
      if (bestIou < 0.5) { truth = null; truthSp = null; }
      out.push({
        bbox: [d.x1 / cv.width, d.y1 / cv.height, (d.x2 - d.x1) / cv.width, (d.y2 - d.y1) / cv.height],
        score: d.score, species: heads.speciesNames[sp.cls], speciesZh: heads.speciesZh[sp.cls],
        speciesProb: sp.prob, speciesAccepted: sp.prob >= ((heads.acceptThreshold != null) ? heads.acceptThreshold : 0.8),
        estW: wt.W, lo: wt.lo, hi: wt.hi, trueW: truth, trueSpecies: truthSp,
        iou: truth != null ? bestIou : null, lenPx: Math.hypot(d.x2 - d.x1, d.y2 - d.y1), areaPx: (d.x2 - d.x1) * (d.y2 - d.y1),
        model: heads.modelVersion + " · live"
      });
    }
    rec.fishes = out;
    rec.live = true;
    rec.liveAt = new Date().toISOString();
    wb.renderAll();
    const errs = out.filter(f => f.trueW > 0).map(f => Math.abs(f.estW - f.trueW) / f.trueW);
    const mape = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null;
    setStatus(`实时完成：${out.length} 尾，自动接受 ${out.filter(f => f.speciesAccepted).length} 尾；逐鱼 MAPE（有实称匹配）${mape == null ? "—" : (mape * 100).toFixed(1) + "%"}。真值只在预测后用于评分。`);
    return out;
  }

  window.FDWE_LIVE = { analyzeCurrent };
})();
