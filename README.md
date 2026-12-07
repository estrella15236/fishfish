# FishFish 静态演示原型

本目录是 Claude 独立工作区（`claude-track`）下的**前端原型**，与 ChatGPT 版（`real-demo/` 等）完全分离。

## 运行

```bash
# 在 D:\fishfish 下
python -m http.server 8773 --bind 127.0.0.1 --directory claude-track/site
# 浏览器打开 http://127.0.0.1:8773/
```

纯静态文件（无构建、无 CDN 依赖），可直接推到 GitHub Pages。

## 结构

- `index.html` —— 页面骨架（演示 / 上传 / 方法验证 / 关于 四个视图）
- `styles.css` —— 深色主题样式
- `app.js` —— 交互逻辑（播放、overlay 绘制、点选、结果面板、多帧图表）
- `demo-data.js` —— 演示数据（真实算法输出，见下）
- `assets/` —— 演示视频与封面
- `vendor/` —— 第三方库本地副本（onnxruntime-web 1.20.1、js-aruco2 2.0.0）

## 数据说明（非虚构）

演示数据来自本机真实算法输出 `real-demo/observatory-data/results.json`：

- **欧洲海鲈 Red Tag**：双目标定水池，同尾尺量 29.10 cm。14 帧逐帧体长/体重
  （体长中位数 24.97 cm，体重中位数约 185 g、四分位区间约 163–220 g）。
- **尼罗罗非鱼同框两尾**：淡水 RAS，无厘米尺度 → 展示“无尺度”诚实状态。
- 体重 = 双目三角化体长 → 海鲈长重公式 W=0.008·L^3.095（doi:10.3390/fishes9050173）。

## 模型与数据来源

- **Fishial 鱼检测/分割**（`models/fishial-det-fp16.onnx`、`models/fishial-seg-fp16.onnx`）：
  来自 [Wye-Foundation/Fishial-Fish-Identification](https://github.com/Wye-Foundation/Fishial-Fish-Identification)，
  MIT License，© Wye Foundation。原始 TorchScript 权重由本项目导出为 ONNX（fp16）。
- **FishSizing 分割模型**（`models/fish-seg.onnx`）：用于水下小目标 fallback。
- 长重参数：FishBase 贝叶斯估计（Froese, Thorson & Reyes Jr. 2014, doi:10.1111/jai.12299）。
- 演示素材：FishSizing Dataset B（海鲈双目）、Monkman et al. 2019（ArUco 单目）、
  Zenodo / USGS FishScale 公开数据（虹鳟、圆虾虎鱼、湖鳟等，逐项标注许可）。

## 待接入（下一阶段）

1. 鱼种分类（10–20 类，Top-K + 低置信度人工确认）。
2. 首页多鱼种素材：优先使用有明确许可的公开数据集，并逐项署名。
3. 量鱼板/标尺的 3 点以上透视校正（无 ArUco 时）。
4. 同尾实称验证集与 MAE 展示。
