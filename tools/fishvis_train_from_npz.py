"""Train the FishVIS v1.02 classification head from the extracted 639-d logits.

Protocol (frozen before looking at test):
  train  batch_01 + batch_02 (run_01)
  val    batch_03 (run_01)   -> choose C, class weights, acceptance threshold
  test   batch_04 (run_01)   -> evaluated once
  run_02 excluded (same physical fish repeated).

The head is a standardised multinomial logistic regression.  A prediction is
auto-accepted only when max-probability >= threshold, where the threshold is
chosen on val as the lowest one reaching >=95% precision on accepted known
fish.  Unknown species (never in train) and background are scored separately.

Writes:
  site/validation/r5/fishvis-r5.json
  site/fishvis-heads.js
"""
import json, collections, time
from pathlib import Path
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import f1_score

ROOT = Path("D:/fishfish/claude-track"); SITE = ROOT / "site"
NPZ = Path("D:/fishfish/validation-data/fishvis/fishvis-logits-full.npz")
OUT = SITE / "validation/r5/fishvis-r5.json"
JS = SITE / "fishvis-heads.js"
MIN_TRAIN = 5
TARGET_PRECISION = 0.95
SCI = {
    "European plaice": "Pleuronectes platessa", "Whiting": "Merlangius merlangus",
    "Atlantic cod": "Gadus morhua", "Common dab": "Limanda limanda",
    "Haddock": "Melanogrammus aeglefinus", "European flounder": "Platichthys flesus",
    "American plaice": "Hippoglossoides platessoides", "Norway lobster": "Nephrops norvegicus",
    "European hake": "Merluccius merluccius", "Lemon sole": "Microstomus kitt",
    "European squid": "Loligo vulgaris", "Atlantic herring": "Clupea harengus",
}

z = np.load(NPZ, allow_pickle=True)
def part(s):
    return z[f"{s}_logits"].astype(np.float32), [m["species"] for m in z[f"{s}_meta"]]
Xtr, ytr_all = part("train"); Xva, yva_all = part("val"); Xte, yte_all = part("test")

head_classes = sorted([c for c, n in collections.Counter(ytr_all).items() if n >= MIN_TRAIN])
def encode(y):
    known, unknown = [], []
    for i, s in enumerate(y):
        if s in head_classes: known.append((i, head_classes.index(s)))
        else: unknown.append(i)
    return known, unknown
tr_known, tr_unk = encode(ytr_all)
va_known, va_unk = encode(yva_all)
te_known, te_unk = encode(yte_all)

scaler = StandardScaler().fit(Xtr)
Ztr, Zva, Zte = scaler.transform(Xtr), scaler.transform(Xva), scaler.transform(Xte)
itr = [i for i, _ in tr_known]; ytr = np.array([c for _, c in tr_known])
iva = [i for i, _ in va_known]; yva = np.array([c for _, c in va_known])
ite = [i for i, _ in te_known]; yte = np.array([c for _, c in te_known])

best = None
for C in (0.003, 0.01, 0.03, 0.1, 0.3, 1.0):
    clf = LogisticRegression(C=C, max_iter=3000, class_weight="balanced")
    clf.fit(Ztr[itr], ytr)
    p = clf.predict_proba(Zva[iva]); top = p.argmax(1)
    acc = float((top == yva).mean()); macro = float(f1_score(yva, top, average="macro", zero_division=0))
    score = 0.5 * acc + 0.5 * macro
    print(f"C={C} val top1={acc:.4f} macroF1={macro:.4f}", flush=True)
    if best is None or score > best[0]: best = (score, C, clf, p, top, acc, macro)
_, C, clf, pva, topva, val_acc, val_macro = best
print(f"[choose] C={C} val top1={val_acc:.4f}", flush=True)

# Acceptance threshold on val: among accepted known fish, precision >= target.
conf_va = pva.max(1)
grid = []
for thr in np.arange(0.3, 0.996, 0.01):
    acc_mask = conf_va >= thr
    n = int(acc_mask.sum())
    if n == 0:
        grid.append({"threshold": round(float(thr), 3), "accepted": 0, "precision": None, "coverage": 0.0}); continue
    prec = float((topva[acc_mask] == yva[acc_mask]).mean())
    grid.append({"threshold": round(float(thr), 3), "accepted": n, "precision": round(prec, 4), "coverage": round(n / len(yva), 4)})
qualified = [g for g in grid if g["accepted"] and g["precision"] >= TARGET_PRECISION]
thr = qualified[0]["threshold"] if qualified else 1.01
print(f"[threshold] {thr} (qualified={len(qualified)})", flush=True)

def evaluate(X, known_pairs, unk_idx, split_name):
    Z = scaler.transform(X)
    p = clf.predict_proba(Z)
    idx = [i for i, _ in known_pairs]; y = np.array([c for _, c in known_pairs])
    pk, top = p[idx], p[idx].argmax(1); conf = pk.max(1)
    acc_mask = conf >= thr
    known_total = len(idx)
    correct_acc = int(((top == y) & acc_mask).sum())
    wrong_acc = int(((top != y) & acc_mask).sum())
    unknown = None
    if len(unk_idx):
        pu = p[unk_idx]; cu = pu.max(1)
        unknown = {"n": len(unk_idx), "accepted": int((cu >= thr).sum()),
                   "false_accept_rate": round(float((cu >= thr).mean()), 4)}
    denom = correct_acc + wrong_acc + (unknown["accepted"] if unknown else 0)
    return {
        "split": split_name, "n_known": known_total,
        "top1": round(float((top == y).mean()), 4),
        "macro_f1": round(float(f1_score(y, top, average="macro", zero_division=0)), 4),
        "threshold": thr,
        "accepted_known": int(acc_mask.sum()),
        "correct_known_accepted": correct_acc,
        "wrong_known_accepted": wrong_acc,
        "precision_auto_accepted": round(correct_acc / max(1, correct_acc + wrong_acc), 4),
        "coverage_known": round(float(acc_mask.mean()), 4),
        "precision_mixed_inputs": round(correct_acc / denom, 4) if denom else None,
        "unknown": unknown,
    }

val_eval = evaluate(Xva, va_known, va_unk, "val")
test_eval = evaluate(Xte, te_known, te_unk, "test")
print("[val]", json.dumps(val_eval, ensure_ascii=False), flush=True)
print("[test]", json.dumps(test_eval, ensure_ascii=False), flush=True)

per_class = {}
p_te = clf.predict_proba(scaler.transform(Xte)); top_te = p_te[[i for i, _ in te_known]].argmax(1)
for c, name in enumerate(head_classes):
    m = np.array([y == c for y in yte])
    if not m.any(): continue
    tp = int(((top_te == c) & m).sum()); n = int(m.sum())
    per_class[name] = {"n_test": n, "recall": round(tp / n, 4)}
out = {
    "dataset": "FishVIS v1.02 (2mp rectified)", "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
    "protocol": "train batch_01-02, val batch_03 selects C/threshold, test batch_04 once; run_02 excluded",
    "feature": {"type": "fishial-cls-v9.2 logits", "dimension": 639},
    "head": {"type": "multinomial_logistic_regression", "C": C, "classes": head_classes, "min_train_support": MIN_TRAIN},
    "counts": {"train": len(Xtr), "val": len(Xva), "test": len(Xte), "train_unknown": len(tr_unk), "val_unknown": len(va_unk), "test_unknown": len(te_unk)},
    "val": val_eval, "test_once": test_eval, "per_class_test": per_class,
    "threshold_sweep_val": grid,
    "note": "Split is by original batch/run, so species composition differs strongly between splits; this is the intended independent test, not a balanced benchmark.",
}
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
(SITE / "validation/r5/fishvis-head-weights.json").write_text(json.dumps({
    "modelVersion": f"fishvis-head-r5-{time.strftime('%Y%m%d')}",
    "classes": head_classes, "sci": SCI, "mean": scaler.mean_.tolist(), "scale": scaler.scale_.tolist(),
    "coef": clf.coef_.tolist(), "bias": clf.intercept_.tolist(), "acceptThreshold": thr,
}, ensure_ascii=False), encoding="utf-8")

def jsnum(v, nd=7):
    return json.dumps(float(np.round(v, nd)))
coef = clf.coef_.tolist(); bias = clf.intercept_.tolist()
js = [
    "// Generated by tools/fishvis_train_from_npz.py — do not edit by hand.",
    "// FishVIS v1.02 target-domain head: 639 Fishial logits -> species.",
    f"// bundle: r5-fishvis-{time.strftime('%Y%m%d')}  valTop1={val_acc:.3f}  testTop1={test_eval['top1']:.3f}  threshold={thr}",
    "window.FISHFISH_FISHVIS_HEAD = {",
    f"  modelVersion: 'fishvis-head-r5-{time.strftime('%Y%m%d')}',",
    "  featureDimension: 639, outputKind: 'logits',",
    f"  classes: {json.dumps(head_classes, ensure_ascii=False)},",
    f"  sci: {json.dumps({c: SCI.get(c, c) for c in head_classes}, ensure_ascii=False)},",
    f"  mean: {json.dumps([round(float(x), 7) for x in scaler.mean_.tolist()])},",
    f"  scale: {json.dumps([round(float(x), 7) for x in scaler.scale_.tolist()])},",
    f"  coef: {json.dumps([[round(float(v), 7) for v in row] for row in coef])},",
    f"  bias: {json.dumps([round(float(v), 7) for v in bias])},",
    f"  acceptThreshold: {thr}, targetPrecision: {TARGET_PRECISION},",
    f"  validation: {{ valTop1: {val_acc:.4f}, valMacroF1: {val_macro:.4f}, testTop1: {test_eval['top1']:.4f}, testUnknownFAR: {(test_eval.get('unknown') or {}).get('false_accept_rate')} }}",
    "};",
]
JS.write_text("\n".join(js) + "\n", encoding="utf-8")
print("wrote", OUT, JS, flush=True)
