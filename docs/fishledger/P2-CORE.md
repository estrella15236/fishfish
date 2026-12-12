# FishLedger P2 核心实验（FDWE 质量策略）

生成：2026-12-12T16:19:06.822496+00:00
代码：`fishledger/p1@d1ea30b7360df020fbbb2e4aaf29bcb081fb6309`（dirty=True）
政策配置：`configs/fishledger-fdwe-policies.json`

## 协议

- 阈值只在 **val** 上用分位数网格选择：对目标接受精度 90%/95%/98% 选择正确覆盖最大的点；冻结后 test 执行一次。
- test 在 P1 已被查看过，因此这里标为 **历史回放**，不是全新的盲测。
- K = 已接受、一对一匹配且物种正确的预测；K/A 的分母是全部接受预测，未匹配和错种都计入。
- Coverage = K / N（val N=424，test N=197）。
- 主表权重误差 `weightCorrectMaeG / weightCorrectMape` 在 K 上计算：逐实例绝对误差与相对绝对误差，再取算术平均。按 M（含错种）的辅助列保留 `_matched_including_wrong_species` 后缀。
- 部署头 `fdwe-heads.js` 用 train+val 重拟合；val 用于政策选择，因此 val 不是独立验证集。test 在 P1 已查看，本次是历史回放。
- 仓库缺少完整分位数网格和同分选择日志：保留原配置与来源，标记为选择过程证据缺口，不以 test 重新选点、改默认档或重训。
- 遮挡标签、完整度人工标签不进入自动策略；质量面板中的完整度写 “Mask completeness · not evaluated”。

## 结果

| split | policy | A | M | K | K/A | K/N | K N | MAE g (K) | MAPE (K) | aux N (M) | aux MAE g (M) | accepted unmatched | accepted wrong species |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| val | fdwe_baseline | 265 | 235 | 230 | 86.8% | 54.2% | 230 | 32.91 | 18.9% | 235 | 33.08 | 30 | 5 |
| val | fdwe_lenient | 214 | 199 | 195 | 91.1% | 46.0% | 195 | 32.09 | 18.9% | 199 | 32.35 | 15 | 4 |
| val | fdwe_moderate | 110 | 106 | 105 | 95.5% | 24.8% | 105 | 33.03 | 17.8% | 106 | 33.03 | 4 | 1 |
| val | fdwe_strict | 71 | 70 | 70 | 98.6% | 16.5% | 70 | 30.52 | 19.5% | 70 | 30.52 | 1 | 0 |
| test | fdwe_baseline | 120 | 107 | 100 | 83.3% | 50.8% | 100 | 38.56 | 24.7% | 107 | 38.16 | 13 | 7 |
| test | fdwe_lenient | 93 | 86 | 79 | 84.9% | 40.1% | 79 | 30.26 | 23.1% | 86 | 30.44 | 7 | 7 |
| test | fdwe_moderate | 57 | 57 | 53 | 93.0% | 26.9% | 53 | 26.70 | 22.5% | 57 | 27.85 | 0 | 4 |
| test | fdwe_strict | 39 | 39 | 37 | 94.9% | 18.8% | 37 | 24.30 | 19.1% | 39 | 23.96 | 0 | 2 |

## 主要发现

- **Baseline test K/A 83.3%**。P1 的 93.6% 是“匹配样本上的接受精度”，不是端到端接受精度；未匹配预测不能在论文中省略。
- Strict 将 K-based MAE/MAPE 降到 **24.30 g / 19.13%**，但只保留 **37/197（18.8%）** 的正确个体；精度提升以覆盖率为代价。
- val 选出的 strict 在 test 只有 **94.9%** K/A，低于 98% 目标；说明 val/test 分布差异真实存在。
- 严格门控有明显类别偏差：strict 下只剩 plaice、turbot、grey gurnard，dab、sole、whiting、brill、starry ray、dogfish 基本消失。论文必须报告这一选择偏差。
- 未匹配预测是 baseline 错误接受的主要来源（13 条）；错种接受 7 条。

## 缓存与图表数据

- 曲线数据：`validation/fishledger/fdwe-policy-curve.csv`
- 完整结果：`validation/fishledger/fdwe-policy-eval.json`
- 浏览器精选缓存：`validation/fishledger/fdwe-browser-cache.json`（12 张 test 图，35 条观测）
- 图片：`assets/fdwe/test-samples/`（原始 1280×1280）
- 离线/浏览器一致性：`validation/fishledger/browser-parity.json`，4 个策略全部一致。

## 未完成

- P3 三视图 UI、Audit Panel、英文入口、CSV/JSON 页面一致性（由 P3 收尾步骤完成）。
- 首屏 CDN 阻塞仍存在（P1：Tailwind ~3.2 s、Fonts ~1.2 s）；新入口不再依赖外部字体或 CDN。
- 质量策略未在独立新片上验证；test 是历史回放。
- 仍无持久个体 ID，不能做同鱼泄漏声明。
- 完整分位数网格与同分选择日志缺失，选择过程证据缺口保留。

## 下一步

- P3: three-view UI and Audit Panel over the frozen policy cache.
- P3: compact first-screen path; move Tailwind/fonts off the blocking CDN path or self-host.
- P3: English demo path and screenshots; verify UI/CSV/JSON consistency against the same audited result.
- Paper: Fig.2 precision-coverage curve from fdwe-policy-curve.csv; Table 1 from policy-eval JSON.
