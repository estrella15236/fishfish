// 唯一的长重参数表。W(g) = a · L(cm)^b
// lengthType: "TL"=全长, "FL"=叉长, "SL"=标准长, "AL"=肛长
// 除 DeepFish 鱼种外，其余 lengthType 先统一填 "TL"（TODO 核对长度类型）
window.FISHFISH_LWR = [
  // ---- 演示页原有、需要保持一致的两个鱼种 ----
  { sci: "Dicentrarchus labrax", zh: "欧洲海鲈", a: 0.008, b: 3.095, lengthType: "TL", minCm: 11.4, maxCm: 42.5, src: "doi:10.3390/fishes9050173", status: "已核" }, // TODO 核对长度类型
  { sci: "Sparus aurata", zh: "金头鲷", a: 0.0123, b: 3.0284, lengthType: "TL", minCm: null, maxCm: 35, src: "Mehanna 2007", status: "已核" }, // TODO 核对长度类型

  // ---- 两份表都出现、以 FishBase Bayesian 值为准 ----
  { sci: "Oreochromis niloticus", zh: "尼罗罗非鱼", a: 0.01778, b: 2.99, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Oncorhynchus mykiss", zh: "虹鳟", a: 0.00933, b: 3.03, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Cyprinus carpio", zh: "鲤", a: 0.01778, b: 2.95, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Carassius auratus", zh: "鲫 / 金鱼", a: 0.01148, b: 3.04, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型

  // ---- 只在 upload-infer.js 里出现的鱼种 ----
  { sci: "Carassius carassius", zh: "欧洲鲫", a: 0.01349, b: 3.04, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Ctenopharyngodon idella", zh: "草鱼", a: 0.00933, b: 3.09, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Micropterus salmoides", zh: "大口黑鲈", a: 0.01047, b: 3.08, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Salmo salar", zh: "大西洋鲑", a: 0.01023, b: 3.03, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Ictalurus punctatus", zh: "斑点叉尾鮰", a: 0.00525, b: 3.13, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Scomber scombrus", zh: "大西洋鲭", a: 0.00631, b: 3.07, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Pagrus major", zh: "真鲷", a: 0.01288, b: 3.03, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Lutjanus campechanus", zh: "红笛鲷", a: 0.01479, b: 2.96, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型
  { sci: "Anguilla anguilla", zh: "欧洲鳗鲡", a: 0.00095, b: 3.17, lengthType: "TL", minCm: null, maxCm: null, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "待核" }, // TODO 核对长度类型

  // ---- Killifish 镜像实验（作者实称，TL；61 个体）----
  // PredatorCueTrials2ndGenFish.csv Name 去重后的 TL/Wgtg；见 validation/r5/killifish-pairing.json
  { sci: "Anablepsoides hartii", zh: "哈氏溪鳉", a: 0.01917, b: 2.401, lengthType: "TL", minCm: 2.6, maxCm: 3.9, sigmaRes: 0.0765, src: "Dryad 10.5061/dryad.xwdbrv1pt (n=61; in-sample MAPE 5.8%)", status: "已核" },

  // ---- Rockfish BY 实验（作者实称，TL；按桶分组交叉验证）----
  // 拟合：weight_g = a · TL_cm^b。8 个桶/68 桶分组 CV；见 validation/r5/rockfish-lwr.json
  { sci: "Sebastes melanops", zh: "黑岩鱼", a: 0.010128, b: 2.9593, lengthType: "TL", minCm: 3.38, maxCm: 7.84, sigmaRes: 0.1425, src: "rockfishAnalysis Fish_Measurement_Data_Final.csv (n=208; grouped-bucket CV MAPE 11.6%)", status: "已核" },
  { sci: "Sebastes flavidus", zh: "黄尾平鲉", a: 0.012812, b: 2.8308, lengthType: "TL", minCm: 3.83, maxCm: 6.13, sigmaRes: 0.0973, src: "rockfishAnalysis Fish_Measurement_Data_Final.csv (n=12; grouped CV MAPE 10.8%)", status: "小样本" },

  // ---- DeepFish 地中海鱼种（FishBase Bayesian, TL）----
  { sci: "Serranus scriba", zh: "纹首鮨", a: 0.00977, b: 3.04, lengthType: "TL", minCm: 1.5, maxCm: 24.1, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Pagellus acarne", zh: "腋斑小鲷", a: 0.01122, b: 3.05, lengthType: "TL", minCm: 1.7, maxCm: 36.5, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Pagellus erythrinus", zh: "绯小鲷", a: 0.01, b: 3.01, lengthType: "TL", minCm: 1.2, maxCm: 58.0, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Pagrus pagrus", zh: "赤鲷", a: 0.01318, b: 3.02, lengthType: "TL", minCm: 4.0, maxCm: 90.0, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Diplodus annularis", zh: "尾斑重牙鲷", a: 0.0123, b: 3.06, lengthType: "TL", minCm: 1.1, maxCm: 28.0, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Spicara maena", zh: "黑斑棒鲈", a: 0.01096, b: 3.02, lengthType: "TL", minCm: 3.2, maxCm: 26.0, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Symphodus tinca", zh: "丁卡扁隆头鱼", a: 0.00933, b: 3.03, lengthType: "TL", minCm: 2.1, maxCm: 42.5, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Scorpaena porcus", zh: "石鲉", a: 0.01349, b: 3.02, lengthType: "TL", minCm: 3.0, maxCm: 40.5, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" },
  { sci: "Sphyraena sphyraena", zh: "欧洲魣", a: 0.00759, b: 2.92, lengthType: "TL", minCm: 8.5, maxCm: 93.2, src: "FishBase Bayesian · doi:10.1111/jai.12299", status: "已核" }
];
