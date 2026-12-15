# FishLedger CHI 2027 Interactive Demos · 团队预览验收

## 版本与回滚

| 版本 | 提交或引用 | 用途 |
| --- | --- | --- |
| Claude P3 完整快照 | `9c028b2`，本地 `backup-full-p3` | 重构前归档，已是线上版的祖先。 |
| Claude P3 逐帧发布 | 远端标签 `fishledger-p3-20261213-perframe` → `ab75745` | 保留历史发布标签。 |
| Claude P3 验收快照 | 远端标签 `fishledger-p3-20261231` → `32dabef` | 保留原标签命名与提交。 |
| CHI 首版 | `fa856a2` | 初版交互工作台。 |
| 正式发布及回滚基准 | `07f8c90` | GitHub Pages 从 `main:/` 发布。 |
| 本轮团队预览 | `fishledger/chi-workspace` | 分支可审查。先通过本地 HTTP 试用，经团队确认后再更新 Pages。 |

[正式网页](https://estrella15236.github.io/fishfish/) · [本轮 GitHub 分支差异](https://github.com/estrella15236/fishfish/compare/main...fishledger/chi-workspace) · [旧工作台入口](https://estrella15236.github.io/fishfish/legacy-workbench.html) · [历史入口索引](https://estrella15236.github.io/fishfish/archive/)

团队预览可从 GitHub 将 `fishledger/chi-workspace` 下载或检出。在该目录运行 `node tools/fishledger-ui.test.cjs --serve`，打开 http://127.0.0.1:8031/fishfish/。启动预览需要 Node.js。确认正式发布后如需回滚，在 `main` 上提交对本轮发布改动的反向提交，验证结果与 `07f8c90` 一致，保留历史记录。

## P0 · 视频、素材和 Upload

旧 Pages 清洁会话中两段媒体均响应 HTTP 206，MIME 正常，GRIIDC 成功解码。初次读取时 FishVIS 的视频宽度仍为 0，浏览器未报解码错误。用户当时遇到两段无法播放的具体故障尚未复现。线上 HTML、ONNX Runtime 的 JavaScript 模块及 WASM 依赖分别返回 200，模块与 WASM 类型正确。

| 视频 | 播放版 | 原始与新版核对 |
| --- | --- | --- |
| FishVIS | `assets/phase2/fishvis-b04-760-1087-playback.mp4` · 4,456,499 B · SHA-256 EB6974B9FCC602B7817BEB225EAC3A72222D790C926A36E6EB4F44ABF1B79B81 | 678×542，8 fps，328 帧，41.00 s，原 VP9 改为 H.264。原片 15,201,570 B。 |
| GRIIDC | `assets/demo-videos/griidc-mahi-15s-playback.mp4` · 6,632,520 B · SHA-256 2D71DFF4CE2FA416211E9F0555B3AC98596877DBA641F742BC215C98C4E1148C | 1920×1080，23.98 fps，360 帧，15.02 s，H.264 视频保留帧数和时长。原片 7,247,819 B。 |

Chrome 在带 Range 支持的 `/fishfish/` 本地镜像上以 1600、750、390 px 测试。两视频解码、播放推进、暂停、seek 和标注反馈均通过。模拟 FishVIS 请求中断，点击 Retry 后恢复解码。GRIIDC 在 14 s 显示审计该秒的 11 条检测。FDWE 载入新照片时清除旧图和结果。Upload 三个来源均逐一往返，正式 Pages 上待发布后复验。

## P1 · 操作和新文件验收

390 px 触屏实际点中 FishVIS #21 和 #26。#21 显示 199.8 px、314.4 mm、270.7 g。#26 显示 206.9 px、325.6 mm，解释重量缺失。Enter 可选取画面缩略图。缓存有 13 个离散时刻，每次证据只覆盖 ±0.0625 s，这一版的 13 个时间窗互不重叠。原始视频模式可以观看，切到测量标注后可以选鱼。画面框及像素长度来自现有缓存。精确测量端点和重叠样本的实景操作待有独立证据后验证。

三份本地文件通过 Upload 的文件选择器，运行的是浏览器 ONNX 推理，结果来自下表实际运行。FDWE 的文件和 Ifremer 已在仓库旧版素材目录，包括其出处与原始许可。本轮先用于额外的上传操作，尚有实证缺口。

| 用途 | 来源、文件与哈希 | 运行结果与缺口 |
| --- | --- | --- |
| 估重 | Wageningen University & Research，FDWE，CC BY 4.0，[数据 DOI](https://doi.org/10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3)。`assets/fdwe/2021_02_25_den_helder_1002_rgb.jpg`，100,676 B，SHA-256 9C2511607518B631C6D6E7B424BFA6F84E777BC1C0A159B1B839F3378700D252。 | 通用模式检测 1 条并导出 CSV。当前设置没有可比重量。下一步用同域原图及 FDWE 模式，按原始标注逐鱼核对重量，实称仅用于对照。 |
| 量鱼 | FishVIS v1.02，CC BY 4.0，[Zenodo](https://zenodo.org/records/21682300)。上表 FishVIS 播放副本，1.75 s。 | 检测 10 条并导出 CSV。播放副本 SHA 与校准清单原件不同。应使用含可辨比例尺的独立片段，核对点击、标定和物理长度后验收。 |
| 计数 | Ifremer Game of Trawls / FishTrack23，CC BY 4.0，[VIAME 官方导出](https://viame.kitware.com/api/v1/dive_dataset/export?folderIds=%5B%2265a1a0b6cf5a99794eaa704b%22%5D)。`assets/demo-videos/ifremer-trawl-10s.mp4`，1,689,163 B，SHA-256 3013B77067502C672E65099361864D249A429C1CB6CD9EA184DCD9990754EE9F。 | 片内 2 s、原片约 62 s。检测 10 条并导出 CSV。同时间的 VIAME CSV 有 25 条标注记录。框坐标、边缘可见目标及检出匹配仍需逐框复查。没有整段去重计数证据。 |

## P2 · 展示与走查

界面将 8–12 px 的主要小字升到 13 px。局部放大、平移和框选已回归。13 px 提示文字和页面宽度经 Chrome 检查，测得 1440、750、390 px 均无额外横向溢出。图表内嵌 SVG 会随容器缩放，窄屏下个别刻度可以继续优化。

团队三分钟走查。先在 Estimate weight 选鱼，对照实称、估计和差值，切 Across images 放大并平移。接着在 Measure fish 跳到可测画面，点鱼，撤下标尺核对像素长度。最后在 Count fish 拖进度，比较两帧的数量和鱼框，再从任一场景进入 Upload 选择本地文件并导出。视频失败时点 Retry video 恢复。团队成员首次独立试用、正式 Pages 的视频与 Upload 回归仍待进行。

自动化验收为 UI 78 项、Upload 异常路径 10 项、数据契约 20 项。完整 UI 报告和三场景截图随本轮交付提供。部分 Upload 运行状态仍沿用中文。
