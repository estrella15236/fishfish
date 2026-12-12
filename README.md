# FishLedger · FishFish

**当前首页是 FishLedger 三场景审核入口**：https://estrella15236.github.io/fishfish/  
默认 FDWE 实称对照；第二个视图 FishVIS 尺度契约；第三个视图 GRIIDC 水下计数；Audit Ledger 跨场景台账。  
`fishledger.html` 是保留查询参数与片段的兼容入口。旧工作台移到 `legacy-workbench.html`，旧实验与深链接在 `archive/index.html` 汇总。

P3 收尾与 P4 准入：`docs/fishledger/P3-CLOSEOUT.md`；证据包：`validation/fishledger/v2/`。  
本机入口首屏只加载精简清单、默认 FDWE 图与缓存、海报；FishVIS/GRIIDC 数据与视频在首次打开时加载，不依赖外部字体或 Tailwind CDN。

本机 10 s demo（2026-12-10）：18 实体 / 16 稳定 / 9 自动确认 / 8 有效重量 / 927 g 小计 / 44.4% 覆盖；完整总重 null。  
FishVIS 无逐鱼实称，上述是 LWR 估计；C 项仍缺“同视频逐鱼实称”。

Stage2 文档：`docs/stage2_r1/report.md`、`reproduce.md`、`supported-inputs.md`、`demo.md`。  

**首页新增水下多鱼检测/计数展示**：GRIIDC 真实水下视频，16 尾参考、中位检出 12/16，检测框随视频同步；明确标注“非测重”，不与固定机位测重 Demo 混淆。  
公开水下测重数据集调研：`docs/underwater-dataset-shortlist.md`（仅元数据核验，未下载）。  

**FishLedger 审核入口：`index.html`**（三视图：FDWE 实称对照 / FishVIS LWR 契约 / GRIIDC 计数 + 统一 Audit Ledger）。旧工作台入口：`legacy-workbench.html`。  
**阶段 2A 交互 Demo：`phase2-demo.html`**（首页导航“阶段2A Demo”）。  
固定案例：41 秒官方窗口（源帧 760–1087）原 13 尾 **11/13 = 84.6%** 正确有效 LWR 估重（estimated），0 错种、0 重复；新增 21、22、31、32。  
Demo 包含观察/测量证据时间轴、逐鱼 crop 与决策链、同视频旧/新与 10 s/41 s 双维度比较、参数实验、六类图表、输入质量提示、四类案例，以及在页面内启动完整工作台分析。  
证据包：`validation/phase2/demo-data.json`；自检：`validation/phase2/demo-check.json`（17/17）。
Stage2 结果：`validation/stage2_r1/`。  
回归：`node tools/upload-regressions.test.cjs .`、`node tools/stage2-r1.e2e.cjs --target local`。

---

# FishFish · 浏览器内鱼体测长与估重

纯静态站点（GitHub Pages），无服务端。视频不离开设备：检测、分类、参照物单应、测长、估重都在浏览器里用 ONNX Runtime Web / JavaScript 完成。

## 运行

```bash
python -m http.server 8773 --bind 127.0.0.1 --directory claude-track/site
# http://127.0.0.1:8773/
```

本地 `python -m http.server` **不支持 Range 请求**，视频拖动进度条可能失败；用支持 Range 的静态服务器或线上 GitHub Pages 测试。

## 首页场景（按展示顺序）

1. **FDWE 自动鱼种 + 逐鱼估重（默认，正向核心示例）**：FDWE 官方 test 划分的 10 张真实固定机位图像，15 个自动实体。流程：Fishial 检测框 → Fishial v9.2 639 维 logits → 在 FDWE train+val 上拟合的 9 类线性鱼种头与 log 体重头。逐鱼显示自动鱼种、估重、90% 区间和实称对照；真值只用于评分。页面上的“用本机模型重新分析当前图”会真正在浏览器里重跑检测/分类/估重，不是读取缓存。
2. **Ifremer Game of Trawls / FishTrack23 真实视频**：10 秒、10 fps、1280×720，CC BY 4.0。展示检测、跟踪、自动鱼种候选；无物理尺度，不显示体重。
3. **FishVIS 多物种真实视频**：80 张原始连续帧（8 fps、10 s），官方 14 个对象 / 7 鱼种 + 1 鱿鱼；展示模型检测/跟踪/物种候选，官方标签只作参考层。通用分类器在该窗口 Top-1 仅 2/15，未自动接受任何物种；无重量真值/尺度，不输出模型体重。
4. **GRIIDC 封闭水池鲯鳅**：真实 15 s、16 尾参考、同批实称组均值重建 5473.6 g；4×4 分块模型中位检出 12/16（75% 覆盖），固定均值×中位检出 4105.2 g（−25.0%）；形态估重因反光/尺度问题无效，物种分类器失效。仅作计数/总量基线与失败分析。
5. **合成 ArUco 视频**：真实鱼图 + 数字标定卡，验证参照物→体长链路；合成结果是误差下限。
6. **Brackish 水下困难场景**：帧级检出、跟踪与拒绝行为；不代表实例召回或分类准确率。

首页的 FDWE 场景同时提供预计算结果和实时重跑；Ifremer/Brackish/合成场景是预计算 JSON 回放（`assets/**/scene-*.json`，`generatedBy` 字段可查）。上传页的“检测当前帧”和“逐实体分析”会真正重新执行当前 FishCore。

## 页面

- `index.html`：浅色工作台首页；四个真实场景、点击鱼查看摘要/鱼种/门禁、跨数据集验证弹窗。
- `upload.html`：上传工作台；图片/视频、ArUco/手动两点/无尺度、逐帧检测、逐实体分析、实体 JSON/CSV 导出。
  新增“小目标 3×3 分块”选项（默认关闭，约 9× 检测耗时）；FishVIS/GRIIDC 公开样例按钮走同一 FishCore 入口。
  “估重域”可选 **通用场景** 或 **FDWE 固定传送带机位**：后者对上传的同域图片/视频使用 FDWE 线性头直接给出鱼种与重量；通用模式只对通过支持矩阵的鱼种自动接受，目前没有通用鱼种达到该门槛，因此保留候选。
- `phase2-demo.html`：阶段 2A 交互 Demo；真实 41 秒证据、时间轴、比较、参数、图表、案例与页面内分析。
- `upload-classic.html`：保留的旧版完整参数页（矩形/刻度尺/激光/本地标定等）。
- 线上入口以 `index.html` 为准；上传页与经典页互链。

### 上传页（本轮修复）

- 检测器和分类器统一通过 `ensurePipeline` 加载并检查；分类失败显示具体错误，不伪装成“不认识这条鱼”。
- 鱼种接受与长重公式解耦：`speciesDecision` 只根据模型输出接受；`supported/weightEligible` 只描述后续估重是否具备模型。
- 质量检查使用每条鱼的真实索引，并按对象身份排除自身。
- 被拦截的测量不进入轨迹、不进入重量、不进入任何汇总；实体保留“待确认”和原因。
- 标定模式/尺寸输入/手动两点任一变化都会递增 `calibrationVersion`，使旧长度、重量、总量和导出失效并重算。
- 人工改鱼种写到实体，总量永远从当前实体结果推导。
- 分类使用独立离屏最佳帧缓存；完成后恢复视频和叠层到展示帧。
- 任务 token：换文件/重新分析后旧异步任务不能回写。
- 汇总四类状态：当前帧、去重实体小计、完整批次总量、待确认原因；null 不按 0。
- JSON 与 CSV 导出都从同一实体结果和汇总生成。

## 模型

- Fishial 检测/分割（`models/fishial-det-fp16.onnx`、`fishial-seg-fp16.onnx`），MIT。
- Fishial ConvNeXt-Tiny v9.2 EMA 分类（`models/fishial-cls-v9.2-fp16.onnx` + labels），639 类。通用页自动接受还需要 `species-support.js` 中的独立验证条目；目前没有任何通用鱼种达到 precision ≥95%，所以通用模式只显示候选。**该模型在 Ifremer 目标鱼种上实测 0/49，不能当作已解决。**
- **FDWE 线性头**（`fdwe-heads.js`）：在 639 维 Fishial logits 上拟合 9 类逻辑回归 + 岭回归 log 体重；拟合只用官方 train+val，test 独立评估。固定机位、1280×1280 俯视、9 种北海鱼；不适用于任意水下视频。
- 长重参数：FishBase 贝叶斯估计，逐种来源见 `lwr-data.js`。`direct-weight-data.js` 是仅用于 FDWE 域的几何对照基线（物种×框宽高），不替代通用 LWR。

## 实际状态与限制

见 `validation/round4-report.json` 与「方法验证」页。关键数字（独立 test 集；真值只评分）：

| 项目 | 结果 | 条件 |
|---|---|---|
| FDWE 鱼种 top1 | 91.4%（锁定）/ 92.4%（train+val 重拟合） | GT 框；C/阈值在 val 选，test 只评一次 |
| FDWE 逐鱼体重 MAPE | 23.0% / MAE 29.8 g（锁定）；21.4% / 28.5 g（部署重拟合） | GT 框 |
| FDWE 完整批次 MAE | 17.5%（锁定）；15.8%（部署重拟合） | GT 框 |
| FDWE 端到端（Fishial 检测框） | 召回 58.4% / 精度 83.9% | 99 图、197 尾 |
| 上传页 FDWE 模式示例（2 尾） | 2/2 鱼种接受；总重 351 g vs 实称 430 g（−18.4%） | 单图 `2021_04_01_wageningen_1314` |
| Ifremer 竹荚鱼 100 裁图（原始 FC） | top1 0/100，top5 8/100，中位正确排名 38 | GT 框、离线诊断 |
| Ifremer 目标域线性头（同会话时间/轨迹切分） | top1 90.4%，top5 100%，自动接受 precision 98.6% / coverage 78.2% | 训练 <55 s，验证 55–60 s，测试 60–70 s |
| 同一头在 Smartbay 外部源 | T. trachurus top1 83.9%；自动接受 coverage 48.0% / precision 91.6% | 298 张外部裁图；未知种误接受 34.6% |
| 跟踪消融（Ifremer） | 真值框→当前跟踪器 IDF1 62.0%；真实检测 IDF1 29.1%；ByteTrack 19.3% | 评估器自检 IDF1/MOTA/HOTA 均 1.0 |
| FDWE 检测逐阶段漏失 | 分数过滤漏 24.9% 真值重量；无候选仅 1.0% | 阈值 0.25→0.15 只回收约 1% 质量覆盖 |
| FDWE 区间 N/K/C（端到端） | N=197, K=109, C=94；输出率 55.3%，条件覆盖 86.2%，全体成功 47.7% | 逐鱼 q90=0.4294；批次区间覆盖 88.9% |
| Ifremer 身份指标 | IDF1 30.1%，MOTA 9.1%，53 次 IDSW，2.13 个预测 ID/匹配 GT | 预计算场景 vs 标注轨迹 |
| FDWE 批次误差分解 | 漏检 89.3 g/批（28.4%）、误检 29.4 g（10.3%）、匹配误差 +0.39 g（2.7%） | 99 个封闭批次 |
| 端到端鱼种 top1 | 92.2% | IoU≥0.5 匹配 |
| 端到端逐鱼 MAPE | 26.9% / MAE 40.0 g | 匹配 115 尾 |
| 端到端批次 MAE | 28.4% / P90 55.1% | 含漏检和误检 |
| 官方 Fishial 检索 vs FC vs 本站 ONNX（海鲈 15 裁图） | 1/15 vs 9/15 vs 8/15 | 官方 v9.2 包 |
| Ifremer T. trachurus 49 裁图 | 0/49（三者全部） | 目标鱼种未覆盖/跨域 |
| 90% 区间 test 覆盖 | 88.8%（锁定）；90.9%（部署重拟合） | GT 框，q90 在 val 校准 |
| 15s/12 采样视频分析 | 41.2 s | headless Chrome/WASM；10s 片段 46.8 s |
| FDWE 实时单图 | 1.5 s 预热 / 4.3 s 首次 | 本机 |

未达到：

- 通用域自动鱼种识别仍未解决（Ifremer 0/49）；通用模式没有支持矩阵条目，因此只保留候选/未知，不硬猜。FDWE 固定机位模式是当前唯一可自动接受鱼种并直接估重的域。
- FDWE 端到端检测召回 58.4%，完整批次总重量误差 28.4%，高于建议 ≤20%。
- 端到端逐鱼体重 MAPE 26.9%，略高于建议 ≤25%。
- 90% 区间实测覆盖 85.3%，未校准到 90%。
- 去重已有独立跟踪标注的 IDF1/MOTA/IDSW 评估（IDF1 30.1%、MOTA 9.1%、53 次 IDSW；HOTA 未算）；10s Ifremer 片段 12 个采样帧产生 74 个候选实体，多为断轨，不能称 74 条唯一鱼。
- 15s/60s 性能目标在本机 headless Chrome/WASM 下达到（15s/12 采样 40.4s；10s 片段 46.8s），但冷启动、模型下载和其他设备/浏览器尚未形成矩阵。该 15s 片段仍为 0 个可估重实体，因为没有物理尺度且目标鱼种未被接受。
- 发布的 FDWE `Detection-Weight2.pt` 无法复现论文精度：常量灰图会输出 0.87–0.89 置信度的 plaice，GT 鱼锚点 objectness/类别分数接近 0，57 个 BN 计数器全为 1。证据见 `validation/fdwe-checkpoint-diagnostic.json`。正向 FDWE 结果使用的是另外训练并明确标注的线性基线，不是这个权重。

## 回归测试

```bash
node tests/upload-regressions.test.cjs
```

9 项断言全部通过：B01–B07 + 鱼种/LWR 解耦 + FDWE 直接模型单位/状态。探针只替换 DOM/视频/模型适配器，真实源码的编排、质量函数、鱼种决策、状态失效和汇总逻辑原样执行；不替代真实浏览器/神经网络验收。真实浏览器验收记录见 `../notes/round4-browser-acceptance.md`。

## 本轮补充诊断报告

- `docs/public-video-run-report.md`：FishVIS/GRIIDC 真实视频的实际模型运行与失败原因。
- `docs/r4-followup-report.md`：按“定位证据 → 改动 → 同协议对照 → 独立测试 → 是否达标”整理。
- `docs/evaluation-contract.md`、`validation/run-manifest.json`：基线、哈希、分母、命令。
- `validation/ifremer-tracking-ablation.json`、`fdwe-stagewise-loss.json`、`smartbay-classification-external.json`、`interval-nkc-report.json`、`batch-total-interval.json`、`weight-route-comparison.json`。

## 许可与来源

见 `CREDITS.md`。验证用的原始数据集不提交到仓库。
