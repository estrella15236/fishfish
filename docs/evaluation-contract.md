# FishFish evaluation contract (R4 follow-up, 2026-12-09)

This contract fixes the baseline, the denominators and the rules before new
experiments. It is deliberately conservative: a number measured on matched
detections is **conditional**; a number over all real fish is the **complete-task**
number. Both must be reported.

## 1. Frozen baseline

- Git: branch `round4-fixes`, commit `af5766b11cade9731ee1d3751ef036eb1105973e`, working tree clean at the time of this contract. The run manifest records the exact commit/hashes; later commits must be listed with the affected result.
- Model hashes (SHA-256):
  - detector `models/fishial-det-fp16.onnx`: `bac50ca077f3c3ad9e63d7a18748a7cd4f09cbee85cac2732a1f05c8c0f0057c`
  - segmentation `models/fishial-seg-fp16.onnx`: `7bdbdd6c9c7c77a2394f0392cf8be096a2210a8dbf716e59063bbbfa9c095050`
  - classifier `models/fishial-cls-v9.2-fp16.onnx`: `3d5d0340cf1334cd1a8d3f1d5c4ee10cd368d7d354f513270bfac180bd094e49`
  - classifier labels `models/fishial-cls-v9.2-labels.json`: `1d43adb66f09cbfd3fb323ac536a4151da5a6e02b6bc87a23a0c6f72be001c1e`
- FDWE heads: `fdwe-heads.js`, clean protocol v2 (train-only fit; C/alpha/threshold/q90 selected on val; test once; deployment refit on train+val).
- Ifremer targeted head: `validation/ifremer-heads.js` (same-session track-level split; not deployed).
- Machine-readable manifest: `validation/run-manifest.json`.

## 2. Data and coordinates

### FDWE

- Official split: train 783 images / val 204 / test 99 (labels match by filename).
- Images 1280×1280 PNG. Labels are YOLO `class cx cy w h weight_kg occ`; boxes are normalized to 1280×1280.
- Classifier input: crop with 4% margin around the box → RGB 224×224, ImageNet mean/std. The FDWE head uses the 639 logits plus **1280-pixel** box width/height/area. It does not use centimeter length or a physical scale.
- Detector input: 640×640 letterbox; Fishial detector confidence 0.25, NMS 0.45, current cap 10 boxes. These are the frozen working-point defaults; the test sweep was diagnostic and did not change them.

### Ifremer / FishTrack23

- Original: `IFREMER-Trawl-GP024711-F3072.mp4`, 1920×1080, 81.4 s; annotations at 5 fps with track IDs; target species T. trachurus, Sardina pilchardus, Engraulis encrasicolus.
- Site clip: 60–70 s, 10 fps, 1280×720; boxes scale by `1280/1920` and `720/1080`. The clip is a uniform downscale of the original (gray correlation 0.968, best shift 0,0); no spatial crop.
- Identity evaluation: scene frames 10 fps; GT annotation nearest within 0.11 s; per-frame Hungarian matching at IoU ≥ 0.5; IDF1 uses a global predicted-ID↔GT-ID assignment.

### Smartbay / DIGI4ECO (external source, in progress)

- Zenodo record 20398591, DOI 10.5281/zenodo.20398591, file `digi4eco_smartbay_labels_v115i.zip`, 381,784,184 bytes, MD5 `4fe57259298db187f4a46d1719a8e68f`, CC BY 4.0.
- It is a detection/classification source with YOLO boxes; it is **not** a weight or full-track ground truth. Any use is for independent classification/unknown-species evaluation only.

## 3. Metric definitions and denominators

Let a **real fish** be a ground-truth annotation/instance in the evaluated batch.

### Detection layers

1. **Geometric detection recall** = matched GT boxes / all GT boxes (IoU threshold stated; current 0.5).
2. **Detected-and-correct-species recall** = matched boxes with correct predicted species / all GT boxes.
3. **Valid-weight output rate** = GT fish with a valid mass contribution / all GT fish.

Never report layer 2 or 3 as layer 1. Current FDWE end-to-end: layer 1 recall 58.4% (115/197); layer 2 must be computed from matched species top-1 and is reported separately; layer 3 interval/weight output rate is reported separately.

### Classification

- **Top-1 accuracy (GT boxes)** = correct / all GT crops with known species.
- **Top-1 accuracy (predicted boxes)** = correct / matched predictions with known species.
- **Auto-confirm precision** = correct auto-confirmed / all auto-confirmed.
- **Auto-confirm coverage** = auto-confirmed / all eligible known targets.
- **Unknown false acceptance** = unknown/non-target inputs auto-confirmed as a known class / all unknown inputs.
- Conditional accuracy on accepted or matched samples is never the complete-task accuracy.

### Estimated weight

- **Conditional MAPE** = mean(|pred − true| / true) over matched GT fish with a valid prediction.
- **Output coverage** = valid predicted masses / all GT fish (including missed/detected-but-rejected).
- **GT-box diagnostic MAPE** uses GT boxes and is an upper-bound diagnostic; **actual-prediction MAPE** uses detector boxes and is the deployable number.

### Batch total weight

For each closed batch `b` with true mass > 0:

```text
batch_APE_b = |pred_mass_b - true_mass_b| / true_mass_b
mean_batch_APE = mean(batch_APE_b)
batch_WAPE = sum_b |pred_mass_b - true_mass_b| / sum_b true_mass_b
signed_bias = sum_b (pred_mass_b - true_mass_b) / sum_b true_mass_b
```

All GT mass stays in the denominator, including missed fish. False-positive predicted mass stays in the numerator. Report P90, batch count, and failed/empty batches separately. A "test-set aggregate" (one sum over all images) is not the same as a mean of independent batches; current FDWE numbers are **per-image closed batches**, 99 batches, and are labelled as such.

### Prediction intervals

For a fixed population of N real fish, K fish with a valid interval, C covered:

```text
interval output rate = K / N
conditional coverage = C / K
overall success = C / N
```

Report N/K/C as integers, interval width, calibration set and test set. A per-fish interval summed over fish is not a batch-total 90% interval; batch intervals are evaluated separately.

## 4. Rules

- Truth (species, weight, track ID) is used only in training/calibration/evaluation. Site inference must not read it; the FDWE display copies truth after prediction only for scoring.
- No test-set parameter selection: model/hyperparameters/threshold/calibration are chosen on train/val/calibration; the final test is evaluated once per frozen version. If a version changes, re-run and report the affected test.
- No deleting failed samples, rejecting most valid targets to improve MAPE, inflating totals by a recall factor, or using false-positive mass to cancel missed mass.
- Group by recording/session/camera/individual where the data permits. The Ifremer target head is explicitly **same-session**; Smartbay evaluation must keep source groups separate.
- Existing evidence may be cited if the model/contract is unchanged; new model versions require re-running the affected checks.

## 5. Current baseline snapshot (conditional unless stated)

| Item | Value | Denominator / source |
|---|---:|---|
| FDWE detection recall / precision | 58.4% / 83.9% | 99 test images, 197 GT boxes, IoU 0.5 |
| FDWE e2e species top-1 | 92.2% | 115 matched predictions |
| FDWE e2e weight MAPE | 26.9% | 115 matched predictions, conditional |
| FDWE e2e batch MAE | 28.4% / P90 55.1% | 99 closed image batches, all GT mass |
| FDWE GT-box locked top-1 / accepted precision / coverage | 91.4% / 94.6% / 94.4% | 197 GT crops |
| FDWE GT-box locked weight MAPE / batch MAE | 23.0% / 17.5% | 197 GT crops / 99 batches |
| FDWE GT-box locked interval coverage | 88.8% | N=197, K=197, C=175 |
| FDWE e2e interval coverage | 82.6% | N=115 matched, K=115, C=95 |
| Ifremer identity IDF1 / MOTA / IDSW | 30.1% / 9.1% / 53 | 2007 GT detections, 573 matched |
| Ifremer targeted head top-1 | 90.4% | 353 same-session test crops; not cross-session |
| Ifremer raw FC top-1 | 0/100 | 100 GT T. trachurus crops; diagnostic |

## 6. What is not yet a complete-task claim

- FDWE is a fixed-camera image batch, not a real continuous video with tracking and per-batch weighing.
- Ifremer has no scale/weight truth; its tracking and classification are separate diagnostics.
- The Ifremer targeted head is same-session.
- The released FDWE `Detection-Weight2.pt` could not be reproduced and is not used.
- A same-video end-to-end species+weight+count result with real weights is still missing; the minimum data requirement is listed in the final report.
