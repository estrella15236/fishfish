# R4 follow-up report — 2026-12-09

Branch `round4-fixes`. This report follows the required form:
**location evidence → change → same-protocol comparison → independent test → pass/fail**.
All truth is offline scoring only; no truth enters user inference.

## 0. Frozen baseline and contract

- Commit at the start of this run: `af5766b11cade9731ee1d3751ef036eb1105973e` (then this report's commit).
- Model hashes, data splits, input transforms, timestamps, denominators and commands: `validation/run-manifest.json`, `docs/evaluation-contract.md`.
- FDWE test: 99 images, 197 GT fish, 26.915 kg total. Ifremer: 60–70 s clip, 100 frames, 2007 GT detections, 62 GT track IDs. Smartbay: external CC BY 4.0 source, MD5 `4fe57259298db187f4a46d1719a8e68f`.

## 1. Ifremer 0/100 root cause (already diagnosed; reused evidence)

- 100 T. trachurus GT crops: FC top-1 **0/100**, top-5 **8/100**, median rank **38**. Complete interior: 0/84 top-1, 7/84 top-5, median 35. Original-resolution crops improve median rank to 22 but top-1 is still 0. Expanded crops are worse (median 81).
- Top-1 is occupied by other carangids/jacks: Decapterus 19, Selar 13, Seriola 11, Mugil 9, Caranx 6, T. novaezelandiae 4, T. symmetricus 3.
- Clip vs original is a uniform scale (correlation 0.968, best shift 0,0), so this is **not** a box-coordinate bug.
- Official retrieval selected T. trachurus in 1/100; database has 20 T. trachurus embeddings and 0 Sardina/Engraulis; the latter two are absent from the 639 FC vocabulary.
- **Conclusion:** fine-grained carangid confusion + class coverage, not threshold or crop alignment. Evidence: `validation/ifremer-zero49-diagnostic.json`.

## 2. Target-domain classification: A / B / external

- A (original FC, Smartbay test T. trachurus, n=298): top-1 **3/298 (1.0%)**.
- B (Ifremer same-session head, external Smartbay test T. trachurus): top-1 **250/298 (83.9%)**; auto-accepted 143/298 (**48.0%** coverage) with **91.6%** precision.
- Per Smartbay source: Trachurus01 114/117, scyliorhinus02 52/65, scyliorhinus03 32/37, seal29 13/15, squalus03 39/64.
- Unknown species (298 non-target fish from 19 classes): the 3-class head auto-confirms **103/298 = 34.6%** as one of the three targets. A max-prob rejection threshold selected on Smartbay valid (597 target / 600 unknown) cannot reach ≤5% unknown FAR: at 0.995, valid target coverage 12.9%, precision 97.4%, unknown FAR 8.3%; Smartbay test target coverage 11.7%, precision 100%, unknown FAR **12.1%**.
- **Pass/fail:** external target top-1 is strong (83.9%), but unknown false acceptance and auto-confirm coverage fail the product requirement. A 3-class softmax is not sufficient; next route is a 4-class head with an explicit unknown/background class trained on source-held-out negatives, or an open-set energy/entropy score. C (partial backbone fine-tune) is not yet run.
- Evidence: `validation/smartbay-classification-external.json`, `validation/smartbay-rejection-calibration.json`.

## 3. Detection: stage-wise loss and threshold working point

Stage record (FDWE test, 99 images, 197 GT, 26.915 kg true; conf 0.25, NMS 0.45, cap 10; box-level gate reported separately):

| Primary reason | Fish | True mass (g) | Share of true mass |
|---|---:|---:|---:|
| No candidate | 2 | 270 | 1.0% |
| Score filter (<0.25) | 65 | 6,710 | 24.9% |
| NMS | 2 | 387 | 1.4% |
| Box/duplicate match | 12 | 1,596 | 5.9% |
| Quality gate (edge/overlap) | 16 | 2,470 | 9.2% |
| Classification | 7 | 719 | 2.7% |
| Valid | 93 | 14,763 | 54.9% |

- `mass_detection_coverage` = 66.7% (matched GT mass / all GT mass); `mass_contribution_coverage` = 54.9% with the box gate, **64.0% ungated** (the FDWE homepage does not apply the box gate).
- False positives: 21 kept boxes, 1.341 kg predicted if accepted.
- Val-only sweep (conf × cap; test untouched): lowering conf from 0.25 to 0.15 raises recall 58.5→60.1%, mass coverage 66.5→68.1%, precision 83.8→81.5%. Cap 10/20 makes no difference. Selection rule (precision ≥0.80, max mass coverage) chose 0.15.
- Actual detector+classifier live e2e at frozen 0.25 and 0.15 (test, once each):

| Metric | 0.25 | 0.15 |
|---|---:|---:|
| Recall / precision | 58.9 / 84.7% | 60.9 / 80.5% |
| Species top-1 (matched) | 90.5% | 90.0% |
| Weight MAPE (matched) | 26.3% | 25.8% |
| Batch mean APE | 28.1% | 26.6% |
| Mass contribution coverage | 64.1% | 65.1% |
| Interval conditional coverage | 84.5% | 85.0% |
| Batch signed bias | −15.5% | −11.2% |
| False-positive predicted mass | 1.34 kg | 1.98 kg |

- **Conclusion:** the dominant loss is low detector scores (24.9% of true mass), not no-candidate or NMS. Threshold tuning only recovers ~2% recall and 1% mass coverage while adding false positives. The next route must be target-domain detector training or higher-resolution/tiled detection, not further threshold lowering. The deployed FDWE page remains at 0.25 until a better detector is validated.
- Evidence: `validation/fdwe-stagewise-loss.json`, `fdwe-val-threshold-sweep.json`, `fdwe-e2e-live-test-conf025.json`, `fdwe-e2e-live-test-conf015.json`.

## 4. Tracking ablation (Ifremer)

Evaluator self-check with GT boxes + GT IDs as predictions: **IDF1 1.0, MOTA 1.0, HOTA 1.0, IDSW 0, Frag 0** — evaluator format/time/IoU are correct.

| Method | HOTA | IDF1 | MOTA | IDSW | Frag | GT IDs / pred IDs | GT with multiple pred IDs |
|---|---:|---:|---:|---:|---:|---:|---:|
| A: GT boxes → current tracker | 50.7% | 62.0% | 91.5% | 171 | 171 | 62 / 175 | 47 |
| B: scene detections → current tracker | 7.3% | 29.1% | 9.0% | 55 | 55 | 62 / 113 | 26 |
| C: same detections → ByteTrack | 6.2% | 19.3% | 7.0% | 94 | 94 | 62 / 61 | 35 |

- A still fragments heavily with perfect boxes (175 predicted IDs for 62 GT IDs; 47 GT IDs split). This isolates **association/lifecycle** as a primary cause, independent of detection.
- B vs A shows detection continuity adds a large gap; C is worse than the current tracker, so replacing with ByteTrack is not a solution on this clip without motion/appearance work.
- Business counts: B has 47/62 GT IDs matched, 15 GT IDs never matched, 22 predicted IDs with no GT, 9 predicted IDs matched to multiple GT. C has 47/62 matched, 15 unmatched GT, 3 unmatched pred IDs, 13 pred IDs matched to multiple GT.
- **Pass/fail:** evaluator passes; identity/counting fails. Next route: motion model with timestamp-aware gap, low-score recovery distinct from new tracks, appearance/position gating, and count-state recovery; evaluate on the 0–55 s segment for tuning before the 60–70 s test.
- Evidence: `validation/ifremer-tracking-ablation.json`.

## 5. Weight routes (same 197 GT crops, all output a mass)

| Route | MAPE | MAE | Batch mean APE | Batch P90 | Output rate |
|---|---:|---:|---:|---:|---:|
| Logits + geometry head (v2, species-agnostic) | **21.4%** | 28.5 g | **15.8%** | 33.2% | 100% |
| Geometry species-conditioned, predicted species | 23.9% | 29.4 g | 18.8% | 33.8% | 100% |
| Geometry species-conditioned, true species (diagnostic) | 23.6% | 29.2 g | 18.9% | 33.8% | 100% |

- The logits+geometry head is the current baseline and remains better. The geometry route preserves box size and is interpretable but gives up ~2.5 MAPE points.
- The released FDWE `Detection-Weight2.pt` remains unusable (constant-image high-confidence detections, no sane channel layout among 110 tried); this is independent of the self-trained route.
- Evidence: `validation/weight-route-comparison.json`, `validation/fdwe-protocol-report.json`, `docs/fdwe-checkpoint-contract.md`.

## 6. Intervals: N/K/C and batch totals

Per-fish, with the frozen q90=0.4294 and acceptance threshold 0.8:

| Population | N | K | C | Output rate K/N | Conditional C/K | Overall C/N |
|---|---:|---:|---:|---:|---:|---:|
| GT boxes, accepted species | 197 | 191 | 175 | 96.9% | 91.6% | **88.8%** |
| End-to-end detector boxes, accepted matched | 197 | 109 | 94 | 55.3% | 86.2% | **47.7%** |

- Correct species **and** interval: GT boxes 163/197 = 82.7%; end-to-end 88/197 = 44.7%.
- Batch total interval: q90 of |log(pred_total/true_total)| calibrated on 204 val batches = 0.727; test 99 batches coverage **88/99 = 88.9%**, median interval width **159%** of the point estimate, WAPE 28.4%, signed bias −22.0%, mean batch APE 28.1%.
- **Pass/fail:** conditional coverage is close to 90%, but complete-task success is low because detection/output coverage is low; the batch interval is very wide and still slightly below 90%. Per-fish intervals are not summed into a batch interval. Evidence: `validation/interval-nkc-report.json`, `validation/batch-total-interval.json`.

## 7. Same-video joint validation

Not yet possible with public data: FDWE has weights but is an image batch; Ifremer has tracks but no scale/weights; Smartbay has labels but no weights/tracks. These cannot be stitched into a same-video result. The current homepage FDWE demo remains a fixed-camera image-batch demo with one-click live re-run; it is not claimed as a real continuous video with count truth.

**Minimum data need (human collection/weighing):**

- 1–3 short fixed-camera videos (30–90 s), preferably overhead conveyor or fixed tank, 1080p, constant distance/focus, no zoom.
- Per-fish species labels and either individual weights or a closed-batch total weight; count semantics (all fish in frame vs all fish passing a ROI/line) fixed before recording.
- A scale reference if the domain is not already fixed-camera calibrated (ArUco card or known marker), plus camera/session IDs and capture date.
- At least one held-out session/camera for testing; do not use the same fish/frames for training and test.
- If individual weighing is too costly, a closed-batch total plus count is the minimum; do not infer weights from the model to create labels.

## 8. Status

| Item | Status |
|---|---|
| P0 contract/manifest | done |
| 0/100 root cause | done |
| External target classification A/B | done; unknown FAR fails |
| C partial backbone fine-tune | not run |
| Stage-wise detection loss | done; threshold tuning insufficient |
| Tracking self-check + A/B/C | done; association fails |
| Weight route comparison | done; current head best |
| Interval N/K/C + batch | done; complete-task coverage still low |
| Same-video joint validation | blocked on data; minimum need listed |
| Main site release | not pushed; local branch `round4-fixes` |

## 9. Commands

See `validation/run-manifest.json` and `docs/round4-reproduction.md`. Key scripts are mirrored in `site/tools/` for review.
