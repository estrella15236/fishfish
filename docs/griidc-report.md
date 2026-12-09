# GRIIDC GOPR0080 real-video run (2026-12-09)

## Data verification

- Source: GRIIDC R6.x804.000:0048, DOI 10.7266/P99AAVCN, CC0.
- Full video: `GOPR0080.MP4`, 754,208,060 bytes; SHA-256 `7e2f883e0ee36b8aae4574997b87392b3f1f769f58ea36d2d7f4ab266fbb56d1`; 1920×1080, 23.976 fps, 200.1166 s. Verified by hash and OpenCV decode.
- Sample used: 15–30 s, re-encoded to 5 fps, 1920×1080 (`griidc-15-30s-5fps.mp4`).
- Reference: A group, 16 fish, same-cohort group means 8×328.5 + 8×355.7 = **5473.6 g**. The reference is evaluation-only; it is not read by inference.
- Count semantics: **closed tank inventory** (all fish in the tank), not gate crossings.

## What was run

- Fishial detector ONNX at 640, **4×4 tiled** over the original frame (because the fish are small; untiled 640 detected only ~1 fish/frame), global NMS, ROI `(317,80)-(1505,1034)` from the GRIIDC TXT, size filter 30–300 px.
- Fishial segmentation ONNX on the best observation per track; Feret-like min-area-rect length.
- Candidate scale 4.167 mm/px from the GRIIDC TXT; candidate LWR `W(g)=0.018·FL(cm)^2.85` (Gatt et al. 2015, Malta, FL).
- Current IoU/center tracker with a 2-frame gap at 1 fps; 15 analysis frames.

## Results

| Item | Value |
|---|---:|
| Median detections/frame | 12 |
| Unique tracks (≥2 obs) | 30 |
| Tracks with a weight output | 29 / 30 |
| Predicted total from morphology | 35,073.6 g |
| Reference total | 5,473.6 g |
| Morphology total relative error | +540.8% (invalid) |
| Fixed mean × median count | 4,105.2 g (−25.0%) |
| Fixed mean × unique tracks | 10,263.0 g (+87.5%) |
| Reference count / group mean | 16 / 342.1 g |

## Interpretation

The morphology route is **not usable** on this clip yet. The min-area-rect mask length ranges from 33.8 to 141 cm (true FL ≈ 32 cm); reflections, shadows and duplicate/partial masks inflate the length, and the 4.167 mm/px scale has not been validated against the original-vs-analysis coordinate transform. The general Fishial species classifier also fails on overhead mahi-mahi: top-1 is `Channa micropeltes` / other freshwater or ray species, not `Coryphaena hippurus`. Therefore:

- Do not claim automatic species or per-fish weight on GRIIDC.
- The only usable baseline here is count-based: fixed group mean × detected count. Median detections/frame gives 4105.2 g (−25.0% vs 5473.6 g); unique-track count is badly fragmented (10263 g, +87.5%).
- The clip demonstrates the integration path and the failure modes (small overhead targets, tiling, reflections, fragmentation, out-of-domain classifier), not a passing weight result.

## Next concrete route

1. Train a target-domain **overhead mahi detector/segmenter** on GRIIDC frames with the 16-fish inventory; keep original resolution/tiling.
2. Fix the analysis-vs-original coordinate/scale mapping and validate FL against the 31.8/32.4 cm group means before using LWR.
3. Merge tracks across 1–2 s gaps with motion/appearance; evaluate count against the 16-fish inventory and the 5473.6 g reference.
4. Add a mahi-mahi classifier or use the known single-species domain explicitly; do not force the 639-class general classifier.
5. Re-run the same 15–30 s clip once the model/scale are frozen; compare against fixed total, fixed mean×count, and morphology regression.

Evidence: `validation/griidc-analysis.json`.
