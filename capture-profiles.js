// Fixed-capture profiles. A profile declares the camera/species domain, the
// reference resolution the fixed-view scale model was fitted at, the scale or
// direct-weight model valid there, and the evidence behind it.
// Profiles never contain per-video answers; detection and tracking still run on
// the pixels.  A bundled or uploaded video is bound to a profile through the
// content-hash capture manifest, never through its aspect ratio alone.
window.FISHFISH_CAPTURE_PROFILES = {
  fishvis: {
    id: "fishvis-v102-rectified",
    profileId: "fishvis-v102-rectified",
    label: "FishVIS v1.02 矩形校正俯拍（2MP rectified）",
    referenceWidth: 678,
    referenceHeight: 542,
    rectificationId: "fishvis-v102-2mp-rectified",
    viewDefinition: "俯拍校正托盘，固定机位；鱼体完整入画时测量鱼体端点",
    cropDefinition: null,
    calibrationSource: "fixed_view_ratio_model",
    modelVersion: "fishvis-length-l0-2026-12-10",
    speciesScope: ["Pleuronectes platessa", "Merlangius merlangus", "Gadus morhua", "Limanda limanda",
      "Melanogrammus aeglefinus", "Platichthys flesus", "Hippoglossoides platessoides",
      "Nephrops norvegicus", "Merluccius merluccius", "Clupea harengus"],
    headModel: "fishvis-head-stage2-2026-12-10",
    lengthModel: "fishvis-length-l0-2026-12-10",
    autoAccept: true,
    validated: true,
    note: "10 类 639-logits 头 + 按类阈值（val precision≥95%）；test Top-1 87.5%，自动接受精度 96.7%、覆盖 55.5%，未知类误接受 25%。固定机位 L0 长度模型：test 支持鱼 MAPE 3.1%，e2e 覆盖 99.5%。尺度按 referenceWidth 换算，分辨率改变时同步缩放。"
  },
  fdwe: {
    id: "fdwe-conveyor-1280",
    profileId: "fdwe-conveyor-1280",
    label: "FDWE 固定传送带俯拍 1280×1280",
    referenceWidth: 1280,
    referenceHeight: 1280,
    rectificationId: "fdwe-conveyor-native",
    viewDefinition: "传送带固定俯拍，9 种北海鱼",
    cropDefinition: null,
    calibrationSource: "fixed_camera_direct_regression",
    modelVersion: "fdwe-logits-head-v2-2026-12-08",
    speciesScope: ["plaice", "common_sole", "brill", "grey_gurnard", "turbot", "dab", "starry_ray", "whiting", "lesser_spotted_dogfish"],
    directWeight: window.FISHFISH_DIRECT_WEIGHT || null,
    autoAccept: false,
    validated: true,
    note: "仅限 FDWE 同域固定传送带；直接回归模型输入为 1280×1280 参考系。"
  },
  rockfish: {
    id: "rockfish-by-bucket-topdown",
    profileId: "rockfish-by-bucket-topdown",
    label: "Rockfish BY 桶俯拍（固定机位）",
    referenceWidth: null,
    referenceHeight: null,
    rectificationId: null,
    viewDefinition: "桶内俯拍；需要独立尺度或标定卡",
    cropDefinition: null,
    calibrationSource: "none",
    modelVersion: null,
    speciesScope: ["Sebastes melanops", "Sebastes flavidus"],
    autoAccept: false,
    validated: false,
    directWeight: null,
    note: "Fishial 检测器在该俯拍小鱼场景域外失效；本 profile 只登记已核验的长重关系（需物理尺度），不提供自动检测/直接估重。"
  },
  general: {
    id: "general-upload",
    profileId: "general-upload",
    label: "通用上传（无固定机位）",
    referenceWidth: null,
    referenceHeight: null,
    rectificationId: null,
    viewDefinition: "任意上传画面；绝对长度必须有 ArUco / 手动两点 / 矩形参照物标定",
    cropDefinition: null,
    calibrationSource: "per_video_calibration",
    modelVersion: null,
    speciesScope: null,
    autoAccept: false,
    validated: false,
    note: "未绑定固定机位档案；鱼种走通用分类与支持矩阵，长重需要物理尺度。"
  }
};
