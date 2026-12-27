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

const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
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
  '  globalThis.__audit = { S, analyzeVideo, jumpToFish, weightFor, speciesFor, decisionFor, speciesStatusFor, exportPayload, massFor, renderSelected, renderSummary, renderGate, recomputeSummary, loadFile, planFrameTimes, computeSummaryFromResults, recomputeEntity, associate, mergeTrackFragments };\n  initSpecies();\n})();');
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
    id, listeners, value: '', textContent: '', innerHTML: '', style: {}, dataset: {}, options: [], checked: false, width: 0, height: 0,
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(x => x !== fn); },
    appendChild(child) { this.options.push(child); },
    replaceChildren() { this.innerHTML = ''; },
    contains() { return false; },
    setAttribute() {},
    querySelector(selector) { return selector === ".fishResultPlot" ? {scrollTop:0} : null; }, querySelectorAll() { return []; },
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
    console, URLSearchParams, location: { search: '' }, Uint8Array, Uint8ClampedArray, Float32Array, Set, Map, Math, Date, JSON, Object, Array, String, Number, isFinite, Infinity,
    document: { querySelector: get, querySelectorAll: () => [], createElement: tag => makeElement(tag) },
    setTimeout(fn) { queueMicrotask(fn); return 0; }, requestAnimationFrame() {}, matchMedia: () => ({matches:false}),
    lastQuality: null, refCenter: null, detLengthPx: () => 100,
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(lwr, context, { filename: 'lwr-data.js' });
  context.LWR = context.FISHFISH_LWR;
  for (const f of ['species-decision.js', 'entity-ledger.js', 'prediction-interval.js', 'capture-geometry.js', 'fishledger-charts.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), context, { filename: f });
  }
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
    dispatch(id, type, event = {}) { return Promise.all((get(id).listeners[type] || []).map(fn => fn(event))); } };
}

(async () => {
  const cases = [];
  // B01: classifier cold/failed -> explicit error, no classifyDet with null model
  {
    const h = harness({ ensureClassifierResult: false });
    await h.analyzeVideo();
    assert(h.calls.ensureClassifier >= 1, 'ensureClassifier must be called');
    assert.equal(h.calls.classifyDet, 0, 'classifyDet must not run when the classifier failed to load');
    assert.match(h.get('#uw-species-status').textContent, /Species suggestions are unavailable/);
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
    assert.equal(h.get('#uw-entity-badge').textContent, 'Measurement withheld');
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
    const p = h.dispatch('#uw-clear-distance', 'click');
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
    const first = h.S.frames[0], last = h.S.frames.at(-1);
    assert.equal(h.video.currentTime, first.t, 'open on a sampled frame with fish');
    assert.equal(h.S.dets, first.dets, 'initial boxes come from the displayed frame');
    h.get('#uw-scrub').value = String(h.S.frames.length - 1);
    await h.dispatch('#uw-scrub', 'input');
    await new Promise(r => setTimeout(r, 0));
    assert.equal(h.video.currentTime, last.t);
    assert.equal(h.S.dets, last.dets, 'scrubbing uses boxes from the closest actual sample');
    await h.jumpToFish(h.S.entities[0]);
    assert.equal(h.video.currentTime, h.S.entities[0].best.t);
    assert.equal(h.S.dets[h.S.selected], h.S.entities[0].best.box);
    cases.push({ id: 'B07_seek_restores_matching_frame', pass: true, observed: { videoTime: h.video.currentTime, displayTime: h.S.currentFrameTime, detTimes: h.S.dets.map(d => d._t) } });
  }
  // General uploads cannot inherit the global fixed-camera regression. B09 verifies grams on a validated profile.
  {
    const h = harness();
    h.context.FISHFISH_DIRECT_WEIGHT = { modelVersion: 'test-direct', domain: 'test', offset: 0, b1: 0, b2: 0, sigmaRes: 0.2,
      species: { 'Trachurus trachurus': { zh: '竹荚鱼', offset: 0, area: 0, sigmaRes: 0.2, status: 'valid' } } };
    const d = fish(); d._m = { lenPx: 100, lenMm: null }; d._sp = { name: 'Trachurus trachurus', prob: 0.9, accepted: true, top: [] };
    h.S.kind = 'image'; h.S.dets = [d]; h.S.selected = 0;
    const w = h.weightFor(d);
    assert.equal(w, null, 'a general upload has no matching direct-weight profile');
    assert.equal(h.exportPayload().entities[0].measurement.weightG, null);
    cases.push({ id: 'general_upload_ignores_fixed_camera_weight', pass: true, observed: w });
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
    const brief = h.planFrameTimes(0.05), long = h.planFrameTimes(600);
    assert(a.times.length <= 240 && b.times.length > 12 && c.times.length > b.times.length,
      'longer videos must be sampled more densely');
    assert(b.times.every(t => t > 0 && t < 30), 'sample times stay inside the clip');
    assert.equal(brief.times.length, 2);
    assert(brief.times.every(t => t > 0 && t < 0.05));
    assert.equal(long.times.length, 240);
    assert(long.times[0] < 2 && long.times.at(-1) > 598);
    cases.push({ id: 'B08_time_based_frame_scheduler', pass: true, observed: { s15: a.times.length, s30: b.times.length, s60: c.times.length, brief: brief.times, longEnd: long.times.at(-1), policy: a.policy } });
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
    // Phase 1 semantics: a confirmed fish that has left the frame stays in the
    // historical individual set. Duplicate ids still count once.
    assert.equal(s.entities, 3, 'duplicate ids are filtered; confirmed departed entities are kept');
    assert.equal(s.subtotal, 30);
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
  // ---------------------------------------------------------------------
  // Phase 1 checks: one species decision entry (A)
  // ---------------------------------------------------------------------
  {
    const h = harness();
    const d = fish(); d._m = { lenPx: 100, lenMm: 200 }; d._domain = 'fishvis';
    d._fishvis = { name: 'Gadus morhua', commonName: 'Atlantic cod', prob: 0.99, accepted: true, threshold: 0.9, modelVersion: 'fishvis-test' };
    d._sp = { name: 'Unsupported general class', prob: 0.91, accepted: false, top: [{ name: 'Unsupported general class', prob: 0.91 }] };
    h.get('#uw-domain').value = 'fishvis';
    h.S.kind = 'image'; h.S.dets = [d]; h.S.selected = 0; h.S.scale = { mmPerPx: 2, source: 'manual' };
    h.recomputeSummary(); h.renderSelected();
    const sp = h.speciesFor(d);
    const out = h.exportPayload();
    const status = h.speciesStatusFor([d], 'The FishVIS model');
    const detail = h.get('#uw-entity').innerHTML;
    const expEnt = out.entities[0];
    assert.equal(sp.name, 'Gadus morhua', 'FishVIS accepted result must win over a rejected general result');
    assert.equal(sp.accepted, true);
    assert.equal(expEnt.speciesDecision.accepted, true, 'export must use the same decision');
    assert.equal(out.summary.acceptedSpecies, 1);
    assert.match(status, /accepted 1 of 1/, 'status bar must count the accepted FishVIS entity');
    assert.equal(expEnt.speciesDecision.source, 'fishvis_head', 'export must preserve the FishVIS source');
    assert.match(detail, /Gadus morhua.*Model suggestion passed checks/, 'detail panel must show the accepted FishVIS species');
    cases.push({ id: 'P1A_unified_species_decision_fishvis_wins', pass: true, observed: { status, source: sp.decision.source, exportAccepted: expEnt.speciesDecision.accepted } });
  }
  // ---------------------------------------------------------------------
  // Phase 1 checks: identity / weight ledger semantics (B)
  // ---------------------------------------------------------------------
  {
    const h = harness();
    const tent = h.computeSummaryFromResults([{ entityId: 'E1', identityStatus: 'tentative', mass: { g: 100, status: 'valid', reasons: [] } }], 5);
    assert.equal(tent.tentativeEstimateCount, 1);
    assert.equal(tent.validWeightCount, 0);
    assert.equal(tent.validSubtotalG, null, 'tentative estimate must not enter the formal subtotal');
    assert.equal(tent.completeTotalG, null, 'tentative estimate must not create a complete batch total');
    cases.push({ id: 'P1B_tentative_estimate_not_in_formal_total', pass: true, observed: { validSubtotal: tent.validSubtotalG, tentative: tent.tentativeEstimates, complete: tent.completeTotalG } });
  }
  {
    const h = harness();
    const s = h.computeSummaryFromResults([
      { entityId: 'E1', identityStatus: 'confirmed', mass: { g: 100, status: 'valid', reasons: [] } },
      { entityId: 'E2', identityStatus: 'confirmed', mass: { g: 50, status: 'experimental', reasons: ['profile_not_validated'] } },
      { entityId: 'E3', identityStatus: 'confirmed', mass: { g: null, status: 'unavailable', reasons: ['species_not_accepted'] } }
    ], 10, false, { analysisComplete: true });
    assert.equal(s.validWeightCount, 1);
    assert.equal(s.experimentalWeightCount, 1);
    assert.equal(s.pendingWeightCount, 1);
    assert.equal(s.validSubtotalG, 100);
    assert.equal(s.experimentalSubtotalG, 50);
    assert.equal(s.completeTotalG, null, 'experimental and pending entities block a complete total');
    assert(s.completeReasons.includes('experimental_weights_excluded'));
    cases.push({ id: 'P1B_experimental_separate_from_valid', pass: true, observed: s });
  }
  {
    const h = harness();
    const led = h.context.FishEntityLedger;
    const target = { id: 1, observations: [{ t: 1.0 }, { t: 1.5 }], trackletIds: ['T1'], hits: 2 };
    const frag = { id: 2, observations: [{ t: 1.0 }, { t: 2.0 }], trackletIds: ['T2'], hits: 2 };
    led.mergeObservations(target, frag);
    assert.equal(target.observations.length, 3, 'duplicate time is merged once, new observation is appended');
    assert.deepEqual(target.trackletIds.sort(), ['T1', 'T2']);
    const s = h.computeSummaryFromResults([
      { entityId: 'E1', identityStatus: 'confirmed', mass: { g: 120, status: 'valid' } },
      { entityId: 'E2', identityStatus: 'confirmed', superseded: true, supersededBy: 'E1', mass: { g: 300, status: 'valid' } }
    ], 5, false, { analysisComplete: true });
    assert.equal(s.observedEntityCount, 1, 'superseded tracklet is not a second individual');
    assert.equal(s.excludedTrackletCount, 1);
    assert.equal(s.validSubtotalG, 120, 'only the merged identity weight is summed');
    cases.push({ id: 'P1B_merge_tracklets_single_identity', pass: true, observed: { mergedObservations: target.observations.length, summary: s } });
  }
  {
    const h = harness();
    const s = h.computeSummaryFromResults([
      { entityId: 'E1', identityStatus: 'confirmed', active: false, mass: { g: 10, status: 'valid' } }
    ], 5, false, { analysisComplete: true });
    assert.equal(s.observedEntityCount, 1, 'a confirmed fish that left the frame stays in the historical set');
    assert.equal(s.validSubtotalG, 10);
    cases.push({ id: 'P1B_confirmed_departed_entity_retained', pass: true, observed: s });
  }
  {
    const h = harness();
    const s = h.computeSummaryFromResults([{ entityId: 'E1', identityStatus: 'confirmed', mass: { g: 0, status: 'valid' } }], 5, false, { analysisComplete: true });
    assert.equal(s.validSubtotalG, 0, 'numeric zero is a real weight, not missing');
    assert.equal(s.completeTotalG, 0);
    cases.push({ id: 'P1B_zero_weight_is_preserved', pass: true, observed: { subtotal: s.validSubtotalG, complete: s.completeTotalG } });
  }
  // ---------------------------------------------------------------------
  // Phase 1 checks: capture geometry and resolution-invariant scale (C)
  // ---------------------------------------------------------------------
  {
    const h = harness();
    const G = h.context.FishCaptureGeometry;
    const prof = { profileId: 'test-profile', referenceWidth: 678, referenceHeight: 542 };
    const lm = { mm_per_feret_px: 1.573971825003355, modelVersion: 'test-length' };
    const a = G.lengthMm(prof, lm, 100, 678, 542);
    const b = G.lengthMm(prof, lm, 200, 1356, 1084);
    assert(Math.abs(a - b) < 1e-9, 'same field at 1x and 2x resolution must give the same millimetres');
    const nonUniform = G.lengthMm(prof, lm, 200, 1356, 542);
    assert.equal(nonUniform, null, 'non-uniform rescaling requires an explicit rectification');
    const p2 = { profileId: 'crop', referenceWidth: null, referenceHeight: null, cropDefinition: { x: 10, y: 20 } };
    const mp = G.mapPoint(p2, 110, 120, null); assert(Math.abs(mp[0] - 100) < 1e-9 && Math.abs(mp[1] - 100) < 1e-9);
    const k1 = G.bindingKey(prof, { id: 'cal-1', revision: 1, source: 'aruco' }, 'len-v1');
    const k2 = G.bindingKey(prof, { id: 'cal-1', revision: 2, source: 'aruco' }, 'len-v1');
    assert.notEqual(k1, k2, 'a calibration revision invalidates derived values');
    cases.push({ id: 'P1C_resolution_invariant_scale', pass: true, observed: { oneX: a, twoX: b, nonUniform, bindingChanged: true } });
  }
  // ---------------------------------------------------------------------
  // Phase 1 checks: prediction intervals follow the declared method (D)
  // ---------------------------------------------------------------------
  {
    const h = harness();
    const I = h.context.FishPredictionInterval;
    const g = I.build(100, { method: 'gaussian_log', sigma: 0.1, nominalCoverage: 0.9, calibrationSplit: 'val', modelVersion: 'm1', calibrationVersion: 'c1' });
    const sc = I.build(100, { method: 'split_conformal', q: 0.43, nominalCoverage: 0.9, calibrationSplit: 'val', modelVersion: 'm1', calibrationVersion: 'c1' });
    assert(Math.abs(g.lower - 100 * Math.exp(-1.6448536 * 0.1)) < 0.01);
    assert(Math.abs(sc.lower - 100 * Math.exp(-0.43)) < 1e-9);
    assert.equal(sc.method, 'split_conformal');
    assert.equal(sc.calibrationSplit, 'val');
    assert.equal(sc.modelVersion, 'm1');
    assert(Math.abs(I.zFor(0.975) - 1.959964) < 1e-4);
    assert.equal(I.build(100, { method: 'none' }), null);
    cases.push({ id: 'P1D_interval_methods_and_metadata', pass: true, observed: { gaussian: g, conformal: sc, z975: I.zFor(0.975) } });
  }
  // ---------------------------------------------------------------------
  // Phase 1 checks: evidence times come from the observations used (E)
  // ---------------------------------------------------------------------
  {
    const h = harness({ detFactory: t => [t < 1 ? fish(1, 100) : fish(100, 100)] });
    await h.analyzeVideo();
    const e = h.S.entities.map(t => t.result).find(r => r.detectionValid);
    const ev = e.evidence;
    assert(h.S.entities.map(t => t.result).some(r => (r.evidence.rejectedFrames || []).length > 0), 'edge-blocked frames are recorded with a reason');
    assert(ev.validFrameTimes.length > 0);
    assert(ev.bestFrameTime != null);
    assert(ev.validFrameTimes.includes(ev.bestFrameTime), 'bestFrameTime must be a real analysed frame time');
    assert.notEqual(ev.bestFrameTime, e.lastSeenSec, 'bestFrameTime must not be replaced by lastSeenSec');
    const out = h.exportPayload();
    const expE = out.entities.find(x => x.entityId === e.entityId);
    assert.equal(expE.bestFrameTime, ev.bestFrameTime);
    assert.equal(JSON.stringify(expE.validFrameTimes), JSON.stringify(ev.validFrameTimes));
    assert(out.entities.some(x => x.rejectedFrames.length > 0));
    cases.push({ id: 'P1E_evidence_times_real', pass: true, observed: { best: ev.bestFrameTime, valid: ev.validFrameTimes, rejected: ev.rejectedFrames.length } });
  }
  {
    const h = harness();
    h.video.currentTime = 1.5;
    await h.dispatch('#uw-detect', 'click');
    const e = h.S.entities[0].result;
    assert.equal(h.S.run.timeOffsetSec, 0);
    assert.equal(e.evidence.timeOffsetSec, 0);
    assert(h.S.run.analysisComplete, 'Analyze from mid-video covers the whole batch');
    assert.equal(h.S.run.rangeSec[0], 0);
    assert.equal(h.S.run.rangeSec[1], 2);
    assert(h.S.frames[0].t < 0.25 && h.S.frames.at(-1).t > 1.75);
    cases.push({ id: 'P1E_analyze_from_mid_video_covers_whole_clip', pass: true, observed: { offset: e.evidence.timeOffsetSec, complete: h.S.run.analysisComplete } });
  }
  // ---------------------------------------------------------------------
  // Phase 1 checks: model / class / support matrix versions (F)
  // ---------------------------------------------------------------------
  {
    const mctx = {}; mctx.window = mctx; vm.createContext(mctx);
    for (const f of ['lwr-data.js', 'direct-weight-data.js', 'fdwe-heads.js', 'fishvis-heads.js', 'fishvis-length.js', 'fishvis-cod-rechecker.js', 'species-support.js']) {
      vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), mctx, { filename: f });
    }
    const H = mctx.FISHFISH_FISHVIS_HEAD, C = mctx.FISHFISH_COD_RECHECKER, S = mctx.FISHFISH_SPECIES_SUPPORT;
    assert.equal(H.classes.length, H.coef.length);
    assert.equal(H.classes.length, H.bias.length);
    assert.equal(H.classes.length, H.classThresholds.length);
    assert(H.coef.every(row => row.length === H.featureDimension));
    assert.equal(JSON.stringify(Object.keys(H.sci).sort()), JSON.stringify(H.classes.slice().sort()));
    assert.equal(C.coef.length, H.featureDimension);
    assert.equal(C.mean.length, H.featureDimension);
    assert.equal(C.scale.length, H.featureDimension);
    assert.equal(JSON.stringify(S.fishvisDomain.classes), JSON.stringify(H.classes), 'UI species list must equal the deployed head class order');
    assert.equal(JSON.stringify(S.fishvisDomain.scientificNames), JSON.stringify(H.classes.map(c => H.sci[c])));
    assert.equal(S.fishvisDomain.model, H.modelVersion);
    assert.equal(S.generatedFrom.classCount, H.classes.length);
    const z = new Array(H.classes.length);
    for (let k = 0; k < z.length; k++) { let v = H.bias[k]; for (let j = 0; j < H.featureDimension; j++) v += H.coef[k][j] * 0.01; z[k] = v; }
    const mx = Math.max(...z), ex = z.map(v => Math.exp(v - mx)), sum = ex.reduce((a, b) => a + b, 0);
    assert(Math.abs(sum / sum - 1) < 1e-12);
    const txt = fs.readFileSync(path.join(root, 'species-support.js'), 'utf8');
    assert(txt.includes('欧洲') || txt.includes('鱼'), 'UTF-8 labels must survive generation');
    cases.push({ id: 'P1F_model_class_support_consistency', pass: true, observed: { classes: H.classes.length, featureDimension: H.featureDimension, head: H.modelVersion, cod: C.modelVersion } });
  }

  const out = { commit: 'working-tree', cases, allPassed: cases.every(c => c.pass) };
  const outPath = process.env.FISHLEDGER_UPLOAD_REGRESSIONS_OUT || path.join(__dirname, 'upload-regressions-results.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ allPassed: out.allPassed, cases: out.cases.map(c => c.id) }, null, 2));
})().catch(e => { console.error(e); process.exitCode = 1; });
