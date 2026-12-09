# Public real-video run report — FishVIS and GRIIDC (2026-12-09)

This report records actual model runs on the two real videos in the evidence
package. Official labels/reference weights are evaluation-only; they are not
read by inference.

## 1. FishVIS v1.02 multi-species window

**Data**: 80 original frames (2532–2611, 8 fps, 10 s, 678×542), 14 official
objects, 7 fish species + 1 European squid; official polygons, object IDs and
lengths. No weight ground truth, no physical scale.

**Model**: current Fishial detector (640) + current IoU/center tracker +
Fishial v9.2 639-class classifier. The 10 s video is wired into the same upload
workbench (`assets/demo-videos/fishvis-multispecies-10s.mp4`) and the same
`FishCore` path.

**Results (window is a demonstration selection, not a random test set):**

| Item | Value |
|---|---:|
| Model tracks (≥2 obs) | 16 |
| Tracks matched to an official object (IoU≥0.5) | 15 |
| Model species top-1 correct on matched tracks | 2 / 15 |
| Model species top-1 correct on the 14 official GT crops | 2 / 14 |
| Model top-5 contains the official species | 4 / 14 |
| Model auto-accepted species | 0 |
| Model weight output | none (no scale, no weight truth) |

Per official class (GT crops): European flounder 1/2 top-1, Atlantic herring
1/1, European plaice 0/5, Atlantic cod 0/2, Whiting 0/1, European hake 0/1,
Common dab 0/1, European squid 0/1. The 639-class vocabulary covers only 5 of
the 7 fish species (Common dab and European hake are absent; the squid is not a
fish class). The two correct top-1 calls are therefore a tiny sample; this is
not evidence of multi-species generalization.

The homepage scene `fishvis` shows the model tracks and candidates and keeps
the official labels as a separate reference layer. No weight is displayed.

## 2. GRIIDC GOPR0080 closed-tank clip

**Data**: original `GOPR0080.MP4` verified (754,208,060 B; SHA-256
`7e2f883e...56d1`; 1920×1080; 23.976 fps; 200.1166 s). The 15 s sample is
15–30 s. Reference: A group 16 fish; same-cohort group means
8×328.5 + 8×355.7 = **5473.6 g**. The reference is evaluation-only.

**Model**: 4×4 tiled Fishial detector (untiled 640 detected only ~1 fish/frame),
ROI `(317,80)-(1505,1034)` from the TXT, size filter, current tracker at 1 fps,
Fishial classifier, segmentation/LWR attempt (anchor 4.167 mm/px; FL-based
`W=0.018·FL^2.85`).

**Results:**

| Item | Value |
|---|---:|
| Analysis frames | 15 (1 fps) |
| Median detections/frame | 12 |
| Unique tracks (≥2 obs) | 30 |
| Reference inventory | 16 |
| Count coverage (median/reference) | 75.0% |
| Fixed mean × median count | 4105.2 g (−25.0% vs 5473.6 g) |
| Fixed mean × unique tracks | 10263.0 g (+87.5%, fragmentation) |
| Morphology total | 35,073.6 g (+540.8%, invalid) |
| Model species auto-accepted | 0 |
| Model weight output | none (scale/segmentation not validated) |

The morphology route is invalid: reflections/shadows and partial masks inflate
the min-area-rect length (33.8–141 cm vs true FL ≈ 32 cm), and the
analysis-vs-original scale mapping is not yet validated. The general classifier
also fails on overhead mahi-mahi (top-1 is not Coryphaena hippurus). The only
usable result is the count-based fixed-mean baseline and the measured coverage
(12/16). No complete total is claimed.

The homepage scene `griidc` shows the model detections/tracks, the 16-fish /
5473.6 g reference, the fixed-mean baseline and the coverage. The upload entry
loads the same clip; without tiling it detects only ~2 entities, which is shown
as a failure rather than a success.

## 2b. Upload-entry runs (same FishCore path)

- FishVIS sample button -> `逐实体分析`: **15 entities, 0 accepted species, 0 weights**, 31 s for 12 samples. This is the real upload path, not the precomputed scene.
- GRIIDC sample button -> `检测当前帧`: **2 entities without tiling**; with the new 3×3 tiling checkbox, **3 entities** in 16 s. The offline 4×4 + ROI analysis got 12 detections; the site path lacks the GRIIDC ROI and 4×4 grid, so it is still far below the 16-fish reference. No weight is output because there is no validated scale.
- The tiling option is off by default; it costs about 9× the detector work.

## 3. Rockfish candidate videos (official Dryad packages)

Both official packages were downloaded and the candidate MOVs extracted:

- BY `20150630_AM_Bucket1.m4v` (1280×720, 29.97 fps, 61.06 s, SHA-256 `4ce2032d...b867`): **2/2 fish verified** at t=10.01 s (and a second pair at t=0.00 s); no third fish in the sampled full-frame review. The whole-bucket candidate total **2.91 g is registered as a video label** (`population_membership_verified=true`).
- CQ `20150710_AM_Bucket1.MOV` (1920×1080, 29.97 fps, 61.09 s, SHA-256 `ec98c289...3179`): **3/4 fish verified** at t=10.01/25.03/40.04/55.05 s; “Fish 4 on bottom” was not found. `population_membership_verified=false`; the 0.76 g candidate **must not** be registered.
- CQ PM was extracted/hashed but not used for the AM roster.

Per-fish species/weight is tentative for BY only (relative size: larger ~Yellowtail 57.5 mm/1.71 g, smaller ~Black 49.3 mm/1.20 g) and is **not** a verified individual mapping; no pixel-derived weight is claimed. The current Fishial detector produces only one high-confidence correct BY box (0.397) and no fish-scale CQ box; segmentation/classifier are out of domain. The roster verification is manual visual review, explicitly `detection_track_stable=false`.

Evidence: `validation/rockfish-video-analysis.json`, `docs/rockfish-BY-t10-two-fish.jpg`, `docs/rockfish-CQ-t10-three-fish.jpg`, full analysis under `validation-data/rockfish/analysis/`.

## 3b. FishVIS target-domain pilot

Batch_01 (319 train) → batch_02 (343 test), one best frame per object, 639
logits → logistic regression (C=0.03): test top-1 **68.2%**, train accuracy
100% (overfit), unseen-class auto-accept 43.3% at 0.8. Per-class F1 is useful
for cod/dab/plaice/whiting (0.60–0.84) but herring/haddock are weak. This is a
pilot, not the final full-split result; validation-based C/threshold and the
full batch_04 test remain. Evidence: `validation/fishvis-pilot.json`.

## 4. Killifish status

- Rockfish four author CSVs verified by SHA-256. Candidate table-level totals:
  BY/20150630/Bucket1/AM = **2.91 g**; CQ/20150710/Bucket1/AM = **0.76 g**.
  Video files are not available locally; Dryad file-stream returns 403 and the
  video packages are 5.12–11.97 GB each. `video_file_verified=false`,
  `individual_mapping_verified=false`.
- Killifish preview CSV/manifest gives 15 names / 30 pre-post videos with real
  `TLmm/Wgtg`; video bytes are not available locally (Dryad 403; 14 GB package).
  Pairing and split rules are prepared in
  `validation/killifish-pairing-preview.json`; no model run on the missing video.

## 4. What is not a pass

- FishVIS: 2/15 top-1 on the demonstration window; no weight.
- GRIIDC: 75% count coverage, −25% fixed-mean total; morphology invalid; no
  accepted species.
- Rockfish/killifish: no video-level result; only verified tables/preview.
- No same-video per-fish weight + total ground truth has been closed yet.

## 5. Next route

1. Full FishVIS v1.02 rectified annotations/images (or a targeted subset) for
   target-domain detection/segmentation/classification; the 80-frame window is
   only a display sample.
2. GRIIDC: validate the 4.167 mm/px analysis-vs-original mapping, improve
   segmentation/reflection handling, merge fragmented tracks, and train a
   mahi-specific classifier; then re-run the 15–30 s clip at a frozen config.
3. Rockfish/killifish: obtain the Dryad video files via the normal web flow or a
   valid API token; then run the prepared adapters and per-fish/bucket tests.
