# Rockfish candidate labels — verified from author CSVs (2026-12-09)

## Source and fixed commit

- Dryad DOI `10.5061/dryad.ghx3ffbnk`, CC0.
- Author repository `SaraSchaal/rockfishAnalysis`, commit `30e3fe39fe7d03ce865a2c9b17b2b0bb700547d5`.
- Four CSVs downloaded via jsDelivr for the fixed commit; SHA-256 matches the instruction:
  - `Fish_Measurement_Data_Final.csv` `a3d4fda882061d4ad494f5e7329864e44222c6645018028d68d6b58311ec82b2`
  - `20171129_ActivityData.csv` `471bb22e520624b2f75a0e63f996ff9beeba91f7f12aaee925ce0100107ccc5f`
  - `Black_Weight.csv` `e1f4e647b41011ecd89bdea9b640a9f2c2505f5bff00347b7a63bd77ccd0548c`
  - `Copper_Weight.csv` `b8af05af6bfc3f2ce2393c0645c02974cbb95d176ecf8026943b9d1e3f82c331`

## Field rules used

- **Individual species** from `Species_Seq`; `Species` is the experimental group (Black group contains Black + Yellowtail; Copper group contains Copper + Quillback). The activity table `Species` column is a group label, not an individual species label.
- **Weight** from the main measurement table row `Date + Weight_g`; units g, floats preserved.
- **First association key**: experiment group + date + bucket.
- **Video local Fish_ID and measurement Individual_IDs are separate**; no numeric-ID equality assumed.

## Candidate samples (table-only; video not verified)

### BY / 2015-06-30 / Bucket 1 / AM

Activity table rows 480–481: two fish (Fish_ID 1, 2) in Bucket 1, AM.

Main table rows:

| photo | Species_Seq | Individual_IDs | Length_mm | Weight_g |
|---|---|---:|---:|---:|
| 5 | Black | 1 | 49.3 | 1.20 |
| 4 | Yellowtail | 2 | 57.5 | 1.71 |

Total **2.91 g**; group composition Black 1 + Yellowtail 1.

### CQ / 2015-07-10 / Bucket 1 / AM

Activity table rows 779–782: four fish in Bucket 1, AM.

Main table rows:

| photo | Species_Seq | Individual_IDs | Length_mm | Weight_g |
|---|---|---:|---:|---:|
| 4 | Copper | 3 | 24.1 | 0.14 |
| 5 | Quillback | 2 | 28.8 | 0.25 |
| 6 | Copper | 4 | 27.9 | 0.20 |
| 7 | Quillback | 1 | 26.1 | 0.17 |

Total **0.76 g**; group composition Copper 2 + Quillback 2.

## Status after official video review (2026-12-09)

The two official Dryad packages were downloaded (`Feeding_Videos_BY_2.zip` 11,965,577,719 B; `Feeding_Videos_CQ_2.zip` 11,475,896,044 B). The candidate MOVs were extracted:

- `20150630_AM_Bucket1.m4v` (SHA-256 `4ce2032d...b867`; 1280×720; 29.97 fps; 61.06 s)
- `20150710_AM_Bucket1.MOV` (SHA-256 `ec98c289...3179`; 1920×1080; 29.97 fps; 61.09 s)
- `20150710_PM_Bucket1.MOV` (SHA-256 `4aada3af...315c`; 1920×1080; 77.14 s; not used for the AM roster)

| Candidate | Video roster | Register as video label? |
|---|---|---|
| BY / 20150630 / Bucket1 / AM | **2/2 fish verified** (simultaneous at t=10.01 s; second pair at t=0.00 s; no third fish) | **Yes: whole-bucket total 2.91 g** (`population_membership_verified=true`) |
| CQ / 20150710 / Bucket1 / AM | **3/4 fish verified** (t=10.01, 25.03, 40.04, 55.05 s); “Fish 4 on bottom” not found | **No** (`population_membership_verified=false`); 0.76 g must not be registered |

Per-fish species/weight remains **tentative** for BY: the larger fish (~90 px) is visually consistent with Yellowtail (57.5 mm / 1.71 g) and the smaller (~65 px) with Black (49.3 mm / 1.20 g), but this is relative-size association only, not verified individual mapping; no weight was derived from pixels. CQ per-fish species/weight is not claimed.

The current Fishial detector failed on these videos: only one high-confidence correct BY box (t=0.00, score 0.397) plus a very low-confidence correct box (t=10.01, score 0.022); most high-scoring boxes were rocks/bucket/kelp. CQ produced only bucket/rock-scale boxes (0.86, 0.85, 0.66) and no fish-scale box. Segmentation and classification were out of domain. The roster verification is therefore **manual visual review**, explicitly marked `detection_track_stable=false`; it is a valid whole-bucket label, not a model detection result.

Evidence: `validation/rockfish-video-analysis.json`; annotated frames in `docs/rockfish-BY-t10-two-fish.jpg`, `docs/rockfish-BY-t0-yellow-fish.jpg`, `docs/rockfish-CQ-t10-three-fish.jpg`; full analysis under `validation-data/rockfish/analysis/`.

## Required next steps

1. BY: keep the verified 2.91 g whole-bucket label; refine the per-fish Yellowtail/Black association with 30 fps tracks and the weighing photos if available. Do not turn the tentative species mapping into a validated per-fish weight.
2. CQ: inspect the full 30 fps central cluster and under-rock/mesh region, and `20150710_PM_Bucket1.MOV`, for the fourth fish. Until it is found, do not register 0.76 g or claim a 4-fish total.
3. Build a target-domain detector/segmenter for these top-down juvenile fish (or an ROI/background-subtraction baseline); the current Fishial detector locks onto rocks/bucket/mesh and is not usable.
4. Keep all dates/AM-PM/photos for the same fish in one split; split by experiment group + bucket.
