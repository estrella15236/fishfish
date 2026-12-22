// Run against the local FishLedger site: node tools/build-length-ranges.cjs
// Pass --report-only to print the additions and provenance without writing the cache.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');

const root = path.resolve(__dirname, '..');
const cache = path.join(root, 'assets/video-examples/conveyor.json');
const clip = 'assets/demo-videos/fishvis-multispecies-10s.mp4';
const base = new URL(process.env.FISHLEDGER_BASE || 'http://127.0.0.1:8200/fishfish/');
const maxExtras = 4;
const reportOnly = process.argv.includes('--report-only');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const json = value => JSON.stringify(value) + '\n';
const positive = value => Number.isFinite(value) && value > 0;

function originalFields(record) {
  const original = structuredClone(record);
  delete original.run.lengthRangeSource;
  for (const track of original.tracks) delete track.lengthRangeObservations;
  return original;
}

async function measureAt(page, observation, frame, profile) {
  return page.evaluate(async ({ observation, frame, profile }) => {
    const { t, frameWidth: width, frameHeight: height } = observation;
    const video = document.querySelector('#upload-video');
    if (video.seeking || video.readyState < 2 || Math.abs(video.currentTime - t) >= 0.001) {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error(`Video seek timed out at ${t}s`)), 5000);
        video.addEventListener('seeked', () => { clearTimeout(timeout); resolve(); }, { once: true });
        video.currentTime = t;
      });
    }
    if (video.seeking || video.readyState < 2 || Math.abs(video.currentTime - t) >= 0.004) {
      throw Error(`No decoded video frame at ${t}s`);
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(video, 0, 0, width, height);
    // Use the frozen detector boxes, including neighbors for the overlap gate.
    const box = frame.dets[observation.index];
    const seg = await FishCore.segmentFishial(box, canvas, width, height);
    if (!seg) return { rejected: ['segmentation_empty'] };
    const blocked = FishCore.qualityChecksFor(seg, observation.index, frame.dets, width, height)
      .filter(check => check.level === 'block').map(check => check.kind);

    const lengthModel = window.FISHFISH_FISHVIS_LENGTH;
    if (profile.lengthModel !== lengthModel?.modelVersion) throw Error('Length model version mismatch');
    const { lenPx, method } = FishCore.measure(seg, null);
    const lenMm = FishCaptureGeometry.lengthMm(profile, lengthModel, lenPx, width, height);
    if (!Number.isFinite(lenPx) || lenPx <= 0 || !Number.isFinite(lenMm) || lenMm <= 0) {
      return { rejected: ['no_length'] };
    }
    let maskMatches = null;
    if (box.edges) {
      const edges = [];
      for (let i = 0; i < seg.mask.length; i++) {
        if (seg.mask[i] !== (seg.mask[i - 1] || 0)) edges.push(i);
      }
      if (edges.length % 2) edges.push(seg.mask.length);
      maskMatches = seg.bw === box.bw && seg.bh === box.bh &&
        seg.maskX0 === box.maskX0 && seg.maskY0 === box.maskY0 &&
        edges.length === box.edges.length && edges.every((edge, i) => edge === box.edges[i]);
    }
    return { t, lenMm, lenPx, method, maskMatches, blocked };
  }, { observation, frame, profile });
}

function farthestFrom(times, a, b) {
  const nearest = candidate => Math.min(...times.map(t => Math.abs(t - candidate.t)));
  return nearest(b) - nearest(a) || b.score - a.score || a.t - b.t;
}

async function main() {
  assert(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname),
    'Use a loopback site for the offline builder');
  const initial = fs.readFileSync(cache, 'utf8');
  const record = originalFields(JSON.parse(initial));
  const { run } = record;
  const clipSha256 = 'sha256:' + sha256(fs.readFileSync(path.join(root, clip)));
  const profile = run.captureProfile;
  assert.equal(clipSha256, run.inputSha256);
  assert.equal(clipSha256, run.captureBinding.contentHash);
  assert.equal(profile.profileId, run.captureProfileId);
  assert(run.analysisComplete && run.framesProcessed === record.frames.length);
  const width = profile.referenceWidth;
  const height = profile.referenceHeight;

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === base.origin
      ? route.continue() : route.abort());
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(new URL('upload.html?examples&from=fishvis', base).href);
    const button = page.locator('[data-example="conveyor"]');
    assert.equal(await button.getAttribute('data-clip'), clip);
    await button.click();
    await page.waitForFunction(hash => {
      const state = window.FishUploadWorkbench.state();
      return state.ready && state.inputHash === hash && document.querySelector('#upload-video').readyState >= 2;
    }, clipSha256);
    const media = await page.evaluate(async () => {
      const video = document.querySelector('#upload-video');
      const state = FishUploadWorkbench.state();
      await FishCore.ensureModels();
      const pipeline = FishCore.pipelineStatus();
      if (pipeline.modelError) throw Error(pipeline.modelError);
      return {
        width: video.videoWidth, height: video.videoHeight, duration: video.duration,
        capture: state.capture,
        profile: FishCaptureGeometry.normalize(window.FISHFISH_CAPTURE_PROFILES[document.querySelector('#uw-domain').value]),
        bundle: pipeline.modelBundleVersion, modelHashes: Object.fromEntries(Object.entries(
          window.FISHFISH_MODEL_MANIFEST.models).map(([key, model]) => [key, model.sha256])),
      };
    });
    assert.equal(media.width, width);
    assert.equal(media.height, height);
    assert.equal(media.duration, run.fullVideoDurationSec);
    assert.deepEqual(media.capture, run.captureBinding);
    assert.deepEqual(media.profile, profile);
    assert.equal(media.bundle, run.modelBundleVersion);
    for (const key of ['segmenter', 'fishvisLength', 'captureGeometry', 'captureProfiles']) {
      assert.equal(media.modelHashes[key], run.modelHashes[key], `${key} version differs from original cache`);
    }

    const frames = new Map(record.frames.map(frame => [frame.t, frame]));
    const detections = record.frames.flatMap(frame => frame.dets);
    const additions = [];
    let checks = 0;
    let maskMatches = 0;
    let maxDeltaPx = 0;
    let maxDeltaMm = 0;
    const originalMaskBlocks = [];
    const rejections = {};
    for (const [trackIndex, track] of record.tracks.entries()) {
      const eligible = track.observations.filter(o => o.detValid && o.measureValid !== false);
      const measured = eligible.filter(o => positive(o.lenPx) && positive(o.lenMm));
      if (!measured.length) continue;
      const runMeasurement = async observation => {
        assert.equal(observation.frameWidth, width);
        assert.equal(observation.frameHeight, height);
        assert.equal(observation.calibration, null);
        const frame = frames.get(observation.t);
        const box = detections[observation.d];
        const index = frame.dets.indexOf(box);
        assert(index >= 0 && box.track === trackIndex, `Cached detection mismatch at ${observation.t}s`);
        return measureAt(page, { ...observation, index }, frame, profile);
      };
      for (const original of measured) {
        const replay = await runMeasurement(original);
        const label = `Track ${track.id} at ${original.t}s`;
        assert(!replay.rejected, `${label} failed replay quality checks: ${replay.rejected}`);
        const deltaPx = Math.abs(replay.lenPx - original.lenPx);
        const deltaMm = Math.abs(replay.lenMm - original.lenMm);
        assert(deltaPx <= 1 && deltaMm <= 1.6, `${label} replay differs by ${deltaPx}px / ${deltaMm}mm`);
        assert.equal(replay.method, detections[original.d]._m.method, `${label} measurement method differs`);
        maxDeltaPx = Math.max(maxDeltaPx, deltaPx);
        maxDeltaMm = Math.max(maxDeltaMm, deltaMm);
        maskMatches += Number(replay.maskMatches === true);
        // The original fixed-view pass gated the box before it had a mask.
        if (replay.blocked.length) originalMaskBlocks.push({ trackId: track.id, t: original.t, reasons: replay.blocked });
        checks++;
      }
      const times = measured.map(o => o.t);
      const candidates = eligible.filter(o => !times.includes(o.t) && o.lenPx == null && o.lenMm == null)
        .map(o => ({ ...o, score: detections[o.d].score }));
      const observations = [];
      while (candidates.length && observations.length < maxExtras) {
        candidates.sort((a, b) => farthestFrom(times, a, b));
        const candidate = candidates.shift();
        const reading = await runMeasurement(candidate);
        const reasons = reading.rejected || reading.blocked;
        if (reasons.length) {
          for (const reason of reasons) rejections[reason] = (rejections[reason] || 0) + 1;
          console.error(`Track ${track.id} at ${candidate.t}s skipped (${reasons.join(', ')})`);
          continue;
        }
        times.push(reading.t);
        observations.push({ t: reading.t, lenMm: reading.lenMm, lenPx: reading.lenPx });
      }
      observations.sort((a, b) => a.t - b.t);
      if (observations.length) additions.push({ trackIndex, observations });
      console.error(`Track ${track.id} (${eligible.length - measured.length} eligible extras)`,
        observations.map(({ t, lenMm }) => `${t}s ${lenMm.toFixed(1)}mm`).join(', '));
    }
    assert.equal(errors.length, 0, errors.join('\n'));
    assert(checks > 0 && additions.length > 0, 'No verified range observations');

    const output = structuredClone(record);
    for (const { trackIndex, observations } of additions) output.tracks[trackIndex].lengthRangeObservations = observations;
    output.run.lengthRangeSource = {
      kind: 'offline_remeasurement',
      builder: 'tools/build-length-ranges.cjs',
      sourceClip: clip,
      inputSha256: clipSha256,
      originalCacheSha256: 'sha256:' + sha256(json(record)),
      frameWidth: width, frameHeight: height,
      captureProfileId: profile.profileId,
      segmenterSha256: run.modelHashes.segmenter,
      lengthModelVersion: profile.lengthModel,
      lengthModelSha256: run.modelHashes.fishvisLength,
      captureGeometrySha256: run.modelHashes.captureGeometry,
      sampling: 'Up to four additional saved timestamps per measured track, farthest from its recorded and newly measured timestamps first',
      quality: 'Cached detection and measurement eligibility, then FishCore geometry checks with the new mask',
      replay: { checks, maskMatches, maxDeltaPx, maxDeltaMm, originalMaskBlocks },
      rejectedByQuality: rejections,
    };
    assert.deepEqual(originalFields(output), record);
    assert.equal(fs.readFileSync(cache, 'utf8'), initial, 'Conveyor cache changed during measurement');
    const serialized = json(output);
    if (reportOnly) {
      console.log(JSON.stringify({ additions, lengthRangeSource: output.run.lengthRangeSource }));
    } else if (serialized !== initial) {
      const temporary = `${cache}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, serialized, { flag: 'wx' });
      try {
        fs.renameSync(temporary, cache);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
    }
    console.error('Original-frame replay', output.run.lengthRangeSource.replay);
    console.error(`${additions.reduce((sum, track) => sum + track.observations.length, 0)} additional observations across ${additions.length} tracks`);
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
