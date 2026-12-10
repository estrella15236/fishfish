# Stage 2 / R1 支持的输入

## 已验证

- **FishVIS v1.02 固定传送带机位**：678×542，8 fps，连续 10 s；等比例转码（如 1356×1084）可恢复同一几何。
- 鱼体完整、头尾可见、无明显重叠；模型自动检测、分割、分类、固定机位测长、LWR 估重。
- 支持鱼种（本轮 LWR）：European plaice、Whiting、Atlantic cod、Common dab、Haddock、Atlantic herring、European flounder、European hake、Lemon sole、American plaice、Gray gurnard。
- 非鱼/未知种保留候选，不进入 LWR；鱿鱼/龙虾没有 TL 长重公式。

## 自动机位判定

- 载入时检查画面纵横比 678/542≈1.251 与时长约 10 s；
- 满足后自动设 `domain=fishvis`；
- 上传改名文件仍按画面几何判定，不按文件名查表。

## 不支持 / 回退

- 任意水下视频、变焦/裁切后无法恢复 FishVIS 几何的视频：回退通用模式，只做检测/候选，不套用 FishVIS 毫米尺度。
- 无物理尺度且非 FishVIS 固定机位：不输出绝对重量。
- 严重遮挡、鱼体贴边、掩膜失败：保留实体，重量 null，并显示原因。

## 计数语义

- 当前视频模式：`visible_entities`（所选区间内可见实体，按 entityId 去重）。
- 单帧：`single_frame`，不输出完整总重。
- 未实现传送带过线计数；不声称“全池库存”总量。
