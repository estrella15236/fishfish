# FishLedger P2 核心实验（FDWE 质量策略）

生成：2026-12-12T13:28:38.854897+00:00
代码：`fishledger/p1@321a78ed0d8cdd7627ce97439c63a7e3c6ffdb27`（dirty=True）
政策配置：`configs/fishledger-fdwe-policies.json`

## 协议

- 阈值只在 **val** 上用分位数网格选择：对目标接受精度 90%/95%/98% 选择正确覆盖最大的点；冻结后 test 执行一次。
- test 在 P1 已被查看过，因此这里标为 **历史回放**，不是全新的盲测。
- Accepted precision = 正确匹配且鱼种正确的接受数 / 全部接受预测数；未匹配和错种都计入分母。
- Coverage = 正确匹配且鱼种正确的接受数 / N（val N=424，test N=197）。
- 权重 MAE/MAPE 在接受的匹配预测上计算；未匹配和错种不进入权重误差。
- 遮挡标签、完整度人工标签不进入自动策略。

## 结果

| split | policy | accepted | accepted correct | accepted precision | coverage | MAE g | MAPE | accepted unmatched | accepted wrong species |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| val | fdwe_baseline | 265 | 230 | 86.8% | 54.2% | 33.08 | 19.0% | 30 | 5 |
| val | fdwe_lenient | 214 | 195 | 91.1% | 46.0% | 32.35 | 18.8% | 15 | 4 |
| val | fdwe_moderate | 110 | 105 | 95.5% | 24.8% | 33.03 | 17.7% | 4 | 1 |
| val | fdwe_strict | 71 | 70 | 98.6% | 16.5% | 30.52 | 19.5% | 1 | 0 |
| test | fdwe_baseline | 120 | 100 | 83.3% | 50.8% | 38.16 | 24.6% | 13 | 7 |
| test | fdwe_lenient | 93 | 79 | 84.9% | 40.1% | 30.44 | 23.1% | 7 | 7 |
| test | fdwe_moderate | 57 | 53 | 93.0% | 26.9% | 27.85 | 22.7% | 0 | 4 |
| test | fdwe_strict | 39 | 37 | 94.9% | 18.8% | 23.96 | 19.1% | 0 | 2 |

## 主要发现

- **Baseline test accepted precision 83.3%**。P1 的 93.6% 是“匹配样本上的接受精度”，不是端到端接受精度；未匹配预测不能在论文中省略。
- Strict 将 MAE/MAPE 降到 **23.96 g / 19.07%**，但只保留 **39/197（18.8%）** 的正确个体；精度提升以覆盖率为代价。
- val 选出的 strict 在 test 只有 **94.9%** 接受精度，低于 98% 目标；说明 val/test 分布差异真实存在。
- 严格门控有明显类别偏差：strict 下只剩 plaice、turbot、grey gurnard，dab、sole、whiting、brill、starry ray、dogfish 基本消失。论文必须报告这一选择偏差。
- 未匹配预测是 baseline 错误接受的主要来源（13 条）；错种接受 7 条。

## 缓存与图表数据

- 曲线数据：`validation/fishledger/fdwe-policy-curve.csv`
- 完整结果：`validation/fishledger/fdwe-policy-eval.json`
- 浏览器精选缓存：`validation/fishledger/fdwe-browser-cache.json`（12 张 test 图，35 条观测）
- 图片：`assets/fdwe/test-samples/`（原始 1280×1280）
- 离线/浏览器一致性：`validation/fishledger/browser-parity.json`，4 个策略全部一致。

## 未完成

- P3 三视图 UI、Audit Panel、英文入口、CSV/JSON 页面一致性。
- 首屏 CDN 阻塞仍存在（P1：Tailwind ~3.2 s、Fonts ~1.2 s）。
- 质量策略未在独立新片上验证；test 是历史回放。
- 仍无持久个体 ID，不能做同鱼泄漏声明。

## 下一步

- P3: three-view UI and Audit Panel over the frozen policy cache.
- P3: compact first-screen path; move Tailwind/fonts off the blocking CDN path or self-host.
- P3: English demo path and screenshots; verify UI/CSV/JSON consistency against the same audited result.
- Paper: Fig.2 precision-coverage curve from fdwe-policy-curve.csv; Table 1 from policy-eval JSON.
