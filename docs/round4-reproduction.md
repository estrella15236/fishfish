# Round 4 reproduction

All paths below are from the workspace root `D:/fishfish/claude-track`.

## Regression tests

```bash
node site/tools/upload-regressions.test.cjs site
```

The test uses DOM/video/model adapters; the real `upload-workbench.js` orchestration,
`qualityChecksFor`, `speciesDecision`, calibration invalidation and aggregation run
unchanged. It asserts the corrected behaviour for B01–B07 plus the
species/LWR decoupling and the direct-model units.

## FDWE fixed-camera heads

Training data (not committed): `D:/fishfish/validation-data/fdwe/dataset/...`.

1. Extract 639-d Fishial logits for the official train/val/test crops:

```bash
.venv/Scripts/python.exe tools/extract_fdwe_logits.py
```

2. Fit/export the 9-class species head and the log-weight head under the clean
   protocol (train-only fit, C/alpha/threshold/q90 selected on val, test once;
   deployment refit on train+val with frozen hyperparameters):

```bash
.venv/Scripts/python.exe tools/export_fdwe_heads_protocol.py
# writes site/fdwe-heads.js and site/validation/fdwe-protocol-report.json
```

`tools/export_fdwe_heads.py` is the earlier v1 script and is deprecated.

3. End-to-end evaluation with Fishial detector boxes:

```bash
.venv/Scripts/python.exe tools/eval_fdwe_e2e.py
# writes site/validation/fdwe-e2e-report.json
```

4. Regenerate the homepage precomputed scene:

```bash
.venv/Scripts/python.exe tools/make_fdwe_scene.py
# writes site/assets/fdwe/scene-fdwe.json
```

## FDWE official checkpoint diagnostic

```bash
.venv/Scripts/python.exe tools/diagnose_fdwe_checkpoint.py D:/fishfish/fdwe-detection-weight2.pt
# writes tools/fdwe-checkpoint-diagnostic.json
```

The released checkpoint is loaded with the minimal `tools/fdwe_compat` YOLOv5
module reimplementation (no author training code). The diagnostic documents the
constant-image false detections, near-zero objectness at GT fish and BN counters
of 1; it does not claim reproduction of the paper.

## Ifremer follow-up diagnostics

```bash
# 0/100 root cause (GT crops; offline only)
.venv/Scripts/python.exe tools/ifremer_zero49_diagnostic.py

# per-batch total error decomposition
.venv/Scripts/python.exe tools/fdwe_error_decomposition.py

# identity metrics vs GT track IDs
.venv/Scripts/python.exe tools/ifremer_identity_eval.py

# same-session targeted head (track-level temporal split)
.venv/Scripts/python.exe tools/extract_ifremer_logits.py
.venv/Scripts/python.exe tools/train_ifremer_target_head.py

# FDWE checkpoint channel-layout search
.venv/Scripts/python.exe tools/fdwe_layout_search.py
```

## Fishial official reference comparison

`tools/fishial_reference.py` is an independent reimplementation of the documented
ConvNeXt-Tiny + attention-pooling + 256-d embedding + database retrieval contract
(EMA parameters loaded from `model.ckpt`). It does not import the downloaded
`inference.py`. The comparison is in `site/validation/fishial-classifier-comparison.json`.

## Local site

```bash
python -m http.server 8010 --bind 127.0.0.1 --directory site
# http://127.0.0.1:8010/index.html
```
