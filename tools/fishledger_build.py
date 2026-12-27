"""FishLedger reproducible build.

Reads repository-relative paths, with the raw data root fixed at
`D:/fishfish/validation-data`.  Writes a version manifest, input digests, the
compact per-scene caches and the per-item results under
`validation/fishledger/v2/`.

The manifest keeps four versions apart:
  * capture  — which acquisition run / clip the observations came from;
  * code     — the repository commit that generated the artifacts (dirty flag);
  * policy   — the frozen threshold + contract configuration;
  * release  — the externally published build (pending until 2026-12-31).

Run:  ../.venv/Scripts/python.exe -B tools/fishledger_build.py
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
PY = SITE.parent / ".venv/Scripts/python.exe"
DATA_ROOT = Path("D:/fishfish/validation-data")
V2 = SITE / "validation/fishledger/v2"
TOOLS = SITE / "tools"

COMMANDS = [
    ("policy-registry", [sys.executable if "python" in sys.executable else str(PY), "-B", str(TOOLS / "fishledger_gen_policies.py")]),
    ("fdwe-observations", [str(PY), "-B", str(TOOLS / "fishledger_fdwe_observations.py")]),
    ("fdwe-policy", ["node", str(TOOLS / "fishledger_fdwe_policy_eval.cjs")]),
    ("fishvis-v2", [str(PY), "-B", str(TOOLS / "fishledger_fishvis_v2.py")]),
    ("griidc-v2", [str(PY), "-B", str(TOOLS / "fishledger_griidc_v2.py")]),
]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def git(*args) -> str:
    r = subprocess.run(["git", "-C", str(SITE), *args], capture_output=True, text=True, encoding="utf-8")
    return r.stdout.strip()


def entry(role: str, rel: str | Path, optional: bool = False) -> dict | None:
    p = Path(rel)
    if not p.is_absolute():
        p = SITE / p
    if not p.exists():
        if optional:
            return None
        raise SystemExit(f"missing required input: {p}")
    return {"role": role, "path": str(p.relative_to(SITE)).replace("\\", "/") if p.is_relative_to(SITE) else str(p),
            "sha256": sha256(p), "bytes": p.stat().st_size}


def main():
    started = datetime.now(timezone.utc).isoformat()
    t0 = time.time()
    status_before = git("status", "--porcelain")
    dirty = bool(status_before)
    commit = git("rev-parse", "HEAD")
    branch = git("rev-parse", "--abbrev-ref", "HEAD")

    V2.mkdir(parents=True, exist_ok=True)
    transcript = []
    for name, cmd in COMMANDS:
        if name == "fdwe-observations" and not Path(cmd[0]).exists():
            cmd = ["python", *cmd[1:]]
        r = subprocess.run(cmd, cwd=str(SITE), capture_output=True, text=True, encoding="utf-8")
        transcript.append({"step": name, "cmd": cmd, "exit": r.returncode,
                           "stdout": r.stdout.strip()[-4000:], "stderr": r.stderr.strip()[-4000:]})
        if r.returncode != 0:
            print(json.dumps(transcript, indent=1, ensure_ascii=False))
            raise SystemExit(f"build step failed: {name}")

    fdwe_cfg = json.loads((SITE / "configs/fishledger-fdwe-policies.json").read_text(encoding="utf-8"))
    contracts_cfg = json.loads((SITE / "configs/fishledger-contracts.json").read_text(encoding="utf-8"))
    registry = json.loads((SITE / "fishledger-policies.generated.js").read_text(encoding="utf-8")
                          .split("return ", 1)[1].rsplit(";\n});", 1)[0])
    fishvis_cfg = json.loads((SITE / "configs/fishledger-fishvis-v2.json").read_text(encoding="utf-8"))
    griidc = json.loads((V2 / "griidc-counts-v2.json").read_text(encoding="utf-8"))
    griidc_tracks_path = V2 / "griidc-tracks-24fps.json"
    griidc_tracks = json.loads(griidc_tracks_path.read_text(encoding="utf-8")) if griidc_tracks_path.exists() else None
    fishvis = json.loads((V2 / "fishvis-entities.json").read_text(encoding="utf-8"))
    policy_eval = json.loads((SITE / "validation/fishledger/fdwe-policy-eval.json").read_text(encoding="utf-8"))

    inputs = [
        entry("fdwe-labels", DATA_ROOT / "fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset/labels/test/2021_02_25_den_helder_1148_rgb.txt"),
        entry("fdwe-predictions-test", "validation/fdwe-e2e-live-test-conf025.json"),
        entry("fdwe-predictions-val", "validation/fdwe-e2e-live-val-conf025.json"),
        entry("fdwe-heads", "fdwe-heads.js"),
        entry("detector", "models/fishial-det-fp16.onnx"),
        entry("classifier", "models/fishial-cls-v9.2-fp16.onnx"),
        entry("fishvis-video", "assets/phase2/fishvis-b04-760-1087.webm"),
        entry("fishvis-annotations", DATA_ROOT / "fishvis/phase2/annotations-760-1087.json"),
        entry("fishvis-observations-csv", "D:/fishfish/runs/stage2_r1/fishvis/observations.csv"),
        entry("fishvis-length", "fishvis-length.js"),
        entry("fishvis-run41s", "validation/phase2/run-41s.json"),
        entry("griidc-original", "D:/fishfish/validation-data/griidc/GOPR0080.MP4"),
        entry("griidc-analysis-clip", "D:/fishfish/validation-data/griidc/griidc-15-30s-5fps.mp4"),
        entry("griidc-display", "assets/demo-videos/griidc-mahi-15s.mp4"),
        entry("griidc-table", "D:/fishfish/validation-data/griidc/table_199483"),
        entry("griidc-source", "tools/griidc_analysis_fast.py"),
        entry("fdwe-policy-config", "configs/fishledger-fdwe-policies.json"),
        entry("contract-config", "configs/fishledger-contracts.json"),
        entry("fishvis-v2-config", "configs/fishledger-fishvis-v2.json"),
        entry("capture-manifest", "assets/demo-videos/capture-manifest.json"),
        entry("fdwe-browser-cache", "validation/fishledger/fdwe-browser-cache.json"),
    ]
    inputs = [x for x in inputs if x]

    outputs_rel = [
        "validation/fishledger/fdwe-observations-test.json",
        "validation/fishledger/fdwe-observations-val.json",
        "validation/fishledger/fdwe-policy-eval.json",
        "validation/fishledger/fdwe-policy-curve.csv",
        "validation/fishledger/fdwe-browser-cache.json",
        "validation/fishledger/v2/fishvis-entities.json",
        "validation/fishledger/v2/griidc-counts-v2.json",
        "validation/fishledger/v2/griidc-tracks-24fps.json",
        "fishledger-policies.generated.js",
        "docs/fishledger/P1-STATUS.md",
        "docs/fishledger/P2-CORE.md",
    ]
    outputs = [x for x in (entry("output", r, optional=True) for r in outputs_rel) if x]

    manifest = {
        "schemaVersion": "fishledger-build-manifest-v2",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "buildStartedAt": started,
        "buildSeconds": round(time.time() - t0, 1),
        "dataRoot": str(DATA_ROOT).replace("\\", "/"),
        "capture": {
            "fdwe": {"split": "test", "innerTest": "replay", "images": 99, "instances": 197,
                      "predictions": policy_eval["test"][0]["predictions"],
                      "detectorConfidence": 0.25, "nmsIou": 0.45, "nmsCap": 10},
            "fishvis": {"videoId": "fishvis-b04-760-1087", "sourceFrames": [760, 1087], "fps": 8,
                         "B": fishvis["B"], "run": "run_01", "batch": "batch_04",
                         "binding": "content_hash_manifest"},
            "griidc": {"clip": "GOPR0080.MP4 15-30 s", "analysisFps": 5, "frames": 15,
                        "sampling": "every 5th frame", "counts": griidc["stats"]["counts"],
                        "median": griidc["stats"]["median"]},
        },
        "code": {"branch": branch, "commit": commit, "dirty": dirty,
                 "dirtyFiles": status_before.splitlines() if status_before else [],
                 "note": "Final evidence is regenerated from a clean candidate commit; this build records the working tree."},
        "generatedCode": {"policies": "fishledger-policies.generated.js", "sha256": sha256(SITE / "fishledger-policies.generated.js"),
                          "contractsVersion": contracts_cfg["contractVersion"]},
        "policy": {"id": fdwe_cfg["schemaVersion"], "sha256": sha256(SITE / "configs/fishledger-fdwe-policies.json"),
                   "frozenAt": fdwe_cfg["frozenAt"], "contractVersion": contracts_cfg["contractVersion"],
                   "registrySha256": sha256(SITE / "fishledger-policies.generated.js"),
                   "fishvisV2": {"sha256": sha256(SITE / "configs/fishledger-fishvis-v2.json"),
                                  "ranges": {k: {"minMm": v["minMm"], "maxMm": v["maxMm"], "n": v["n"]}
                                             for k, v in fishvis_cfg["species"].items()}}},
        "release": {"version": None, "status": "pending", "targetDate": "2026-12-31",
                     "note": "Release commit, Pages commit and URL are recorded on the release day."},
        "inputs": inputs,
        "outputs": outputs,
        "results": {
            "fdweTest": [{"policy": r["policy"]["id"], "A": r["accepted"], "M": r["acceptedMatched"],
                           "K": r["acceptedCorrect"], "weightCorrectN": r["weightCorrectN"],
                           "maeG": r["weightCorrectMaeG"], "mape": r["weightCorrectMape"]}
                          for r in policy_eval["test"]],
            "fishvis": fishvis["counts"],
            "griidc": {"counts": griidc["stats"]["counts"], "median": griidc["stats"]["median"],
                        "tracks": griidc["stats"]["tracks"], "tracksAtLeastTwo": griidc["stats"]["tracksAtLeastTwo"],
                        "uniqueCount": griidc["stats"]["uniqueCount"],
                        "perFrameVisualization": ({"path": "validation/fishledger/v2/griidc-tracks-24fps.json",
                                                    "frames": griidc_tracks["frames"], "fps": griidc_tracks["fps"],
                                                    "boxes": griidc_tracks["stats"]["boxes"]} if griidc_tracks else None)},
        },
        "commands": transcript,
    }
    (V2 / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # Split the FDWE browser cache into one file per image so the entry loads
    # only the default image and its cache.
    cache = json.loads((SITE / "validation/fishledger/fdwe-browser-cache.json").read_text(encoding="utf-8"))
    fdwe_dir = V2 / "fdwe"
    fdwe_dir.mkdir(parents=True, exist_ok=True)
    index_samples = []
    for s in cache["samples"]:
        stem = s["imageId"].replace(".png", "")
        p = fdwe_dir / (stem + ".json")
        p.write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding="utf-8")
        index_samples.append({"imageId": s["imageId"], "path": f"validation/fishledger/v2/fdwe/{stem}.json",
                              "imagePath": s["imagePath"], "references": len(s["references"]),
                              "observations": len(s["observations"]), "sha256": sha256(p)})
    fdwe_index = {"schemaVersion": "fishledger-fdwe-index-v2", "defaultSampleId": cache["defaultSampleId"],
                  "policyConfig": cache["policyConfig"], "samples": index_samples}
    (V2 / "fdwe-index.json").write_text(json.dumps(fdwe_index, ensure_ascii=False, indent=2), encoding="utf-8")

    fdwe_originals = {}
    for s in cache["samples"]:
        src = DATA_ROOT / "fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset/images/test" / s["imageId"]
        disp = SITE / s["imagePath"]
        if src.exists():
            fdwe_originals[s["imageId"]] = {"original": sha256(src), "display": sha256(disp)}
    model_hashes = {
        "fdwe-detector": sha256(SITE / "models/fishial-det-fp16.onnx"),
        "fdwe-classifier": sha256(SITE / "models/fishial-cls-v9.2-fp16.onnx"),
        "fdwe-heads": sha256(SITE / "fdwe-heads.js"),
        "fishvis-detector": sha256(SITE / "models/fishvis-det-r5.onnx"),
        "fishvis-head": sha256(SITE / "fishvis-heads.js"),
        "fishvis-length": sha256(SITE / "fishvis-length.js"),
        "fishvis-rechecker": sha256(SITE / "fishvis-cod-rechecker.js"),
        "griidc-detector": sha256(SITE / "models/fishial-det-fp16.onnx"),
    }
    poster = SITE / "assets/demo-videos/griidc-poster.jpg"
    entry_manifest = {
        "schemaVersion": "fishledger-entry-manifest-v2",
        "buildId": hashlib.sha256("".join(x["sha256"] for x in outputs).encode()).hexdigest()[:12],
        "policyVersion": fdwe_cfg["schemaVersion"],
        "contractPolicyVersion": contracts_cfg["schemaVersion"],
        "contractVersion": contracts_cfg["contractVersion"],
        "evidenceVersion": fishvis_cfg["schemaVersion"],
        "role": "slim first-screen manifest; heavy scene data loads on demand",
        "assets": {
            "css": "styles.css",
            "fdweIndex": "validation/fishledger/v2/fdwe-index.json",
            "fdweFullTest": "validation/fishledger/v2/fdwe-full-test.json",
            "fdweDefault": f"validation/fishledger/v2/fdwe/{cache['defaultSampleId'].replace('.png', '')}.json",
            "fdweEval": "validation/fishledger/fdwe-policy-eval.json",
            "fishvisCache": "validation/fishledger/v2/fishvis-entities.json",
            "fishvisCoverage": "validation/fishledger/v2/fishvis-coverage.json",
            "fishvisConfig": "configs/fishledger-fishvis-v2.json",
            "fishvisVideo": "assets/phase2/fishvis-b04-760-1087.webm",
            "griidcScene": "assets/demo-videos/griidc-scene.json",
            "griidcCounts": "validation/fishledger/v2/griidc-counts-v2.json",
            "griidcTracks": "validation/fishledger/v2/griidc-tracks-24fps.json",
            "griidcVideo": "assets/demo-videos/griidc-mahi-15s.mp4",
            "griidcPoster": "assets/demo-videos/griidc-poster.jpg",
            "captureManifest": "assets/demo-videos/capture-manifest.json",
        },
        "hashes": {"policy": sha256(SITE / "configs/fishledger-fdwe-policies.json"),
                    "contracts": sha256(SITE / "configs/fishledger-contracts.json"),
                    "registry": sha256(SITE / "fishledger-policies.generated.js"),
                    "fishvisConfig": sha256(SITE / "configs/fishledger-fishvis-v2.json"),
                    "griidcCounts": sha256(V2 / "griidc-counts-v2.json"),
                    "griidcTracks": sha256(V2 / "griidc-tracks-24fps.json") if (V2 / "griidc-tracks-24fps.json").exists() else None,
                    "griidcPoster": sha256(poster)},
        "modelHashes": model_hashes,
        "assetHashes": {
            "fdwe": fdwe_originals,
            "fishvis": {"original": fishvis_cfg["evaluationOnly"]["video"]["sha256"],
                         "display": sha256(SITE / "assets/phase2/fishvis-b04-760-1087.webm")},
            "griidc": {"original": griidc["hashes"]["original"],
                        "analysis": griidc["hashes"]["analysisClip"],
                        "display": griidc["hashes"]["displayVideo"]},
        },
    }
    (V2 / "entry-manifest.json").write_text(json.dumps(entry_manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    # Build interactive coverage only after the fixed evaluation and its asset hashes are complete.
    for script in ("build-fishvis-coverage.cjs", "build-fdwe-full.cjs"):
        subprocess.run(["node", str(TOOLS / script)], cwd=SITE, check=True)
    for key in ("fishvisCoverage", "fdweFullTest"):
        outputs.append(entry("output", entry_manifest["assets"][key]))
    manifest["outputs"] = outputs + [entry("output", "validation/fishledger/v2/entry-manifest.json"),
                                     entry("output", "validation/fishledger/v2/fdwe-index.json")]
    manifest["buildId"] = entry_manifest["buildId"]
    (V2 / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"manifest": "validation/fishledger/v2/manifest.json", "buildId": entry_manifest["buildId"],
                      "dirty": dirty, "commit": commit, "buildSeconds": manifest["buildSeconds"],
                      "results": manifest["results"]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
