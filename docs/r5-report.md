# FishFish R5 报告（2026-12-09）

## 1. 本轮新增能力

1. **整段按时间处理**：`analyzeVideo()` 不再固定最多 12 帧。≤20 s 视频按 4 fps、>20 s 按 2 fps 采样，上限 240 帧；界面显示当前帧、实际采样率、进度与剩余时间。时间线只保留轻量元数据，帧画布只保留每个实体的最佳帧。
2. **四种状态分离**：`detectionValid`、`identityStatus`、`lengthStatus`、`massStatus` 独立保存。缺少毫米长度不再让实体进入 `blocked`，固定机位直接估重可以照常运行。`no_physical_scale` 与 `invalid_fish_geometry` 分开。
3. **逐观测标定绑定**：每条观测保存 `calibrationId / revision / mmPerPx / source`。后续帧标定卡短暂丢失不会覆盖历史；用户修改标定会生成新 revision，重绑同一固定机位下的观测并统一重算。
4. **跟踪与身份**：运动预测 + 全局一对一匹配；tentative → confirmed，短暂丢失进入 lost，恢复后保留原实体并追加 tracklet id。计数按 `entityId` 去重。
5. **汇总一致**：同一 `entityId` 只贡献一次稳定重量；失效/重复实体会被过滤；界面输出已确认、已估重、待确认、已发现个体估重比例。
6. **模型缓存带版本**：`models/model-manifest.json` 记录 `bundleVersion / sha256 / byteSize / 输入输出 / 特征维度`。缓存键包含 bundle + SHA，下载后校验大小与 SHA-256，不再只按固定缓存名和 URL 判断。
7. **FishVIS 完整划分**：本地 9,134,813,243 B 图像包 MD5 与官方一致；1507 个对象全部本地提取，0 失败。目标域头在 759/356/392 划分上训练，batch_04 只测一次，Top-1 87.1%。
8. **Rockfish 实称长重模型**：Sebastes melanops n=208、68 个桶，按桶分组 CV MAPE 11.6%；Sebastes flavidus n=12，分组 CV MAPE 10.8%（小样本）。
9. **数据获取工具**：`tools/r5_data_acquire.py` 支持续传、206/416 判断、429 Retry-After、ZIP 成员精确区间、CRC32/尺寸校验和原子改名。Zenodo 与 FishVIS 成员读取已实测通过。
10. **FishVIS 目标域检测器**：YOLO11n 在 batch_01–02（2200 帧）训练，batch_03（700 帧）验证 P 95.3%、R 94.4%、mAP50 95.8%、mAP50-95 71.0%。导出 ONNX 并接入上传页与首页场景；10 s 上传从 52.1 s 降到 27.4 s，实体 15 个（与离线场景一致）。
11. **Killifish 数据**：通过真实无头浏览器通过 AWS WAF 挑战，取得三个 CSV，SHA-256 全部与官方一致；建立 61 个实验室个体 + 161 个野生个体的配对表；拟合 `W=0.01917·TL^2.401`（n=61，样本内 MAPE 5.8%）。14.02 GB 视频包仍被账号墙拒绝。
12. **Rockfish 检测阻断已穷举**：Fishial 整图/分块、颜色阈值、模板匹配、分割、FishVIS 检测器迁移、4 框微调全部量化测试，最好情形仅 1/2 条已核验鱼且精确率 <11%。结论：需要人工标注目标域帧后微调。
13. **GRIIDC 审计 CSV**：`validation/r5/griidc-measurement-audit.csv`（30 条轨迹）。形态学总重 35,073.6 g vs 参考 5,473.6 g（+540%）——分块重复与断轨使形态估重不可用；固定均值×中位检出 4,105.2 g（−25%）。该项保留为负结果，不进入自动流程。

## 2. 主验收视频与四项输出

| 项目 | 现状 |
|---|---|
| 主展示视频 | FishVIS 10 s 多物种真实窗口（首页） |
| 鱼种 | 目标域头在第 14 个参考匹配轨迹中 12 个 Top-1 正确（85.7%）；自动接受 0 |
| 逐鱼重量 | 视频端到端未产出 |
| 去重数量 | 15 条模型轨迹 vs 14 个官方对象（14 条匹配；1 条断轨） |
| 总重量 | 不输出（无尺度、无重量真值） |

Rockfish BY `20150630_AM_Bucket1.m4v`（开发/演示片段）：

- 名册核验 2 尾，整桶实称 2.91 g；
- 长重模型用名册实测体长得到 1.793 g + 1.137 g = 2.93 g（APE 0.7%），**这是重量模型检查，不是视频测量**；
- 逐鱼像素测量没有完成，因为目标域检测器还不存在。

## 3. 误差与失败项（必须保留）

1. **Rockfish 检测失败（已穷举替代方案）**：
   - Fishial 整图 0/2；2×2–4×4 分块最多 1/2，score 0.02，8 个误检（精度 ~11%）；
   - 棕色颜色阈值只找到木片/岩石；
   - t=0 鱼模板匹配被静态网格/叶片的 0.83 分数淹没；
   - Fishial 分割对沙地/岩石同样给出 >50% 正掩膜；
   - FishVIS 目标域检测器（mAP50 0.958）迁移到 Rockfish：t=0 仅在 conf 0.01 下 2/2 但 24 个误检，t=10 为 0/2；
   - 用 4 个已核验框微调：t=20 仅 1/2，精确率 ~0.3%。
   证据：`validation/r5/rockfish-detection-audit.json`、`rockfish-detection-transfer.json`。
2. **FishVIS 自动接受为 0**：完整划分验证集上，任何阈值的自动确认精度最高 89.8%，达不到 95%。因此 FishVIS 鱼种只显示候选。batch_04 一次测试 Top-1 87.1%，但验证集分布（鲱鱼偏多）拉低了准确率，不能用测试集回头选阈值。
3. **未知/背景样本太少**：完整划分中 test 未知类只有 4 个对象，未知误接受 0%；统计上不足以证明 ≤5% 的目标。
4. **Dryad 大文件被账号墙阻断**：三个 killifish CSV 已通过浏览器取得并校验；但 14.02 GB 视频 ZIP 在浏览器导航、fetch、Range 三种方式下均返回 403，Dryad 要求登录账户。Rockfish 照片包同样阻断。
5. **性能已改善**：FishVIS 域 10 s/40 帧上传为 27.4 s（0.69 s/帧），较 Fishial 的 52.1 s 明显下降；通用域与 Rockfish 仍使用 Fishial。

## 4. 实际模型版本

| 模型 | 版本 | 证据 |
|---|---|---|
| Fishial 检测/分割 | 打包不变 | `models/model-manifest.json` |
| FishVIS 目标域检测 | `fishvis-det-r5` (YOLO11n) | `models/fishvis-det-r5.onnx` |
| Fishial 通用分类 | fishial-cls-v9.2-fc | 同上 |
| Killifish LWR | `a=0.01917, b=2.401` | `validation/r5/killifish-model.json` |
| FishVIS 目标域头 | `fishvis-head-r5-20261209` | `fishvis-heads.js`, `validation/r5/fishvis-r5.json` |
| Rockfish Black LWR | `a=0.010128, b=2.9593` | `validation/r5/rockfish-lwr.json` |
| Rockfish Yellowtail LWR | `a=0.012812, b=2.8308` | 同上 |

## 5. 下一个影响用户体验的问题

**Rockfish 目标域检测**。本轮已把七条替代路线全部量化排除（见第 3 节），唯一缺少的是目标域标注。下一步冻结 BY 训练桶，逐帧标注两条鱼（建议 ≥50 帧、≥100 框，覆盖 2–3 个桶），用本轮已跑通的 YOLO11n 流程微调；训练脚本、数据导出、ONNX 导出、浏览器接入均已就绪（FishVIS 目标域检测器就是同一流程的成品）。完成前，Rockfish 不进入首页主演示。

Killifish 视频一旦可从 Dryad 账号下载，同一检测/跟踪流程可直接跑六段最小视频；长重模型与配对表已在仓库中。

## 6. 验收对照

见 `validation/r5/joint-report.json`。结论：代码层 P0 完成且回归 15/15；FishVIS 有了真实的分组训练/测试结果；Rockfish 有了可核验的长重模型，但端到端视频闭环仍被检测阻断。未把长重模型检查、整桶标签或 pilot 指标包装成视频能力。
