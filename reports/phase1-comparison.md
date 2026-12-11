# 阶段一 基线 vs 保留配置

生成时间：2026-12-11T04:26:46.257970+00:00  
代码：`phase2a/coverage@43ba4684f090dc55fc292d2ec871d46ebe34d339`（dirty=True）  
Bundle：`phase1-core-2026-12-10`

## 汇总

| 指标 | 基线（R1 选中组合） | 阶段一保留 |
|---|---|---|
| 已发现实体 observed | 13 | 13 |
| 已确认身份 confirmed | 12 | 12 |
| 自动接受（全部正确） | 7 | 7 |
| 自动接受精度 | 100.0% | 100.0% |
| 自动接受覆盖率 | 53.8% | 53.8% |
| 有效重量个体 | 7 | 7 |
| 有效重量覆盖率 | 53.8% | 53.8% |
| 有效重量小计 | 2234.1 g | 2232.7 g |
| 完整批次总重 | null | null |
| 逐鱼测量帧（中位） | 1 | 1 |
| 区间元数据 | 无 | method/coverage/split/version |
| 证据 bestFrameTime | lastSeenSec（错误） | 真实有效帧 |
| 分辨率尺度 | 固定 mm/px | 参考分辨率换算 |
| 鱼种决定入口 | 各页面分别读取 | 单一 decision entry |
| 运行耗时（热） | 182.262 s（基线未分离冷热） | 33.2 s |


## 正确性修复

- 鱼种：新增 `species-decision.js`，当前帧、逐鱼详情、状态条、CSV/JSON 导出统一读取；FishVIS 已接受不会被通用分类器否决。
- 身份/重量：新增 `entity-ledger.js`；tentative 估值可见但不进入正式小计；experimental 单独统计；已确认离场个体保留；被合并轨迹只保留来源关系。
- 拍摄配置：删除按宽高比/时长自动切 FishVIS；改为内容哈希 manifest 绑定；尺度按 referenceWidth 换算，2× 分辨率结果一致。
- 预测区间：新增 `prediction-interval.js`；按 `interval.method` 选择 split-conformal 或 gaussian-log，并保存覆盖率、校准划分、模型/校准版本。
- 证据时间：bestFrameTime 使用真实有效最佳帧；validFrameTimes/measurementFrameTimes 来自实际观测；rejectedFrames 记录原因；保存视频时间偏移。
- 模型/类别：支持矩阵与鱼种清单由 `gen_species_support.py` 从部署头生成；JS/Python 概率最大差 5.10702591327572e-15；复核器最大差 2.220446049250313e-16。

## 分辨率与区间复核

- 原分辨率 vs 2× 全图重推理：检测匹配率 99.1%，长度代理中位相对差 0.2%，p90 1.5%；几何换算本身精确相等。
- Killifish 17 尾独立实称 90% 区间：经验覆盖率 100.0%，平均相对宽度 75.8%（区间偏保守）。
- 长度诊断（检测框 vs 真值框）：val MAPE 8.5% vs 8.7%；test 3.2% vs 3.2%。

## 重量路径核对

- 长度类型：部署路径输出 TL；弯曲中轴未验证时标为 unvalidated。LWR 表按 TL 匹配（Killifish `W=0.01917·TL^2.401`）。
- 独立实称（Killifish 17 尾）：LWR MAE 0.043006824158647365 g、MAPE 13.5%、bias -0.009851748441087695 g、总重 APE 3.1%；常数均值基线 MAPE 12.6%、总重 APE 1.0%。LWR 未打败常数基线，不能据此声称图像测长优势。
- 直接回归路径只在 FDWE 固定传送带启用；本阶段未把固定机位直接回归用于 FishVIS。

## 未达标与下一轮差距

- 正确接受覆盖率 53.8%，目标 80%，差 26.2%。
- 5 尾贴边鱼在本 10 s 片段内始终没有完整入画，不能伪造测量；需要扩展原始时间范围或更换拍摄视场。
- 30 s 扩展片段：12 个有效重量、19 个实体（63.2% 观测覆盖），但片段包含额外个体且无已审计逐对象映射，未选为正式入口。
- 自动接受精度点估计 7/7，但 n=7 的单侧 95% 精确下界约 0.65；需更多独立个体才能支撑 95%。
- 本片段无逐鱼实称，重量误差只能引用独立的 Killifish 17 尾评估；批次总重误差不可计算。
- 多帧选择/聚合比较被数据限制：缓存独立 logits 每个体仅 1 帧；当前 3/5 帧策略仍是部署选择，尚无独立验证。需按个体导出 >=5 帧 crop/logits 后重跑比较。
- 温度校准候选 T=1.420000000000001：val NLL 0.8685→0.8176，但 test NLL 0.3735→0.3824、ECE 0.0279→0.0495，未通过独立集，保留 T=1。
- cod/haddock 双向门槛候选：val 选的 cod=0.348476, haddock=0.032057，test cod recall 91.2%、haddock recall 91.3%；但回归片段 E6（真值 Haddock，cod p=0.6140331635483549）会被低门槛接受为 cod，产生错误鱼种重量，因此不启用，保留 0.9。
- 运行耗时：首次 38.1 s，同会话热运行 33.2 s，目标 60 s。热运行分解（ms）：modelLoadMs=0，decodeMs=3788，detectMs=11330，scaleMs=14，trackMs=2，classifyMs=11439，segmentMs=6487，measureMs=12，aggregateMs=0；分割占最大头，下一轮优化分割缓存/批处理。

## 逐鱼 13 对象

| 实体 | 官方对象 | 真值鱼种 | 预测 | 接受 | 身份 | 长度mm | 重量g | 重量状态 | 原因 |
|---|---|---|---|---|---|---|---|---|---|
| E1 | 22 | Melanogrammus aeglefinus | — | 否 | confirmed | — | — | blocked | geometry_blocked |
| E2 | 23 | Gadus morhua | Gadus morhua | 是 | confirmed | 295.7 | 229.1 | valid | — |
| E3 | 25 | Melanogrammus aeglefinus | Melanogrammus aeglefinus | 是 | confirmed | 338.6 | 340.2 | valid | — |
| E4 | 29 | Gadus morhua | Gadus morhua | 是 | confirmed | 341.6 | 357.3 | valid | — |
| E5 | 27 | Gadus morhua | Gadus morhua | 是 | confirmed | 279.2 | 192.0 | valid | — |
| E6 | 26 | Melanogrammus aeglefinus | Gadus morhua | 否 | confirmed | 328.3 | — | unavailable | species_not_accepted |
| E7 | 21 | Melanogrammus aeglefinus | — | 否 | confirmed | — | — | blocked | geometry_blocked |
| E8 | 30 | Melanogrammus aeglefinus | Melanogrammus aeglefinus | 是 | confirmed | 244.3 | 124.4 | valid | — |
| E9 | 28 | Melanogrammus aeglefinus | Melanogrammus aeglefinus | 是 | confirmed | 332.2 | 320.7 | valid | — |
| E11 | 24 | Gadus morhua | Gadus morhua | 是 | confirmed | 418.7 | 669.0 | valid | — |
| E12 | 35 | Gadus morhua | — | 否 | confirmed | — | — | blocked | geometry_blocked |
| E13 | 31 | Melanogrammus aeglefinus | — | 否 | confirmed | — | — | blocked | geometry_blocked |
| E14 | 32 | Melanogrammus aeglefinus | — | 否 | tentative | — | — | blocked | geometry_blocked |