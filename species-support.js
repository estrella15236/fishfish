// Species support matrix for the general Fishial FC head.
//
// A class is auto-accepted only when an independent test set shows
// precision >= 95% at the acceptance threshold. The general FC head has no
// such class today: the only independently scored non-FDWE species is
// Dicentrarchus labrax at 8/15 top-1 (53.3%), which stays "review".
// The nine FDWE species are accepted in the separate FDWE fixed-camera mode
// only (fdwe-heads.js), not through this general head.
window.FISHFISH_SPECIES_SUPPORT = {
  model: "fishial-cls-v9.2-fc",
  policy: "autoAccept requires an independent test set with precision >= 0.95 at the acceptance threshold; unlisted classes remain candidates.",
  entries: {
    "Dicentrarchus labrax": {
      zh: "欧洲海鲈",
      n: 15,
      top1: 8,
      top1Accuracy: 0.533,
      autoAccept: false,
      evidence: "real-demo/observatory-data/red-tag-classifier-crops; round3-report.json",
      note: "Top-1 53.3% is below the auto-accept precision target; keep review."
    }
  },
  fdweDomain: {
    species: ["plaice", "common_sole", "brill", "grey_gurnard", "turbot", "dab", "starry_ray", "whiting", "lesser_spotted_dogfish"],
    autoAcceptThreshold: 0.8,
    evidence: "fdwe-heads.js; validation/round4-report.json",
    note: "Only valid for the FDWE fixed conveyor camera. Not a general underwater classifier."
  }
};
