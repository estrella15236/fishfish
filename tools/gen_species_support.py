"""Regenerate species-support.js from the deployed model configuration.

Reads (no model inference):
  fishvis-heads.js            current FishVIS multiclass head
  fishvis-cod-rechecker.js    current cod/haddock binary rechecker
  direct-weight-data.js       FDWE direct-weight model
  fishvis-length.js           fixed-view length model
  models/model-manifest.json  bundle versions and hashes

The class list, order, thresholds, scientific names and validation figures in
the UI support matrix are therefore always the deployed ones.  General-head
entries keep their independent validation evidence from the existing file.
"""
from __future__ import annotations
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_js_json(path: Path, var: str):
    text = path.read_text(encoding="utf-8")
    m = re.search(r"window\." + re.escape(var) + r"\s*=\s*", text)
    if not m:
        raise SystemExit(f"cannot find window.{var} in {path}")
    body = text[m.end():]
    try:
        dec = json.JSONDecoder()
        obj, _ = dec.raw_decode(body)
        return obj
    except json.JSONDecodeError:
        # Older support matrices use a plain JS object literal (unquoted keys).
        node = subprocess.run(
            ["node", "-e", "global.window={};require(process.argv[1]);process.stdout.write(JSON.stringify(window[process.argv[2]]))",
             str(path), var],
            capture_output=True, text=True, encoding="utf-8")
        if node.returncode != 0:
            raise SystemExit(f"cannot parse {path}: {node.stderr[:500]}")
        return json.loads(node.stdout)


def main():
    head = load_js_json(ROOT / "fishvis-heads.js", "FISHFISH_FISHVIS_HEAD")
    cod = load_js_json(ROOT / "fishvis-cod-rechecker.js", "FISHFISH_COD_RECHECKER")
    length = load_js_json(ROOT / "fishvis-length.js", "FISHFISH_FISHVIS_LENGTH")
    manifest = json.loads((ROOT / "models/model-manifest.json").read_text(encoding="utf-8"))

    old = load_js_json(ROOT / "species-support.js", "FISHFISH_SPECIES_SUPPORT")
    classes = list(head["classes"])
    per = {r["class"]: r for r in head.get("perClass", [])}
    out_entries = {}
    for i, common in enumerate(classes):
        sci = head["sci"].get(common) if isinstance(head["sci"], dict) else head["sci"][i]
        pc = per.get(common, {})
        out_entries[sci] = {
            "commonName": common,
            "classIndex": i,
            "zh": old.get("entries", {}).get(sci, {}).get("zh") or common,
            "threshold": head["classThresholds"][i],
            "autoAccept": head["classThresholds"][i] <= 1.0,
            "valPrecision": pc.get("precision"),
            "valRecall": pc.get("recall"),
            "nVal": pc.get("n_val"),
            "evidence": "validation/stage2_r1/species-eval.json",
        }

    fdwe_direct = load_js_json(ROOT / "direct-weight-data.js", "FISHFISH_DIRECT_WEIGHT")
    out = {
        "generatedBy": "tools/gen_species_support.py",
        "generatedFrom": {
            "head": "fishvis-heads.js",
            "headModelVersion": head["modelVersion"],
            "featureDimension": head["featureDimension"],
            "classCount": len(classes),
            "codRechecker": cod["modelVersion"],
            "codRecheckerFeatures": len(cod["coef"]),
            "lengthModel": length["modelVersion"],
            "bundleVersion": manifest["bundleVersion"],
        },
        "model": "fishial-cls-v9.2-fc",
        "policy": "autoAccept requires an independent test set with precision >= 0.95 at the acceptance threshold; unlisted classes remain candidates.",
        "entries": old.get("entries", {}),
        "fdweDomain": {
            "species": list(fdwe_direct.get("species", {}).keys()),
            "autoAcceptThreshold": 0.8,
            "model": fdwe_direct["modelVersion"],
            "evidence": "fdwe-heads.js; validation/round4-report.json",
            "note": "Only valid for the FDWE fixed conveyor camera. Not a general underwater classifier.",
        },
        "fishvisDomain": {
            "model": head["modelVersion"],
            "featureDimension": head["featureDimension"],
            "classes": classes,
            "scientificNames": [head["sci"].get(c) if isinstance(head["sci"], dict) else head["sci"][i] for i, c in enumerate(classes)],
            "classThresholds": head["classThresholds"],
            "perClass": out_entries,
            "autoAccept": "per_class_thresholds",
            "validation": {
                "protocol": head.get("protocol"),
                "val": head.get("val"),
                "test_once": head.get("test_once"),
                "unknown": head.get("unknown"),
            },
            "codRechecker": {
                "model": cod["modelVersion"],
                "threshold": cod["threshold"],
                "features": len(cod["coef"]),
                "validation": cod.get("validation"),
                "test": cod.get("test"),
            },
            "lengthModel": length["modelVersion"],
            "note": "Classes, order, thresholds and scientific names are generated from the deployed head. Per-class thresholds reach the reported accepted precision; unknown false acceptance is still above target.",
            "evidence": "validation/stage2_r1/species-eval.json; fishvis-heads.js",
        },
    }
    text = ("// Generated by tools/gen_species_support.py from the deployed model config — do not edit by hand.\n"
            "window.FISHFISH_SPECIES_SUPPORT = " + json.dumps(out, ensure_ascii=False, indent=2) + ";\n")
    (ROOT / "species-support.js").write_text(text, encoding="utf-8")
    print(json.dumps({"classes": len(classes), "entries": len(out_entries),
                      "head": head["modelVersion"], "cod": cod["modelVersion"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
