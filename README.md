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

## 数据说明（非虚构）

演示数据来自本机真实算法输出 `real-demo/observatory-data/results.json`：

- **欧洲海鲈 Red Tag**：双目标定水池，同尾尺量 29.10 cm。14 帧逐帧体长/体重
  （体长中位数 24.97 cm，体重中位数约 185 g、四分位区间约 163–220 g）。
- **尼罗罗非鱼同框两尾**：淡水 RAS，无厘米尺度 → 展示“无尺度”诚实状态。
- 体重 = 双目三角化体长 → 海鲈长重公式 W=0.008·L^3.095（doi:10.3390/fishes9050173）。

## 待接入（下一阶段）

1. 真实模型推理（浏览器 onnxruntime-web）：实例分割 + 鱼种分类 + ArUco 检测。
2. 完整长重关系表（FishBase 逐种核实 a、b 与适用体长）。
3. 首页“多鱼同框 + 标定尺度”抓眼球片段（FishSizing Dataset B 的 multiple_fish 包）。
4. 同尾实称验证集（决定是否能在页面展示自算 MAE）。
