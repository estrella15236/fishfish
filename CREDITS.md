# 数据与模型许可

本页列出站点使用的公开数据、模型与许可。除特别注明外，图片/视频只做了裁剪、缩放与转码，未做内容修改。

## 工作区背景

`assets/fishledger-pelagic.jpg` 为 FishLedger 生成的水下鱼群远景，仅用于开场与工作区背景。检测、测量与评估均使用各场景注明的原始样本。

## 模型

- **Fishial 鱼检测 / 分割**：Wye Foundation，MIT License。
  原始权重：https://github.com/Wye-Foundation/Fishial-Fish-Identification
  本项目将其 TorchScript 权重导出为 ONNX（fp16）用于浏览器推理。
- **Fishial ConvNeXt-Tiny v9.2 鱼种分类**（`models/fishial-cls-v9.2-fp16.onnx` + labels）：
  来自 Fishial v9.2 公开权重（Wye Foundation，MIT License），639 类；本项目做 EMA 参数合并并导出 ONNX fp16。
  官方 v9.2 包的默认主路径是 embedding 与 `database.pt` 的近邻检索，并行 FC/ArcFace 是补充；本站 ONNX 是 `fc_parallel` logits。
  官方包/权重/数据库/标签的来源与 SHA-256 见 `validation/fishial-v92-provenance.json`；三条路径的独立对比见
  `validation/fishial-classifier-comparison.json`（海鲈 15 裁图：检索 1/15、官方 FC 9/15、本站 ONNX 8/15；Ifremer 49 裁图：三者均 0/49）。
- **FishSizing 分割模型**（`fish-seg.onnx`）：来自 FishSizing 项目公开权重，用于水下小目标 fallback。
- **长重参数 W = a·L^b**：FishBase 贝叶斯估计（Froese, Thorson & Reyes Jr. 2014,
  doi:10.1111/jai.12299，FishBase Ref 93245）；逐种参数与适用体长见 `lwr-data.js` / `upload-infer.js`。


## 首页真实主视频：Ifremer Game of Trawls / FishTrack23

- **`assets/demo-videos/ifremer-trawl-10s.mp4/.webm`、`ifremer-trawl-poster.jpg`、`ifremer-trawl-labels-60-70s.csv`**：
  Ifremer Game of Trawls，经 FishTrack23（Dawkins et al., 2023）VIAME 导出，**CC BY 4.0**。
  官方导出：https://viame.kitware.com/api/v1/dive_dataset/export?folderIds=%5B%2265a1a0b6cf5a99794eaa704b%22%5D
  原文件：`IFREMER-Trawl-GP024711-F3072.mp4`（1920×1080，50 fps，81.4 s）。
  修改说明：裁取原片 60–70 秒，缩放为 1280×720，转码为 MP4/WebM，去音频。
  数据集标注含 *Trachurus trachurus*、*Sardina pilchardus*、*Engraulis encrasicolus*；标注 CSV 与模型预测分开保存，未喂给模型。
  该片段没有物理尺度、体长或体重真值，因此只展示检测、跟踪与自动鱼种，不显示体重。

## Estimate weight 与 FDWE 自动鱼种和逐鱼估重

- **`assets/fdwe/test-samples/` 和 `assets/fdwe/full-test/`** 使用 Sokolova 等人（2023）发布的
  [FDWE v3](https://doi.org/10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3)，Wageningen University & Research，CC BY 4.0。
  12 张演示照片属于 99 张测试照片的一部分，切换到完整测试集后复用这 12 张并按需加载另外 87 张。
  网页使用 1280 × 1280 的 JPEG 展示副本。配对与审核使用已有测试集记录，未对展示副本重新推理。

- **`assets/fdwe/*.jpg`、`assets/fdwe/scene-fdwe.json`**：FDWE（Fish Detection and Weight Estimation），
  Wageningen University & Research，**CC BY 4.0**。
  DOI: https://doi.org/10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3
  作者：Sokolova et al. (2023), ICES Journal of Marine Science 80(7):1911, doi:10.1093/icesjms/fsad118。
  修改说明：官方 test 划分的 10 张图，缩放为 900 px 宽、JPEG 重编码。自动流程使用 Fishial 检测框与 Fishial v9.2 639 维 logits，
  再由本项目在 FDWE train+val 上拟合的 9 类线性鱼种头与 log 体重头给出逐鱼结果；真值鱼种/实称只用于评分。
  拟合与评估脚本：`tools/export_fdwe_heads.py`、`tools/eval_fdwe_e2e.py`；指标见 `validation/round4-report.json`。
- **`fdwe-heads.js`**：上述线性头的系数、域说明、残差与独立 test 指标；不是 FDWE 作者发布的 `Detection-Weight2.pt`。
- **`direct-weight-data.js`**：仅在 FDWE 固定机位域使用的“物种×框宽高”几何对照基线；不用于任意场景。
- **官方 FDWE `Detection-Weight2.pt` 诊断**：`validation/fdwe-checkpoint-diagnostic.json`。发布的权重在本项目独立加载/推理下
  不能复现论文行为（常量图高置信度输出、GT 锚点低分、BN 计数器全为 1），因此没有把它当作已恢复的模型。

## 首页场景二：Ifremer / FishTrack23 真实视频

见上节“首页真实主视频”。该片段没有物理尺度、体长或体重真值，只展示检测、跟踪与鱼种候选。

## 首页场景三：合成参照物视频

- **`assets/synthetic/aruco-single.mp4/.webm`、`assets/synthetic/scene-synthetic.json`**：
  底图来自 **AutoFish** 数据集（Aalborg University，**CC BY 4.0**），
  https://huggingface.co/datasets/vapaau/autofish
  在真实鱼图上数字合成了 50 mm ArUco 标定卡、透视变换与手持抖动，并用本站 FishCore 逐帧测量。
  为便于逐帧演示，画面中的其他鱼已用图像修复（inpainting）遮盖，仅保留目标鱼；这一修改已写在页面标签中。
  标签已写明“合成视频：真实鱼图像 + 数字合成的标定卡”。

## 首页场景四：Brackish 水下检测与跟踪

- **`assets/brackish/bigfish.mp4/.webm`、`assets/brackish/scene-brackish.json`**：
  The Brackish Dataset，Visual Analysis of People Lab, Aalborg University，**CC BY-SA 4.0**。
  Pedersen, Haurum, Gade, Moeslund & Madsen (2019), *Detection of Marine Animals in a New Underwater
  Dataset with Varying Visibility*, CVPRW 2019。
  https://www.kaggle.com/datasets/aalborguniversity/brackish-dataset
  修改说明：截取 `2019-02-22_22-22-16to2019-02-22_22-22-27_1.avi`，缩放为 960×540，转码为 MP4/WebM；
  检测与轨迹由本站 FishCore 逐帧计算。该数据集无体长、体重真值，本场景不显示体重。
  本改编作品按 **CC BY-SA 4.0** 共享。

## 离线诊断与目标域训练（不进入用户推理）

- **Ifremer 竹荚鱼 0/49 根因诊断**：`validation/ifremer-zero49-diagnostic.json`、`ifremer-zero49-montage.jpg`。
  只用 GT 框构建评估裁图；预测不读取真值。结论：FC top1 0/100、top5 8/100，错误集中于鲹科/鲭科近缘种；
  原图分辨率只改善中位排名，不改善 top1；Sardina/Engraulis 不在 639 类词表且检索库无 embedding。
- **Ifremer 同会话目标域线性头**：`validation/ifremer-targeted-training.json`、`ifremer-heads.js`。
  按轨迹切分（训练 <55 s、验证 55–60 s、测试 60–70 s，无轨迹跨切分），只用 Fishial logits 训练；
  基准 top1 0/353，目标头 top1 90.4%、自动接受 precision 98.6% / coverage 78.2%。**同会话，不是跨会话泛化，未接入站点。**
- **身份指标**：`validation/ifremer-identity-report.json`。预计算场景 vs 标注轨迹，IDF1 30.1%、MOTA 9.1%、53 IDSW。
- **FDWE 批次误差分解**：`validation/fdwe-error-decomposition.json`。漏检 89.3 g/批、误检 29.4 g、匹配误差 +0.39 g。
- **FDWE 权重原生输出诊断**：`validation/fdwe-checkpoint-diagnostic.json`、`fdwe-layout-search.json`。
  110 种通道布局均未出现训练好的检测器行为；该发布权重未接入。

## 公开真实视频证据包（2026-12-09）

- `fishfish-public-data-evidence.zip`：两段真实视频、FishVIS 80 帧与窗口标注、GRIIDC 表格/TXT、Rockfish 四张 CSV、killifish 预览配对与下载脚本。包内 `SHA256SUMS.json` 可核验。
- FishVIS：Zenodo 21682300 v1.02，CC BY 4.0；10 s 窗口 2532–2611，80 帧，7 鱼种 + 1 鱿鱼。视频 SHA-256 `975c9382...6656`。
- [FishVIS v1.02](https://doi.org/10.5281/zenodo.21682300) 上传测试片段（CC BY 4.0）：`assets/demo-videos/fishvis-b02-840-10s.mp4`，run_01 batch_04 第 840–919 帧，转码为 10 秒 MP4。下载仅更换文件名。相机配置按原文件内容匹配，标注不参与浏览器推理。
- GRIIDC：R6.x804.000:0048，DOI 10.7266/P99AAVCN，CC0；原片 `GOPR0080.MP4` SHA-256 `7e2f883e...56d1`；15 s 样例 SHA-256 `cfba3187...e7da`；参考总重 5473.6 g 来自同批实称组均值。
- Rockfish：Dryad 10.5061/dryad.ghx3ffbnk，CC0；四张作者 CSV 已核验；视频文件尚未取得（file_stream 403）。
- Behavior lab 使用 [Dryad Predator Cue Experiments](https://doi.org/10.5061/dryad.xwdbrv1pt) 的 CC0 源视频 `AMHP13pre.MP4`。截取 28–36 秒，裁切至 512 × 288（左上角 448, 416），缩放至 768 × 432，转码为无声 15 fps H.264。画面为侧拍特立尼达鳉鱼。未使用实测鱼长、重量或物种标签作为模型的输出。
- Rearing tank 沿用上方 GRIIDC 的 CC0 原始 15 秒片段和 Count 页的 15 组检测框，展示逐帧检出数。
- 用途：真实视频展示、参考标签/长度评估、计数/总量基线；不得把官方标签或参考总重写入推理。

## 外部独立验证：Smartbay / DIGI4ECO

- Zenodo record 20398591，DOI 10.5281/zenodo.20398591，文件 `digi4eco_smartbay_labels_v115i.zip`，
  381,784,184 bytes，MD5 `4fe57259298db187f4a46d1719a8e68f`，**CC BY 4.0**。
- 用途：仅作外部分类/未知种验证；该数据集没有逐鱼重量或完整轨迹真值，不能用于重量/总量验收。
- 本项目使用其 test 划分的 T. trachurus 298 个框和 19 类非目标鱼 298 个框；训练主模型未使用该测试集。
- 详细结果：`validation/smartbay-classification-external.json`、`smartbay-rejection-calibration.json`。

## 方法验证用数据（不上首页）

- **USGS FishScale**（圆虾虎鱼，逐尾体长+体重）：doi:10.5066/P9E1DTYB，**CC0 1.0**。
- **AutoFish**（6 类，逐尾体长+掩膜）：https://huggingface.co/datasets/vapaau/autofish，**CC BY 4.0**。
- **FDWE**（9 种北海鱼，逐尾体重）：doi:10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3，**CC BY 4.0**。
- **Brackish**（6 类水下动物，检测框）：https://www.kaggle.com/datasets/aalborguniversity/brackish-dataset，**CC BY-SA 4.0**。
- **Aquarium fish detection**（13 种观赏鱼，YOLO 框）：Kaggle `zehraatlgan/fish-detection`，
  Roboflow 导出，**CC BY 4.0**。

## 已下线（许可不允许公开再分发或检测率不足）

- Monkman et al. 2019（Methods Ecol. Evol., doi:10.1111/2041-210X.13282）Appendix S2 的
  6 张欧洲海鲈 ArUco 照片：Crossref 许可为 Wiley 条款，不是 Creative Commons。
  已从 `assets/aruco/` 移除；仅保留在本机 `notes/local-assets/aruco-monkman/` 用于内部验证。
- **`assets/hero-bass.webm`、`assets/hero-multifish.webm`**：FishSizing Dataset（Zenodo 19408363），
  CC BY 4.0。原片仅 5 fps、时长不足 1 秒，且本站算法在双鱼同框帧检测率 1/6，已不再用于首页；
  文件保留供内部复现。

## Measurement review and study comparisons

- [FishVIS v1.02](https://doi.org/10.5281/zenodo.21682300), CC BY 4.0. Selected batch 04 frames converted to WebP for point review.
- [AutoFish](https://vbn.aau.dk/en/datasets/autofish/), Bengtson et al., CC BY 4.0. The static examples include resized grid views and cropped fish images with model predictions.
- [Cefas Technical Report 150, Table 4](https://www.cefas.co.uk/publications/techrep/TechRep150.pdf#page=17), IBTS3E. [ICES DATRAS](https://datras.ices.dk/WebServices/Webservices.aspx) survey summaries for formula comparison. [FishBase Bayesian length–weight parameters](https://doi.org/10.1111/jai.12299) for the separate FishVIS estimates.
