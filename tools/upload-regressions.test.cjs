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
  '  globalThis.__audit = { S, analyzeVideo, weightFor, speciesFor, renderSelected, renderSummary, renderGate, recomputeSummary, loadFile, planFrameTimes, computeSummaryFromResults, recomputeEntity, associate };\n  initSpecies();\n})();');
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
    // R5: the frame count follows the time policy, so the assertion uses the
    // actual sampled frame count instead of the old hard-coded 12-frame cap.
    assert.equal(h.S.entities[0].blocked, h.S.sample.length);
    assert(h.S.sample.length > 6, 'R5 scheduler processes more than the old 6-frame minimum for a 2 s clip');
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
    cases.push({ id: 'B07_seek_restores_matching_frame', pass: true, observed: { videoTime: h.video.currentTime, displayTime: h.S.lastFrameT, detTimes: h.S.dets.map(d => d._t) } });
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
  // R5 B08: frame count follows duration, not a hard 12-frame cap
  {
    const h = harness();
    const a = h.planFrameTimes(15), b = h.planFrameTimes(30), c = h.planFrameTimes(60);
    assert(a.times.length <= 240 && b.times.length > 12 && c.times.length > b.times.length,
      'longer videos must be sampled more densely');
    assert(b.times.every(t => t > 0 && t < 30), 'sample times stay inside the clip');
    cases.push({ id: 'B08_time_based_frame_scheduler', pass: true, observed: { s15: a.times.length, s30: b.times.length, s60: c.times.length, policy: a.policy } });
  }
  // R5 B09: a registered fixed-camera profile yields per-entity weight without mm scale
  {
    const h = harness();
    const target = h.target;
    h.get('#uw-domain').value = 'testprofile';
    h.context.FISHFISH_CAPTURE_PROFILES = { testprofile: { id: 'test-profile', validated: true, directWeight: {
      modelVersion: 'test-direct-r5', validated: true, speciesAgnostic: true, inputWidth: 1000, inputHeight: 600, offset: 0, b1: 0, b2: 0, sigmaRes: 0.2,
      species: { [target]: { offset: 0, area: 0, sigmaRes: 0.2 } } } } };
    await h.analyzeVideo();
    const e = h.S.entities[0].result;
    assert.equal(h.S.scale, null, 'no physical scale in this run');
    assert(e.detectionValid, 'detection validity must not depend on scale');
    assert(e.length.status === 'unavailable' && e.length.reason === 'no_physical_scale');
    assert(e.mass.g != null && e.mass.status === 'valid', 'direct weight must still run without mm');
    assert(Math.abs(e.mass.g - 1000) < 1e-6, 'direct regression converts log(kg) to grams');
    cases.push({ id: 'B09_direct_weight_without_physical_scale', pass: true, observed: { mass: e.mass, length: e.length } });
  }
  // R5 B10: an entity keeps the calibration of the observation, even if a
  // later frame has no marker; a missing frame does not erase history
  {
    const h = harness();
    const d1 = fish(100, 100), d2 = fish(105, 100);
    const cal = { id: 'cal-1', revision: 1, mmPerPx: 2, source: 'aruco' };
    d1._blocked = false; d2._blocked = false;
    const tr = { id: 1, entityId: 'E1', firstT: 1, lastT: 2, hits: 5, misses: 0, trackletIds: ['T1'], state: 'confirmed',
      observations: [{ t: 1, d: d1, detValid: true, calibration: cal }, { t: 2, d: d2, detValid: true, calibration: null }], best: { box: d1, score: 1 } };
    h.S.entities = [tr];
    const r = h.recomputeEntity(tr);
    assert.equal(r.length.mm, 200, 'length must be measured with the observation calibration');
    assert.equal(r.length.calibrationRevision, 1);
    assert.equal(r.length.status, 'valid');
    cases.push({ id: 'B10_observation_level_calibration', pass: true, observed: { length: r.length } });
  }
  // R5 B11: duplicate/stale results contribute once
  {
    const h = harness();
    const mk = (id, active) => ({ entityId: id, active, identityStatus: 'confirmed', mass: { g: 10, status: 'valid' } });
    const s = h.computeSummaryFromResults([mk('E1', true), mk('E1', true), mk('E2', true), mk('E3', false)], 5);
    assert.equal(s.entities, 2, 'duplicate ids and inactive entities are filtered');
    assert.equal(s.subtotal, 20);
    assert.equal(s.observedWeightCoverage, 1);
    cases.push({ id: 'B11_summary_unique_active_entities', pass: true, observed: s });
  }
  // R5 B12: two simultaneously visible fish stay two entities
  {
    const h = harness({ detFactory: () => [fish(100, 100), fish(500, 300)] });
    await h.analyzeVideo();
    assert.equal(h.S.entities.length, 2);
    assert(h.S.entities.every(e => e.hits >= 6), 'both tracks persist across the clip');
    cases.push({ id: 'B12_two_simultaneous_fish_two_entities', pass: true, observed: { entities: h.S.entities.length } });
  }
  // R5 B13: model manifest binds bundle version, size and SHA-256
  {
    const crypto = require('node:crypto');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'models', 'model-manifest.json'), 'utf8'));
    assert(manifest.bundleVersion, 'bundle version required');
    for (const [key, m] of Object.entries(manifest.models)) {
      const buf = fs.readFileSync(path.join(root, m.path));
      assert.equal(buf.length, m.byteSize, `${key} byte size`);
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      assert.equal(sha, m.sha256, `${key} sha256`);
    }
    cases.push({ id: 'B13_model_manifest_versions_and_hashes', pass: true, observed: { bundleVersion: manifest.bundleVersion, models: Object.keys(manifest.models) } });
  }
  const out = { commit: 'working-tree', cases, allPassed: cases.every(c => c.pass) };
  const outPath = path.join(__dirname, 'upload-regressions-results.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ allPassed: out.allPassed, cases: out.cases.map(c => c.id) }, null, 2));
})().catch(e => { console.error(e); process.exitCode = 1; });
