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
    headModel: "fishvis-head-r5-20261209",
    autoAccept: false,
    validated: false,
    note: "目标域头在 batch_04 一次测试 Top-1 82.2%，但在验证集选择阈值下自动确认精度最高 90%，未达 95%；只作候选输出，不自动接受。"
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
