# R5 复现命令

所有命令在 `D:/fishfish/claude-track` 下执行；Python 使用 `.venv/Scripts/python.exe`。

## 回归（P0）

```bash
cd D:/fishfish/claude-track/site
node tools/upload-regressions.test.cjs .
# 结果写入 tools/upload-regressions-results.json；B01–B13 共 15 项
```

覆盖：分类器加载失败、质量门禁索引、拦截实体不估重、整段全拦截、标定失效重算、人工鱼种重算、seek 帧一致、时间调度、无毫米尺度的直接估重、逐观测标定、汇总去重、双鱼独立实体、模型清单哈希。

## 模型清单校验

```bash
cd D:/fishfish/claude-track/site
py -3 - <<'PY'
import json,hashlib,pathlib
m=json.load(open('models/model-manifest.json'))
for k,v in m['models'].items():
    b=pathlib.Path(v['path']).read_bytes()
    assert len(b)==v['byteSize'] and hashlib.sha256(b).hexdigest()==v['sha256'], k
print('manifest ok', m['bundleVersion'])
PY
```

## FishVIS 完整划分（P2）

```bash
# 1) 本地 9.1 GB ZIP 提取 1507 个对象的 639 维 logits（约 70 s，0 失败）
py -3 tools/fishvis_extract_local.py
# -> D:/fishfish/validation-data/fishvis/fishvis-logits-full.npz

# 2) 训练/选择阈值/一次测试，导出 JS 头 + 报告
py -3 tools/fishvis_train_from_npz.py
# -> site/validation/r5/fishvis-r5.json
# -> site/validation/r5/fishvis-head-weights.json
# -> site/fishvis-heads.js

# 3) 80 帧真实视频窗口重跑（首页场景）
py -3 tools/fishvis_scene.py
# -> site/assets/demo-videos/fishvis-scene.json
```

协议：train batch_01–02（759）、val batch_03（356）选 C 与阈值、test batch_04（392）只测一次；run_02 排除。

## Rockfish 长重模型（P2）

```bash
py -3 - <<'PY'
# 见 docs/r5-report.md；输入 Fish_Measurement_Data_Final.csv
# 按 Date+Bucket 做留一桶交叉验证，输出 validation/r5/rockfish-lwr.json
PY
```

实际生成脚本内联在报告流程中；参数已固定为 `Sebastes melanops a=0.010128 b=2.9593`、`Sebastes flavidus a=0.012812 b=2.8308`。

## Rockfish 检测审计

```bash
# 使用 analysis/scripts/detect_frame.py 在 t=0/10 s 做 1×1–4×4 分块
# 结果：validation/r5/rockfish-detection-audit.json
```

## 数据获取（P1）

```bash
# Zenodo 连通性/下载路径（公开）
py -3 tools/r5_data_acquire.py --dataset zenodo --data-root D:/fishfish/validation-data

# FishVIS 单个成员（Range + CRC）
py -3 tools/r5_data_acquire.py --dataset fishvis --data-root D:/fishfish/validation-data \
  --members "rectified/20231212-batch_01-run_01-no_occlusion/002606.jpg"

# Dryad（需要 token；未配置时返回 401 并记录，不会重试成假成功）
set DRYAD_ACCESS_TOKEN=...
py -3 tools/r5_data_acquire.py --data-root D:/fishfish/validation-data --dataset killifish --subset r5-smoke --resume
py -3 tools/r5_data_acquire.py --data-root D:/fishfish/validation-data --dataset rockfish-photos --subset r5-roster --resume
```

## 浏览器验证

```bash
cd D:/fishfish/claude-track/site && py -3 -m http.server 8010 --bind 127.0.0.1
cd D:/fishfish/claude-track
node tests/home-fishvis.cjs        # 首页 FishVIS 场景：R5 头 12/15、自动接受 0
node tests/upload-fishvis-r5.cjs   # 上传页同一入口：40 帧、15 实体、候选鱼种
```

## 关键产物

```
site/validation/r5/baseline.json
site/validation/r5/data-manifest.json
site/validation/r5/download-status.json
site/validation/r5/splits.json
site/validation/r5/rockfish-lwr.json
site/validation/r5/rockfish-detection-audit.json
site/validation/r5/fishvis-r5.json
site/validation/r5/fishvis-head-weights.json
site/validation/r5/model-comparison.json
site/validation/r5/species-report.json
site/validation/r5/joint-report.json
site/models/model-manifest.json
site/fishvis-heads.js
site/capture-profiles.js
```
