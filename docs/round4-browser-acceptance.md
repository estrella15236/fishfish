# Round 4 browser acceptance (2026-12-08)

Environment: Windows 11, Chrome driven by Playwright (headless), local static HTTP server on `127.0.0.1:8010`, ONNX Runtime Web (WASM; `navigator.gpu` exists but the page's sessions may still select WASM). These are development-machine measurements, not a deployment guarantee.

## 1. Homepage FDWE positive example

URL: `/index.html`

- First scene: `自动鱼种 + 逐鱼估重 · FDWE 实称对照`.
- Precomputed scene: 10 images / 15 automatic entities; per-image auto species, weight and 90% interval; truth only in the scoring column.
- Click “用本机模型重新分析当前图” on the first image:
  - 2 detections, both species accepted.
  - Live result: grey gurnard 121 g vs 135 g (−10.3%), turbot 242 g vs 295 g (−17.8%).
  - Live status: `实时完成：2 尾，自动接受 2 尾；逐鱼 MAPE（有实称匹配）14.1%。真值只在预测后用于评分。`
  - Post-live gallery summary: 10 images / 15 entities, per-fish MAPE 25.6%, total 2723 g vs 2873 g (live mixture).
- Evidence: `docs/round4-home-fdwe-live.png`; Playwright output captured in `tests/home-smoke.cjs`.

This demonstrates the required positive chain: real image -> automatic detection -> automatic species -> per-fish weight -> entity/interval -> batch total, with a working one-click reanalysis. It is explicitly an FDWE fixed-camera in-domain demo, not arbitrary underwater video.

## 1b. Upload page FDWE mode (new)

- `upload.html` -> `估重域 = FDWE 固定传送带机位`.
- Image `2021_04_01_wageningen_1314_rgb.jpg`: 2 detections, 2/2 FDWE species accepted, complete total 351 g vs true 430 g (−18.4%). Per-fish: grey gurnard 103 g vs 135 g; turbot 242 g vs 295 g (live browser run).
- Image `2021_04_01_wageningen_1346_rgb.jpg`: 1 detection, turbot 99.5% accepted, 291 g vs 305 g (−4.6%; species is the known brill/turbot confusion).
- General mode on the same image: classifier top1 `Platichthys flesus` 49.1% is now a candidate (not accepted), because the support matrix has no validated general entry. The page does not fabricate a weight.
- Evidence: `docs/round4-upload-fdwe.png`, `tests/upload-fdwe-mode-1314.cjs`.

## 2. Upload page with a real image

URL: `/upload.html`

- Loaded `assets/fdwe/2021_04_01_wageningen_1346_rgb.jpg`, clicked `检测当前帧`.
- Result: 1 detection; general Fishial classifier top1 `Platichthys flesus` 49.1%, now a **candidate** (support matrix has no validated general entry), not auto-accepted. No scale and no LWR row, so weight stays pending with reason `species_not_accepted`.
- This is the honest out-of-domain behavior: the general classifier does not know the FDWE species; the page does not fabricate a weight.
- Evidence: `docs/round4-upload-video.png` (general-mode screenshot is in the same run log), `tests/upload-smoke.cjs`.

## 3. Upload page with the real 10 s Ifremer video

- File: `assets/demo-videos/ifremer-trawl-10s.mp4` (10 s, 10 fps, 1280×720). Scale mode `none`.
- Wall time: **46.8 s** for 12 sampled frames (previous round: ~148 s for 3 s; the no-scale path now skips segmentation and uses detector boxes).
- Result: 74 candidate entities, 0 weighable.
  - Pending reasons: `geometry_blocked×34, no_physical_scale×34, species_not_accepted×38, species_unknown×2`.
  - This is not 74 unique fish: the tracklets fragment heavily. No physical scale and the target species are not accepted by the general classifier.
- After analysis the video is restored to the last analysed frame (`9.58 s`) and the overlay boxes come from that frame (B07).
- Evidence: `docs/round4-upload-video.png`, `tests/upload-video-smoke.cjs`.

## 4. Upload page with the synthetic ArUco video

- File: `assets/synthetic/aruco-single-final.mp4` (5 s, 15 fps). Scale mode `ArUco`, marker 50 mm.
- Wall time: **25.9 s** for 10 sampled frames (masks/segmentation used because a scale is present).
- Scale: 0.9696 mm/px. Measured length: 44.24 cm (synthetic truth 46.0 cm, −3.8%).
- General classifier top1 `Thyrsites atun` 6.0% -> candidate not accepted; weight pending.
- Manual override to `Dicentrarchus labrax`: the entity becomes human-corrected, but the measured 44.24 cm is above that LWR's 42.5 cm applicability ceiling, so the mass stays unavailable with `length_above_formula_range` instead of silently extrapolating.
- This validates the species/LWR decoupling, manual correction, calibration-driven length, and range enforcement in a real browser.
- Evidence: `docs/round4-upload-fdwe.png`, `tests/upload-aruco-smoke.cjs`, `tests/upload-aruco-override.cjs`.

## 5. Performance measurements

From `tests/perf.cjs` (warm local server):

| Step | Time |
|---|---:|
| `ensureModels` (det+seg, cold in page) | 2.33 s |
| `ensureClassifier` | 0.29 s |
| detect boxes on 900×900 image | 1.03 s |
| classify 639 logits per crop | 0.34 s |
| detect + segment on 900×900 image | 2.17 s |
| homepage FDWE live image, warm | 1.46–1.50 s |
| homepage FDWE live image, first | 4.25 s |
| 10 s Ifremer, 12 samples | 46.8 s |
| 15 s Ifremer (60–75 s, H.264), 12 samples | 41.2 s |
| 5 s ArUco, 10 samples | 25.9 s |

The 15 s / 60 s target was measured on a 15 s H.264 clip (60–75 s of the original): 41.2 s for 12 samples, so it is met in this development environment. It is not a deployment guarantee. A fresh-context cross-browser matrix (Chrome default, Chrome --disable-gpu, Edge) is in `validation/performance-matrix.json`: cold models 6.1–6.5 s, classifier 0.7–0.9 s, detect boxes 2.5–2.8 s, classify 639 logits 1.0 s, FDWE live first 8.6–9.7 s / warm 3.3–3.7 s. Firefox/Safari/mobile and real network cold start are not tested. The 15 s clip still has 0 weighable entities because it has no physical scale and the target species are not accepted.

## 6. Regression suite

`node tests/upload-regressions.test.cjs` -> 9/9 pass (B01–B07 + species/LWR decoupling + direct-model units/status). The DOM/video/model adapters are stubs; the real source's orchestration, quality function, species decision, state invalidation and aggregation run unchanged. This does not replace the browser runs above or ONNX accuracy tests.

## 7. Known failures / limitations

- Ifremer target species remain unsupported by the general classifier (0/49 in the independent comparison). The page keeps candidates/unknown.
- FDWE end-to-end detection recall 58.4%; complete-batch MAE 28.4% (P90 55.1%).
- FDWE end-to-end per-fish weight MAPE 26.9%; 90% interval test coverage 85.3% with GT boxes.
- Track dedup has no independent tracking truth; 74 tracklets are not 74 fish.
- The released FDWE `Detection-Weight2.pt` is not usable as the paper model (see `validation/fdwe-checkpoint-diagnostic.json`); the positive FDWE result is a separately trained, documented baseline.
