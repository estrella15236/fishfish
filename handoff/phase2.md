# FishFish 阶段 2A 交接

版本：`phase2a/coverage@bc8d87bf6977b4043d41d12d6d5abb3bcfa45cd2`（dirty=True）
入口：`python tools/run_demo_workflow.py --phase coverage --resume`

## 结果

- A_old 旧 10 秒：7/13（53.8%）；A_new 新 10 秒：7/13（53.8%）；均错种 0、重复 0。
- B 41 秒原 13 尾：11/13（84.6%），错种 0，重复 0，新增 21, 22, 31, 32。
- C 41 秒全部 21 个体：14/21（66.7%），错种 0。
- 长度：MAE 7.79 mm，MAPE 2.6%（n=11，全部完整帧）。
- 10 秒热运行 33.2 s；41 秒 74 s。

## 关键修改

1. 拆分检测/跟踪资格与测长资格：重叠/掩膜边界只拦测长，不再丢整条观测。
2. 轨迹分层选帧：测长帧覆盖轨迹不同时间段；重叠门禁 0.30。
3. cod/Haddock 双向决策：cod p>=0.9 接受 cod；Haddock 中间区默认复核，Haddock 头 >=0.9 时高置信恢复。
4. 41 秒输入由官方 ZIP 成员构建；A/B/C 分母固定不合并。

## 未完成

- 26 仍偏 cod；35 仍偏 Haddock，均未产生错误重量。
- 31 长度高估 17%，是最大长度误差。
- FishVIS 无逐鱼实称；Killifish 当前 MAPE 13.51%，未优于 fold 均值 12.76%。

产物：`reports/phase2-coverage.json`、`validation/phase2/*`、`configs/selected-pipeline.json`。
