"""Build the interactive phase-2A demo data and evidence assets.

Everything in the page comes from committed run/evaluation artifacts; crops are
cut from the official frame cache at the source frames the model actually used.
"""
from __future__ import annotations
import csv
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import cv2
import numpy as np

SITE = Path(__file__).resolve().parents[1]
V2 = SITE / "validation/phase2"
DATA = Path("D:/fishfish/validation-data/fishvis/phase2")
OUT_ASSETS = SITE / "assets/phase2"
OUT_EVID = V2 / "evidence"
OUT = V2 / "demo-data.json"


def load(p, default=None):
    p = Path(p)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def sha(p):
    p = Path(p)
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None


def git(*a):
    return subprocess.run(["git", "-C", str(SITE), *a], capture_output=True, text=True, encoding="utf-8").stdout.strip()


def crop_frame(frame, box, tag, full=False):
    OUT_EVID.mkdir(parents=True, exist_ok=True)
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = [int(round(v)) for v in box]
    pad = int(0.12 * max(x2 - x1, y2 - y1))
    cx1, cy1 = max(0, x1 - pad), max(0, y1 - pad)
    cx2, cy2 = min(w, x2 + pad), min(h, y2 + pad)
    crop = frame[cy1:cy2, cx1:cx2]
    if crop.size == 0:
        return None, None
    ch, cw = crop.shape[:2]
    if max(ch, cw) > 480:
        r = 480 / max(ch, cw)
        crop = cv2.resize(crop, (int(cw * r), int(ch * r)), interpolation=cv2.INTER_AREA)
    cpath = OUT_EVID / f"{tag}_crop.jpg"
    cv2.imwrite(str(cpath), crop, [cv2.IMWRITE_JPEG_QUALITY, 88])
    fpath = None
    if full:
        vis = frame.copy()
        cv2.rectangle(vis, (x1, y1), (x2, y2), (0, 200, 0), 2)
        fpath = OUT_EVID / f"{tag}_full.jpg"
        cv2.imwrite(str(fpath), vis, [cv2.IMWRITE_JPEG_QUALITY, 78])
    return f"validation/phase2/evidence/{cpath.name}", (f"validation/phase2/evidence/{fpath.name}" if fpath else None)


def frame_from_video(video, t):
    cap = cv2.VideoCapture(str(video))
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0, t) * 1000)
    ok, im = cap.read()
    cap.release()
    return im if ok else None


def main():
    OUT_ASSETS.mkdir(parents=True, exist_ok=True)
    OUT_EVID.mkdir(parents=True, exist_ok=True)
    # 41 s video and 10 s regression video
    src41 = DATA / "fishvis-b04-760-1087.webm"
    dst41 = OUT_ASSETS / "fishvis-b04-760-1087.webm"
    if not dst41.exists() or dst41.stat().st_size != src41.stat().st_size:
        shutil.copyfile(src41, dst41)
    src10 = Path("D:/fishfish/runs/stage2_r1/fishvis/upload-test.mp4")
    dst10 = OUT_ASSETS / "upload-test-840-919.mp4"
    if src10.exists() and (not dst10.exists() or dst10.stat().st_size != src10.stat().st_size):
        shutil.copyfile(src10, dst10)

    run41 = load(V2 / "run-41s.json")
    run10 = load(V2 / "run-10s-new.json")
    ev = load(V2 / "evaluation.json")
    diag = load(V2 / "diagnostic/diagnostic.json")
    ann = load(DATA / "annotations-760-1087.json")
    ann["tracks"] = [{k: t[k] for k in ["objectId", "cvatTrackId", "species", "fao", "lengthMm",
                                        "firstFrame", "lastFrame", "frames", "fullFrames10px", "fullRange10px"]}
                     for t in ann["tracks"]]
    cfg = load(SITE / "configs/selected-pipeline.json", {})
    manifest = load(SITE / "models/model-manifest.json", {})
    inman = load(V2 / "input-manifest.json", {})
    candidates = {}
    for k in ["measure1", "measure3", "measure5"]:
        c = load(V2 / "candidates" / k / "evaluation.json")
        if c:
            runk = load(V2 / "candidates" / k / "run-41s.json") or {}
            ents = {e["entityId"]: e for e in runk.get("entities", [])}
            objects = {}
            for r in c["rowsB"]:
                e = ents.get(r.get("entity"))
                if not e:
                    continue
                objects[r["objectId"]] = {
                    "entity": r["entity"],
                    "acceptedCorrect": r.get("acceptedCorrect"),
                    "weightG": r.get("weightG"), "weightStatus": r.get("weightStatus"),
                    "reasons": r.get("reasons"),
                    "observations": [{x: o.get(x) for x in ["t", "measureValid", "qualityBlocks", "lenMm", "lenPx"]}
                                     for o in e.get("observations", []) if o.get("lenMm") is not None],
                    "measurementFrameTimes": e.get("measurementFrameTimes"),
                    "measurements": e.get("measurements"),
                }
            candidates[k] = {"B": c["B"], "C": c["C"], "length": {x: c["length"][x] for x in ["n", "maeMm", "mape", "biasMm"]},
                             "runtimeSec": c["run"]["elapsedSec"],
                             "rowsB": [{x: r.get(x) for x in ["objectId", "entity", "acceptedCorrect", "weightG", "weightStatus",
                                                              "reasons", "predictedSpecies", "correctSpecies"]} for r in c["rowsB"]],
                             "objects": objects}
    kill = list(csv.DictReader((SITE / "validation/stage2_r1/killifish-eval.csv").open(encoding="utf-8")))
    kill_points = [{"individual": r["individual"], "fold": int(r["fold"]), "pred": float(r["weight_g_pred"]),
                    "true": float(r["weight_g_true"]), "ape": float(r["ape"])} for r in kill]

    # evidence crops for B entities used by the 13 original objects and C extras
    ev_map = {}
    used = {r["entity"] for r in ev["rowsB"] if r.get("entity")} | {r["entity"] for r in ev["rowsC"] if r.get("entity")}
    by_id = {e["entityId"]: e for e in run41["entities"]}
    for eid in sorted(used):
        e = by_id.get(eid)
        if not e or e.get("bestFrameTime") is None:
            continue
        obj = next((r["objectId"] for r in ev["rowsB"] + ev["rowsC"] if r.get("entity") == eid), None)
        f = 760 + int(round(e["bestFrameTime"] * 8))
        obs = min(e["observations"], key=lambda o: abs((760 + o["t"] * 8) - f))
        img = cv2.imread(str(DATA / "frames" / f"{f:06d}.jpg"))
        if img is None:
            continue
        tag = f"obj{obj}_{eid}_f{f}" if obj else f"{eid}_f{f}"
        cpath, fpath = crop_frame(img, [obs["x1"], obs["y1"], obs["x2"], obs["y2"]], tag, full=True)
        ev_map.setdefault(obj or eid, {"entity": eid, "sourceFrame": f, "crop": cpath, "full": fpath})
    # A evidence (10 s) for matched objects
    a_map = {}
    for r in ev["rowsA_new"]:
        eid = r.get("entity"); f = r.get("bestSourceFrame")
        if not eid or f is None:
            continue
        e = next((x for x in run10["entities"] if x["entityId"] == eid), None)
        if not e:
            continue
        t = (f - 840) / 8
        obs = min(e["observations"], key=lambda o: abs(o["t"] - t))
        img = frame_from_video(dst10, t)
        if img is None:
            continue
        cpath, fpath = crop_frame(img, [obs["x1"], obs["y1"], obs["x2"], obs["y2"]], f"a_obj{r['objectId']}_{eid}_f{f}", full=False)
        a_map[r["objectId"]] = {"entity": eid, "sourceFrame": f, "t": t, "crop": cpath, "full": fpath}

    # compact run (drop redundant fields but keep full observations/timeline)
    def compact(run):
        return {"run": run.get("run"), "summary": run.get("summary"), "elapsedSec": run.get("elapsedSec"),
                "coldRunSec": run.get("coldRunSec"), "warmRunSec": run.get("warmRunSec"),
                "entities": [{
                    "entityId": e["entityId"], "trackletIds": e.get("trackletIds"), "mergedFrom": e.get("mergedFrom"),
                    "identityStatus": e.get("identityStatus"), "speciesDecision": e.get("speciesDecision"),
                    "bestFrameTime": e.get("bestFrameTime"), "measurementFrameTimes": e.get("measurementFrameTimes"),
                    "speciesFrameTimes": e.get("speciesFrameTimes"), "rejectedFrames": e.get("rejectedFrames"),
                    "lengthMm": e.get("lengthMm"), "weightG": e.get("weightG"), "weightStatus": e.get("weightStatus"),
                    "reasons": e.get("reasons"), "measurements": e.get("measurements"),
                    "observations": [{k: o.get(k) for k in ["t", "x1", "y1", "x2", "y2", "detValid", "measureValid",
                                                            "measureReason", "qualityBlocks", "lenMm", "lenPx", "reason"]}
                                     for o in e.get("observations", [])],
                } for e in run["entities"]],
                "timing": (run.get("run") or {}).get("timing")}
    # diag without raw logits
    diag_compact = {"summary": diag.get("summary"), "rows": [{k: v for k, v in r.items() if k != "classificationLogits639"}
                                                             for r in diag.get("rows", [])]}
    out = {
        "schemaVersion": "phase2-demo-v1",
        "generatedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
        "version": {"code": {"branch": git("rev-parse", "--abbrev-ref", "HEAD"), "commit": git("rev-parse", "HEAD")},
                    "bundleVersion": manifest.get("bundleVersion"),
                    "models": {k: {"modelId": v.get("modelId"), "sha256": v.get("sha256")} for k, v in (manifest.get("models") or {}).items()},
                    "captureProfile": cfg.get("capture", {}).get("profile"),
                    "selectedConfig": cfg.get("phase2", {})},
        "input": inman,
        "annotationWindow": ann,
        "run41": compact(run41),
        "run10": compact(run10),
        "evaluation": ev,
        "candidates": candidates,
        "killifish": kill_points,
        "diagnostic": diag_compact,
        "evidence": ev_map,
        "evidenceA": a_map,
        "assets": {"video41": "assets/phase2/fishvis-b04-760-1087.webm",
                   "video10": "assets/phase2/upload-test-840-919.mp4",
                   "annotations": "assets/phase2/annotations-760-1087.json"},
        "reports": {"phase2": "reports/phase2-coverage.json", "phase1": "reports/phase1-checks.json"},
    }
    # public compact annotations (timeline ranges only)
    (OUT_ASSETS / "annotations-760-1087.json").write_text(json.dumps(ann, ensure_ascii=False), encoding="utf-8")
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({"demo": str(OUT), "bytes": OUT.stat().st_size, "evidence": len(ev_map), "video": str(dst41),
                      "objects": len(ann["tracks"]), "commit": out["version"]["code"]["commit"][:8]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
