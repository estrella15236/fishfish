# FishFish 阶段一交接

生成：2026-12-11T04:26:46.257970+00:00
版本：`phase2a/coverage@43ba4684f090dc55fc292d2ec871d46ebe34d339`（dirty=True，digest=0d6639cbdc1844d3…）
Bundle：`phase1-core-2026-12-10`

## 启动与验证

```bash
cd D:/fishfish/claude-track/site
py -3 -m http.server 8010 --bind 127.0.0.1
python tools/run_demo_workflow.py --phase core --resume
```

单项：

```bash
node tools/upload-regressions.test.cjs .
python tools/phase1_parity_check.py
node tools/phase1-browser-check.cjs http://127.0.0.1:8010/
node tools/phase1-upload-check.cjs D:/fishfish/runs/stage2_r1/fishvis/upload-test.mp4
python tools/phase1_metrics.py && python tools/phase1_checks.py
```

## 已修复

1. 鱼种决定：`species-decision.js` 单一入口（人工 > FishVIS 头+复核器 > FDWE > 通用），状态条/详情/导出共用。
2. 身份与重量：`entity-ledger.js` 分离 tentative / experimental / valid / pending / superseded；已确认离场保留；同个体多帧聚合后只计一次。
3. 拍摄配置：内容哈希 manifest 绑定；删除宽高比自动切换；按参考分辨率换算尺度；配置/标定变更使旧派生结果失效。
4. 预测区间：按方法选择 split-conformal 或 gaussian-log，保存覆盖率与校准元数据。
5. 证据时间：bestFrameTime/validFrameTimes/measurementFrameTimes/rejectedFrames 来自真实观测；保存时间偏移与输入哈希。
6. 模型版本：支持矩阵、类别顺序、科学名由部署头生成；JS/Python 概率一致（max diff 5.10702591327572e-15）。

## 当前结果（13 对象回归片段）

- 已发现 13，已确认 12，tentative 1；有效重量 7；实验性 0；待确认 5。
- 自动接受 7/7 正确；接受覆盖率 53.8%；有效重量覆盖率 53.8%。
- 有效小计 2232.7 g；完整批次总重 null（存在 tentative/待确认）。
- 检查：{'pass': 22, 'warn': 4, 'fail': 0}；未达成项：C15_accepted_precision_ci, C16_coverage_target, C17_weight_coverage_target, C22_frame_selection_comparison。

## 差距

- 5 尾鱼在本片段从未完整入画，不能产生可信长度；目标 80% 覆盖率未达成。
- 30 s 扩展片段有 12 个有效重量，但包含额外个体且缺少已审计映射，作为下一轮候选。
- n=7 无法证明 95% 精度；需更多独立个体。
- 本片段无逐鱼实称；Killifish 17 尾（独立）MAE 0.043006824158647365 g，MAPE 13.5%。

## 阶段二已开始

- 入口：`python tools/run_demo_workflow.py --phase coverage --resume`
- 报告：`reports/phase2-coverage.json` / `reports/phase2-coverage.md`
- 结论：保持 7/13；0.6 与 val 选出的 0.348 会把 Haddock E6 接受为 cod，产生错种重量。
- 阻断：31 号两帧规则待人工核验；30 s 扩展窗口缺已审计逐对象映射；局部可见测长缺独立截断真值。
- Killifish 基线已重算：fold 均值 MAPE 12.76%，全局中位 12.27%，发布 JSON 12.62%；LWR 13.51% 未优于同协议基线。

## 阶段二继续使用的产物

- `reports/phase1-selected.json`、`validation/phase1/upload-export.json`（schema v4）
- `validation/phase1/metrics.json`、`validation/phase1/interval-eval.json`
- `configs/selected-pipeline.json`、`handoff/phase1.json`
