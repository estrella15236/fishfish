# FishLedger P3 界面与 Audit Panel

生成：2026-12-12T13:34:03.667453+00:00
代码：`fishledger/p1@66082b626ee0062661f3864b496b55e625b292d8`（dirty=True）
入口：`fishledger.html`

## 三视图

1. **FDWE · measured**：实称参考 vs 模型估值；四档质量策略在缓存观测上实时重算；逐实例显示 accepted/rejected、拒绝原因和实称保留。
2. **FishVIS · LWR contract**：尺度开启/关闭；关闭后绝对长度和 LWR 估值失效，13 条检测观测保留并标 detected-only。
3. **GRIIDC · detected-only**：真实水下视频、逐帧检测框、16 尾参考存量、中位 12/15 帧；唯一计数因身份未解而拒绝。
4. **Audit Ledger**：三场景统一台账，按场景/证据来源过滤，导出 JSON/CSV。

## 自检

- UI 检查：**12/12 通过**。
- 页面首屏：`load=316.69999999925494 ms`、DOMContentLoaded=70.39999999850988 ms、resources=8；旧首页 P1 首屏 wall=5157 ms（Tailwind/Fonts CDN）。
- 导出：JSON/CSV 与页面同源；被拒估值 `null`，measured reference 保留。
- 页面不触发模型推理；所有视图是 cached-observation policy replay 或预计算回放。

## 截图

- `validation/fishledger/fishledger-fdwe.png`
- `validation/fishledger/fishledger-fishvis-on.png`
- `validation/fishledger/fishledger-fishvis-off.png`
- `validation/fishledger/fishledger-griidc.png`
- `validation/fishledger/fishledger-ledger.png`

## 已知限制

- The FDWE view uses a 12-image representative cache, not the full 99-image / 197-instance test.
- FishVIS weights are LWR estimates; scale-off invalidates them while preserving detections.
- GRIIDC has an inventory reference, not per-frame truth; unique count is rejected without identity resolution.
- No live inference is triggered by the three-view page; it is a cached-observation policy replay.
- The old homepage still contains legacy scenes, but the FishLedger entry is separate.

## 下一步

- Paper: Fig.3 screenshots, Table 1, related-work comparison.
- Freeze code on 2026-12-31; only blocking fixes after.
- Final independent check on a clean browser and deployed URL.
