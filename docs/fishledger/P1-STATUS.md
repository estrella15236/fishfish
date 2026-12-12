# FishLedger P1 状态（范围冻结与现状核验）

生成：2026-12-12T13:17:54.820162+00:00
代码：`fishledger/p1@7bfed461308b6077023850492818c51153270f6e`（dirty=True）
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
- 接受：109 个；接受精度 0.936
- 逐鱼重量（匹配样本）：MAE 39.10 g，MAPE 26.335%
- 作者参考：MAE 29.74 g / MAPE 23.78%；匹配规则、标签处理和平均方式不同，不能直接排名。

## 一条完整可审计记录

- `2021_02_25_den_helder_1000_rgb`：2 个 GT，1 个匹配；实称 102 g vs 模型 106.8 g；未匹配个体的实称参考保留。
- `2021_02_25_den_helder_1148_rgb`：5 个 GT，2 个匹配；5 条实称参考全部保留，2 条低置信模型估值被拒绝，拒绝原因保留。
- 产物：`validation/fishledger/records/*.observations.json`、`*.audited.json`、`*.audited.csv`。

## 契约适配器

- 模块：`fishledger-contracts.js`；纯函数 `Evaluate(cachedObs, policy)`。
- 语义：Observation Type（count/length/weight）× Evidence Source（measured/regression/LWR/detection）× Validity Status（accepted/rejected/unavailable）。
- 测试：11 项，全部通过：尺度撤销/恢复、物种条件、阈值、依赖传播、实称保留、重复抑制、拒绝值 null、确定性。
- 结果：`tools/fishledger-contracts-results.json`。

## P1 性能诊断

- 首屏：wall 5157 ms；FCP 4220 ms；资源 21 个 / 1149671 B。
- 最大外部阻塞：Tailwind CDN ~3.2 s，Google Fonts ~1.2 s（本地 headless profile）。
- 模型初始化：检测+分割 4558 ms；分类 514 ms。
- 单张 FDWE 图：检测 2555 ms；分类 572 ms。
- 默认演示仍应走预计算缓存；实时推理只作为主动操作。

## 未完成 / 风险

- FDWE detector recall is 58.9% at conf 0.25; 81 of 197 test instances are missed.
- Accepted precision on matched instances is 93.6%; per-instance weight MAE is 39.10 g / MAPE 26.33%, worse than the authors' 29.74 g / 23.78% under a different protocol.
- The authors' YOLOv5 checkpoint is not loadable with weights_only=True and is not deployed; the project uses its own end-to-end baseline.
- 197 are annotated instances; no persistent individual IDs, so no same-fish leakage claim.
- First screen still loads Tailwind and Google Fonts from external CDNs (3.2 s and 1.2 s in the local profile).
- The three-view FishLedger UI and browser audit panel are not built yet (P3).

## 下一步

- P2: four frozen FDWE quality policies on val; test once; precision-coverage curve.
- P2: offline observation caches and browser policy replays; shared contract config/golden tests.
- P3: three-view UI, audit panel, export, English demo path, cached first screen.
