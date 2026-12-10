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
| 自动确认鱼种 | 9 |
| 有效逐鱼重量 | **8** |
| 已估重小计 | **927 g** |
| 已发现个体估重比例 | **44.4%** |
| 完整批次总重 | **null**（10 个实体未估重；E2E 某次运行为 7 个重量，存在运行间波动） |

官方标注在 840–919 帧内共 **16 个对象**（American plaice 4、Haddock 3、Common dab 3、Atlantic cod 2、European plaice 2、Lemon sole 1、Whiting 1）。模型 18 个实体、16 个 confirmed，另有 2 个 tentative；没有逐帧身份 GT，**漏计/重复未独立核验**。

逐鱼结果（节选；完整表见页面“逐鱼表”与导出 JSON）：

### 1.4 逐鱼结果（8 条有效克重）

| 实体 | 鱼种 | 体长 | 估重 | 有效帧 |
|---|---|---|---:|---:|
| E1 | *Hippoglossoides platessoides* | 22.82 cm | 92.6 g | 40 |
| E3 | *Melanogrammus aeglefinus* | 29.33 cm | 218.5 g | 36 |
| E6 | *Hippoglossoides platessoides* | 21.76 cm | 80.0 g | 40 |
| E7 | *Hippoglossoides platessoides* | 21.59 cm | 78.2 g | 40 |
| E12 | *Hippoglossoides platessoides* | 23.32 cm | 98.9 g | 40 |
| E13 | *Hippoglossoides platessoides* | 22.32 cm | 86.6 g | 35 |

**空值原因**：6 个 `species_unknown`、3 个 `species_not_accepted`、1 个 `length_below_formula_range`。这些实体保留在发现列表，不按 0 计入总重。

### 1.2 区间分析

同一视频，区间 `[2.3, 6.7)`：

- 18 个采样帧（4.1 fps），15 实体，15 confirmed，8 有效重量，小计 **813 g**，估重比例 **53.3%**。
- 完整总重仍为 null，因为 7 个实体未估重。

### 1.3 单帧分析

点击“分析当前帧”：

- 12 条检测，4 条有效重量，小计 293 g；
- **完整总重 null**（单帧不输出整段总重）。


### 1.5 American plaice 错认/重复专项核对

首页 Demo 的逐鱼表中，**7 个实体被接受为 American plaice**，其中 **6 个有重量**，而官方窗口只有 **4 尾 American plaice**。逐条用官方多边形按帧 IoU≥0.3 匹配后：

| 实体 | 最佳时间 | 官方对象 | 官方鱼种 | 模型鱼种 | 重量 | 判定 |
|---|---|---|---:|---|---:|---|
| E1 | 0.625 s | 29 | Common dab | American plaice | 92.6 g | **错分** |
| E6 | 7.625 s | 28 | American plaice | American plaice | 80.0 g | 正确 |
| E7 | 1.875 s | 26 | American plaice | American plaice | 78.2 g | 正确 |
| E8 | 7.625 s | 27 | American plaice | American plaice | —（长度低于 LWR 下限） | 正确 |
| E12 | 6.875 s | 31 | Common dab | American plaice | 98.9 g | **错分** |
| E13 | 8.875 s | 32 | Common dab | American plaice | 86.6 g | **错分** |
| E14 | 7.125 s | 33 | American plaice | American plaice | 76.6 g | 正确 |

**结论**：

- **不是重复计重**：4 个官方 American plaice 对象 26/27/28/33 各自只被一个模型实体匹配；7 个被接受的 American plaice 实体分别对应 7 个不同的官方对象（29/28/26/27/31/32/33），没有两个实体匹配同一对象。
- **是鱼种错分**：3 尾 Common dab（官方 29/31/32）被 639-logits 头以高置信度接受为 American plaice；6 个有重量的 American plaice 中，3 个正确、3 个是 dab 错分。
- E8 是正确的 American plaice，但 16.55 cm 低于 LWR 下限 16.6 cm，因此没有重量；这不是身份重复。
- 另有 E5（Haddock，官方 23）只是 American plaice 候选、未接受、无重量。

**直接放宽阈值会掩盖问题**：本次不是“阈值太严导致漏掉 2 尾”，而是 3 尾 dab 被高置信度错分。正确修复方向是鱼种头/特征/训练数据，不是降低接受阈值。

证据：`american-plaice-identity.csv`、`american-plaice-identity.json`、`american-plaice-contact-sheet.jpg`、`full-identity-audit.csv`。

### 1.6 公开首页上传 `upload-test.mp4` 首次运行

- 输入：`20231213-batch_04-run_01-no_occlusion` 第 840–919 帧，678×542，8 fps，10 s，无标注。
- 方式：**全新无缓存浏览器会话**打开公开首页 → “上传视频”选择文件 → 保持默认设置（无尺度、FishVIS 自动机位、未开分块）→ 整段分析一次。
- 结果：**13 实体 / 12 confirmed / 0 有效重量 / 小计 null / 46.15 s**。
- 未估重原因：`species_not_accepted` 8、`species_unknown` 5。
- 官方窗口：**13 个对象**（Haddock 8、Atlantic cod 5）。
- 身份核对：8 个官方对象被 1:1 匹配；**5 个官方对象漏检**（Haddock 21/22/31/32、Atlantic cod 35）；5 个模型实体未匹配（unknown、无有效观测）；**没有两个实体匹配同一官方对象，重复计重 0**。
- 匹配上的 8 个实体中，6 个鱼种正确，2 个错分：E6（预测 cod，官方 Haddock）、E8（预测 American plaice，官方 Haddock）。
- 证据：`upload-test/first-run.png`、`upload-test/first-run.csv`、`upload-test/first-run.json`、`upload-test/identity-audit.csv`、`upload-test/official-summary.json`。

### 1.7 重要边界

- FishVIS **没有逐鱼实称重量**。上述 927 g / 813 g 是“预测体长 × FishBase LWR”的估计值，**不是实称验证**。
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
- 自动鱼种 9/18；
- 自动体长 14/18（固定机位 L0）；
- 自动逐鱼重量 8/18；
- 不需要人工标定或确认；
- 展示方法、适用范围和未估重原因。

**未通过项**：

- 完整个体输出率 44.4%，低于 80%；
- 鱼种接受覆盖 50%，低于 80%；
- 没有逐鱼实称，不能证明重量精度；
- 没有独立第二视频的 T17 验收。

### C. 视频实称验证

**未通过 / 缺数据**。

- FishVIS：无重量真值；
- Killifish：14.02 GB 视频 ZIP 被 Dryad 账号墙阻断，只有 CSV；
- Rockfish：有逐鱼实称，但目标域检测失败（0–1/2）；
- GRIIDC：只有组均值，不是逐鱼实称；
- 因此没有“同一真实视频 + 逐鱼实称 + 可用自动检测”的完整样本。

C 的具体缺口与恢复命令见第 6 节。

---

## 3. 对照 R5

| 项目 | R5 | Stage2 R1 | 说明 |
|---|---|---|---|
| FishVIS 入口 | 默认 general；显式 FishVIS 15 实体/0 重量 | 首页自动 FishVIS；18 实体/8 重量 | 自动机位 + 固定机位长度 |
| 鱼种头 | 13 类，`acceptThreshold=1.01`，接受 0 | 10 类，按类阈值，test 接受精度 96.7%、覆盖 55.5% | 修复“永久拒绝” |
| 长度 | 需要尺度；FishVIS 无 mm | L0 固定机位 `feret_px × 1.57397`；test 支持鱼 MAPE 3.12%、e2e 覆盖 99.5% | 新增 fixed_view_model |
| 重量 | FishVIS 0 | FishVIS 8/18，927 g 小计；无实称 | LWR 估计，不是实称 |
| FDWE | GT 框 21.4–23.0%，e2e 26.9%，批次 28.4% | 未重训，沿用 R5 对照 | W 线只在 FDWE |
| 跟踪 | IDF1 30.1% | 保留 R5 跟踪；新增多帧物种聚合 | 身份指标未重算 |
| 浏览器 | 52.1 s（通用）/27.4 s（FishVIS） | 冷启动 47.4 s，热启动 45.9 s（10 s/40 帧，含多帧分类/分割） | 未达 20 s 目标 |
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
| T18 | ❌ 缺数据 | 无同视频逐鱼实称 |

---

## 8. 未完成项与最小外部动作

1. **Killifish 视频**：团队从 Dryad 登录下载 `Predator_Cue_Videos_Sample.zip`（14.02 GB）放到 `validation-data/killifish/incoming/`；然后运行 `stage2_import_killifish.py --pilot`。
2. **Rockfish 检测**：需要 ≥50 帧/≥100 框目标域标注，或作者提供可用检测权重。
3. **线上 T16**：需要 GitHub Pages 发布成功后，在第二台电脑用全新浏览器打开公开 URL。
4. **未知种拒识**：当前 FAR 25%，需要 4 类/unknown 头或更多负样本；本轮未解决。
5. **完整个体输出率**：44.4%，低于 80%；主要受鱼种接受覆盖限制。
6. **性能**：10 s 全片约 52 s，未达 20 s 目标；多帧分类/分割是主要耗时。
7. **本地化 CDN**：Tailwind/Google Fonts 仍为外链，T09 未完全通过。

---

## 9. 结论

- **A**：本地现场推理可用；线上/第二设备待测。
- **B**：同一真实视频的自动多鱼种逐鱼估重已跑通（18 实体/16 稳定/9 确认/8 重量/927 g 小计），但覆盖率和未知种拒识未达目标，且无实称。
- **C**：未通过；缺“同视频逐鱼实称 + 可用自动检测”的数据。
- **下一轮第一优先级**：由 C 的最大缺口决定——取得 Killifish 视频或完成 Rockfish 目标域标注；同时把鱼种接受覆盖从 44% 提升到 80%、未知 FAR 从 25% 降到 ≤5%。
