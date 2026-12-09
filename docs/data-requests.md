# Minimum external data requests (2026-12-09)

The code/adapters and table-level labels are ready. The following files are
required to run the per-fish weight and video-total validation; they are not in
the evidence package and the Dryad anonymous file-stream endpoint returns 403.

## 1. Rockfish — two candidate videos (highest priority)

Use the Dryad web UI "Download selected files" if possible (individual MOVs are
~118 MB each), or the named ZIP package:

| Candidate | File to select | Dryad package | Package bytes |
|---|---|---|---:|
| BY / 2015-06-30 / Bucket 1 / AM | `20150630_AM_Bucket1.MOV` | `Feeding_Videos_BY_2.zip` (file ID 645295) | 11.97 GB |
| CQ / 2015-07-10 / Bucket 1 / AM | `20150710_AM_Bucket1.MOV` | `Feeding_Videos_CQ_2.zip` (file ID 645293) | 11.48 GB |

If the PM clip is needed for the same-day member check, also select
`20150630_PM_Bucket1.MOV` and `20150710_PM_Bucket1.MOV`.

Place the files (or the selected-files ZIP) in
`D:/fishfish/validation-data/rockfish/videos/` or tell me the path. I will then:

1. verify the MOV decode and timestamp;
2. confirm the day/bucket roster and AM/PM membership;
3. map video-local IDs to measurement Individual_IDs using the weighing photos;
4. run the same video pipeline and compare the bucket total to 2.91 g / 0.76 g.

## 2. Killifish — a small individual subset

Full package is 14,019,213,456 B (`Predator_Cue_Videos_Sample.zip`, file ID
3967941), too large for a first pass. Minimum useful subset: 2–3 individuals,
both pre and post clips, plus the complete CSV:

- `AMHP2pre.MP4` / `AMHP2post.MP4` (CSV `amhp2`, 0.253 g)
- `AMKO2pre.MP4` / `AMKO2post.MP4` (CSV `amko2`, 0.362 g)
- `APHP12pre.MP4` / `APHP12post.MP4` (CSV `aphp12`, 0.348 g)

Also provide `PredatorCueTrials2ndGenFish.csv` and
`PredatorCueTrialsWildFish.csv` in full (file IDs 3967942 / 3967943).

## 3. FishVIS full v1.02 (for target-domain training)

The 80-frame window is a display sample, not a training set. For target-domain
detection/segmentation/classification we need:

- `annotations-2mp-rectified.zip` (372,823,977 B)
- `images-2mp-rectified.zip` (9,134,813,243 B; server ignores Range, so the
  full ZIP is required) — or a licensed subset of complete batches including
  all 8 window species and negatives.

## 4. What can proceed without these

- FishVIS/GRIIDC real-video integration and honest failure reporting (already
  done).
- GRIIDC count/total baseline and scale/segmentation diagnosis.
- FDWE image-batch weight baseline and interval calibration (already done).
- Rockfish/killifish label adapters and split rules (already done).

No video-level per-fish weight or closed total will be claimed until the
corresponding videos above are available.
