// Adapt the existing full-clip run for the Measure workspace. Reference
// numbers come exclusively from the previously evaluated, one-to-one match.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const site = path.resolve(__dirname, "..");
const runPath = "validation/fishledger/v2/fishvis-run41s.json";
const cohortPath = "validation/fishledger/v2/fishvis-entities.json";
const evaluationPath = "validation/phase2/evaluation.json";
const demoPath = "validation/phase2/demo-data.json";
const read = file => JSON.parse(fs.readFileSync(path.join(site, file), "utf8"));
const run = read(runPath);
const cohort = read(cohortPath);
const evaluation = read(evaluationPath);
const demo = read(demoPath);
const config = read("configs/fishledger-fishvis-v2.json");
const { fps, frameStart } = read("validation/fishledger/v2/fishvis-playback-boxes.json");
const referenceByEntity = new Map(Object.entries(evaluation.mapping.B).map(([objectId, row]) => [row.entity, objectId]));
const cohortByEntity = new Map(cohort.entities.map(row => [row.entityId, row]));
const sameFrame = (evidence, frameIndex, entityId) =>
  evidence?.sourceFrame === frameIndex && evidence.entity === entityId;

assert.equal(referenceByEntity.size, Object.keys(evaluation.mapping.B).length);
assert.equal(run.run.framesProcessed, run.run.framesPlanned);
const reviewed = run.entities.filter(entity => !entity.superseded);
assert.equal(new Set(reviewed.map(entity => entity.entityId)).size, reviewed.length);
assert(cohort.entities.every(row => reviewed.some(entity => entity.entityId === row.entityId)));

const extra = [];
for (const [index, entity] of run.entities.entries()) {
  if (entity.superseded) continue;
  const measurements = entity.observations.filter(row => row.detValid && row.measureValid &&
    row.lenPx > 0 && row.lenMm > 0);
  assert(measurements.length <= 1, entity.entityId + " needs an explicit canonical measurement");
  const measure = measurements[0];
  const source = measure || entity.observations.find(row => row.detValid) || entity.observations[0];
  assert(source, entity.entityId + " has no source observation");
  const frameIndex = frameStart + Math.round(source.t * fps);
  const referenceObjectId = referenceByEntity.get(entity.entityId) ?? null;
  const existing = cohortByEntity.get(entity.entityId);
  if (existing) {
    assert.equal(existing.objectId, referenceObjectId);
    assert.equal(existing.detection.frameIndex, frameIndex);
    assert.equal(existing.pxLength, measure.lenPx);
    continue;
  }
  const decision = entity.speciesDecision;
  const species = decision?.scientificName ?? null;
  const camera = config.lengthModel.mmPerFeretPx;
  if (measure) assert(Math.abs(measure.lenPx * camera - measure.lenMm) < 1e-8);
  const reasons = new Set();
  if (!measure) {
    for (const reason of entity.reasons) reasons.add(reason);
    for (const row of entity.observations) {
      for (const block of row.qualityBlocks ?? []) reasons.add(block === "edge" ? "near_frame_edge" : block);
    }
    reasons.add("no_saved_pixel_measurement");
  }
  const still = demo.evidence[referenceObjectId];
  const evidence = sameFrame(still, frameIndex, entity.entityId) ? { crop: still.crop, full: still.full } : {};
  extra.push({
    objectId: referenceObjectId ?? entity.entityId,
    referenceObjectId,
    entityId: entity.entityId,
    trackIds: entity.trackletIds,
    detection: { frameIndex, timeS: source.t, bbox: [source.x1, source.y1, source.x2, source.y2],
      detValid: source.detValid, measureValid: Boolean(measure) },
    pxLength: measure?.lenPx ?? null,
    lengthMm: measure?.lenMm ?? null,
    species,
    speciesAccepted: decision?.accepted === true,
    speciesReason: decision?.reason ?? null,
    auditReasons: [...reasons],
    evidence: { ...evidence, sourceFrame: frameIndex,
      observation: `${runPath}#entities/${index}/observations/${entity.observations.indexOf(source)}` }
  });
}
assert.equal(cohort.entities.length + extra.length, reviewed.length);
const coverage = { schemaVersion: "fishledger-fishvis-coverage-v1", runId: run.run.runId,
  source: runPath, evaluationCohort: cohortPath, referenceMapping: evaluationPath,
  sampleCount: run.run.framesProcessed, trackedRecords: reviewed.length, entities: extra };
fs.writeFileSync(path.join(site, "validation/fishledger/v2/fishvis-coverage.json"), JSON.stringify(coverage, null, 2) + "\n");
console.log(`${reviewed.length} saved records with ${cohort.entities.length} preserved evaluation fish and ${extra.length} supplemental records`);
