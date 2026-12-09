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
9. **数据获取工具**：`tools/r5_data_acquire.py` 支持续传、206/416 判断、429 Retry-After、ZIP 成员精确区间、CRC32/尺寸校验和原子改名。Zenodo 与 FishVIS 成员读取已实测通过；Dryad 因本机无 token 返回 401，已记录。

## 2. 主验收视频与四项输出

| 项目 | 现状 |
|---|---|
| 主展示视频 | FishVIS 10 s 多物种真实窗口（首页） |
| 鱼种 | 目标域头候选 15 个匹配轨迹中 12 个 Top-1 正确（80%）；自动接受 0 |
| 逐鱼重量 | 视频端到端未产出 |
| 去重数量 | 16 条模型轨迹 vs 14 个官方对象（断轨偏多） |
| 总重量 | 不输出（无尺度、无重量真值） |

Rockfish BY `20150630_AM_Bucket1.m4v`（开发/演示片段）：

- 名册核验 2 尾，整桶实称 2.91 g；
- 长重模型用名册实测体长得到 1.793 g + 1.137 g = 2.93 g（APE 0.7%），**这是重量模型检查，不是视频测量**；
- 逐鱼像素测量没有完成，因为目标域检测器还不存在。

## 3. 误差与失败项（必须保留）

1. **Rockfish 检测失败**：Fishial 在该俯拍小鱼视频上域外失效。R5 审计（`validation/r5/rockfish-detection-audit.json`）在 t=10 s 用 2×2/3×3/4×4 分块、score≥0.02 时只能找到 1/2 条已核验鱼，同时有 8 个误检（精度约 11%）。没有可用的逐帧框，就没有逐鱼像素长度、尺度或视频总重。
2. **FishVIS 自动接受为 0**：完整划分验证集上，任何阈值的自动确认精度最高 89.8%，达不到 95%。因此 FishVIS 鱼种只显示候选，不自动接受。batch_04 一次测试 Top-1 87.1%，但验证集分布（鲱鱼偏多）拉低了准确率，不能用测试集回头选阈值。
3. **未知/背景样本太少**：完整划分中 test 未知类只有 4 个对象，未知误接受 0%；统计上不足以证明 ≤5% 的目标。
4. **Dryad 数据未取得**：本机没有 `DRYAD_ACCESS_TOKEN`，killifish CSV 与 Rockfish 照片包均返回 401。逐鱼照片映射、killifish 实称视频闭环仍未开始。
5. **性能**：10 s、40 帧上传在参考机器上 52.1 s（1.30 s/帧）；15 s 视频约 60 帧会超过 60 s 目标。

## 4. 实际模型版本

| 模型 | 版本 | 证据 |
|---|---|---|
| Fishial 检测/分割 | 打包不变 | `models/model-manifest.json` |
| Fishial 通用分类 | fishial-cls-v9.2-fc | 同上 |
| FishVIS 目标域头 | `fishvis-head-r5-20261209` | `fishvis-heads.js`, `validation/r5/fishvis-r5.json` |
| Rockfish Black LWR | `a=0.010128, b=2.9593` | `validation/r5/rockfish-lwr.json` |
| Rockfish Yellowtail LWR | `a=0.012812, b=2.8308` | 同上 |

## 5. 下一个影响用户体验的问题

**Rockfish 目标域检测**。下一步应冻结 BY 训练片段，逐帧标注两条鱼（半自动：低阈值 Fishial 候选 + 人工复核），训练轻量检测器，在另一桶视频上评估召回/精确率与计数，再谈逐鱼像素重量。完成前，Rockfish 不进入首页主演示。

## 6. 验收对照

见 `validation/r5/joint-report.json`。结论：代码层 P0 完成且回归 15/15；FishVIS 有了真实的分组训练/测试结果；Rockfish 有了可核验的长重模型，但端到端视频闭环仍被检测阻断。未把长重模型检查、整桶标签或 pilot 指标包装成视频能力。
