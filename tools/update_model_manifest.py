"""Refresh model-manifest hashes/versions after a code/config change."""
from __future__ import annotations
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "models/model-manifest.json"


def entry(model_id, rel, **extra):
    buf = (ROOT / rel).read_bytes()
    out = {
        "modelId": model_id,
        "path": rel,
        "sha256": hashlib.sha256(buf).hexdigest(),
        "byteSize": len(buf),
    }
    out.update(extra)
    return out


def main():
    m = json.loads(MANIFEST.read_text(encoding="utf-8"))
    m["bundleVersion"] = "phase1-core-2026-12-10"
    m["captureProfileVersion"] = "phase1-2026-12-10"
    m.setdefault("models", {})
    m["models"]["speciesDecision"] = entry(
        "species-decision-v1", "species-decision.js", kind="decision-entry",
        policy="human_override > FishVIS head(+cod rechecker) > FDWE head > general classifier")
    m["models"]["entityLedger"] = entry(
        "entity-ledger-v1", "entity-ledger.js", kind="aggregation",
        policy="tentative/experimental/pending separated; superseded tracklets excluded; departed confirmed kept")
    m["models"]["predictionInterval"] = entry(
        "prediction-interval-v1", "prediction-interval.js", kind="interval",
        policy="method selected by interval.method; split-conformal and gaussian-log")
    m["models"]["captureGeometry"] = entry(
        "capture-geometry-v1", "capture-geometry.js", kind="scale-geometry",
        policy="reference-resolution scale; explicit crop/rectification; binding key invalidation")
    m["models"]["captureProfiles"] = entry(
        "capture-profiles-phase1", "capture-profiles.js", kind="capture-profile",
        policy="content-hash binding; no aspect-ratio auto-switch")
    m["models"]["captureManifest"] = entry(
        "capture-manifest-v1", "assets/demo-videos/capture-manifest.json", kind="data-manifest")
    m["models"]["speciesSupport"] = entry(
        "species-support-generated", "species-support.js", kind="support-matrix",
        generatedBy="tools/gen_species_support.py")
    # refresh existing entries that changed on disk
    for key, spec in list(m["models"].items()):
        rel = spec.get("path")
        if key in {"fishvisHead", "fishvisLength", "codRechecker", "captureProfiles", "speciesSupport", "captureManifest"} and rel:
            buf = (ROOT / rel).read_bytes()
            spec["sha256"] = hashlib.sha256(buf).hexdigest()
            spec["byteSize"] = len(buf)
    MANIFEST.write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"bundleVersion": m["bundleVersion"], "models": list(m["models"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
