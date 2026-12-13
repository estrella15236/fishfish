# FishLedger P3 收尾与 P4 准入（本地验收）

生成：2026-12-12T16:56:33.002648+00:00
代码：`fishledger/p3-release@638e2174bae91deba0ee471b91794ceb27b3c4e6`（dirty=False）
构建 ID：`b7fdd4cf8ae1`　策略：`fishledger-fdwe-policies-v1`　契约：`fishledger-contracts-v2`　证据：`fishledger-fishvis-v2`
发布：**已于 2026-12-13 提前上线**（原计划 2026-12-31）；release/pages commit `ab75745`（初次核验 `870159a`），构建 `b7fdd4cf8ae1`，回退点 `ec1b371`。线上核验通过，记录见 `validation/fishledger/v2/release.json` 与 `live-check.json`。

## 1　口径与版本

- 四档 FDWE 阈值原样保留，默认 Baseline；唯一配置 `configs/fishledger-fdwe-policies.json`（SHA-256 `b0cbd770fa9b87cd76701d0dca6e9200dca8e1b6a57bbb648a98a7525d684b4b`）。
- 部署头 `fdwe-heads.js` 用 train+val 重拟合；val 用于政策选择，因此 val 不是独立验证集。test 在 P1 已查看，本报告为**历史回放**。
- 仓库缺少完整分位数网格和同分选择日志：保留原配置与来源，标记为选择过程证据缺口；未以 test 重新选点、改默认档或重训。
- 版本分开记录：采集运行 `capture`、生成代码 `code`、策略 `policy`、发布 `release`；清单见 `validation/fishledger/v2/manifest.json`。

## 2　FDWE 计算管线

- 预测读取与匹配统一在 `tools/fishledger_fdwe_core.py`：NMS 后按分数降序，平分保留原序；贪心选未占用 GT 的最大 IoU，IoU ≥ 0.50。
- 预测 ID 与 GT ID 分开，GT 通过 `reference_id` 关联；重复预测单独记录。预测保留原像素 `meta.box`，35 条记录缺框已修复。
- 契约 `fishledger-contracts.js` 按 ID 从 `fishledger-policies.generated.js` 解析；未知 ID 显式报错。缺失事实给出 `*_missing` 具体原因；`requiresScale=false` 表示“此方法不需要”，与“证据缺失”分开。
- K = 已接受、一对一匹配且物种正确。主表 `weightCorrectN / weightCorrectMaeG / weightCorrectMape`；按 M（含错种）的辅助列带 `_matched_including_wrong_species` 后缀。空集合为 null。

| Test，N=197 | A | M | K | K/A | K/N | MAE g (K) | MAPE (K) | aux N (M) | aux MAE g (M) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 120 | 107 | 100 | 83.33% | 50.76% | 38.56 | 24.71% | 107 | 38.16 |
| Lenient | 93 | 86 | 79 | 84.95% | 40.1% | 30.26 | 23.07% | 86 | 30.44 |
| Moderate | 57 | 57 | 53 | 92.98% | 26.9% | 26.7 | 22.5% | 57 | 27.85 |
| Strict | 39 | 39 | 37 | 94.87% | 18.78% | 24.3 | 19.13% | 39 | 23.96 |

- 字符串 ID 与对象 ID 两条路径均为 **120/93/57/39**（契约测试 C12）。
- `1000_rgb`：102 g 实称 vs **99.26 g** 回归；`1148_rgb`：5 实称全保留，Baseline 接受 5 条中 2 条匹配且物种正确，Strict 接受 0。
- 质量面板：检测分、物种概率、框到边界最短距离、整图 Laplacian 方差；完整度写 “Mask completeness · not evaluated”；人工遮挡只作离线分层。

## 3　FishVIS v2

- 41 秒样片按内容哈希绑定 `fishvis-b04-760-1087`（15,201,570 B，678×542，8 fps，`fishvis-v102-rectified`，`dev_demo`）；脚本入口改为 `upload.html`，去掉强写 `S.capture`。
- 新运行 `validation/fishledger/v2/fishvis-run41s.json` 记录 `content_hash_manifest` 实际绑定，82/82 帧、22 个实体与历史运行逐项相同；历史运行 `validation/phase2/run-41s.json` 仍标 `explicit_profile_override`。
- 源帧 `760 + round(8t)`；每帧 IoU ≥ 0.30 投票、至少 3 帧、平均 IoU ≥ 0.35；B = #21–32 + #35，共 13。41 秒窗口共 21 个标注 ID、22 个模型实体，关联到 18 个 ID；B 是原 840–919 窗口的 13 个个体，不是全部 21 个。
- 固定机位 `TL_mm = feret_px × 1.573971825003355`，`W_g = a × (TL_mm/10)^b`。
- v2 配置 `configs/fishledger-fishvis-v2.json`：大西洋鳕 a=0.00676、b=3.08、190–658 mm（n=113）；黑线鳕 a=0.00661、b=3.08、222–325 mm（n=108）；端点包含，比较未舍入长度。
- 验收：**13 检测、13 像素长度、13 TL、8 LWR**；关闭尺度 **13、13、0、0**；恢复 **13、13、13、8**。
- #26/E5 与 #35/E15 因物种复核退出；#25、#28、#31 新增 `length_out_of_range`。
- 长度 MAPE：全部 B **3.342%**；v1 历史获准估重子集 **2.556%**（n=11）。
- v1 历史取值保留在 `lwr-data.js` 供阶段 2A 复现；其范围包含 batch_04（测试批次极值），与 v2 开发集范围分开标记，不混用。
- 页面提供 41 秒回放、点行跳帧、框、像素长度、公式、范围与撤销原因；重量标 “Estimated from TL · LWR”；样片标 “Fixed-view calibration”，与上传端 ArUco / 双点标定分开。

## 4　GRIIDC v2

- 检测与关联函数提取到 `tools/griidc_counts_core.py`；`griidc-counts-v2.json` 保存原片时间、分析片帧号、演示时间、每框 tracklet ID。
- 15 帧计数 **11、13、11、13、17、14、13、16、12、12、12、12、11、11、11**，中位数 12；库存 16（table_199483 Go Pro 80）；≥2 次轨迹 30。
- 去重键 `run|scene|clip|frame_index|count`；唯一计数独立键，`value=null`，原因 `identity_unresolved`，不填中位数。
- 场景 JSON 已移除长度、重量、种类与群体重量字段；4 秒帧 17 次检测、轨迹 #6 的 0/2/3 秒采样间断保留为说明。
- 逐视频帧可视化缓存 `validation/fishledger/v2/griidc-tracks-24fps.json`（360 帧 @ 23.976 fps）供 “Show boxes” 使用；在 15 个采样秒用审计计数框对齐。计数、中位数和台账仍只取 15 帧 1 fps 缓存，两者分开标注。

## 5　台账、入口与归档

- `fishledger-app.js` 负责三场景适配器与界面；`fishledger-ledger.js` 负责 40 字段记录、快照、`visibleRows` 与共用导出器。
- 默认状态 **1148 + Strict + Scale off**：**10 + 52 + 16 = 78** 条，拒绝 **32** 条；`verify-export.py` 对实际下载的 JSON/CSV 返回 PASS。
- 筛选 FishVIS → 52，再筛 LWR → 13，全部 null 且有原因；筛选为空时 0 条并正常导出。
- `index.html` 为英文 FishLedger 主入口；`fishledger.html` 为兼容入口，保留查询参数与片段；旧首页在 `legacy-workbench.html`，`archive/index.html` 保留旧深链接；`upload.html` 与 `upload-classic.html` 保留。
- 首屏只取精简清单、默认 FDWE 图与缓存、海报；FishVIS/GRIIDC 数据与视频在首次打开时加载；无外部字体、Tailwind CDN 或模型初始化。

## 6　验收结果

| 类别 | 结果 | 证据 |
|---|---|---|
| 契约 | 20/20 | `tools/fishledger-contracts-results.json` |
| 十类 UI 验收 | 52/52 | `validation/fishledger/v2/ui-acceptance.json` |
| 上传/断网/503/回退 | 10/10 | `validation/fishledger/v2/upload-errors.json` |
| 导出对照片 | PASS 78/32/5/15 | `validation/fishledger/v2/verify-export.log` |
| 上传回归 | 26/26 | `tools/upload-regressions-results.json` |

十类覆盖：撤销、恢复、物种、策略、实称、去重、空值、隔离、一致、对等；另测合法/无效文件、断网、ONNX 503、上传返回、归档深链接、回退后重试、旧 URL、快速切图与切页。

## 7　性能

缓存动作 30 次：FDWE 策略切换中位 16.50 ms、FishVIS 尺度切换中位 16.40 ms、台账筛选中位 16.50 ms。 FDWE 单图全推理 14308 ms。 首屏冷启动 load 中位：旧 6199 ms vs 新 103 ms；FCP 中位：旧 3412 ms vs 新 108 ms；资源体积中位：旧 1142751 B vs 新 623434 B。 首次回放 ONNX 请求 **0**；首屏资源 625069 B / 9 个。 配对运行于 `a38e98ca` / 构建 `f8be3766ff73`；最终证据提交仅增加 per-scene policy_version 字段与文档，首屏代码和素材未变。

协议：同机、同浏览器、同视口、同源；旧工作台与新入口各 5 组冷/热配对并交替顺序；原始值、中位数、范围与失败次数写入 `validation/fishledger/v2/performance.json`。`wasm/webgpu` 只表示候选后端；首次回放 ONNX 请求为 0。原 317 ms 与 5.16 s 的计时边界不同，保留在历史记录。

## 8　失败案例与限制

- FDWE 检测 recall 58.9%（conf 0.25），197 个 test 实例中 81 个漏检；Baseline K/A 83.3%。
- val 选出的 Strict 在 test K/A 94.9%，低于 98% 目标；严格档类别偏差明显。
- 197 是标注实例数，无持久个体 ID，不能做同鱼泄漏声明。
- FishVIS 是契约演示，不是新测重数据集；v2 范围是项目应用条件，不等于 FishBase 发布有效区间。
- GRIIDC 库存不是逐帧真值；唯一计数因身份未解而拒绝。
- 独立视频的缺口按研究限制处理，本轮不新增数据集。

## 9　发布记录（2026-12-13 提前发布）

1. 读取远端 main 与 Pages 实际发布源；以当时最新 main 建隔离发布候选，保留历史。
2. 逐文件带入审核过的站点改动及静态依赖，核对同名差异；保留 `.nojekyll` 与旧深链接；正常快进或合并，禁止强推。
3. 对最终待发布字节计算哈希；分开记录 `source_commit`、`evidence_commit`、`release_commit`；页面显示构建 ID、策略与证据版本，避免自引用提交。
4. 对发布内容重跑第 6 步；冻结标签 `fishledger-p3-20261231`；部署记录保存实际 Pages 提交、上个成功版本、时间与 URL。
5. 无登录核验根入口、兼容入口、归档、上传、素材与清单；保存线上截图；失败时用上一成功发布内容回退。

**已上线**：<https://estrella15236.github.io/fishfish/>（commit `ab75745`，Pages 构建 `b7fdd4cf8ae1`）。

- 根入口、`fishledger.html`、`archive/`、`upload.html`、`fishledger-app.js`、`fishledger-ledger.js`、精简清单与海报均 HTTP 200；`fishledger.html` 由 404 变为兼容入口，查询参数与片段保留。
- FDWE 默认 1148：5 实称、5 接受、K=2；FishVIS 开尺度 13/13/13/8、关尺度 13/13/0/0；GRIIDC 15 帧中位 12、唯一计数 rejected；台账 78 条（10/52/16）。
- 无页面错误、无失败资源请求；回退点 `ec1b371e442594bcd25ec18a00be93349e7a7bc4`。
- GRIIDC 框跟随最近采样帧（0 s→11、4 s→17、10 s→12 尾），默认关闭 “Show boxes”；机器可读结果 `live-griidc-boxes.json`。
- 另存线上截图：`validation/fishledger/v2/screens/live-index.png`、`live-ledger.png`；机器可读结果：`validation/fishledger/v2/live-check.json`。

## 10　P4 准入

- [x] FDWE 两种误差集合已区分（K 主表 + `_matched_including_wrong_species` 辅助列）。
- [x] 三场景原始观测可回查（observation_id、reference_id、depends_on、manifest）。
- [x] 十类终端测试全通过。
- [x] 真实失败案例已保留（#26、#35、#25/#28/#31、GRIIDC 唯一计数、ONNX 503）。
- [x] 性能对比可重算（脚本 + 原始值）。
- [x] 固定 URL 与发布版本一致（build `b7fdd4cf8ae1` @ `ab75745`，2026-12-13 核验）。

论文采用“公开数据历史回放与契约行为验证”的口径。P4 正文与正式图表只取 `validation/fishledger/v2/` 证据包。

## 11　复跑

```powershell
Set-Location 'D:\fishfish\claude-track\site'
& ..\.venv\Scripts\python.exe -B tools/fishledger_build.py
node tools/fishledger-contracts.test.cjs
node tools/fishledger-ui.test.cjs
node tools/fishledger-upload-errors.test.cjs
node tools/fishledger-evidence.cjs
node tools/fishledger_perf_v2.cjs
& ..\.venv\Scripts\python.exe -B ..\FishLedger-DS-preP4\verify-export.py validation/fishledger/v2/ledger-78.json validation/fishledger/v2/ledger-78.csv
```
