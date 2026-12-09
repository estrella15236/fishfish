# FDWE `Detection-Weight2.pt`: inference contract and native-output check

This note records what the released checkpoint contains, which inference contract we reconstructed, and why we did **not** put it into user inference.

## Release contents

- File: `Detection-Weight2.pt` (14,510,789 bytes), SHA-256 `92f858b2753820447e0950607a152f6a1951bfc9ca52f4818d88e45a664ed1e8`.
- Checkpoint keys: `epoch=-1`, `best_fitness=None`, `model`, `ema=None`, `updates=None`, `optimizer=None`, `date=2022-11-24`.
- Model: YOLOv5s-style backbone, 25 layers; Detect head with `nc=9`, `no=15`, `nl=3`, `na=3`; three 45-channel 1×1 head convolutions `(45,128/256/512,1,1)`; anchors are the standard YOLOv5s anchors.
- No custom `Detect` attributes (no weight scale, activation or loss field). `hyp` and `class_weights` are present but contain no weight-regression scale.

## Reconstructed contract (candidate)

Standard YOLOv5 decode plus one extra per-anchor channel:

```text
box(4) + objectness(1) + class(9) + weight(1) = 15
xy = (sigmoid(xy) * 2 + grid - 0.5) * stride
wh = (sigmoid(wh) * 2)^2 * anchor_grid
objectness/class = sigmoid
weight = exp(channel)  # kg, because exp(channel) is near the GT weight at some anchors
```

The checkpoint does not ship the author's `inference.py` or training code, so this is the only contract that is consistent with `no=15` and the saved head shapes.

## Native-output check

1. **Constant grey images** (0/114/255, 640×640): max class score 0.87–0.89, class `plaice`, box near the top edge, objectness ~1e-6. A trained detector should not emit a 0.89-confidence fish on a constant image.
2. **Ground-truth anchors** (FDWE train images): objectness channel 4 mean 4.6e-5; class top-1 5.9%, median correct-class rank 5; `exp(channel 14)` weight MAPE 224% under the candidate layout.
3. **BatchNorm**: all 57 `num_batches_tracked` counters are 1.0.
4. **Channel-layout search**: 110 assignments of objectness/weight channels (with the remaining nine as classes) were scored on GT anchors. No assignment reached objectness ≥0.5 or class top-1 >0.5. The best objectness mean was 0.269 (channel 14 as objectness) with class top-1 5.9% and weight MAPE ~100%.

## Conclusion

The released weights cannot be used as the paper's trained Detection-Weight2 model under any simple YOLOv5 contract we tested. The likely causes are a stripped/incomplete release (EMA and optimizer removed; BN counters reset) or a missing author training/inference patch. We therefore did not claim reproduction and did not connect this file to user inference.

The positive FDWE result in this project uses a separately trained, documented baseline:

```text
Fishial detector boxes
  -> Fishial v9.2 639-d FC logits
  -> 9-class linear species head + log-weight head (train-only fit, val-selected)
```

Evidence:

- `validation/fdwe-checkpoint-diagnostic.json`
- `validation/fdwe-layout-search.json`
- `validation/fdwe-protocol-report.json`
- `validation/fdwe-e2e-report.json`
