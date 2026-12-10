# Stage 2 / R1 复现步骤

**从 `D:\fishfish` 执行。** 原始数据和训练缓存不进入 Git。

## 0. 环境

```powershell
py -3 -m venv D:\fishfish\.venv-stage2
.\.venv-stage2\Scripts\python.exe -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128
.\.venv-stage2\Scripts\python.exe -m pip install opencv-python-headless pandas pyarrow scikit-learn onnx onnxruntime tqdm
```

记录：

```powershell
nvidia-smi
.\.venv-stage2\Scripts\python.exe -c "import torch;print(torch.__version__,torch.cuda.is_available(),torch.version.cuda,torch.cuda.get_device_name(0))"
```

本机：torch 2.11.0+cu128，CUDA 12.8，RTX 5060 8 GB，`torch.cuda.is_available()=True`。

## 1. 数据核验

```powershell
$py = ".\.venv-stage2\Scripts\python.exe"
& $py .\claude-track\site\tools\stage2_r1.py audit --check-only
& $py .\claude-track\site\tools\stage2_r1.py prepare --dataset fishvis
```

输出：

- `runs/stage2_r1/fishvis/individuals.csv`
- `runs/stage2_r1/fishvis/observations.csv`
- `runs/stage2_r1/fishvis/split-manifest.json`
- `site/validation/stage2_r1/species-support.csv`
- `site/validation/stage2_r1/dataset-audit.csv`

关键核验：

- `length` 来自 CVAT `<attribute name="length">`，XML 明确 `fish: Total length (mm)`。
- run_01 1507 个独立对象；run_02 重复实物鱼。
- train/val/test 的 `individual_key` 交集为 0。

## 2. 训练长度模型

```powershell
& $py .\claude-track\site\tools\stage2_train_length.py
```

输出：

- `site/validation/stage2_r1/length-model.json`
- `site/validation/stage2_r1/length-eval.json`
- `site/fishvis-length.js`

本机结果：L0 选中，test MAPE 2.14%（官方掩膜）；部署比 1.57397，预测掩膜 e2e test 3.17%。

## 3. 训练鱼种头

```powershell
& $py .\claude-track\site\tools\stage2_train_species_logits.py
```

输出：

- `site/validation/stage2_r1/species-eval.json`
- `site/fishvis-heads.js`

本机结果：test top1 87.5%，按类阈值接受精度 96.7%、覆盖 55.5%，未知 FAR 25%。

## 4. 评估

```powershell
& $py .\claude-track\site\tools\stage2_eval_length_e2e.py
& $py .\claude-track\site\tools\stage2_eval_weight.py
```

输出：

- `length-e2e.csv/json`
- `weight-eval.csv`
- `weight-eval-summary.json`
- `biomass-eval.csv`

## 5. 网页

```powershell
cd D:\fishfish\claude-track\site
py -3 -m http.server 8010 --bind 127.0.0.1
```

打开 `http://127.0.0.1:8010/index.html`。首页自动载入 `assets/demo-videos/fishvis-b02-840-10s.mp4`。

## 6. 回归

```powershell
cd D:\fishfish\claude-track\site
node tools/upload-regressions.test.cjs .
node tools/stage2-r1.e2e.cjs --target local
```

## 7. Killifish（缺视频）

```powershell
& $py .\claude-track\site\tools\stage2_r1.py prepare --dataset killifish --pilot
```

当前输出 `blocked`，需要团队把 `Predator_Cue_Videos_Sample.zip`（14,019,213,456 B）放到 `validation-data/killifish/incoming/`。脚本不索取账号或令牌。
