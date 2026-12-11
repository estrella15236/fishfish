/* Prediction intervals for weight estimates.
 *
 * The formula is selected by interval.method; the same prediction never uses
 * two different formulas on two pages.
 *
 *   split_conformal : q is the split-conformal quantile of |log(pred/true)|
 *                     on the declared calibration split.
 *                     lower = pred * exp(-q), upper = pred * exp(q)
 *   gaussian_log    : log-space Gaussian calibrated on log residuals.
 *                     lower = pred * exp(-z * sigma), upper = pred * exp(z * sigma)
 *                     where z is the normal quantile for nominalCoverage.
 *   none            : no interval (null), never a made-up symmetric range.
 *
 * Every interval carries method, nominalCoverage, calibrationSplit,
 * modelVersion and calibrationVersion so a coverage claim can be traced to the
 * exact calibration that produced it.
 */
window.FishPredictionInterval = (function () {
  "use strict";

  // Acklam's inverse normal CDF approximation; |error| < 1.15e-9.
  function zFor(p) {
    if (!(p > 0 && p < 1)) return null;
    const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
      1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
      6.680131188771972e+01, -1.328068155288572e+01];
    const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
      -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
      3.754408661907416e+00];
    const plow = 0.02425, phigh = 1 - plow;
    let q, r;
    if (p < plow) {
      q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > phigh) {
      q = Math.sqrt(-2 * Math.log(1 - p));
      return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    q = p - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  function meta(method, nominalCoverage, calibrationSplit, modelVersion, calibrationVersion, extra) {
    return Object.assign({
      method,
      nominalCoverage: nominalCoverage != null ? nominalCoverage : null,
      calibrationSplit: calibrationSplit || null,
      modelVersion: modelVersion || null,
      calibrationVersion: calibrationVersion || null
    }, extra || {});
  }

  function gaussianLog(pred, sigma, spec) {
    const s = spec || {};
    const nominal = s.nominalCoverage != null ? s.nominalCoverage : 0.9;
    if (!(pred > 0) || !(sigma >= 0)) return null;
    const z = zFor(0.5 + nominal / 2);
    return Object.assign({
      lower: pred * Math.exp(-z * sigma),
      upper: pred * Math.exp(z * sigma),
      lo: pred * Math.exp(-z * sigma),
      hi: pred * Math.exp(z * sigma),
      sigma,
      z
    }, meta("gaussian_log", nominal, s.calibrationSplit, s.modelVersion, s.calibrationVersion, { sigma }));
  }

  function splitConformal(pred, q, spec) {
    const s = spec || {};
    if (!(pred > 0) || !(q >= 0)) return null;
    return Object.assign({
      lower: pred * Math.exp(-q),
      upper: pred * Math.exp(q),
      lo: pred * Math.exp(-q),
      hi: pred * Math.exp(q),
      q
    }, meta("split_conformal", s.nominalCoverage != null ? s.nominalCoverage : 0.9,
      s.calibrationSplit, s.modelVersion, s.calibrationVersion, { q }));
  }

  /* spec = { method, sigma, q, nominalCoverage, calibrationSplit,
   *          modelVersion, calibrationVersion } */
  function build(pred, spec) {
    const s = spec || {};
    if (!(pred > 0)) return null;
    if (s.method === "split_conformal") {
      const q = s.q != null ? s.q : s.q90Log;
      return splitConformal(pred, q, s);
    }
    if (s.method === "gaussian_log") return gaussianLog(pred, s.sigma != null ? s.sigma : 0, s);
    if (s.method === "none" || s.method == null) return null;
    return gaussianLog(pred, s.sigma != null ? s.sigma : 0, s);
  }

  return { build, gaussianLog, splitConformal, zFor };
})();
