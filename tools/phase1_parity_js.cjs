/* Compute the deployed FishVIS head and cod rechecker on a fixed logit fixture.
 * Used by tools/phase1_parity_check.py to compare browser-side arithmetic with
 * an independent Python implementation. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const fixturePath = process.argv[2] || 'validation/phase1/parity-logits.json';
const outPath = process.argv[3] || path.join(root, 'validation', 'phase1', 'parity-js.json');
const ctx = {}; ctx.window = ctx; vm.createContext(ctx);
for (const f of ['fishvis-heads.js', 'fishvis-cod-rechecker.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
}
const H = ctx.FISHFISH_FISHVIS_HEAD, C = ctx.FISHFISH_COD_RECHECKER;
const rows = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
function softmax(z) {
  const m = Math.max(...z);
  const e = z.map(v => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map(v => v / s);
}
const out = rows.map((row, idx) => {
  const logits = row.logits || row;
  const z = H.classes.map((_, k) => {
    let v = H.bias[k];
    const coef = H.coef[k];
    for (let j = 0; j < logits.length; j++) v += coef[j] * logits[j];
    return v;
  });
  const p = softmax(z);
  let best = 0;
  for (let k = 1; k < p.length; k++) if (p[k] > p[best]) best = k;
  let zc = C.bias;
  for (let j = 0; j < logits.length; j++) zc += C.coef[j] * (logits[j] - C.mean[j]) / C.scale[j];
  const codProb = 1 / (1 + Math.exp(-zc));
  return { idx, argmax: best, className: H.classes[best], prob: p[best], probabilities: p, codProb };
});
fs.writeFileSync(outPath, JSON.stringify({ head: H.modelVersion, cod: C.modelVersion, featureDimension: H.featureDimension, outputKind: H.outputKind, classes: H.classes, rows: out }, null, 2), 'utf8');
console.log(JSON.stringify({ rows: out.length, head: H.modelVersion, cod: C.modelVersion }));
