// 演示数据 —— 全部来自真实公开数据与真实算法输出，非虚构。
// 场景一：FishSizing Dataset B 双目标定海鲈（本机真实输出）
// 场景二：Monkman et al. 2019 单目+ArUco 参照测长（公开数据 + 真值，doi:10.1111/2041-210X.13282）
window.FISHFISH_DEMO = {
  brand: "FishFish",
  title: "单目视频 · 鱼体测长与体重估计",
  modelNote: "鱼种默认自动识别，低置信保留未知并可人工修正；本站自动完成鱼体检测、分割、测长与估重",

  scenes: [
    // ---------- 场景一（主）：FDWE 固定机位自动鱼种 + 逐鱼估重 ----------
    {
      id: "fdwe",
      type: "gallery",
      sceneKey: "fdwe",
      name: "自动鱼种 + 逐鱼估重 · FDWE 实称对照",
      tag: "真实图像 · 固定传送带机位 · 自动检测/鱼种/逐鱼重量 · 预计算 + 一键本机重跑 · CC BY 4.0",
      poster: "assets/fdwe/2021_04_01_wageningen_1314_rgb.jpg",
      speciesZh: "9 种北海鱼",
      note: "FDWE（Sokolova et al. 2023，CC BY 4.0）官方 test 划分的 10 张图。自动流程：Fishial 检测框 → Fishial v9.2 639 维 logits → 在 FDWE train+val 上拟合的 9 类线性鱼种头与 log 体重头。真值鱼种/实称只用于评分，不进入推理。固定机位直接估重在 test 上逐鱼 MAPE 21.4%（GT 框）／本页检测框条件约 26.9%；完整批次 MAE 15.8%／28.4%。这不是任意水下场景的泛化指标。"
    },


    // ---------- 场景一（主）：IFREMER 拖网甲板真实多鱼种视频 ----------
    {
      id: "ifremer",
      type: "frames",
      sceneKey: "ifremer",
      name: "拖网甲板 · 多鱼种自动识别与跟踪",
      tag: "真实视频 · FishTrack23 / Ifremer Game of Trawls · CC BY 4.0 · 自动检测/跟踪/鱼种 · 无尺度，不显示体重",
      src: "assets/demo-videos/ifremer-trawl-10s.mp4",
      webm: "assets/demo-videos/ifremer-trawl-10s.webm",
      poster: "assets/demo-videos/ifremer-trawl-poster.jpg",
      fps: 10,
      species: "Dummy",
      speciesZh: "拖网鱼群（多鱼种）",
      note: "Ifremer Game of Trawls / FishTrack23（Dawkins et al.，CC BY 4.0）原片 55–70 秒段的 60–70 秒，裁剪为 10 秒、10 fps、1280×720。数据集标注含竹荚鱼（Trachurus trachurus）/沙丁鱼/鳀鱼；本场景只展示检测、跟踪与自动鱼种，不显示体重（无物理尺度）。"
    },
    // ---------- 场景二：合成 ArUco 视频 ----------
    {
      id: "synthetic",
      type: "frames",
      sceneKey: "synthetic",
      name: "参照物测长 · 合成 ArUco 视频",
      tag: "合成视频：真实鱼图像 + 数字合成的标定卡 · 预计算 · 本站算法逐帧输出（非实时）",
      src: "assets/synthetic/aruco-single-final.mp4",
      webm: "assets/synthetic/aruco-single-final.webm",
      poster: "assets/synthetic/single-poster.jpg",
      fps: 15,
      species: "Dummy",
      speciesZh: "真实鱼图像 + 数字标定卡",
      truthLenCm: 46.0,
      note: "5 秒、15 fps 手持抖动合成视频；真实鱼图 + 数字合成 50 mm 标定卡，鱼与卡在同一平面，故真实体长已知（46.0 cm）。为便于逐帧演示，背景已替换为纯色，仅保留目标鱼。"
    },

    // ---------- 场景三：Brackish 水下检测与跟踪 ----------
    {
      id: "brackish",
      type: "frames",
      sceneKey: "brackish",
      name: "水下检测与跟踪 · Brackish",
      tag: "检测与跟踪演示（无体长/体重真值） · 本段检出率 75.6%，浑浊水体下的真实表现 · 预计算 · 本站算法逐帧输出（非实时）",
      src: "assets/brackish/bigfish640.mp4",
      webm: "assets/brackish/bigfish640.webm",
      poster: "assets/brackish/poster.jpg",
      fps: 15,
      species: "Dummy",
      speciesZh: "Brackish 水下鱼群",
      note: "Brackish Dataset（Pedersen et al. 2019，CC BY-SA 4.0）日间大型鱼片段，6 秒，按原片 15 fps 播放。检测不到的帧不画框，也不沿用上一帧。8 条轨迹中 track 1/2/4/8 的中心与尺寸相近，应为同一条大鱼被拆开，实际画面约 4–5 条鱼。本场景只展示检测与跟踪，不显示体重。"
    }
  ],


  referenceTiers: [
    { id: "aruco", name: "ArUco 标定卡", desc: "自动检测四角 + 透视纠斜，换算像素→毫米（推荐，实测误差 2.85%）" },
    { id: "rect", name: "已知尺寸矩形（点四角）", desc: "银行卡 / A4 纸 / 量鱼板：依次点击四个角，自动纠正透视" },
    { id: "ruler", name: "刻度尺 / 量鱼板（点 3 个以上刻度）", desc: "沿尺子点击 3 个以上刻度并输入读数，纠正斜拍透视" },
    { id: "laser", name: "平行激光标尺（水下）", desc: "两束平行激光打在鱼身上，输入激光间距" },
    { id: "manual", name: "手动两点定标", desc: "画面内点两点、输入真实距离（标尺/已知尺寸）" },
    { id: "none", name: "无参照物", desc: "仅识别鱼种与相对尺寸，不给出绝对体重" }
  ]
};
