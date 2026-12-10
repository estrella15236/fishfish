/* Capture profile and scale arithmetic.
 *
 * A capture profile binds a video to its imaging setup.  It records at least:
 *   profileId, referenceWidth, referenceHeight, rectificationId,
 *   viewDefinition, cropDefinition, calibrationSource, modelVersion.
 *
 * Fixed-view scale models are defined at the profile's reference resolution.
 * A uniformly rescaled frame must produce the same physical length:
 *   mm = feret_px_in_frame * (referenceWidth / frameWidth) * mm_per_ref_px
 * Crops and perspective rectification are applied before that conversion, so a
 * coordinate change is explicit instead of silently reusing a fixed mm/px.
 */
window.FishCaptureGeometry = (function () {
  "use strict";

  function normalize(profile, fallbackId) {
    const p = profile || {};
    return {
      profileId: p.profileId || p.id || fallbackId || "unbound",
      label: p.label || p.profileId || p.id || "unbound capture",
      referenceWidth: p.referenceWidth != null ? p.referenceWidth : null,
      referenceHeight: p.referenceHeight != null ? p.referenceHeight : null,
      rectificationId: p.rectificationId != null ? p.rectificationId : null,
      viewDefinition: p.viewDefinition != null ? p.viewDefinition : null,
      cropDefinition: p.cropDefinition != null ? p.cropDefinition : null,
      calibrationSource: p.calibrationSource != null ? p.calibrationSource : null,
      modelVersion: p.modelVersion != null ? p.modelVersion : null,
      speciesScope: p.speciesScope || null,
      lengthModel: p.lengthModel || null,
      directWeight: p.directWeight || null,
      validated: !!p.validated,
      autoAccept: !!p.autoAccept
    };
  }

  function scaleFor(profile, width, height) {
    const p = normalize(profile);
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    if (!(p.referenceWidth > 0) || !(w > 0)) {
      return { profileId: p.profileId, uniform: false, sx: null, sy: null, reason: "no_reference_resolution" };
    }
    const sx = p.referenceWidth / w;
    const sy = (p.referenceHeight > 0 && h > 0) ? p.referenceHeight / h : sx;
    const uniform = Math.abs(sx - sy) <= 1e-6 * Math.max(sx, sy);
    return {
      profileId: p.profileId,
      referenceWidth: p.referenceWidth,
      referenceHeight: p.referenceHeight,
      sx, sy, uniform,
      reason: uniform ? null : "non_uniform_scale_requires_rectification"
    };
  }

  function lengthMm(profile, lengthModel, feretPx, width, height) {
    const p = normalize(profile);
    const lm = lengthModel || {};
    const mmPerRefPx = lm.mm_per_feret_px != null ? lm.mm_per_feret_px : null;
    if (!(mmPerRefPx > 0) || !(feretPx > 0)) return null;
    const s = scaleFor(p, width, height);
    if (!s.uniform) return null;
    return feretPx * s.sx * mmPerRefPx;
  }

  function applyHomography(H, x, y) {
    if (!H || H.length < 9) return null;
    const d = H[6] * x + H[7] * y + H[8];
    if (Math.abs(d) < 1e-12) return null;
    return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d];
  }

  /* Coordinates are mapped in this order: crop -> rotation -> rectification.
   * cropDefinition = {x, y, width, height, rotationDeg} in source pixels. */
  function mapPoint(profile, x, y, size) {
    const p = normalize(profile);
    const c = p.cropDefinition || null;
    let X = x, Y = y;
    if (c) {
      X = x - (c.x || 0);
      Y = y - (c.y || 0);
      const deg = c.rotationDeg || 0;
      if (deg) {
        const r = deg * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
        const cx = (c.width || 0) / 2, cy = (c.height || 0) / 2;
        const dx = X - cx, dy = Y - cy;
        X = cx + cs * dx - sn * dy;
        Y = cy + sn * dx + cs * dy;
      }
    }
    if (p.rectification && p.rectification.homography) {
      const q = applyHomography(p.rectification.homography, X, Y);
      if (q) { X = q[0]; Y = q[1]; }
    }
    if ((p.referenceWidth > 0) && size && (size.width > 0)) {
      const s = scaleFor(p, size.width, size.height);
      if (s.uniform) { X *= s.sx; Y *= s.sy; }
    }
    return [X, Y];
  }

  /* Derived values are tied to this key.  Changing the profile, the
   * calibration revision or the calibration source invalidates old lengths,
   * weights and totals instead of carrying them into the new setup. */
  function bindingKey(profile, calibration, lengthModelVersion) {
    const p = normalize(profile);
    return [
      p.profileId,
      p.rectificationId || "no-rect",
      p.referenceWidth != null ? p.referenceWidth : "?",
      p.referenceHeight != null ? p.referenceHeight : "?",
      calibration && calibration.id ? calibration.id : "no-cal",
      calibration && calibration.revision != null ? calibration.revision : "?",
      calibration && calibration.source ? calibration.source : "?",
      lengthModelVersion || p.lengthModel || "no-length-model"
    ].join("|");
  }

  return { normalize, scaleFor, lengthMm, mapPoint, bindingKey, applyHomography };
})();
