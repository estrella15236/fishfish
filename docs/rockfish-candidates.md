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

## Status

These are **candidate whole-bucket labels from the tables**, not yet video labels:

- `video_file_verified`: false
- `population_membership_verified`: false
- `individual_mapping_verified`: false

The Dryad video packages are large (5.12–11.97 GB per BY/CQ package) and the Dryad file-stream endpoint returns 403 without the normal web flow/API token. The videos have not been downloaded or visually checked, so these totals must not be reported as video ground truth yet.

## Required next steps

1. Obtain the specific BY/CQ video files for 2015-06-30 and 2015-07-10 Bucket 1 via the official Dryad flow/token.
2. Check the video date/time, bucket, and visible members; confirm the two/four fish and no deaths/removals between AM/PM.
3. Build the video-track → measurement Individual_ID mapping from weighing photos/visual features; keep unresolved fish as bucket-set totals.
4. Keep all dates/AM-PM/photos for the same fish in one split; split by experiment group + bucket.
