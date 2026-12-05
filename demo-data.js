// 演示数据 —— 全部来自本机真实算法输出，非虚构。
// 来源：real-demo/observatory-data/results.json（FishSizing Dataset B 双目标定海鲈）。
// 体重 = 双目三角化体长 → 海鲈长重公式 W=0.008·L^3.095（doi:10.3390/fishes9050173）。
// 同尾参考：Red Tag 欧洲海鲈，尺量 29.10 cm，无同尾实称（ref_weight_g 为 null）。
window.FISHFISH_DEMO = {
  brand: "FishFish",
  title: "单目影像 · 鱼种识别与体重估计",
  modelNote: "识别模型：Fishial ConvNeXt-Tiny v9.2 EMA（演示占位，接入中）",

  // ---- 主场景：双目标定海鲈（尺度来自三角化，观感最好）----
  scenes: [
    {
      id: "bass-stereo",
      name: "欧洲海鲈 · Red Tag",
      tag: "双目标定水池 · 同尾尺量 29.10 cm",
      src: "assets/hero-bass.webm",
      poster: "assets/hero-bass-poster.jpg",
      fps: 5, width: 1024, height: 768,
      species: "Dicentrarchus labrax",
      speciesZh: "欧洲海鲈",
      scale: { type: "stereo", label: "双目三角化", detail: "基线 120.38 mm，无画面内参照物" },
      // 单尾跨 15 帧，tracker_id=1；frame 1842 无测量值。
      fish: {
        displayId: "Red Tag",
        trackerId: 1,
        keypoints: [[0.4326, 0.5052], [0.4814, 0.5117], [0.5215, 0.5221]],
        polygon: [[0.4326,0.4922],[0.4336,0.5026],[0.4307,0.5052],[0.4307,0.5169],[0.4473,0.5169],[0.4893,0.5339],[0.5098,0.5339],[0.5205,0.5299],[0.5254,0.5247],[0.5254,0.5195],[0.5166,0.5091],[0.4980,0.4961],[0.4678,0.4922],[0.4551,0.5000],[0.4463,0.4974],[0.4404,0.4922]],
        bbox: [0.4307, 0.4922, 0.0947, 0.0417]
      },
      // source_frame -> {len_cm, weight_g}
      frames: {
        1833: { len: 26.77, wt: 209.7 },
        1834: { len: 26.43, wt: 201.5 },
        1835: { len: 30.05, wt: 299.8 },
        1836: { len: 24.25, wt: 154.5 },
        1837: { len: 24.83, wt: 166.2 },
        1838: { len: 24.32, wt: 155.8 },
        1839: { len: 23.74, wt: 144.7 },
        1840: { len: 24.97, wt: 169.2 },
        1841: { len: 24.63, wt: 162.0 },
        1843: { len: 24.95, wt: 168.6 },
        1844: { len: 29.09, wt: 271.3 },
        1845: { len: 26.85, wt: 211.6 },
        1846: { len: 27.29, wt: 222.7 },
        1847: { len: 30.78, wt: 322.9 }
      },
      refLength: 29.10, refWeight: null
    },
    {
      id: "tilapia-ras",
      name: "尼罗罗非鱼 · 同框两尾",
      tag: "淡水 RAS · 无厘米尺度",
      src: "assets/hero-tilapia.webm",
      poster: "assets/hero-tilapia-poster.jpg",
      fps: 7.5, width: 720, height: 630,
      species: "Oreochromis niloticus",
      speciesZh: "尼罗罗非鱼",
      scale: null, // 无尺度 → 只给相对尺寸与鱼种
      fish: null,
      // 静态快照：frame 7 同框两尾（无长度/体重，展示“无尺度”诚实状态）
      snapshot: [
        { id: "t1", displayId: "罗非鱼 1", speciesZh: "尼罗罗非鱼", species: "Oreochromis niloticus",
          bbox: [0.249, 0.346, 0.265, 0.154], keypoints: [[0.265,0.40],[0.380,0.40],[0.50,0.40]], len: null, wt: null },
        { id: "t2", displayId: "罗非鱼 2", speciesZh: "尼罗罗非鱼", species: "Oreochromis niloticus",
          bbox: [0.157, 0.533, 0.087, 0.230], keypoints: [[0.165,0.60],[0.200,0.60],[0.240,0.60]], len: null, wt: null }
      ]
    }
  ],

  // ---- 长重关系表（W = a·L^b，L 单位 cm，W 单位 g）----
  lwr: [
    { species: "Dicentrarchus labrax", zh: "欧洲海鲈", a: 0.008, b: 3.095, range: "11.4–42.5 cm", src: "doi:10.3390/fishes9050173", status: "已核" },
    { species: "Sparus aurata", zh: "金头鲷", a: 0.0123, b: 3.0284, range: "成鱼 ≤35 cm", src: "Mehanna 2007 (论文 B)", status: "已核" },
    { species: "Carassius auratus", zh: "鲫鱼", a: 0.0138, b: 3.10, range: "待核", src: "FishBase · 待核", status: "待核" },
    { species: "Oreochromis niloticus", zh: "尼罗罗非鱼", a: 0.0190, b: 3.00, range: "待核", src: "FishBase · 待核", status: "待核" },
    { species: "Oncorhynchus mykiss", zh: "虹鳟", a: 0.0102, b: 3.00, range: "待核", src: "FishBase · 待核", status: "待核" },
    { species: "Cyprinus carpio", zh: "鲤", a: 0.0200, b: 2.90, range: "待核", src: "FishBase · 待核", status: "待核" }
  ],

  // 参照物兜底三档（用户已确认）
  referenceTiers: [
    { id: "aruco", name: "ArUco 标定卡", desc: "自动检测四角 + 透视纠斜，换算像素→毫米（推荐）" },
    { id: "card", name: "标准银行卡", desc: "85.60 × 53.98 mm，按矩形宽高比自动识别" },
    { id: "manual", name: "手动两点定标", desc: "画面内点两点、输入真实距离（标尺/已知尺寸）" },
    { id: "none", name: "无参照物", desc: "仅识别鱼种与相对尺寸，不给出绝对体重" }
  ]
};
