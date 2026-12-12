# FishLedger P1 状态（范围冻结与现状核验）

生成：2026-12-12T16:19:06.526947+00:00
代码：`fishledger/p1@d1ea30b7360df020fbbb2e4aaf29bcb081fb6309`（dirty=True）
决策：D1=FDWE 核心实称；D2=停止 T3 水下测重；D3=GRIIDC 视觉入口 + FDWE 核心 + FishVIS 契约演示。

## FDWE 数据核验

| split | images | instances | 期望 images/instances |
|---|---:|---:|---|
| train | 783 | 1595 | 783 / 1595 |
| val | 204 | 424 | 204 / 424 |
| test | 99 | 197 | 99 / 197 |

- 197 是 test 标注实例数，不是 197 条已核验独立生物个体。
- 重量字段为 kg，已转 g；遮挡类别为 `00_00/01_30/31_60/61_90`，仅用于评价分组，不进入自动门控。
- 作者 checkpoint：`weightsOnlyLoad=failed`；本项目使用自训端到端基线，不声称复现作者模型。

## 当前项目基线（官方 test，conf 0.25，test 只执行一次）

- 检测：N=197，匹配 116，recall 0.589，precision 0.847
- 鱼种：匹配样本 top-1 0.905
- 接受：A=120，M=107，K=100；K/A=83.3%，K/N=50.8%
- K 上逐鱼重量：MAE 38.56 g，MAPE 24.7%（N=100）
- 作者参考：MAE 29.74 g / MAPE 23.78%；匹配规则、标签处理和平均方式不同，不能直接排名。

## 一条完整可审计记录

- `2021_02_25_den_helder_1000_rgb`：2 个 GT，1 个匹配；实称 102 g vs 模型 99.26 g；未匹配个体的实称参考保留。
- `2021_02_25_den_helder_1148_rgb`：5 个 GT，2 个匹配；5 条实称参考（135, 129, 104, 116, 136 g）全部保留；Baseline 接受 5 条预测，其中 2 条匹配且物种正确，Strict 接受 0 条。
- 新记录复用批量管线（RGB 裁图、宽高各扩 4%、NMS 上限 10）；P1 单图旧记录的运行标识保留。
- 产物：`validation/fishledger/records/*.observations.json`、`*.audited.json`、`*.audited.csv`。

## 契约适配器

- 模块：`fishledger-contracts.js`；纯函数 `Evaluate(cachedObs, policy)`。
- 语义：Observation Type（count/length/weight）× Evidence Source（measured/regression/LWR/detection）× Validity Status（accepted/rejected/unavailable）。
- 测试：20 项，全部通过：尺度撤销/恢复、物种条件、阈值、依赖传播、实称保留、重复抑制、拒绝值 null、确定性。
- 结果：`tools/fishledger-contracts-results.json`。

## P1 性能诊断

- 首屏：wall 4890 ms；FCP 4144 ms；资源 21 个 / 1142505 B。
- 最大外部阻塞：Tailwind CDN ~3.2 s，Google Fonts ~1.2 s（本地 headless profile）。
- 模型初始化：检测+分割 5279 ms；分类 620 ms。
- 单张 FDWE 图：检测 3395 ms；分类 770 ms。
- 默认演示仍应走预计算缓存；实时推理只作为主动操作。

## 未完成 / 风险

- FDWE detector recall is 58.9% at conf 0.25; 81 of 197 test instances are missed.
- End-to-end baseline K/A is 83.3% (K=100/A=120); K-based weight MAE is 38.56 g / MAPE 24.71%, worse than the authors' 29.74 g / 23.78% under a different protocol.
- The matched-only 93.6% accepted precision from P1 is not an end-to-end accepted precision; unmatched predictions count against.
- The authors' YOLOv5 checkpoint is not loadable with weights_only=True and is not deployed; the project uses its own end-to-end baseline.
- Deployment heads were refit on train+val and val was used for policy selection; val is not an independent validation split.
- 197 are annotated instances; no persistent individual IDs, so no same-fish leakage claim.
- Old entry first screen loads Tailwind and Google Fonts from external CDNs (3.2 s and 1.2 s in the local profile); the new entry does not.

## 下一步

- P2: four frozen FDWE quality policies on val; test once; precision-coverage curve.
- P2: offline observation caches and browser policy replays; shared contract config/golden tests.
- P3: three-view UI, audit panel, export, English demo path, cached first screen.
