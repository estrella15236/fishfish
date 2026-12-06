// 演示数据 —— 全部来自真实公开数据与真实算法输出，非虚构。
// 场景一：FishSizing Dataset B 双目标定海鲈（本机真实输出）
// 场景二：Monkman et al. 2019 单目+ArUco 参照测长（公开数据 + 真值，doi:10.1111/2041-210X.13282）
window.FISHFISH_DEMO = {
  brand: "FishFish",
  title: "单目影像 · 鱼种识别与体重估计",
  modelNote: "识别模型：Fishial ConvNeXt-Tiny v9.2 EMA（演示占位，接入中）",

  scenes: [
    // ---------- 场景一：两尾海鲈同框（多鱼检测 + 参考尺量估重）----------
    {
      id: "multifish",
      type: "multi",
      name: "两尾海鲈同框 · 多鱼检测",
      tag: "FishSizing Dataset B · r50-end · 参考尺量 29.1 / 32.3 cm",
      poster: "assets/hero-multifish-poster.jpg"
    },

    // ---------- 场景二：双目标定海鲈（近距悬停 + 点选锁定 + 测重）----------
    {
      id: "bass-stereo",
      type: "video",
      name: "欧洲海鲈 · 悬停慢放",
      tag: "双目标定水池 · 15 帧连续约 0.94 秒 · 同尾尺量 29.10 cm",
      src: "assets/hero-bass.webm",
      poster: "assets/hero-bass-poster.jpg",
      fps: 5, width: 1024, height: 768, duration: 3.0,
      species: "Dicentrarchus labrax",
      speciesZh: "欧洲海鲈",
      scale: { type: "stereo", label: "双目三角化", detail: "基线 120.38 mm，尺度来自三角化" },
      fish: {
        displayId: "Red Tag",
        trackerId: 1,
        keypoints: [[0.4326, 0.5052], [0.4814, 0.5117], [0.5215, 0.5221]],
        polygon: [[0.4326,0.4922],[0.4336,0.5026],[0.4307,0.5052],[0.4307,0.5169],[0.4473,0.5169],[0.4893,0.5339],[0.5098,0.5339],[0.5205,0.5299],[0.5254,0.5247],[0.5254,0.5195],[0.5166,0.5091],[0.4980,0.4961],[0.4678,0.4922],[0.4551,0.5000],[0.4463,0.4974],[0.4404,0.4922]],
        bbox: [0.4307, 0.4922, 0.0947, 0.0417]
      },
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

    // 注：原「Monkman 2019 单目 + ArUco」图集因数据集许可不是 CC BY，
    // 已从公开站点下线（图片仅保留在本机 notes/local-assets/aruco-monkman/ 供验证）。
    // 对应的方法验证数字仍保留在「方法验证」页，但不再公开展示原图。

    // ---------- 场景：多鱼种鱼市托盘（DeepFish 公开数据集）----------
    {
      id: "deepfish",
      type: "gallery",
      name: "多鱼种鱼市托盘 · 公开数据集",
      tag: "DeepFish · CC BY 4.0 · 9 种 · 托盘定标体长真值",
      poster: "assets/deepfish/7_06_21-B15.jpg",
      speciesZh: "多鱼种",
      images: []
    },

    // ---------- 场景四：虹鳟 · 同尾实称对照 ----------
    {
      id: "trout",
      type: "gallery",
      name: "虹鳟 · 同尾实称对照",
      tag: "Zenodo 17090764 · 固定机位侧照 · 带同尾实称",
      poster: "assets/trout-39544.jpg",
      species: "Oncorhynchus mykiss",
      speciesZh: "虹鳟",
      images: [
        { src: "assets/trout-39544.jpg", name: "虹鳟 39544",
          length_cm: 20.48, ruler_cm: 20.5, weight_g: 111.65, actual_g: 99.0,
          bbox: [0.154, 0.381, 0.7, 0.270], measure: [[0.154, 0.516], [0.854, 0.516]] },
        { src: "assets/trout-29629.jpg", name: "虹鳟 29629",
          length_cm: 25.54, ruler_cm: 24.0, weight_g: 219.07, actual_g: 208.0,
          bbox: [0.07, 0.329, 0.873, 0.354], measure: [[0.07, 0.507], [0.943, 0.507]] }
      ],
      summary: { source: "Zenodo 17090764 · 虹鳟 36 尾留出测试 MAE 6.94 g（MAPE 5.00%）" }
    }
  ],

  // ---- 长重关系表（W = a·L^b，L 单位 cm，W 单位 g）----
  lwr: [
    { species: "Dicentrarchus labrax", zh: "欧洲海鲈", a: 0.008, b: 3.095, range: "11.4–42.5 cm", src: "doi:10.3390/fishes9050173", status: "已核" },
    { species: "Sparus aurata", zh: "金头鲷", a: 0.0123, b: 3.0284, range: "成鱼 ≤35 cm", src: "Mehanna 2007 (论文 B)", status: "已核" },
    { species: "Carassius auratus", zh: "鲫鱼", a: 0.0138, b: 3.10, range: "待核", src: "FishBase · 待核", status: "待核" },
    { species: "Oreochromis niloticus", zh: "尼罗罗非鱼", a: 0.0190, b: 3.00, range: "待核", src: "FishBase · 待核", status: "待核" },
    { species: "Oncorhynchus mykiss", zh: "虹鳟", a: 0.0102, b: 3.00, range: "待核", src: "FishBase · 待核", status: "待核" },
    { species: "Cyprinus carpio", zh: "鲤", a: 0.0200, b: 2.90, range: "待核", src: "FishBase · 待核", status: "待核" },

    // DeepFish 地中海鱼种（FishBase Bayesian, TL, Ref 93245）
    { species: "Serranus scriba", zh: "纹首鮨", a: 0.00977, b: 3.04, range: "1.5–24.1 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Pagellus acarne", zh: "腋斑小鲷", a: 0.01122, b: 3.05, range: "1.7–36.5 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Pagellus erythrinus", zh: "绯小鲷", a: 0.01000, b: 3.01, range: "1.2–58.0 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Pagrus pagrus", zh: "赤鲷", a: 0.01318, b: 3.02, range: "4.0–90.0 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Diplodus annularis", zh: "尾斑重牙鲷", a: 0.01230, b: 3.06, range: "1.1–28.0 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Spicara maena", zh: "黑斑棒鲈", a: 0.01096, b: 3.02, range: "3.2–26.0 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Symphodus tinca", zh: "丁卡扁隆头鱼", a: 0.00933, b: 3.03, range: "2.1–42.5 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Scorpaena porcus", zh: "石鲉", a: 0.01349, b: 3.02, range: "3.0–40.5 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
    { species: "Sphyraena sphyraena", zh: "欧洲魣", a: 0.00759, b: 2.92, range: "8.5–93.2 cm TL", src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" }
  ],

  referenceTiers: [
    { id: "aruco", name: "ArUco 标定卡", desc: "自动检测四角 + 透视纠斜，换算像素→毫米（推荐，实测误差 2.85%）" },
    { id: "card", name: "标准银行卡", desc: "85.60 × 53.98 mm，按矩形宽高比自动识别" },
    { id: "manual", name: "手动两点定标", desc: "画面内点两点、输入真实距离（标尺/已知尺寸）" },
    { id: "none", name: "无参照物", desc: "仅识别鱼种与相对尺寸，不给出绝对体重" }
  ]
};
