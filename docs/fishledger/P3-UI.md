# FishLedger P3 界面与 Audit Panel

生成：2026-12-12T16:56:33.299699+00:00
代码：`fishledger/p3-release@638e2174bae91deba0ee471b91794ceb27b3c4e6`（dirty=True）　构建 ID：`295817eabfbd`
入口：`index.html`（兼容 `fishledger.html`）；旧工作台：`legacy-workbench.html`；归档：`archive/index.html`

## 三视图

1. **FDWE · measured**：实称参考 vs 模型估值；四档冻结策略在缓存观测上重算；逐实例显示 accepted/rejected、原因、质量事实与实称保留；全量 N=197 单列 “Frozen test replay”。
2. **FishVIS · LWR contract**：41 秒回放；尺度开关；13 检测、13 像素长度、13 TL、8 LWR；关闭尺度 13/13/0/0；点行跳帧、框、公式、范围与撤销原因。
3. **GRIIDC · detected-only**：15 帧计数、中位 12、库存 16、唯一计数拒绝；选择帧定位视频并更新框、轨迹与当前时间。
4. **Audit Ledger**：三场景统一 40 字段台账；默认 1148 + Strict + Scale off = 78 条、拒绝 32；JSON/CSV 共用快照与 `visibleRows`。

## 自检

- 十类 UI 验收：**52/52 通过**（`validation/fishledger/v2/ui-acceptance.json`）。
- 上传/断网/503/回退：**10/10 通过**（`upload-errors.json`）。
- 导出：实际下载 JSON/CSV 经 `verify-export.py` 校验为 78/32/5/15。
- 首屏只加载精简清单、默认 FDWE 图与缓存、海报；无外部字体、Tailwind CDN 或模型初始化。
- 性能：`validation/fishledger/v2/performance.json`。

## 截图

- `validation/fishledger/v2/screens/fdwe-1148-baseline.png`
- `validation/fishledger/v2/screens/fdwe-1148-strict.png`
- `validation/fishledger/v2/screens/fishvis-26-species.png`
- `validation/fishledger/v2/screens/fishvis-31-range.png`
- `validation/fishledger/v2/screens/fishvis-35-species.png`
- `validation/fishledger/v2/screens/fishvis-scale-off.png`
- `validation/fishledger/v2/screens/griidc-frame4.png`
- `validation/fishledger/v2/screens/ledger-78.png`

## 已知限制

- FDWE view is a 12-image representative cache; the full N=197 numbers are shown separately as Frozen test replay.
- FishVIS weights are LWR estimates; scale-off invalidates TL and weights while preserving detections and pixel lengths.
- GRIIDC has an inventory reference, not per-frame truth; the unique count is rejected without identity resolution.
- The demo never runs live inference; live inference is only on the upload page.
- Online release checks are pending 2026-12-31.
