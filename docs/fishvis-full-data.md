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

## Current run

`tools/fishvis_extract_logits_range.py` is fetching the selected members via HTTP Range (one best frame per object, 1,507 objects). The full 9 GB ZIP is not required for this step.
