// Fixed-capture profiles. A profile declares the camera/species domain, the
// scale or direct-weight model that is valid there, and the evidence behind it.
// Profiles never contain per-video answers; detection and tracking still run on
// the pixels.
window.FISHFISH_CAPTURE_PROFILES = {
  fishvis: {
    id: "fishvis-v102-rectified",
    label: "FishVIS v1.02 矩形校正俯拍（2MP rectified）",
    speciesScope: ["Pleuronectes platessa", "Merlangius merlangus", "Gadus morhua", "Limanda limanda",
      "Melanogrammus aeglefinus", "Platichthys flesus", "Hippoglossoides platessoides",
      "Nephrops norvegicus", "Merluccius merluccius", "Microstomus kitt", "Loligo vulgaris", "Clupea harengus"],
    headModel: "fishvis-head-stage2-2026-12-10",
    lengthModel: "fishvis-length-l0-2026-12-10",
    autoAccept: true,
    validated: true,
    note: "10 类 639-logits 头 + 按类阈值（val precision≥95%）；test Top-1 87.5%，自动接受精度 96.7%、覆盖 55.5%，未知类误接受 25%。固定机位 L0 长度模型：test 支持鱼 MAPE 3.1%，e2e 覆盖 99.5%。"
  },
  rockfish: {
    id: "rockfish-by-bucket-topdown",
    label: "Rockfish BY 桶俯拍（固定机位）",
    speciesScope: ["Sebastes melanops", "Sebastes flavidus"],
    autoAccept: false,
    validated: false,
    directWeight: null,
    note: "Fishial 检测器在该俯拍小鱼场景域外失效；本 profile 只登记已核验的长重关系（需物理尺度），不提供自动检测/直接估重。"
  }
};
