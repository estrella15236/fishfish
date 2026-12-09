# FishVIS v1.02 full annotations, split and training plan

## What is available

- Official annotations ZIP: 372,823,977 B, SHA-256 `5d65b11c...45b5`, extracted and ZIP-verified.
- 8 runs = 4 batches × 2 runs (no/low/medium/high/mixed occlusion). 3,228 annotated track objects.
- The unique-individual view uses **run_01 only**: 1,507 objects (the published 1,514 is close; run_02 repeats physical fish and is excluded).
- 20 classes in the full annotations; the 10-second window uses 7 fish + 1 squid.
- Image ZIP: 9,134,813,243 B; central directory 73,173 members; server now supports Range, so selected members can be fetched without the full 9 GB.

## Batch-held-out split (`validation/fishvis-split.json`)

| Split | Batches | Objects | Main classes |
|---|---|---:|---|
| train | batch_01 + batch_02, run_01 | 759 | plaice 163, whiting 128, cod 107, dab 102, haddock 92 |
| val | batch_03, run_01 | 356 | plaice 115, dab 59, whiting 58, herring 50 |
| test | batch_04, run_01 | 392 | haddock 218, cod 57, plaice 51, whiting 26 |

- No batch crosses splits; run_02 is excluded to avoid repeated physical fish.
- Test contains classes absent from train: Saithe, Monkfish, Shorthorn sculpin, Brill. These are used as **unknown/negative** tests; they must not be silently accepted.
- Rare train classes (e.g., Lemon sole 9, squid 9, dragonet 1) are reported with uncertainty; classes <10 train objects are excluded from the first head and held out.

## Model plan

1. Extract one best frame per unique object (largest non-outside polygon) via ZIP Range; crop the polygon bbox with 4% margin; run the Fishial 639-logit classifier.
2. Train a target-domain linear head on batches 01–02, select C/class weight/threshold on batch 03, evaluate batch 04 once.
3. Report top-1, per-class precision/recall/F1, auto-confirm precision/coverage, and unknown false acceptance on unseen classes.
4. Compare with the original 639-class head on the same test objects.
5. If it passes, export `fishvis-heads.js` for a FishVIS domain mode; never use the test labels in inference.

The 10-second window remains a display sample, not a random evaluation set.

## Pilot result (batch_01 train -> batch_02 test)

A first batch-held-out pilot used one best frame per object and the local
partial ZIP, 319 train / 343 test objects, 9 classes with ≥5 train objects.
Logistic regression on the 639 Fishial logits (C=0.03) gives:

- Test top-1 **68.2%** (vs the general 639-class head's 2/15 on the 10 s window).
- Per-class F1: Atlantic cod 0.84, Common dab 0.82, European plaice 0.80,
  Whiting 0.60; Haddock recall 25%, herring 0%, rare classes unstable.
- Train accuracy 100% — clear overfit; no independent validation was used in
  this pilot.
- Unseen test classes (American plaice, Norway lobster, etc.): 43.3% auto-accept
  at 0.8 — the unknown rejection is not solved.

This is a pilot signal, not the final FishVIS result. The full batch/object
protocol (train batch_01-02, val batch_03, test batch_04) and a validation-based
C/threshold are still required. Evidence: `validation/fishvis-pilot.json`.

## Current run

`tools/fishvis_extract_logits_range.py` extracts selected members via HTTP
Range/local ZIP. The full 9 GB image ZIP is not required for selected frames.
