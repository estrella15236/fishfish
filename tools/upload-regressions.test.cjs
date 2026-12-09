/*
 * Regression tests for the new upload workbench. The detector/measurement/
 * classifier adapters are controlled stubs; the real source's orchestration,
 * quality function, species decision, state invalidation and aggregation run
 * unchanged. These tests assert the CORRECT behaviour (B01-B07 fixed).
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', 'site');
const frontend = fs.readFileSync(path.join(root, 'upload-workbench.js'), 'utf8');
const core = fs.readFileSync(path.join(root, 'upload-infer.js'), 'utf8');
const lwr = fs.readFileSync(path.join(root, 'lwr-data.js'), 'utf8');
function between(source, start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + start.length);
  assert(i >= 0 && j > i, `Cannot find section: ${start}`);
  return source.slice(i, j);
}
const qualitySource = between(core, '  function qualityChecksFor(', '  function qualityChecks(d,');
const iouSource = between(core, '  function boxIoU(', '  function quantile(');
const decisionSource = between(core, '  function speciesDecision(', '  async function analyzeVideo(');
const exposed = frontend.replace(/\r\n/g, '\n').replace('  initSpecies();\n})();',
  '  globalThis.__audit = { S, analyzeVideo, weightFor, speciesFor, renderSelected, renderSummary, renderGate, recomputeSummary, loadFile };\n  initSpecies();\n})();');
assert(exposed.includes('globalThis.__audit'), 'instrumentation anchor must match exactly');

function makeCtx() {
  return {
    clearRect() {}, drawImage() {}, save() {}, restore() {}, setLineDash() {}, strokeRect() {},
    fillRect() {}, fillText() {}, beginPath() {}, arc() {}, fill() {}, moveTo() {}, lineTo() {}, stroke() {}, closePath() {},
    measureText(t) { return { width: String(t).length * 7 }; },
    getImageData() { return { data: new Uint8ClampedArray(4) }; },
  };
}
function makeElement(id) {
  const listeners = {};
  const el = {
    id, listeners, value: '', textContent: '', innerHTML: '', style: {}, options: [], checked: false, width: 0, height: 0,
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(x => x !== fn); },
    appendChild(child) { this.options.push(child); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 600 }; },
    getContext() { return (this._ctx ||= makeCtx()); },
    pause() {}, play() { return Promise.resolve(); }, load() {}, removeAttribute() {},
  };
  return el;
}
function fish(x1 = 100, y1 = 100) {
  const bw = 20, bh = 10, mask = new Uint8Array(bw * bh);
  for (let y = 1; y < bh - 1; y++) for (let x = 1; x < bw - 1; x++) mask[y * bw + x] = 1;
  return { x1, y1, x2: x1 + 100, y2: y1 + 50, bw, bh, mask, pxPerProto: 1, score: 0.95 };
}
function harness({ classifierLoaded = true, ensureClassifierResult = true, detFactory = () => [fish(), fish(400, 100)] } = {}) {
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  const canvas = get('#upload-canvas'); canvas.width = 1000; canvas.height = 600;
  const video = get('#upload-video'); video.currentTime = 0; video.duration = 2; video.readyState = 2; video.paused = true;
  get('#uw-scale-mode').value = 'none';
  const calls = { ensureModels: 0, ensureClassifier: 0, classifyDet: 0, qualityIndices: [], classificationWithLoadedModel: [], classifyOnCanvas: 0 };
  const context = {
    console, Uint8Array, Uint8ClampedArray, Float32Array, Set, Map, Math, Date, JSON, Object, Array, String, Number, isFinite, Infinity,
    document: { querySelector: get, createElement: tag => makeElement(tag) },
    setTimeout(fn) { queueMicrotask(fn); return 0; }, requestAnimationFrame() {},
    lastQuality: null, refCenter: null, detLengthPx: () => 100,
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(lwr, context, { filename: 'lwr-data.js' });
  context.LWR = context.FISHFISH_LWR;
  vm.runInContext(iouSource + qualitySource + decisionSource, context, { filename: 'core-exact-functions.js' });
  const target = context.FISHFISH_LWR[0].sci;
  context.FishCore = {
    async ensureModels() { calls.ensureModels++; return true; },
    async ensureClassifier() { calls.ensureClassifier++; classifierLoaded = ensureClassifierResult; return ensureClassifierResult; },
    pipelineStatus() { return { detector: true, classifier: classifierLoaded, classifierError: ensureClassifierResult ? null : 'stub-classifier-load-error', modelError: null }; },
    async detectOnCanvas() { calls.classifyOnCanvas++; return detFactory(video.currentTime); },
    async detectBoxesOnCanvas() { calls.classifyOnCanvas++; return detFactory(video.currentTime); },
    measure(d, scale) { return { lenPx: 100, lenMm: scale ? 100 * scale.mmPerPx : null }; },
    qualityChecksFor(d, idx, dets, W, H) {
      calls.qualityIndices.push(idx);
      return context.qualityChecksFor(d, idx, dets, W, H);
    },
    async classifyCrop(cv, box) {
      calls.classifyDet++; calls.classificationWithLoadedModel.push(classifierLoaded);
      return classifierLoaded ? [{ name: target, prob: 0.9 }, { name: 'Other', prob: 0.05 }] : null;
    },
    async classifyDet(d) { return this.classifyCrop(canvas, d); },
    speciesDecision: context.speciesDecision,
    fishGeometry(d) { return { useMid: false, mid: { len: 100 }, feret: { len: 100, a: [0, 0], b: [100, 0] } }; },
  };
  vm.runInContext(exposed, context, { filename: 'upload-workbench.js' });
  context.__audit.S.kind = 'video'; context.__audit.S.file = { name: 'controlled-stub-video.mp4', type: 'video/mp4' };
  return { ...context.__audit, context, calls, get, video, target,
    dispatch(id, type) { for (const fn of get(id).listeners[type] || []) fn({}); } };
}

(async () => {
  const cases = [];
  // B01: classifier cold/failed -> explicit error, no classifyDet with null model
  {
    const h = harness({ ensureClassifierResult: false });
    await h.analyzeVideo();
    assert(h.calls.ensureClassifier >= 1, 'ensureClassifier must be called');
    assert.equal(h.calls.classifyDet, 0, 'classifyDet must not run when the classifier failed to load');
    assert.match(h.get('#uw-status').textContent, /分类模型不可用/);
    cases.push({ id: 'B01_pipeline_loads_and_reports_classifier_failure', pass: true, observed: { ensureClassifier: h.calls.ensureClassifier, classifyDet: h.calls.classifyDet, status: h.get('#uw-status').textContent } });
  }
  // B02: actual index passed; second fish not blocked by self-overlap
  {
    const h = harness({ detFactory: () => [fish(), fish(400, 100)] });
    await h.analyzeVideo();
    assert(h.calls.qualityIndices.includes(1), 'second detection must receive index 1');
    assert(h.calls.qualityIndices.filter(x => x === 0).length >= 1);
    assert.equal(h.S.entities.filter(e => e.blocked > 0).length, 0, 'non-overlapping fish must not be blocked');
    cases.push({ id: 'B02_quality_check_uses_actual_index', pass: true, observed: { qualityIndices: h.calls.qualityIndices.slice(0, 8), entities: h.S.entities.length } });
  }
  // B03: blocked single fish has no weight and is not COMPLETE
  {
    const h = harness();
    const d = fish(); d._blocked = true; d._m = { lenPx: 100, lenMm: 200 }; d._sp = { name: h.target, prob: 0.9, accepted: true, top: [] };
    d._q = [{ level: 'block', text: 'Controlled blocked object' }];
    h.S.kind = 'image'; h.S.dets = [d]; h.S.selected = 0; h.S.scale = { mmPerPx: 2 };
    const w = h.weightFor(d); h.recomputeSummary(); h.renderSelected(); h.renderSummary();
    assert.equal(w, null, 'blocked detection must not have a weight');
    assert.equal(h.get('#uw-entity-badge').textContent, 'BLOCKED');
    assert.equal(h.S.summary.weighed, 0);
    assert.equal(h.S.summary.complete, null);
    cases.push({ id: 'B03_blocked_measurement_has_no_weight', pass: true, observed: { weight: w, badge: h.get('#uw-entity-badge').textContent, summary: h.S.summary } });
  }
  // B04: six blocked frames -> no measurements retained, pending entity, no total
  {
    const h = harness({ detFactory: () => [fish(1, 200)] });
    h.get('#uw-scale-mode').value = 'manual'; h.S.scale = { mmPerPx: 2 };
    await h.analyzeVideo();
    assert.equal(h.S.entities.length, 1);
    assert.equal(h.S.entities[0].blocked, 6);
    assert.equal(h.S.entities[0].mms.length, 0, 'blocked measurements must not enter track estimates');
    assert.equal(h.S.summary.weighed, 0);
    assert.equal(h.S.summary.pending, 1);
    assert.equal(h.S.summary.subtotal, null);
    assert.equal(h.S.summary.complete, null);
    cases.push({ id: 'B04_all_blocked_frames_not_aggregated', pass: true, observed: { blocked: h.S.entities[0].blocked, mms: h.S.entities[0].mms, summary: h.S.summary } });
  }
  // B05: scale removal invalidates cached lengths, weights and totals
  {
    const h = harness();
    const d = fish(); d._m = { lenPx: 100, lenMm: 200 }; d._sp = { name: h.target, prob: 0.9, accepted: true, top: [] };
    h.S.kind = 'image'; h.S.dets = [d]; h.S.selected = 0; h.S.scale = { mmPerPx: 2, source: 'manual' };
    h.recomputeSummary(); const before = h.S.summary.subtotal;
    h.get('#uw-scale-mode').value = 'none';
    const p = h.dispatch('#uw-scale-mode', 'change');
    await Promise.resolve(p); await new Promise(r => setTimeout(r, 0));
    const after = h.weightFor(d);
    assert.equal(h.S.scale, null);
    assert.equal(d._m.lenMm, null, 'stale length must be invalidated');
    assert.equal(h.S.summary.complete, null);
    assert.equal(after, null);
    cases.push({ id: 'B05_scale_revision_invalidates_derived_values', pass: true, observed: { before, scaleAfter: h.S.scale, lengthAfter: d._m.lenMm, summary: h.S.summary } });
  }
  // B06: manual species correction updates the entity and the total
  {
    const h = harness();
    const d = fish(); d._m = { lenPx: 100, lenMm: 200 }; d._sp = { name: h.target, prob: 0.9, accepted: true, top: [] };
    h.S.kind = 'image'; h.S.dets = [d]; h.S.selected = 0; h.S.scale = { mmPerPx: 2 };
    h.recomputeSummary(); const before = h.S.summary.subtotal;
    const replacement = h.context.FISHFISH_LWR.find(x => x.sci !== h.target && Math.abs(x.a * Math.pow(20, x.b) - before) > 0.01);
    h.get('#uw-species').value = replacement.sci; h.dispatch('#uw-species', 'change');
    const after = h.weightFor(d);
    assert.notEqual(after.W, before);
    assert(Math.abs(h.S.summary.subtotal - after.W) < 1e-6, 'summary must equal the current entity result');
    assert.equal(h.S.summary.complete, after.W);
    cases.push({ id: 'B06_manual_species_recomputes_total', pass: true, observed: { oldWeight: before, changedWeight: after.W, summary: h.S.summary, replacement: replacement.sci } });
  }
  // B07: classification must not leave the video/overlay on a different frame
  {
    const h = harness({ detFactory: t => [{ ...fish(100 + t * 10, 100), sampledAt: t, score: t < 1 ? 1 : 0.5 }] });
    await h.analyzeVideo();
    const last = h.S.frames[h.S.frames.length - 1];
    assert(Math.abs(h.video.currentTime - last.t) < 1e-6, 'video must be restored to the displayed analysis frame');
    assert(h.S.dets.every(d => Math.abs(d._t - last.t) < 1e-6), 'displayed boxes must come from the displayed frame');
    cases.push({ id: 'B07_seek_restores_matching_frame', pass: true, observed: { videoTime: h.video.currentTime, displayTime: h.S.display.t, detTimes: h.S.dets.map(d => d._t) } });
  }
  // Direct fixed-camera model: grams and experimental status (not silently complete)
  {
    const h = harness();
    h.context.FISHFISH_DIRECT_WEIGHT = { modelVersion: 'test-direct', domain: 'test', offset: 0, b1: 0, b2: 0, sigmaRes: 0.2,
      species: { 'Trachurus trachurus': { zh: '竹荚鱼', offset: 0, area: 0, sigmaRes: 0.2, status: 'valid' } } };
    const d = fish(); d._m = { lenPx: 100, lenMm: null }; d._sp = { name: 'Trachurus trachurus', prob: 0.9, accepted: true, top: [] };
    h.S.kind = 'image'; h.S.dets = [d]; h.S.selected = 0;
    const w = h.weightFor(d);
    assert(w && Math.abs(w.W - 1000) < 1e-6, 'direct model must convert log(kg) to grams');
    assert.equal(w.status, 'experimental', 'direct model on a general upload is experimental');
    cases.push({ id: 'direct_weight_grams_and_experimental', pass: true, observed: w });
  }
  // Species acceptance is independent of LWR availability
  {
    const h = harness();
    h.context.FISHFISH_SPECIES_SUPPORT = { entries: { 'Trachurus trachurus': { autoAccept: true, minProb: 0.05, minMargin: 1.7 } } };
    const sp = h.context.speciesDecision([{ name: 'Trachurus trachurus', prob: 0.9 }, { name: 'Other', prob: 0.01 }]);
    assert.equal(sp.accepted, true);
    assert.equal(sp.supported, false);
    cases.push({ id: 'species_acceptance_independent_of_lwr', pass: true, observed: sp });
  }
  const out = { commit: 'working-tree', cases, allPassed: cases.every(c => c.pass) };
  const outPath = path.join(__dirname, 'upload-regressions-results.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ allPassed: out.allPassed, cases: out.cases.map(c => c.id) }, null, 2));
})().catch(e => { console.error(e); process.exitCode = 1; });
