# 数据与模型许可

本页列出站点使用的公开数据、模型与许可。除特别注明外，图片/视频只做了裁剪、缩放与转码，未做内容修改。

## 模型

- **Fishial 鱼检测 / 分割**：Wye Foundation，MIT License。
  原始权重：https://github.com/Wye-Foundation/Fishial-Fish-Identification
  本项目将其 TorchScript 权重导出为 ONNX（fp16）用于浏览器推理。
- **FishSizing 分割模型**（`fish-seg.onnx`）：来自 FishSizing 项目公开权重，用于水下小目标 fallback。
- **长重参数 W = a·L^b**：FishBase 贝叶斯估计（Froese, Thorson & Reyes Jr. 2014,
  doi:10.1111/jai.12299，FishBase Ref 93245）；逐种参数与适用体长见 `demo-data.js` / `upload-infer.js`。

## 演示视频

- **`assets/hero-bass.webm`、`assets/hero-multifish.webm`**：FishSizing Dataset（Zenodo 19408363），
  **CC BY 4.0**。作者：Muntaner, C., Martin-Abadal, M., & Gonzalez-Cid, Y. (2026).
  *Fish length estimation dataset linked to the work “Autonomous underwater stereo vision system for
  non-invasive fish length estimation in marine environments”.* Zenodo.
  https://doi.org/10.5281/zenodo.19408363
  修改说明：抽取片段、转码为 WebM、缩放。

## 演示图片

- **`assets/trout-29629.jpg`、`assets/trout-39544.jpg`**：Zenodo 17090764（虹鳟，CC BY 4.0）。
  作者：Císař, P., Ziaei, M.M., & Schmidt, J.G. (2026). *Red mark syndron disease - Rainbow trout -
  image data - modified dataset structure.* Zenodo. https://doi.org/10.5281/zenodo.23767410
  （v2 为 CC0 1.0；本页图片来自 v1 CC BY 4.0，已裁剪/缩放。）

## 已下线（许可不允许公开再分发）

- Monkman et al. 2019（Methods Ecol. Evol., doi:10.1111/2041-210X.13282）Appendix S2 的
  6 张欧洲海鲈 ArUco 照片：Crossref 许可为 Wiley 条款，不是 Creative Commons。
  已从 `assets/aruco/` 移除；仅保留在本机 `notes/local-assets/aruco-monkman/` 用于内部验证。
  对应的“单目 + ArUco 单应”方法验证数字仍可在「方法验证」页以文字引用。

## 待接入的公开数据（许可已核实）

- **DeepFish**（Alicante 鱼市托盘，59 类、7,339 尾）：Zenodo 6475675，CC BY 4.0。
- **USGS FishScale**（圆虾虎鱼 / 湖鳟，逐尾体长+体重）：doi:10.5066/P9E1DTYB，CC0 1.0。
- **FDWE**（9 种北海鱼，逐尾体重）：doi:10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3，CC BY 4.0。
- **AutoFish**（6 类，逐尾体长+掩膜）：HF `vapaau/autofish`，CC BY 4.0。
