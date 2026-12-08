// 估重置信区间（90%）。所有页面统一调用，不要在别处另写区间公式。
window.FishUncertainty = (function () {
  const Z90 = 1.645;
  // 长重公式个体误差的默认值（ln 空间标准差）。
  // R4 用 FishScale 圆虾虎鱼真值 LWR 做留一尾鱼交叉验证：n=92 尾，σ_ln = 0.153（MAPE 10.9%）；
  // R4 体重模型 B（W=a·面积^b，留一尾鱼）的 90% 区间覆盖率为 95.5%。
  // 取 0.15 作为保守默认值；逐种可用 lwr-data.js 的 sigmaRes 覆盖。
  const DEFAULT_SIGMA_RES = 0.15;
  function interval(W, b, sigmaLenFrac, sigmaRes) {
    if (!(W > 0)) return null;
    const sL = Math.max(0, sigmaLenFrac || 0);
    const sR = (sigmaRes == null) ? DEFAULT_SIGMA_RES : sigmaRes;
    const partLen = b * sL, s = Math.sqrt(partLen * partLen + sR * sR);
    return {
      lo: W * Math.exp(-Z90 * s), hi: W * Math.exp(Z90 * s), sigma: s,
      shareLen: (partLen * partLen) / (s * s || 1),   // 测长误差占总方差的比例
      sigmaLenFrac: sL, sigmaRes: sR
    };
  }
  // 多帧：从逐帧体长估计测长误差（稳健标准差 / 中位数 / √n），再和比例尺误差合成
  function lenSigmaFromFrames(lengths, scaleErrFrac) {
    const v = lengths.filter(x => x > 0).sort((a, b) => a - b);
    if (v.length < 2) return scaleErrFrac;
    const med = v[Math.floor(v.length / 2)];
    const mad = v.map(x => Math.abs(x - med)).sort((a, b) => a - b)[Math.floor(v.length / 2)];
    const frameSd = 1.4826 * mad / med;
    const meanSd = frameSd / Math.sqrt(v.length);
    return Math.sqrt(meanSd * meanSd + scaleErrFrac * scaleErrFrac);
  }
  return { interval, lenSigmaFromFrames, DEFAULT_SIGMA_RES, Z90 };
})();
