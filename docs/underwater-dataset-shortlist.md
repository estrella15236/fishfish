# 水下鱼体测重公开数据集清单（阶段 2A / 2026-12-11）

目的：寻找同时具备 **水下连续视频/序列 + 物理尺度/标定 + 逐鱼鱼种 + 逐鱼实称** 的公开数据，用于把首页从“传送带测重”扩展到“水下多鱼种测重”。

**本轮只检索与核验元数据，没有下载任何数据。** 标记“待核验”的项目需要先读论文 Data Availability / 作者页面 / 申请入口，再决定是否获取。

## 结论

- 没有任何已确认的公开数据集同时满足四个条件。
- 最接近“水下 + 逐鱼实称 + 尺度”的三项是：**StereoGeoBox 罗非鱼、MDPI 双视角 30 尾、鲟鱼双目**；三者的下载与授权都需要进一步核验。
- **FDWE** 有逐鱼实称和鱼种，但鱼在传送带上，不是水下。
- **PTFish / UIB 双目 / OzFish / 大西洋鲑 Mendeley** 有水下、标定或长度，但逐鱼重量不是逐帧标注目标。
- **FishTrack23 / Fish4Knowledge / DeepFish / Brackish / MFT25** 有检测、跟踪或鱼种，但没有逐鱼实称与可靠尺度，不能用于“水下测重”主张。

## Tier A：水下 + 逐鱼实称（优先核验）

| 数据集 | 内容与规模 | 逐鱼实称 | 尺度/标定 | 视频/序列 | 鱼种 | 公开入口与许可 | 适配判断 |
|---|---|---|---|---|---|---|---|
| **StereoGeoBox / TilapiaFish** | 4 个生长阶段；2,527 / 1,089 / 8,864 / 15,000 张双目图像；95–100 尾/阶段 | ✅ 体重 ±0.2 g；长宽 ±1 mm | ✅ ZED X / FD 双目水下标定 | 双目连续采集，按阶段组织 | 罗非鱼（单种） | `https://ifa-research.github.io/StereoGeoBox/`；论文 Elsevier 2026；许可/下载待核验 | **最优先**。可做“水下双目 → 长度/重量”核心 Demo；单物种，需确认下载入口与许可 |
| **MDPI Animals 16(13):2076 双视角** | 30 尾活鱼；1,172 帧；体长 20.5–26.5 cm；体重 150–326 g | ✅ 电子秤 ±1 g；长度 1 mm | ✅ 双目/双视角 + 棋盘格标定 | 从视频抽帧，按 fish_id 分组 | 待核验（论文） | `https://www.mdpi.com/2076-2615/16/13/2076`；Data Availability 待核验 | 高适配、样本小；适合作“小样本复现/论文对照”，需向作者确认数据 |
| **鲟鱼双目 3D** | 6 类可见度（完整 + 5 种局部）；逐鱼称重 | ✅ 逐鱼实测 | ✅ 双目 3D 重建 | 水下双目图像/序列 | 鲟鱼（单种） | `https://www.sciencedirect.com/science/article/abs/pii/S0168169926010975`；公开下载未见，需核验/联系作者 | 非常适合“遮挡/截断”分支；但公开获取不确定 |

## Tier B：逐鱼实称，但不是水下

| 数据集 | 内容 | 逐鱼实称 | 尺度 | 公开入口/许可 | 判断 |
|---|---|---|---|---|---|
| **FDWE** | 1,086 图 / 2,216 实例 / 9 种；传送带 | ✅ 每尾 kg | 固定机位参考系 | 4TU `https://data.4tu.nl/datasets/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3/3`，CC BY 4.0 | 已用于当前固定机位 Demo；不能冒充水下 |

## Tier C：水下 + 长度/尺度，但无逐鱼实称

| 数据集 | 内容 | 实称重量 | 尺度/长度 | 公开入口 | 判断 |
|---|---|---|---|---|---|
| **PTFish** | 18,523 帧双目（IR+RGB），3 种鱼，约 126k 框 | ❌ | 双目长度估计 | Zenodo DOI `10.5281/zenodo.14519903`，CC BY-NC 4.0 | 可做水下检测/长度，不可做逐鱼测重 |
| **UIB 水下双目长度** | 双目数据 + `fish_gt_measures.csv` + 标定 | ❌（未见重量） | ✅ | Zenodo `19408363` / `19476620` | 可做长度/标定链路，重量需 LWR 且标注为估计 |
| **OzFish** | 80k crops / 500+ 种 / BRUV | ❌ | EventMeasure 长度元数据 | `https://github.com/open-AIMS/ozfish` | 多鱼种视觉强；无逐鱼实称 |
| **大西洋鲑 Mendeley** | 4,053 尾叉长 + 57,616 条传感器重量；4 个深度 | 部分（传感器重量，不是逐帧配对） | 双目叉长 | `https://data.mendeley.com/datasets/smydkbpgnf/1`，CC BY 4.0 | 可做“重量分布/链接”，不是逐帧逐鱼基准 |

## Tier D：检测/跟踪/鱼种，无测重

| 数据集 | 能力 | 入口 | 用途 |
|---|---|---|---|
| FishTrack23 | ~850k 框 / ~26k 轨迹 / 155–200 标签 | VIAME / Academic Torrents，CC BY 4.0 | 水下检测跟踪；无重量/尺度 |
| Fish4Knowledge | 16M 检测、24 种、长时视频 | Edinburgh F4K portal | 检测/鱼种/跟踪；无公开长度重量表 |
| DeepFish | 59 种、掩膜、长度真值、图像为主 | Zenodo 6475675，CC BY 4.0 | 多鱼种视觉 + 长度；无重量、非连续视频 |
| Brackish | 6 类、134 帧、593 MB | Kaggle/AAU，CC BY-SA 4.0 | 水下检测难度；鱼召回 7.1%，无尺度/实称 |
| MFT25 / SU-T | 15 序列、48k 帧、223 轨迹 | `https://github.com/vranlee/SU-T` | 多鱼跟踪；无重量 |
| WildFin / SCSFish2025 | 行为/检测 | arXiv 2608.21281 / GitHub | 行为/检测；无重量 |

## 建议的核验顺序

1. **StereoGeoBox**：确认 GitHub Pages 是否直接给数据下载；论文 Data Availability；许可是否允许 Demo 展示与再分发。
2. **MDPI 双视角 30 尾**：向作者确认 1,172 帧 + 逐鱼重量是否可公开获取；样本小但足以复现“水下测重”核心。
3. **鲟鱼双目**：确认公开数据或申请流程；若可用，优先做遮挡/截断分支。
4. **PTFish / UIB**：若只缺重量，可用官方长度 + 物种 LWR 生成**估计重量**，但必须标注“LWR 估计”，不能与实称混用。
5. **FDWE**：继续作为已验证的固定机位测重基线，不用于水下主张。

## 审核时需要你确认

- 是否接受“单物种水下测重”的 Demo（StereoGeoBox/MDPI/鲟鱼都是单物种），还是必须多鱼种？
- 是否接受“公开数据 + 作者申请/邮件获取”，还是只接受可直接下载？
- 是否允许用 LWR 生成估计重量，并在页面明确标注“估计，不是实称”？
- 若三项都拿不到数据，是否转入自采：水下双目 + 标定板 + 逐鱼称重，最小规模 30–50 尾/2–3 种。

## 来源

- StereoGeoBox paper: https://www.sciencedirect.com/science/article/pii/S0168169926011439
- StereoGeoBox project: https://ifa-research.github.io/StereoGeoBox/
- MDPI Animals: https://www.mdpi.com/2076-2615/16/13/2076
- Sturgeon binocular: https://www.sciencedirect.com/science/article/abs/pii/S0168169926010975
- FDWE: https://data.4tu.nl/datasets/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3/3
- PTFish: https://doi.org/10.5281/zenodo.14519903
- UIB stereo: https://zenodo.org/records/19408363 , https://zenodo.org/records/19476620
- Atlantic salmon: https://data.mendeley.com/datasets/smydkbpgnf/1
- OzFish: https://github.com/open-AIMS/ozfish
- FishTrack23: https://academictorrents.com/details/70695b973afa53be67dbfb72a2478775885598b9
- Fish4Knowledge: https://groups.inf.ed.ac.uk/vision/DATASETS/FISH4KNOWLEDGE/WEBSITE/F4KDATASAMPLES/INTERFACE/DATASAMPLES/
- DeepFish: https://zenodo.org/records/6475675
- Brackish: https://www.kaggle.com/datasets/aalborguniversity/brackish-dataset
- MFT25 / SU-T: https://github.com/vranlee/SU-T
- WildFin: https://export.arxiv.org/pdf/2608.21281
- SCSFish2025: https://github.com/FudanZhengSYSU/SCSFish2025
