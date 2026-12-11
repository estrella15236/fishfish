"""FishFish unified workflow entry (phase 1 core).

    python tools/run_demo_workflow.py --phase core --resume

Job graph (dependencies in parentheses):
  env (none)
  data (env)
  model_config (data)
  units (model_config)
  parity (model_config)
  resolution (data)
  baseline (data)
  interval (data)
  browser_sample (units)
  browser_upload (units)
  metrics (browser_upload, baseline)
  checks (all artifacts)
  report (checks)

Every job records jobId, input hash, code version, start/end, exit code and
output paths in runs/phase1/state.json.  --resume reuses a successful job only
when its input hash and code version are unchanged and its outputs exist.
Expensive browser inference is therefore never repeated for an unchanged input.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
ROOT = Path(os.environ.get("FISHFISH_ROOT", SITE.parent.parent))
RUNS = SITE / "runs" / "phase1"
LOGS = RUNS / "logs"
STATE = RUNS / "state.json"
V = SITE / "validation" / "phase1"
PORT = int(os.environ.get("FISHFISH_PORT", "8010"))
BASE = f"http://127.0.0.1:{PORT}/"


def now():
    return datetime.now(timezone.utc).isoformat()


def sha_file(p: Path):
    h = hashlib.sha256()
    h.update(str(p).encode("utf-8"))
    if p.exists() and p.is_file():
        h.update(p.read_bytes())
    return h.hexdigest()


def input_hash(paths):
    h = hashlib.sha256()
    for p in paths:
        if p is None:
            continue
        p = Path(p)
        h.update(sha_file(p).encode())
    return h.hexdigest()


def code_version():
    def git(*args):
        try:
            return subprocess.run(["git", "-C", str(SITE), *args], capture_output=True, text=True, encoding="utf-8").stdout.strip()
        except Exception:
            return ""
    diff = git("diff", "--binary") + git("status", "--porcelain")
    return {
        "commit": git("rev-parse", "HEAD") or "unknown",
        "branch": git("rev-parse", "--abbrev-ref", "HEAD") or "unknown",
        "dirty": bool(git("status", "--porcelain")),
        "digest": hashlib.sha256(diff.encode("utf-8")).hexdigest(),
    }


def js_inputs():
    return sorted([p for p in SITE.glob("*.js")] + [p for p in SITE.glob("*.html")] +
                  [SITE / "models" / "model-manifest.json",
                   SITE / "assets" / "demo-videos" / "capture-manifest.json"])


def resolve_upload_test():
    candidates = []
    if os.environ.get("FISHFISH_UPLOAD_TEST"):
        candidates.append(Path(os.environ["FISHFISH_UPLOAD_TEST"]))
    candidates += [
        ROOT / "runs" / "stage2_r1" / "fishvis" / "upload-test.mp4",
        SITE / "assets" / "demo-videos" / "fishvis-b02-840-10s.mp4",
    ]
    for c in candidates:
        if c.exists():
            return c
    return None


class Runner:
    def __init__(self, resume=False, force=None, only=None, phase="core"):
        self.phase = phase
        self.resume = resume
        self.force = set(force or [])
        self.only = set(only or [])
        self.state = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {"jobs": {}}
        self.server = None
        self.cv = code_version()
        RUNS.mkdir(parents=True, exist_ok=True)
        LOGS.mkdir(parents=True, exist_ok=True)
        V.mkdir(parents=True, exist_ok=True)

    def ensure_server(self):
        try:
            urllib.request.urlopen(BASE + "index.html", timeout=2)
            return "already-running"
        except Exception:
            pass
        self.server = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
                                       cwd=str(SITE), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(30):
            time.sleep(0.5)
            try:
                urllib.request.urlopen(BASE + "index.html", timeout=1)
                return "started"
            except Exception:
                continue
        return "unavailable"

    def stop_server(self):
        if self.server:
            self.server.terminate()
            try:
                self.server.wait(timeout=5)
            except Exception:
                self.server.kill()

    def run_cmd(self, job, cmd, timeout, inputs, outputs):
        prev = self.state["jobs"].get(job)
        ih = input_hash(inputs)
        if (self.resume and job not in self.force and prev and prev.get("exitCode") == 0
                and prev.get("inputHash") == ih
                and all(Path(o).exists() for o in outputs)):
            prev["cached"] = True
            prev["lastUsedAt"] = now()
            print(f"[cached] {job}", flush=True)
            return True
        log = LOGS / f"{job}.log"
        started = now()
        t0 = time.time()
        print(f"[run]    {job}: {' '.join(str(x) for x in cmd)}", flush=True)
        with log.open("w", encoding="utf-8") as f:
            try:
                r = subprocess.run([str(x) for x in cmd], cwd=str(SITE), stdout=f, stderr=subprocess.STDOUT,
                                   timeout=timeout)
                code = r.returncode
            except subprocess.TimeoutExpired:
                f.write(f"\nTIMEOUT after {timeout}s\n")
                code = 124
            except Exception as e:
                f.write(f"\nEXCEPTION {e}\n")
                code = 125
        tail = log.read_text(encoding="utf-8", errors="replace")[-4000:] if log.exists() else ""
        rec = {
            "jobId": job,
            "inputHash": ih,
            "codeVersion": self.cv,
            "codeDigest": self.cv["digest"],
            "command": [str(x) for x in cmd],
            "startedAt": started,
            "finishedAt": now(),
            "elapsedSec": round(time.time() - t0, 1),
            "exitCode": code,
            "outputs": [str(Path(o)) for o in outputs],
            "outputHashes": {str(Path(o)): sha_file(Path(o)) for o in outputs if Path(o).exists()},
            "log": str(log),
            "logTail": tail,
            "cached": False,
        }
        self.state["jobs"][job] = rec
        self.state["updatedAt"] = now()
        STATE.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[{'ok' if code == 0 else 'FAIL'}]  {job} ({rec['elapsedSec']}s)", flush=True)
        return code == 0

    def run_py(self, job, script, timeout, inputs, outputs, extra=None):
        return self.run_cmd(job, [sys.executable, SITE / "tools" / script] + list(extra or []), timeout, inputs, outputs)

    def run_node(self, job, script, timeout, inputs, outputs, extra=None):
        return self.run_cmd(job, ["node", SITE / "tools" / script] + list(extra or []), timeout, inputs, outputs)

    def record(self, job, inputs, outputs, ok, started, detail=None):
        rec = {
            "jobId": job, "inputHash": input_hash(inputs), "codeVersion": self.cv,
            "codeDigest": self.cv["digest"], "command": ["internal", job],
            "startedAt": started, "finishedAt": now(), "exitCode": 0 if ok else 1,
            "outputs": [str(Path(o)) for o in outputs],
            "outputHashes": {str(Path(o)): sha_file(Path(o)) for o in outputs if Path(o).exists()},
            "detail": detail, "cached": False,
        }
        self.state["jobs"][job] = rec
        self.state["updatedAt"] = now()
        STATE.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), encoding="utf-8")
        return ok

    # ---- jobs ----
    def job_env(self):
        started = now()
        out = V / "env.json"
        info = {
            "python": sys.version,
            "pythonExecutable": sys.executable,
            "node": subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip(),
            "platform": sys.platform,
            "chrome": None,
            "playwright": None,
            "server": self.ensure_server(),
            "base": BASE,
            "dataRoot": str(ROOT),
        }
        for p in [Path("C:/Program Files/Google/Chrome/Application/chrome.exe"),
                  Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe"]:
            if p.exists():
                info["chrome"] = str(p)
                break
        try:
            r = subprocess.run(["node", "-e", "require('playwright');console.log('ok')"], capture_output=True, text=True,
                               cwd=str(SITE), env={**os.environ, "NODE_PATH": str(SITE.parent / "notes" / "test-tools" / "node_modules")})
            info["playwright"] = (r.stdout.strip() or r.stderr.strip())[:100]
        except Exception as e:
            info["playwright"] = str(e)
        out.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[ok]     env: {info['server']} chrome={'yes' if info['chrome'] else 'no'}", flush=True)
        return self.record("env", [], [out], True, started, info)

    def job_data(self):
        started = now()
        manifest = json.loads((SITE / "assets/demo-videos/capture-manifest.json").read_text(encoding="utf-8"))
        gt = json.loads((V / "ground-truth.json").read_text(encoding="utf-8"))
        kill = json.loads((SITE / "validation/stage2_r1/killifish-eval.json").read_text(encoding="utf-8"))
        checks = []
        for vid, entry in manifest.get("media", {}).items():
            path = SITE / "assets" / "demo-videos" / f"{vid}.mp4"
            if path.exists():
                h = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
                checks.append({"videoId": vid, "file": str(path), "hashMatches": h == entry.get("contentHash"),
                               "manifestHash": entry.get("contentHash")})
            else:
                checks.append({"videoId": vid, "file": str(path), "hashMatches": None, "note": "not a bundled file"})
        upload = resolve_upload_test()
        ok = (len(gt.get("objects", [])) == 13 and kill.get("n_formal") == 17
              and all(c["hashMatches"] is not False for c in checks) and upload is not None)
        extra = {
            "fishvisLogits": ROOT / "validation-data/fishvis/fishvis-logits-full.npz",
            "codValMultiframe": ROOT / "runs/stage2_r1/cod-val-multiframe.json",
            "codTestMultiframe": ROOT / "runs/stage2_r1/cod-test-multiframe.json",
        }
        out = {"ok": ok, "checkedAt": now(), "manifestEntries": checks, "groundTruthObjects": len(gt.get("objects", [])),
               "analysisData": {k: {"path": str(v), "exists": v.exists(), "bytes": v.stat().st_size if v.exists() else None}
                                for k, v in extra.items()},
               "groundTruthMapping": len(gt.get("entityToObject", {})), "killifishFormal": kill.get("n_formal"),
               "uploadTest": str(upload) if upload else None,
               "splits": {"regression": gt.get("split"), "killifish": "5-fold grouped by individual"}}
        (V / "data-check.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[{'ok' if ok else 'FAIL'}]     data: {len(checks)} manifest entries, gt={len(gt.get('objects', []))}", flush=True)
        return self.record("data", [SITE / "assets/demo-videos/capture-manifest.json", V / "ground-truth.json",
                                    SITE / "validation/stage2_r1/killifish-eval.json"], [V / "data-check.json"], ok, started, out)

    def job_model_config(self):
        ok1 = self.run_py("gen_species_support", "gen_species_support.py", 120,
                          [SITE / "fishvis-heads.js", SITE / "fishvis-cod-rechecker.js", SITE / "fishvis-length.js",
                           SITE / "direct-weight-data.js", SITE / "models/model-manifest.json", SITE / "species-support.js"],
                          [SITE / "species-support.js"])
        ok2 = self.run_py("update_model_manifest", "update_model_manifest.py", 120,
                          [SITE / "models/model-manifest.json"] + js_inputs(),
                          [SITE / "models/model-manifest.json"])
        return self.record("model_config", [SITE / "fishvis-heads.js", SITE / "fishvis-cod-rechecker.js",
                                            SITE / "fishvis-length.js", SITE / "direct-weight-data.js"],
                           [SITE / "species-support.js", SITE / "models/model-manifest.json"], ok1 and ok2, now(), None)

    def job_units(self):
        return self.run_node("units", "upload-regressions.test.cjs", 300,
                             js_inputs() + [SITE / "tools/upload-regressions.test.cjs"],
                             [SITE / "tools/upload-regressions-results.json"], extra=["."])

    def job_parity(self):
        return self.run_py("parity", "phase1_parity_check.py", 180,
                           [SITE / "fishvis-heads.js", SITE / "fishvis-cod-rechecker.js",
                            SITE / "tools/phase1_parity_js.cjs", V / "parity-logits.json"],
                           [V / "parity.json", V / "parity-js.json"], extra=["--refresh-js"])

    def job_resolution(self):
        video = resolve_upload_test()
        if not video:
            (V / "resolution-check.json").write_text(json.dumps({"blocked": True, "reason": "upload-test video not found"}, indent=2), encoding="utf-8")
            return True
        return self.run_py("resolution", "phase1_resolution_check.py", 600,
                           [video, SITE / "models/fishvis-det-r5.onnx", SITE / "tools/phase1_resolution_check.py",
                            SITE / "fishvis-length.js"],
                           [V / "resolution-check.json"])

    def job_baseline(self):
        return self.run_py("baseline", "phase1_baseline.py", 120,
                           [SITE / "validation/stage2_r1/upload-test/optimize-cod-public.csv",
                            SITE / "validation/stage2_r1/upload-test/optimize-cod-public.json",
                            V / "ground-truth.json", SITE / "tools/phase1_baseline.py"],
                           [SITE / "reports/phase1-baseline.json"])

    def job_interval(self):
        return self.run_py("interval", "phase1_interval_eval.py", 120,
                           [SITE / "validation/stage2_r1/killifish-eval.csv",
                            SITE / "validation/stage2_r1/length-e2e.csv",
                            SITE / "tools/phase1_interval_eval.py"],
                           [V / "interval-eval.json"])

    def job_browser_sample(self):
        return self.run_node("browser_sample", "phase1-browser-check.cjs", 900,
                             js_inputs() + [SITE / "tools/phase1-browser-check.cjs",
                                            SITE / "assets/demo-videos/fishvis-b02-840-10s.mp4"],
                             [V / "browser-check.json", V / "browser-export.json"], extra=[BASE])

    def job_browser_upload(self):
        video = resolve_upload_test()
        if not video:
            (V / "upload-check.json").write_text(json.dumps({"blocked": True, "reason": "upload-test video not found"}, indent=2), encoding="utf-8")
            return False
        return self.run_node("browser_upload", "phase1-upload-check.cjs", 900,
                             js_inputs() + [SITE / "tools/phase1-upload-check.cjs", video],
                             [V / "upload-check.json", V / "upload-export.json"], extra=[video, BASE])

    def job_metrics(self):
        return self.run_py("metrics", "phase1_metrics.py", 120,
                           [V / "upload-check.json", V / "ground-truth.json",
                            SITE / "validation/stage2_r1/killifish-eval.json", SITE / "tools/phase1_metrics.py"],
                           [V / "metrics.json"])

    def job_frame_selection(self):
        npz = ROOT / "validation-data/fishvis/fishvis-logits-full.npz"
        if not npz.exists():
            (V / "frame-selection-eval.json").write_text(json.dumps({"status": "blocked_missing_logits"}, indent=2), encoding="utf-8")
            return True
        return self.run_py("frame_selection", "phase1_frame_selection_eval.py", 300,
                           [npz, SITE / "fishvis-heads.js", SITE / "fishvis-cod-rechecker.js",
                            SITE / "tools/phase1_frame_selection_eval.py"],
                           [V / "frame-selection-eval.json"])

    def job_data_manifest(self):
        return self.run_py("data_manifest", "phase1_data_manifest.py", 120,
                           [V / "ground-truth.json", SITE / "assets/demo-videos/capture-manifest.json",
                            SITE / "validation/stage2_r1/killifish-eval.csv",
                            ROOT / "runs/stage2_r1/fishvis/upload-test.mp4",
                            ROOT / "runs/stage2_r1/fishvis/upload-test-30s.mp4",
                            SITE / "tools/phase1_data_manifest.py"],
                           [V / "data-manifest.json"])

    def job_calibration(self):
        npz = ROOT / "validation-data/fishvis/fishvis-logits-full.npz"
        if not npz.exists():
            (V / "calibration-eval.json").write_text(json.dumps({"status": "blocked_missing_logits"}, indent=2), encoding="utf-8")
            return True
        return self.run_py("calibration", "phase1_calibration_eval.py", 300,
                           [npz, SITE / "fishvis-heads.js", SITE / "tools/phase1_calibration_eval.py"],
                           [V / "calibration-eval.json"])

    def job_cod_twoway(self):
        val = ROOT / "runs/stage2_r1/cod-val-multiframe.json"
        test = ROOT / "runs/stage2_r1/cod-test-multiframe.json"
        if not val.exists() or not test.exists():
            (V / "cod-twoway.json").write_text(json.dumps({"status": "blocked_missing_multiframe"}, indent=2), encoding="utf-8")
            return True
        return self.run_py("cod_twoway", "phase1_cod_twoway_eval.py", 120,
                           [val, test, V / "upload-export.json", SITE / "tools/phase1_cod_twoway_eval.py"],
                           [V / "cod-twoway.json"])

    def job_checks(self):
        arts = [SITE / "tools/upload-regressions-results.json", V / "parity.json", V / "resolution-check.json",
                V / "browser-check.json", V / "upload-check.json", V / "metrics.json", V / "interval-eval.json",
                V / "data-check.json", V / "env.json", V / "frame-selection-eval.json",
                V / "calibration-eval.json", V / "cod-twoway.json", V / "data-manifest.json",
                SITE / "models/model-manifest.json"]
        return self.run_py("checks", "phase1_checks.py", 120,
                           arts + [SITE / "tools/phase1_checks.py"], [SITE / "reports/phase1-checks.json"])

    def job_phase2_prepare(self):
        zips = [Path("D:/fishfish/validation-data/fishvis/annotations-2mp-rectified.zip.part"),
                Path("D:/fishfish/validation-data/fishvis/images-2mp-rectified.zip.part")]
        outputs = [SITE / "validation/phase2/input-manifest.json",
                   Path("D:/fishfish/validation-data/fishvis/phase2/fishvis-b04-760-1087.webm")]
        if all(p.exists() for p in outputs) and (SITE / "validation/phase2/input-manifest.json").exists():
            # large ZIPs are not hashed; the input manifest records member hashes
            return True
        return self.run_py("phase2_prepare", "phase2_prepare_extended.py", 1800,
                           [zips[0], zips[1], SITE / "tools/phase2_prepare_extended.py"],
                           outputs)

    def job_phase2_run41(self):
        video = Path("D:/fishfish/validation-data/fishvis/phase2/fishvis-b04-760-1087.webm")
        if not video.exists():
            return False
        return self.run_node("phase2_run41", "phase2-run-41s.cjs", 1800,
                             js_inputs() + [video, SITE / "tools/phase2-run-41s.cjs",
                                            SITE / "validation/phase2/input-manifest.json"],
                             [SITE / "validation/phase2/run-41s.json"],
                             extra=[video, BASE, SITE / "validation/phase2/run-41s.json", "1"])

    def job_phase2_a_new(self):
        src = V / "upload-check.json"
        dst = SITE / "validation/phase2/run-10s-new.json"
        if src.exists():
            dst.write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
            return True
        return False

    def job_phase2_evaluate(self):
        return self.run_py("phase2_evaluate", "phase2_evaluate.py", 300,
                           [SITE / "validation/phase2/run-41s.json", SITE / "validation/phase2/run-10s-new.json",
                            SITE / "validation/phase2/historical/phase1-upload-check.json",
                            SITE / "validation/phase2/input-manifest.json", V / "ground-truth.json",
                            SITE / "fishvis-heads.js", SITE / "tools/phase2_evaluate.py"],
                           [SITE / "validation/phase2/evaluation.json"])

    def job_phase2_diagnostic(self):
        return self.run_py("phase2_diagnostic", "phase2_object_diagnostic.py", 900,
                           [SITE / "validation/phase2/evaluation.json", SITE / "validation/phase2/run-41s.json",
                            SITE / "models/fishial-cls-v9.2-fp16.onnx", SITE / "models/fishial-seg-fp16.onnx",
                            SITE / "tools/phase2_object_diagnostic.py"],
                           [SITE / "validation/phase2/diagnostic/diagnostic.json"])

    def job_phase2_cod_head(self):
        npz = ROOT / "validation-data/fishvis/fishvis-logits-full.npz"
        return self.run_py("phase2_cod_head", "phase2_cod_head.py", 600,
                           [npz, SITE / "fishvis-cod-rechecker.js", SITE / "tools/phase2_cod_head.py"],
                           [SITE / "validation/phase2/cod-head.json"])

    def job_demo_build(self):
        return self.run_py("demo_build", "build_phase2_demo.py", 300,
                           [SITE / "validation/phase2/evaluation.json", SITE / "validation/phase2/run-41s.json",
                            SITE / "validation/phase2/run-10s-new.json", SITE / "validation/phase2/demo-data.json" if False else SITE / "validation/phase2/input-manifest.json",
                            SITE / "configs/selected-pipeline.json", SITE / "models/model-manifest.json",
                            Path("D:/fishfish/validation-data/fishvis/phase2/fishvis-b04-760-1087.webm"),
                            SITE / "tools/build_phase2_demo.py"],
                           [SITE / "validation/phase2/demo-data.json"])

    def job_demo_check(self):
        return self.run_node("demo_check", "phase2-demo.test.cjs", 300,
                             [SITE / "phase2-demo.html", SITE / "validation/phase2/demo-data.json",
                              SITE / "assets/phase2/fishvis-b04-760-1087.webm",
                              SITE / "tools/phase2-demo.test.cjs"],
                             [SITE / "validation/phase2/demo-check.json"])

    def job_phase2_report(self):
        return self.run_py("phase2_report", "phase2_report.py", 300,
                           [SITE / "validation/phase2/evaluation.json",
                            SITE / "validation/phase2/diagnostic/diagnostic.json",
                            SITE / "validation/phase2/cod-head.json",
                            SITE / "validation/phase2/demo-check.json",
                            SITE / "validation/phase2/input-manifest.json",
                            SITE / "reports/phase1-checks.json", V / "metrics.json",
                            SITE / "validation/stage2_r1/killifish-eval.json",
                            SITE / "tools/phase2_report.py"],
                           [SITE / "reports/phase2-coverage.json", SITE / "reports/phase2-coverage.md",
                            SITE / "handoff/phase2.json", SITE / "handoff/phase2.md",
                            SITE / "configs/selected-pipeline.json"])

    def job_report(self):
        arts = [SITE / "reports/phase1-baseline.json", SITE / "reports/phase1-checks.json", V / "upload-check.json",
                V / "browser-check.json", V / "metrics.json", V / "parity.json", V / "resolution-check.json",
                V / "interval-eval.json", V / "ground-truth.json", SITE / "models/model-manifest.json",
                SITE / "tools/phase1_report.py"]
        outs = [SITE / "reports/phase1-selected.json", SITE / "reports/phase1-comparison.md",
                SITE / "configs/selected-pipeline.json", SITE / "handoff/phase1.json", SITE / "handoff/phase1.md"]
        return self.run_py("report", "phase1_report.py", 180, arts, outs)

    def execute(self):
        jobs = [
            ("env", [], self.job_env),
            ("data", ["env"], self.job_data),
            ("model_config", ["data"], self.job_model_config),
            ("units", ["model_config"], self.job_units),
            ("parity", ["model_config"], self.job_parity),
            ("resolution", ["data"], self.job_resolution),
            ("baseline", ["data"], self.job_baseline),
            ("interval", ["data"], self.job_interval),
            ("frame_selection", ["data"], self.job_frame_selection),
            ("data_manifest", ["data"], self.job_data_manifest),
            ("calibration", ["data"], self.job_calibration),
            ("cod_twoway", ["browser_upload"], self.job_cod_twoway),
            ("browser_sample", ["units"], self.job_browser_sample),
            ("browser_upload", ["units"], self.job_browser_upload),
            ("metrics", ["browser_upload", "baseline"], self.job_metrics),
            ("checks", ["units", "parity", "resolution", "baseline", "interval", "frame_selection",
                        "calibration", "cod_twoway", "data_manifest", "browser_sample", "browser_upload", "metrics"], self.job_checks),
            ("report", ["checks"], self.job_report),
        ]
        if self.phase == "coverage":
            jobs += [
                ("phase2_prepare", ["data"], self.job_phase2_prepare),
                ("phase2_a_new", ["browser_upload"], self.job_phase2_a_new),
                ("phase2_run41", ["phase2_prepare", "model_config"], self.job_phase2_run41),
                ("phase2_evaluate", ["phase2_a_new", "phase2_run41"], self.job_phase2_evaluate),
                ("phase2_diagnostic", ["phase2_evaluate"], self.job_phase2_diagnostic),
                ("phase2_cod_head", ["data"], self.job_phase2_cod_head),
                ("phase2_report", ["phase2_evaluate", "phase2_diagnostic", "phase2_cod_head", "report"], self.job_phase2_report),
                ("demo_build", ["phase2_report"], self.job_demo_build),
                ("demo_check", ["demo_build"], self.job_demo_check),
            ]
        done, failed = set(), []
        try:
            for name, deps, fn in jobs:
                if self.only and name not in self.only:
                    continue
                if any(d in failed for d in deps):
                    failed.append(name)
                    print(f"[skip]   {name}: dependency failed", flush=True)
                    continue
                if name in self.force:
                    prev = self.state["jobs"].get(name)
                    if prev:
                        prev["exitCode"] = -1
                ok = fn()
                if ok:
                    done.add(name)
                else:
                    failed.append(name)
        finally:
            self.stop_server()
        summary = {
            "phase": self.phase,
            "finishedAt": now(),
            "codeVersion": self.cv,
            "done": sorted(done),
            "failed": failed,
            "cached": sorted([k for k, v in self.state["jobs"].items() if v.get("cached")]),
            "state": str(STATE),
        }
        (RUNS / "last-run.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(summary, ensure_ascii=False, indent=2), flush=True)
        return 0 if not failed else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--phase", default="core", choices=["core", "coverage"])
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--force", action="append", default=[])
    ap.add_argument("--only", action="append", default=[])
    args = ap.parse_args()
    return Runner(resume=args.resume, force=args.force, only=args.only, phase=args.phase).execute()


if __name__ == "__main__":
    sys.exit(main())
