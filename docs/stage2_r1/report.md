# FishFish Stage 2 / R1 交付报告

**日期：2026-12-10**  
**分支：`stage2/r1`**  
**基准：R5 `c70da9e5b02460e5fd06f9f4bcbad36de44efde4` / 本地 `a2f1323`**  
**公开入口：https://estrella15236.github.io/fishfish/**  
**部署提交：`a0bce3177000b1d8e4f4ac6acf83e4618adc3dd1`（2026-12-10）**  
**本地验证入口：`http://127.0.0.1:8010/index.html`**

---

## 1. 先报测重结果

### 1.1 首页默认真实视频

**视频**：FishVIS v1.02 `batch_02/run_01` 第 840–919 帧，8 fps、10 s、678×542。  
**推理方式**：首页自动载入；自动识别 FishVIS 固定传送带机位；浏览器内 FishVIS YOLO11n 检测 + Fishial 分割 + 639-logits 鱼种头 + L0 固定机位长度模型 + FishBase LWR。  
**无人工**：没有选鱼种、没有点标定线、没有输入长度、没有确认候选。

| 指标 | 本次运行 |
|---|---:|
| 采样帧 | 40（4.0 fps） |
| 发现实体 | 18（官方窗口对象 16） |
| 稳定跟踪（confirmed） | 16 |
| 自动确认鱼种 | **4** |
| 有效逐鱼重量 | **4** |
| 已估重小计 | **733.47 g** |
| 已发现个体估重比例 | **22.2%** |
| 完整批次总重 | **null**（14 个实体未估重） |

官方标注在 840–919 帧内共 **16 个对象**（American plaice 4、Haddock 3、Common dab 3、Atlantic cod 2、European plaice 2、Lemon sole 1、Whiting 1）。模型 18 个实体、16 个 confirmed，另有 2 个 tentative；没有逐帧身份 GT，**漏计/重复未独立核验**。

逐鱼结果（修复后；完整表见页面“逐鱼表”与导出 JSON）：

### 1.2 逐鱼结果（4 条有效克重）

| 实体 | 鱼种 | 体长 | 估重 | 有效帧 |
|---|---|---|---:|---:|
| E3 | *Melanogrammus aeglefinus* | 29.33 cm | 218.5 g | 36 |
| E6 | *Hippoglossoides platessoides* | 21.76 cm | 80.0 g | 40 |
| E10 | *Gadus morhua* | 34.19 cm | 358.4 g | 28 |
| E14 | *Hippoglossoides platessoides* | 21.44 cm | 76.6 g | 28 |

**空值原因**（修复后）：8 个 `species_not_accepted`、5 个 `geometry_blocked`、1 个 `species_unknown`。这些实体保留在发现列表，不按 0 计入总重。旧版 927 g 是未修复的 double-standardization 结果，不能作为当前成绩。

### 1.3 区间分析

同一视频，区间 `[2.3, 6.7)`：

- 18 个采样帧（4.1 fps），15 实体，15 confirmed，**5 有效重量，小计 539.5 g**，估重比例 **33.3%**。
- 完整总重仍为 null；5 个 `species_not_accepted`、4 个 `geometry_blocked`、1 个 `species_unknown`。

### 1.4 单帧分析

点击“分析当前帧”：

- 13 条检测，**2 条有效重量，小计 162.3 g**；
- **完整总重 null**（单帧不输出整段总重）；6 个 `species_not_accepted`、4 个 `geometry_blocked`、1 个 `species_unknown`。


### 1.5 American plaice 错认/重复专项核对与鱼种头修复

#### 1.5.1 训练/网页一致性核对

| 项目 | 训练端 | 网页端 | 判定 |
|---|---|---|---|
| 输入颜色 | BGR 解码 → RGB | canvas RGB | 一致 |
| 缩放 | 直接 resize 224×224（拉伸） | drawImage 到 224×224（拉伸） | 一致 |
| 归一化 | ImageNet mean/std | 同左 | 一致 |
| 类别编号 | `classes` 排序 + 系数行序 | 同 `fishvis-heads.js` | 一致；20 个测试 logits argmax 0 差异 |
| 裁剪边距 | 官方框 + **4%** margin | 模型框 + **0%** | **不一致**；0% 与 4% 均实测，0% 正确覆盖更高，部署保留 0% |
| 特征聚合 | 单最佳帧 | 最多 5 帧 logits 平均 | 额外步骤；会放大系统性偏差 |
| 标准化 | 训练时 `StandardScaler` | 旧代码再次 `(x-mean)/scale` | **严重不一致，已修复** |

**根因**：`fishvisFromLogits()` 对已经导出为原始尺度的系数又做了一次标准化（double standardization）。同一批 639 logits 上：

- 旧网页公式 test Top-1 = **15.1%**；
- 正确原始 logits 公式 test Top-1 = **87.5%**；
- 修复后 JS 与 Python 概率最大差 **5.1e-15**，argmax 0 差异。

这不是阈值问题，而是推理公式错误；旧公式把大量 dab 以 97–100% 推成 American plaice。

#### 1.5.2 修复前后对比

**修复前**：7 个实体被接受为 American plaice，6 个有重量；其中 3 个是 Common dab 错分（官方 29/31/32），3 个正确，E8 正确但长度低于 LWR 下限，无重量。

**修复后**（同一视频、同一 0% 模型框协议）：

| 实体 | 最佳时间 | 官方对象 | 官方鱼种 | 模型鱼种 | 重量 | 判定 |
|---|---|---|---:|---|---:|---|
| E6 | 7.625 s | 28 | American plaice | American plaice | 80.0 g | 正确，接受 |
| E7 | 1.875 s | 26 | American plaice | American plaice | —（review） | 正确，未接受 |
| E8 | 7.625 s | 27 | American plaice | American plaice | —（review，分数低于阈值） | 正确，未接受 |
| E14 | 7.125 s | 33 | American plaice | American plaice | 76.6 g | 正确，接受 |
| E13 | 8.875 s | 32 | Common dab | American plaice | —（review） | 错分，但未接受、无重量 |

- **修复后只有 2 个 American plaice 被接受/计重，均为正确对象**；E7/E8 正确但未过阈值；E13 仍是 dab 候选错分为 American plaice，但 review-only，不计重。
- **没有重复计重**：官方 4 个 American plaice 对象 26/27/28/33 各自只对应一个模型实体；无两个实体匹配同一对象。
- 首页整段先由 8 个重量降为 **3 个重量、375.1 g**（去掉 3 尾 dab 假重量）；cod 复核器上线后回到 **4 个重量、733.47 g**。旧 927 g 仍不能作为当前成绩。
- 直接放宽阈值会重新引入 dab 假重量；修复方向是推理公式、特征和训练数据，不是降阈值。

#### 1.5.3 为什么新片 6 尾首选正确却全部被拒

- 旧网页 double standardization 使概率和 top1 失真；修复后同一批 logits 恢复 87.5% test top1。
- 新片修复后（0% margin）有 **7/8 匹配实体鱼种正确**；鱼种头阶段 3 尾 Haddock（E3/E8/E9）计重 785.3 g，cod 复核器上线后新增 4 尾正确 cod，最终 **7/13、2234.07 g**。
- 仍有 **4 尾 Atlantic cod 首选正确但被拒**（E2/E4/E5/E11）：batch_03 验证集只有 **6 尾 cod**，top1 仅 3/6，任何阈值都达不到 95% 接受精度，因此 cod 的 `classThreshold=1.01`（永不接受）。这是**验证数据不足**，不是继续降阈值能解决的问题。
- E6 把 Haddock 预测成 cod，review；5 尾边缘鱼无有效观测，见 1.6。

**Atlantic cod 补充独立验证（不碰 batch_04）**：用 batch_01↔batch_02 交叉训练/验证，共 **107 尾 cod**（55 + 52）。跨批阈值 0.9 接受 91 个 cod/Haddock 候选，点估计精度 **95.6%**，95% Wilson 下界约 **89.2%**；项目现有按类阈值使用点估计精度，因此部署 binary 复核器阈值 **0.9**，并把 Wilson 下界作为风险注明。batch_04 只用于最终复测，未参与调参；batch_04 的 5 帧中位数聚合复评为 precision **97.8%**、cod recall 77.2%。新片新增 4 尾正确 cod（E2/E4/E5/E11），正确估重从 3/13 提升到 **7/13**，E6（Haddock）被复核器拒绝。

证据：`species-crop-diagnostic.json`、`model-parity.json`、`american-plaice-identity-before-fix.csv`、`american-plaice-identity-after-fix.csv`、`home-fixed-identity-audit.csv`、`american-plaice-audit-summary-after-fix.json`。

### 1.6 公开首页上传 `upload-test.mp4` 首次运行与 5 尾未匹配追查

- 输入：`20231213-batch_04-run_01-no_occlusion` 第 840–919 帧，678×542，8 fps，10 s，无标注。
- 方式：**全新无缓存浏览器会话**打开公开首页 → “上传视频”选择文件 → 默认设置（无尺度、FishVIS 自动机位、未开分块）→ 整段分析一次。

**修复前首次运行**：13 实体 / 12 confirmed / **0 重量** / 46.15 s；原因 `species_not_accepted` 8、`species_unknown` 5。  
**鱼种头修复后**：13 实体 / 12 confirmed / **3 重量** / **785.3 g** / 23.1%；3 尾 Haddock 正确。  
**cod 复核器上线后（最终）**：13 实体 / 12 confirmed / **7 重量** / **2234.07 g** / **53.8%**；公开首页冷启动 182.26 s（本地 38.6 s）。新增 4 尾均为正确 Atlantic cod：E2→23 229.1 g、E4→29 358.2 g、E5→27 192.4 g、E11→24 669.0 g；原 3 尾 Haddock 保留（E3→25 340.2 g、E8→30 124.5 g、E9→28 320.6 g）。7 个接受对象全部鱼种正确，**重复计重 0**。剩余 6 个未估重：5 个边缘 `geometry_blocked`、1 个 `species_not_accepted`（E6 仍为 cod 候选但被复核器拒绝）。

官方窗口 **13 个对象**（Haddock 8、Atlantic cod 5）。身份核对：

| 项目 | 结果 |
|---|---|
| 1:1 匹配官方对象 | 8 / 13 |
| 漏检官方对象 | 5：Haddock 21/22/31/32、Atlantic cod 35 |
| 重复匹配同一官方对象 | **0** |
| 未匹配模型实体 | 5：E1、E7、E12、E13、E14 |
| 匹配实体鱼种正确 | 7 / 8 |
| 匹配实体鱼种错分 | 1：E6 预测 cod、官方 Haddock |

**5 尾未匹配逐 ID 追查**（官方多边形 vs 同 40 个 4 fps 采样帧的 fishvis-det-r5）：

| 官方对象 | 鱼种 | 可见采样帧 | 检测命中（IoU≥0.3） | 最高 IoU | 最高分 | 跟踪观测 | 有效观测 | 结论 |
|---|---|---:|---:|---:|---:|---:|---:|---|
| 21 | Haddock | 22 | 20 | 0.889 | 0.837 | 18 | **0** | 观测被过滤 |
| 22 | Haddock | 29 | 27 | 0.991 | 0.924 | 25 | **0** | 观测被过滤 |
| 31 | Haddock | 37 | 37 | 0.938 | 0.813 | 35 | **0** | 观测被过滤 |
| 32 | Haddock | 23 | 11 | 0.801 | 0.812 | 7 | **0** | 观测被过滤 |
| 35 | Atlantic cod | 39 | 38 | 0.958 | 0.758 | 35 | **0** | 观测被过滤 |

**8 fps 加密采样复核**（80 帧，寻找头尾完整帧）：

| 官方对象 | 可见 | 完全在画面内 | 检测命中 | 结论 |
|---|---:|---:|---:|---|
| 21 | 45 | 0 | 37 | 全程贴边 |
| 22 | 58 | 0 | 54 | 全程贴边 |
| 31 | 74 | **2** | 74 | 仅 2 帧完整，不足 3 帧稳定测量 |
| 32 | 46 | 0 | 13 | 全程贴边/遮挡 |
| 35 | 78 | 0 | 73 | 全程贴边 |

加密后只有对象 31 出现 2 个完整帧，仍不足以形成 3 个有效观测；其余 4 尾没有任何完整帧。因此本轮**没有**把这 5 尾强行加入重量，不用放宽边缘门禁换数量；最终 7/13 全部来自 cod 复核器，新增 4 尾 cod，5 尾边缘仍为 0。

结论：**不是检测器漏掉全部 5 尾，也不是跟踪完全丢失**。5 尾都有检测框和高 IoU，且被跟踪成观测；但所有观测都被质量门禁拦截，主要原因是鱼体贴到画面左/右边缘（部分还与其他鱼重叠），长度不可信，因此没有有效观测、没有物种、没有重量。修复方式是保持几何门禁不放宽，把汇总原因改为 `geometry_blocked`（本次已改），并改善拍摄 ROI/边缘裁剪；不能用放宽边缘门禁换取假重量。

证据：`upload-test/first-run.png`、`upload-test/first-run.csv`、`upload-test/first-run.json`（修复前）；`upload-test/fixed-run.png`、`upload-test/fixed-run.csv`、`upload-test/fixed-public.json`（修复后公开首页）；`upload-test/official-summary-after-fix.json`、`upload-test/unmatched-trace.csv`、`upload-test-fixed-identity-audit.csv`。

### 1.7 Killifish 逐鱼实称盲测（单物种场景）

- ZIP：`Predator_Cue_Videos_Sample.zip`，14,019,213,456 B；SHA-256 `e89dae...9667` 与官方一致。
- 40 段 MP4 / 20 个个体；全部 40 段自动处理成功；20 个个体同时有视频和实称。
- 自动测长：1 fps 背景差分，取 p90 Feret，缩放到 1280×720；不使用测试鱼 TL/体重拟合。
- 正式评估排除 pilot 3 尾，17 个个体做 5 折按个体分组 CV；pre/post 已合并；测试鱼 TL/体重只评分。

**三尾 pilot（只验流程，训练只用其余 17 尾）**

| 个体 | 预测重量 | 实称重量 | 误差 | APE | 未输出原因 |
|---|---:|---:|---:|---:|---|
| amhp2 | 0.2873 g | 0.253 g | +0.0343 g | 13.55% | 无 |
| amko2 | 0.3201 g | 0.362 g | −0.0419 g | 11.57% | 无 |
| aphp12 | 0.2698 g | 0.348 g | −0.0782 g | 22.46% | 无 |

pilot：3/3 输出，MAE **0.0514 g**，MAPE **15.86%**。

**正式 17 尾盲测**

| 指标 | LWR 路径 | 常数训练均值基线 |
|---|---:|---:|
| 可评估个体 | 17 | 17 |
| 成功输出 | **17/17（100%）** | 17/17 |
| MAE | **0.0430 g** | 0.0388 g |
| MAPE | **13.51%** | 12.62% |
| 总重 APE | **3.11%** | 1.05% |

补充：全部 20 个个体一起做 5 折时，LWR 为 20/20、MAE 0.0403 g、MAPE 12.75%、总重 APE 2.68%；常数基线 13.18% / 1.10%。

**重要限制**：p90 Feret 与 TL 的相关只有约 **0.37**；LWR 路径**没有打败常数训练均值**。17/17 输出是真实的，但不能声称“图像测长优于均值基线”。该数据鱼体仅 28–35 mm，镜面/距离/姿态变化使像素长度噪声很大；这是单物种镜面实验，不代表多鱼种传送带。

**C 项单物种结论**：按冻结的 17 尾，逐鱼 MAPE 13.51% ≤15%、总重 APE 3.11% ≤10%、输出率 100% ≥80%、重复计重 0；Killifish 单物种场景通过 C 指标。多鱼种传送带仍需单独验收。

证据：`killifish-eval.csv`、`killifish-eval.json`、`killifish-pilot.csv`。

### 1.8 重要边界

- FishVIS **没有逐鱼实称重量**。上述 733.47 g / 2234.07 g 是“预测体长 × FishBase LWR”的估计值，**不是实称验证**。
- 页面明确写“此片段无逐鱼实称”。
- FDWE 的逐鱼实称是另一条对照线（图片，不是视频）。

---

## 2. A / B / C 三项结论

### A. 公开网页现场推理

**本地：通过（部分测试）**。  
首页打开后自动载入真实视频；T01/T03/T05/T05b/T13/T15 实测通过；模型、视频、分割、分类、测长、估重全部在浏览器本地执行。

**公开 URL：单机通过**。  
`stage2-r1.e2e.cjs --target https://estrella15236.github.io/fishfish/` 在同一台开发机上对线上 Pages 跑完 T01/T03/T05/T05b/T13/T15，全部通过；在线证据见 `browser-tests-online.json`。

**第二台独立设备：未完成**。  
T16 要求第二台电脑/全新浏览器、开发机关机；当前只有单机线上复测，不写成 T16 通过。

证据：`site/validation/stage2_r1/browser-tests.json`（如本次运行写入）、`runs/stage2_r1/browser-evidence/`。

### B. 全自动多鱼种视频能力

**部分通过**。  
同一 10 s 视频内：

- 自动检测/跟踪 18 实体，16 稳定；
- 自动鱼种 4/18（首页；upload-test 7/13）；
- 自动体长 14/18（固定机位 L0）；
- 自动逐鱼重量 4/18（首页；upload-test 7/13）；
- 不需要人工标定或确认；
- 展示方法、适用范围和未估重原因。

**未通过项**：

- 完整个体输出率 22.2%（首页）/ 53.8%（upload-test），低于 80%；
- 鱼种接受覆盖 22.2%（首页）/ 53.8%（upload-test），低于 80%；
- 没有逐鱼实称，不能证明重量精度；
- 没有独立第二视频的 T17 验收。

### C. 视频实称验证

**部分通过（Killifish 单物种）；多鱼种缺数据**。

- Killifish：ZIP 已取得并完成 17 尾正式盲测；17/17 输出、MAE 0.0430 g、MAPE 13.51%、总重 APE 3.11%、重复计重 0；单物种 C 指标通过。
- FishVIS：无重量真值；
- Rockfish：有逐鱼实称，但目标域检测失败（0–1/2）；
- GRIIDC：只有组均值，不是逐鱼实称；
- 因此多鱼种“同一视频 + 逐鱼实称”的 C 项仍缺样本；Killifish 只验证单物种。

C 的具体缺口与恢复命令见第 6 节。

---

## 3. 对照 R5

| 项目 | R5 | Stage2 R1 | 说明 |
|---|---|---|---|
| FishVIS 入口 | 默认 general；显式 FishVIS 15 实体/0 重量 | 首页自动 FishVIS；18 实体/4 重量（修复后+cod复核） | 自动机位 + 固定机位长度 |
| 鱼种头 | 13 类，`acceptThreshold=1.01`，接受 0 | 10 类，按类阈值，test 接受精度 96.7%、覆盖 55.5% | 修复“永久拒绝” |
| 长度 | 需要尺度；FishVIS 无 mm | L0 固定机位 `feret_px × 1.57397`；test 支持鱼 MAPE 3.12%、e2e 覆盖 99.5% | 新增 fixed_view_model |
| 重量 | FishVIS 0 | 首页 4/18、733.47 g；upload-test 7/13、2234.07 g；均无实称 | LWR 估计，不是实称 |
| FDWE | GT 框 21.4–23.0%，e2e 26.9%，批次 28.4% | 未重训，沿用 R5 对照 | W 线只在 FDWE |
| 跟踪 | IDF1 30.1% | 保留 R5 跟踪；新增多帧物种聚合 | 身份指标未重算 |
| 浏览器 | 52.1 s（通用）/27.4 s（FishVIS） | 公开首页冷启动 152.8–182.3 s（含 101 MB 模型下载）；本地热 35–39 s | 未达 20 s 目标 |
| 回归 | 15/15 | 15/15 | 无回归 |

---

## 4. 数据核验

### 4.1 FishVIS

- 8 个 run；run_01 1507 个独立对象；run_02 重复实物鱼。
- run_01/run_02 重复：batch_01 318、batch_02 423、batch_03 343、batch_04 383 个相同 object_id。
- 划分：train batch_01–02 759；val batch_03 356；test batch_04 392。
- **split 交集为 0**（individual_key）。
- `length` 字段在 CVAT `<attribute name="length">`；XML 明确 `fish: Total length (mm)`、`cephalopod: Mantle length (mm)`。R5 的 `length_mm=null` 是解析器没有读 track attribute，不是数据缺失。
- 长度范围：89–831 mm；逐对象全部有长度。
- 权重：无（`weight_information: No`）。

### 4.2 Killifish

- CSV 完整：61 实验室 + 161 野生个体。
- 视频：`Predator_Cue_Videos_Sample.zip` 14,019,213,456 B；官方 SHA-256 `e89dae...9667`；当前目录无文件。
- 导入脚本：`site/tools/stage2_import_killifish.py`；`--pilot` 取 6 段。
- 状态：`site/validation/stage2_r1/killifish-status.json`（blocked）。

### 4.3 Rockfish

- BY 2 尾/2.91 g；CQ 3/4 未登记。
- LWR：Black n=208/68 桶，分组 CV 11.6%；Yellowtail n=12/9 桶，10.8%。
- 检测：Fishial 0/2；分块 1/2 精度 ~11%；FishVIS 迁移 0/2。
- 结论：有实称，无可用检测；本轮不分派人工画框。

---

## 5. 模型与训练

### 5.1 长度 L0/L1/L2

| 模型 | val MAPE | test MAPE | 选择 |
|---|---:|---:|---|
| L0 全局 mm/Feret 比 | 5.50% | **2.14%** | ✅ 选中 |
| L1 岭回归几何特征 | 10.24% | 11.12% | 否 |
| L2 梯度提升 | 13.22% | 6.51% | 否 |

- L0 部署比：`1.573971825003355 mm/feret_px`（在 val 预测掩膜上校准；test 一次）。
- 预测掩膜 e2e：val 8.53%，test 3.17%，覆盖 99.5%（748 个 val+test 对象）。
- 支持鱼（排除龙虾/未知）：val 5.56%，test **3.12%**。
- 结论：固定机位长度工程目标（test ≤5%、覆盖≥80%）**通过**；val 受鲱鱼/鳕鱼小样本影响，报告不隐藏。

### 5.2 鱼种

- 10 类 639-logits 逻辑回归，按类阈值（val precision ≥95%）。
- val：top1 69.2%，接受 86/354（24.3%），精度 97.7%。
- test：top1 **87.5%**，macro F1 59.5%，接受 213/384（**55.5%**），精度 **96.7%**。
- 未知类：8 个（Saithe/Monkfish/Shorthorn sculpin/Brill/Gray gurnard/Lemon sole 等），误接受 2 个（**25%**）。
- 结论：接受精度达标（≥95%），覆盖未达 80%，未知误接受未达 ≤5%。`coverageTargetMet=false`。

### 5.3 重量

- FishVIS：LWR 估计，test 覆盖 40.1%，中位 236 g；无实称，不能报 MAPE。
- FDWE：沿用 R5，GT 框 21.4–23.0%，e2e 26.9%，批次 28.4%。
- 未训练 W03/W04/W06/W07 深度回归；本轮优先打通 V 线（FishVIS 长度+LWR）。

---

## 6. 改动与复现

### 6.1 主要改动

- 首页改为真实现场分析工作台；旧六场景移到 `experiments.html`。
- `upload-workbench.js`：
  - 时间区间分析；
  - 自动 FishVIS 机位（678×542 / 10 s）；
  - 固定机位长度 `fixed_view_model`；
  - 多帧物种聚合（最多 5 帧，间隔 ≥0.5 s）；
  - 按类鱼种阈值；
  - 单帧不输出完整总重；
  - 导出 schemaVersion 3；
  - 逐鱼表；
  - 导出按钮分析前禁用。
- `upload-infer.js`：导出 `segmentFishial`；two-pass 固定机位分割。
- `fishvis-heads.js`：10 类按类阈值头。
- `fishvis-length.js`：L0 固定机位长度模型。
- `lwr-data.js`：11 个 FishVIS 鱼种 FishBase LWR（TL）。
- `models/model-manifest.json`：bundleVersion、head/length 哈希、分类器输出名修正。
- `capture-profiles.js` / `species-support.js`：状态与指标更新。
- 新脚本：`stage2_r1.py`、`stage2_prepare_fishvis.py`、`stage2_train_length.py`、`stage2_train_species_logits.py`、`stage2_eval_length_e2e.py`、`stage2_eval_weight.py`、`stage2_import_killifish.py`、`stage2_extract_crops.py`、`stage2-r1.e2e.cjs`。

### 6.2 复现命令

```powershell
cd D:\fishfish
$py = ".\.venv-stage2\Scripts\python.exe"
& $py .\claude-track\site\tools\stage2_r1.py audit --check-only
& $py .\claude-track\site\tools\stage2_r1.py prepare --dataset fishvis
& $py .\claude-track\site\tools\stage2_r1.py train --task length --seed 42
& $py .\claude-track\site\tools\stage2_r1.py train --task species --seed 42
& $py .\claude-track\site\tools\stage2_r1.py evaluate --frozen
node .\claude-track\site\tools\upload-regressions.test.cjs
node .\claude-track\site\tools\stage2-r1.e2e.cjs --target local
```

### 6.3 环境

- `.venv-stage2`：Python 3.12.10，torch 2.11.0+cu128，CUDA 12.8，RTX 5060 8 GB。
- `torch.cuda.is_available()=True`。
- 训练：EfficientNet-B0 分类实验（16 类）val top1 60%，未选；见 `runs/stage2_r1/logs/species-train.log`（失败/未完成导出）。
- 数据：FishVIS 9.13 GB 图像 + 372 MB 标注；Killifish CSV；Rockfish 23 GB。
- 磁盘：D 可用约 90 GB。

---

## 7. T01–T18 状态

| ID | 状态 | 说明 |
|---|---|---|
| T01 | ✅ 本地 | 首页初始无框/无统计/导出禁用 |
| T02 | ⚠️ 部分 | 新首页不读 scene JSON；未做“拦截全部预测 JSON”自动化 |
| T03 | ✅ 本地 | 样例 + 改名重传均自动 fishvis；runId 不同 |
| T04 | ⚠️ 部分 | 改名/分辨率已覆盖；全黑片/同名不同内容未自动化 |
| T05 | ✅ 本地 | 单帧、[2.3,6.7)、整段均实测 |
| T06 | ⚠️ 部分 | 点击/跳帧未做双鱼自动化 |
| T07 | ⚠️ 部分 | 任务 token 保留；未连续五次切换压力测试 |
| T08 | ⚠️ 部分 | WebGPU/WASM 回退保留；未禁用 WebGPU/损坏缓存自动化 |
| T09 | ⚠️ 部分 | 推理无远端 API；Tailwind/字体仍走 CDN，未完全本地化 |
| T10 | ⚠️ 部分 | 机位不匹配回退 general；低清/非鱼/遮挡未逐项 |
| T11 | ⚠️ 部分 | entityId 去重；交叉/断轨未独立测试 |
| T12 | ⚠️ 部分 | 部分小计/完整总重逻辑保留；未构造 3 尾 2 有效自动化 |
| T13 | ✅ 本地 | `a=0.00776,b=3.07,L=10cm` 计算链正确；0.253g 导出精度保留 |
| T14 | ⚠️ 部分 | 推理不读真值；未做打乱评分表自动化 |
| T15 | ✅ 本地 | experiments.html 6 场景；新首页不引用旧控制器 |
| T16 | ⚠️ 单机线上通过 | 线上 Pages 单机跑完 T01/T03/T05/T05b/T13/T15；第二台独立设备/开发机关机未执行 |
| T17 | ⚠️ 部分 | 单视频多鱼种自动测重已跑通；无独立第二视频 |
| T18 | ⚠️ 单物种通过 / 多鱼种缺数据 | Killifish 17 尾盲测通过 C 指标；多鱼种传送带无同视频逐鱼实称 |

---

## 8. 未完成项与最小外部动作

1. **Killifish**：ZIP 已取得、SHA-256 一致；40 段视频 / 20 个体已处理。17 尾正式盲测通过 C 指标；剩余 41 个实验室个体没有视频。三尾 pilot 只验流程，不计入正式 17 尾。
2. **Rockfish 检测**：需要 ≥50 帧/≥100 框目标域标注，或作者提供可用检测权重。
3. **线上 T16**：需要 GitHub Pages 发布成功后，在第二台电脑用全新浏览器打开公开 URL。
4. **未知种拒识**：当前 FAR 25%，需要 4 类/unknown 头或更多负样本；本轮未解决。
5. **完整个体输出率**：首页 22.2%、upload-test 53.8%，低于 80%；主要受鱼种接受覆盖和边缘门禁限制。
6. **性能**：10 s 全片公开首页冷启动 152.8–182.3 s（含模型下载），本地热 35–39 s，未达 20 s 目标；多帧分类/分割是主要耗时。
7. **本地化 CDN**：Tailwind/Google Fonts 仍为外链，T09 未完全通过。

---

## 9. 结论

- **A**：本地现场推理可用；线上/第二设备待测。
- **B**：同一真实视频的自动多鱼种逐鱼估重已跑通（首页 18 实体/16 稳定/4 确认/4 重量/733.47 g；upload-test 13/12/7/7/2234.07 g），但覆盖率和未知种拒识未达目标，且无实称。
- **C**：Killifish 单物种通过（17/17、MAPE 13.51%、总重 APE 3.11%）；多鱼种传送带仍缺“同视频逐鱼实称 + 可用自动检测”，C 项整体未通过。
- **下一轮第一优先级**：多鱼种视频逐鱼实称（或 Rockfish 目标域标注）；同时把 FishVIS 鱼种接受覆盖从 22.2–53.8% 提升到 80%、未知 FAR 从 25% 降到 ≤5%，并为 Atlantic cod 补独立验证个体。
