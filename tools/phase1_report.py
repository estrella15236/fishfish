"""Generate selected report, comparison, frozen config and handoff files."""
from __future__ import annotations
import hashlib
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V = SITE / "validation" / "phase1"
REPORTS = SITE / "reports"
CONFIGS = SITE / "configs"
HANDOFF = SITE / "handoff"


def load(path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def git(*args):
    try:
        return subprocess.run(["git", "-C", str(SITE), *args], capture_output=True, text=True, encoding="utf-8").stdout.strip()
    except Exception:
        return ""


def code_version():
    head = git("rev-parse", "HEAD")
    branch = git("rev-parse", "--abbrev-ref", "HEAD")
    status = git("status", "--porcelain")
    diff = git("diff", "--binary") + status
    files = [line.split(None, 1)[1] for line in status.splitlines() if len(line.split(None, 1)) == 2]
    return {
        "branch": branch or "unknown",
        "commit": head or "unknown",
        "workingTreeDirty": bool(status),
        "dirtyFiles": files,
        "workingTreeDigest": hashlib.sha256(diff.encode("utf-8")).hexdigest() if diff else None,
    }


def md_table(rows, header):
    out = ["| " + " | ".join(header) + " |", "|" + "|".join(["---"] * len(header)) + "|"]
    for r in rows:
        out.append("| " + " | ".join(str(x) for x in r) + " |")
    return "\n".join(out)


def main():
    REPORTS.mkdir(exist_ok=True); CONFIGS.mkdir(exist_ok=True); HANDOFF.mkdir(exist_ok=True)
    baseline = load(REPORTS / "phase1-baseline.json", {})
    upload = load(V / "upload-check.json", {})
    browser = load(V / "browser-check.json", {})
    metrics = load(V / "metrics.json", {})
    checks = load(REPORTS / "phase1-checks.json", {})
    parity = load(V / "parity.json", {})
    resolution = load(V / "resolution-check.json", {})
    interval = load(V / "interval-eval.json", {})
    frame_sel = load(V / "frame-selection-eval.json", {})
    calibration = load(V / "calibration-eval.json", {})
    cod2 = load(V / "cod-twoway.json", {})
    manifest = load(SITE / "models" / "model-manifest.json", {})
    cv = code_version()
    now = datetime.now(timezone.utc).isoformat()

    bm = baseline.get("metrics", {})
    m = metrics.get("metrics", {})
    s = upload.get("summary", {})
    entities = upload.get("entities", [])
    gt = load(V / "ground-truth.json", {})
    obj = {o["objectId"]: o for o in gt.get("objects", [])}
    mapping = gt.get("entityToObject", {})
    unmatched_map = gt.get("unmatchedEntityToObject", {})
    allmap = dict(unmatched_map); allmap.update(mapping)

    selected = {
        "schemaVersion": "phase1-selected-v1",
        "generatedAt": now,
        "codeVersion": cv,
        "bundleVersion": manifest.get("bundleVersion"),
        "captureProfile": upload.get("run", {}).get("captureProfile"),
        "run": upload.get("run"),
        "runtime": {"coldRunSec": upload.get("coldRunSec"), "warmRunSec": upload.get("warmRunSec"),
                    "breakdownMs": (upload.get("run") or {}).get("timing")},
        "counts": {
            "observedEntities": s.get("observedEntityCount"),
            "confirmedIdentities": s.get("confirmedIdentityCount"),
            "tentativeIdentities": s.get("tentativeEntityCount"),
            "accepted": sum(1 for e in entities if (e.get("speciesDecision") or {}).get("accepted")),
            "validWeights": s.get("validWeightCount"),
            "experimentalWeights": s.get("experimentalWeightCount"),
            "pendingWeights": s.get("pendingWeightCount"),
            "excludedTracklets": s.get("excludedTrackletCount"),
            "validSubtotalG": s.get("validSubtotalG"),
            "completeTotalG": s.get("completeTotalG"),
            "completeReasons": s.get("completeReasons"),
        },
        "metrics": m,
        "frameSelection": {"status": frame_sel.get("status"), "maxFramesPerIndividual": frame_sel.get("maxFramesPerIndividual")},
        "candidates": {
            "temperature": {"selectedT": calibration.get("selectedT"), "val": calibration.get("val"), "test": calibration.get("test")},
            "codTwoWay": {"selected": cod2.get("selected"), "test": cod2.get("testOnce"),
                          "selectedForDeployment": cod2.get("selectedForDeployment"),
                          "rejectionReason": cod2.get("rejectionReason")},
        },
        "entities": [{
            "entityId": e.get("entityId"),
            "officialObject": allmap.get(e.get("entityId")),
            "officialMatch": "matched" if e.get("entityId") in mapping else ("unmatched_no_full_frame" if e.get("entityId") in unmatched_map else None),
            "truthSpecies": (obj.get(allmap.get(e.get("entityId"))) or {}).get("scientificName"),
            "predictedSpecies": e.get("species"),
            "speciesAccepted": (e.get("speciesDecision") or {}).get("accepted"),
            "speciesSource": (e.get("speciesDecision") or {}).get("source"),
            "speciesReason": (e.get("speciesDecision") or {}).get("reason"),
            "identityStatus": e.get("identityStatus"),
            "detectionValid": e.get("detectionValid"),
            "lengthMm": e.get("lengthMm"),
            "weightG": e.get("weightG"),
            "weightStatus": e.get("weightStatus"),
            "intervalMethod": (e.get("interval") or {}).get("method"),
            "bestFrameTime": e.get("bestFrameTime"),
            "validFrames": len(e.get("validFrameTimes") or []),
            "measurementFrames": len(e.get("measurementFrameTimes") or []),
            "rejectedFrames": len(e.get("rejectedFrames") or []),
            "reasons": e.get("reasons"),
            "trackletIds": e.get("trackletIds"),
        } for e in entities],
        "checks": checks.get("checks"),
        "checksSummary": checks.get("summary"),
    }
    (REPORTS / "phase1-selected.json").write_text(json.dumps(selected, ensure_ascii=False, indent=2), encoding="utf-8")

    # ---------------- frozen selected config ----------------
    config = {
        "schemaVersion": "fishfish-selected-pipeline-v1",
        "phase": 1,
        "frozenAt": now,
        "codeVersion": cv,
        "bundleVersion": manifest.get("bundleVersion"),
        "capture": {
            "binding": "content_hash_manifest",
            "manifest": "assets/demo-videos/capture-manifest.json",
            "profile": "fishvis-v102-rectified",
            "referenceWidth": 678,
            "referenceHeight": 542,
            "lengthScale": "feret_px * (referenceWidth / frameWidth) * mm_per_feret_px",
            "mmPerFeretPx": 1.573971825003355,
            "invalidation": "profileId + rectificationId + reference resolution + calibration revision + length model version",
        },
        "detection": {
            "native": "fishvis-det-r5", "input": 640, "confidence": 0.25, "nmsIoU": 0.45,
            "fallback": "fishial-det-fp16", "segmentation": "fishial-seg-fp16 (416)",
        },
        "tracking": {
            "sampling": "<=20 s: 4 fps; >20 s: 2 fps; cap 240 frames",
            "association": "motion prediction + global one-to-one",
            "confirmHits": 3, "lostToleranceSec": 3.0, "matchIoU": 0.05,
            "merge": {"fragmentConfirmHits": 3, "sameFrameIoU": 0.55, "maxTimeGapSec": 0.75},
        },
        "species": {
            "decisionOrder": ["human_override", "fishvis_head(+cod_rechecker)", "fdwe_head", "general_classifier"],
            "head": "fishvis-head-stage2-2026-12-10",
            "headFormula": "z = bias + coef @ raw_logits; softmax; no re-standardization",
            "classThresholds": "per class from fishvis-heads.js (val precision >= 0.95)",
            "codRechecker": {"model": "cod-haddock-rechecker-v1-2026-12-10", "threshold": 0.9,
                             "formula": "sigmoid(bias + coef @ ((logits-mean)/scale))"},
            "aggregation": {"frames": 5, "minSpacingSec": 0.5, "method": "logit_mean"},
            "statusText": "derived from the same decisions as detail and export",
        },
        "measurement": {
            "frames": 3, "minSpacingSec": 0.5, "selection": "highest detection score with time spread",
            "aggregation": "median of valid feret lengths",
            "qualityGate": "mask boundary/edge/overlap blocks length; detection/tracking/classification remain separate",
            "validation": "3 vs 5 vs 1 frame comparison blocked by one-frame-per-individual cached logits; current 3-frame choice is a deployment policy pending independent per-frame data",
        },
        "weights": {
            "routeFixedView": "length_weight (LWR) from fixed-view length",
            "routeDirect": "fixed-camera direct regression (FDWE only, profile validated)",
            "intervals": {"method": "gaussian_log for LWR/direct", "splitConformal": "FDWE where interval.method=split_conformal",
                          "nominalCoverage": 0.9, "metadata": ["method", "nominalCoverage", "calibrationSplit", "modelVersion", "calibrationVersion"]},
        },
        "ledger": {
            "observed": "unique non-superseded entities, including confirmed departed fish",
            "tentative": "visible but excluded from formal subtotal and complete total",
            "validSubtotal": "valid weights on confirmed identities only",
            "experimental": "reported separately, excluded from complete total",
            "completeRequires": ["analysisComplete", "no tentative", "no pending", "valid weight for every confirmed identity", "frames>1"],
            "nullVsZero": "null = not established; 0 is a real weight",
        },
        "targets": {
            "acceptedPrecision": 0.95,
            "correctAcceptanceCoverage": 0.80,
            "observedWeightCoverage": 0.80,
            "hotRuntimeSec": 60,
            "cacheUpdateMs": 500,
        },
        "achieved": {
            "acceptedPrecision": m.get("acceptedPrecision", {}).get("value"),
            "acceptedPrecisionCiLower": ((m.get("acceptedPrecision", {}).get("confidence") or {}).get("oneSidedExactLower95")),
            "correctAcceptanceCoverage": m.get("correctAcceptanceCoverage", {}).get("value"),
            "groundTruthWeightCoverage": m.get("groundTruthWeightCoverage", {}).get("value"),
            "runtimeSec": m.get("runtime", {}).get("runSec"),
        },
        "knownLimits": [
            "5 of 13 official objects never have a full fish body inside this 10 s clip; they remain geometry-blocked, not measured.",
            "The extended 30 s clip yields 12 valid weights but contains additional individuals and has no audited per-object mapping; it is a candidate, not the selected pipeline.",
            "Accepted precision point estimate is 7/7, but n=7 gives a one-sided 95% exact lower bound of about 0.65; the 95% target is not proven.",
            "Weight accuracy for this clip cannot be computed (no per-fish weights). Killifish 17 independent weights are reported separately.",
            "The direct camera regression and partial-visible branch were not selected without independent validation.",
        ],
    }
    (CONFIGS / "selected-pipeline.json").write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")

    # ---------------- comparison markdown ----------------
    def pct(v):
        return "—" if v is None else f"{100 * v:.1f}%"

    def g(v):
        return "—" if v is None else f"{v:.1f} g"

    def median(a):
        b = sorted(a)
        if not b:
            return 0
        m = len(b) // 2
        return b[m] if len(b) % 2 else (b[m - 1] + b[m]) / 2

    sel_counts = selected["counts"]
    rows = [
        ("已发现实体 observed", baseline.get("counts", {}).get("observedEntities"), sel_counts["observedEntities"]),
        ("已确认身份 confirmed", baseline.get("counts", {}).get("confirmedIdentities"), sel_counts["confirmedIdentities"]),
        ("自动接受（全部正确）", baseline.get("counts", {}).get("acceptedCorrect"), sum(1 for e in entities if (e.get("speciesDecision") or {}).get("accepted"))),
        ("自动接受精度", pct(bm.get("acceptedPrecision")), pct(m.get("acceptedPrecision", {}).get("value"))),
        ("自动接受覆盖率", pct(bm.get("acceptedCoverage")), pct(m.get("acceptedCoverage", {}).get("value"))),
        ("有效重量个体", baseline.get("counts", {}).get("validWeights"), sel_counts["validWeights"]),
        ("有效重量覆盖率", pct(bm.get("observedWeightCoverage")), pct(m.get("observedWeightCoverage", {}).get("value"))),
        ("有效重量小计", g(bm.get("subtotalG")), g(sel_counts["validSubtotalG"])),
        ("完整批次总重", "null" if bm.get("completeTotalG") is None else g(bm.get("completeTotalG")), "null" if sel_counts["completeTotalG"] is None else g(sel_counts["completeTotalG"])),
        ("逐鱼测量帧（中位）", "1", str(median([len(e.get("measurementFrameTimes") or []) for e in entities if e.get("weightStatus") == "valid"]))),
        ("区间元数据", "无", "method/coverage/split/version"),
        ("证据 bestFrameTime", "lastSeenSec（错误）", "真实有效帧"),
        ("分辨率尺度", "固定 mm/px", "参考分辨率换算"),
        ("鱼种决定入口", "各页面分别读取", "单一 decision entry"),
        ("运行耗时（热）", f"{bm.get('runtimeSec')} s（基线未分离冷热）" if bm.get("runtimeSec") else "—", f"{m.get('runtime', {}).get('runSec')} s"),
    ]
    comparison = ["# 阶段一 基线 vs 保留配置\n",
                  f"生成时间：{now}  \n代码：`{cv['branch']}@{cv['commit']}`（dirty={cv['workingTreeDirty']}）  \n"
                  f"Bundle：`{manifest.get('bundleVersion')}`\n",
                  "## 汇总\n", md_table(rows, ["指标", "基线（R1 选中组合）", "阶段一保留"]), "\n",
                  "## 正确性修复\n",
                  "- 鱼种：新增 `species-decision.js`，当前帧、逐鱼详情、状态条、CSV/JSON 导出统一读取；FishVIS 已接受不会被通用分类器否决。",
                  "- 身份/重量：新增 `entity-ledger.js`；tentative 估值可见但不进入正式小计；experimental 单独统计；已确认离场个体保留；被合并轨迹只保留来源关系。",
                  "- 拍摄配置：删除按宽高比/时长自动切 FishVIS；改为内容哈希 manifest 绑定；尺度按 referenceWidth 换算，2× 分辨率结果一致。",
                  "- 预测区间：新增 `prediction-interval.js`；按 `interval.method` 选择 split-conformal 或 gaussian-log，并保存覆盖率、校准划分、模型/校准版本。",
                  "- 证据时间：bestFrameTime 使用真实有效最佳帧；validFrameTimes/measurementFrameTimes 来自实际观测；rejectedFrames 记录原因；保存视频时间偏移。",
                  "- 模型/类别：支持矩阵与鱼种清单由 `gen_species_support.py` 从部署头生成；JS/Python 概率最大差 "
                  f"{parity.get('maxAbsProbabilityDiff')}；复核器最大差 {parity.get('maxAbsCodProbDiff')}。\n",
                  "## 分辨率与区间复核\n",
                  f"- 原分辨率 vs 2× 全图重推理：检测匹配率 {pct(resolution.get('matchRate'))}，长度代理中位相对差 "
                  f"{pct(resolution.get('medianRelativeLengthDiff'))}，p90 {pct(resolution.get('p90RelativeLengthDiff'))}；几何换算本身精确相等。",
                  f"- Killifish 17 尾独立实称 90% 区间：经验覆盖率 {pct(interval.get('weightInterval', {}).get('coverage'))}，"
                  f"平均相对宽度 {pct(interval.get('weightInterval', {}).get('meanRelativeWidth'))}（区间偏保守）。",
                  f"- 长度诊断（检测框 vs 真值框）：val MAPE {pct((interval.get('lengthDetectedBox', {}).get('val') or {}).get('mape'))} vs "
                  f"{pct((interval.get('lengthTruthBox', {}).get('val') or {}).get('mape'))}；test "
                  f"{pct((interval.get('lengthDetectedBox', {}).get('test') or {}).get('mape'))} vs "
                  f"{pct((interval.get('lengthTruthBox', {}).get('test') or {}).get('mape'))}。\n",
                  "## 重量路径核对\n",
                  f"- 长度类型：部署路径输出 TL；弯曲中轴未验证时标为 unvalidated。LWR 表按 TL 匹配（Killifish `W=0.01917·TL^2.401`）。",
                  f"- 独立实称（Killifish 17 尾）：LWR MAE {metrics.get('metrics', {}).get('weightAccuracy', {}).get('maeG')} g、"
                  f"MAPE {pct(metrics.get('metrics', {}).get('weightAccuracy', {}).get('mape'))}、bias "
                  f"{metrics.get('metrics', {}).get('weightAccuracy', {}).get('biasG')} g、总重 APE "
                  f"{pct(metrics.get('metrics', {}).get('weightAccuracy', {}).get('totalApe'))}；"
                  f"常数均值基线 MAPE {pct((metrics.get('metrics', {}).get('weightAccuracy', {}).get('constantBaseline') or {}).get('mape'))}、"
                  f"总重 APE {pct((metrics.get('metrics', {}).get('weightAccuracy', {}).get('constantBaseline') or {}).get('total_ape'))}。"
                  "LWR 未打败常数基线，不能据此声称图像测长优势。",
                  "- 直接回归路径只在 FDWE 固定传送带启用；本阶段未把固定机位直接回归用于 FishVIS。",
                  "\n## 未达标与下一轮差距\n",
                  f"- 正确接受覆盖率 {pct(m.get('correctAcceptanceCoverage', {}).get('value'))}，目标 80%，差 "
                  f"{pct(0.8 - (m.get('correctAcceptanceCoverage', {}).get('value') or 0))}。",
                  "- 5 尾贴边鱼在本 10 s 片段内始终没有完整入画，不能伪造测量；需要扩展原始时间范围或更换拍摄视场。",
                  "- 30 s 扩展片段：12 个有效重量、19 个实体（63.2% 观测覆盖），但片段包含额外个体且无已审计逐对象映射，未选为正式入口。",
                  "- 自动接受精度点估计 7/7，但 n=7 的单侧 95% 精确下界约 0.65；需更多独立个体才能支撑 95%。",
                  "- 本片段无逐鱼实称，重量误差只能引用独立的 Killifish 17 尾评估；批次总重误差不可计算。",
                  f"- 多帧选择/聚合比较被数据限制：缓存独立 logits 每个体仅 {frame_sel.get('maxFramesPerIndividual')} 帧；"
                  "当前 3/5 帧策略仍是部署选择，尚无独立验证。需按个体导出 >=5 帧 crop/logits 后重跑比较。",
                  f"- 温度校准候选 T={calibration.get('selectedT')}：val NLL {calibration.get('val', {}).get('before', {}).get('nll'):.4f}→"
                  f"{calibration.get('val', {}).get('after', {}).get('nll'):.4f}，但 test NLL "
                  f"{calibration.get('test', {}).get('before', {}).get('nll'):.4f}→{calibration.get('test', {}).get('after', {}).get('nll'):.4f}、"
                  f"ECE {calibration.get('test', {}).get('before', {}).get('ece'):.4f}→{calibration.get('test', {}).get('after', {}).get('ece'):.4f}，"
                  "未通过独立集，保留 T=1。",
                  f"- cod/haddock 双向门槛候选：val 选的 cod={cod2.get('selected', {}).get('codThreshold')}, haddock={cod2.get('selected', {}).get('haddockThreshold')}，"
                  f"test cod recall {pct((cod2.get('testOnce') or {}).get('codRecall'))}、haddock recall {pct((cod2.get('testOnce') or {}).get('haddockRecall'))}；"
                  f"但回归片段 E6（真值 Haddock，cod p={((cod2.get('candidateRegressionFailures') or [{}])[0].get('codProbability'))}）会被低门槛接受为 cod，产生错误鱼种重量，因此不启用，保留 0.9。",
                  f"- 运行耗时：首次 {upload.get('coldRunSec')} s，同会话热运行 {upload.get('warmRunSec')} s，目标 60 s。热运行分解（ms）：" +
                  "，".join(f"{k}={v}" for k, v in ((upload.get('run') or {}).get('timing') or {}).items()) +
                  "；分割占最大头，下一轮优化分割缓存/批处理。",
                  "\n## 逐鱼 13 对象\n",
                  md_table([[e["entityId"], allmap.get(e["entityId"]) or "—", (obj.get(allmap.get(e["entityId"])) or {}).get("scientificName") or "—",
                             e.get("species") or "—", "是" if (e.get("speciesDecision") or {}).get("accepted") else "否",
                             e.get("identityStatus") or "—", "—" if e.get("lengthMm") is None else f"{e['lengthMm']:.1f}",
                             "—" if e.get("weightG") is None else f"{e['weightG']:.1f}",
                             e.get("weightStatus") or "—", "|".join(e.get("reasons") or []) or "—"]
                            for e in entities],
                           ["实体", "官方对象", "真值鱼种", "预测", "接受", "身份", "长度mm", "重量g", "重量状态", "原因"]),
                  ]
    (REPORTS / "phase1-comparison.md").write_text("\n".join(comparison), encoding="utf-8")

    # ---------------- handoff ----------------
    handoff = {
        "schemaVersion": "phase1-handoff-v1",
        "phase": 1,
        "generatedAt": now,
        "currentVersion": cv,
        "baseCommit": cv.get("commit"),
        "commitNote": "Handoff was generated on baseCommit; the delivery commit is the commit that contains handoff/phase1.json.",
        "bundleVersion": manifest.get("bundleVersion"),
        "captureProfileVersion": manifest.get("captureProfileVersion"),
        "startup": {
            "serve": "cd D:/fishfish/claude-track/site && py -3 -m http.server 8010 --bind 127.0.0.1",
            "page": "http://127.0.0.1:8010/index.html",
            "workflow": "python tools/run_demo_workflow.py --phase core --resume",
        },
        "verify": {
            "unit": "node tools/upload-regressions.test.cjs .",
            "parity": "python tools/phase1_parity_check.py",
            "browserSample": "node tools/phase1-browser-check.cjs http://127.0.0.1:8010/",
            "browserUpload": "node tools/phase1-upload-check.cjs D:/fishfish/runs/stage2_r1/fishvis/upload-test.mp4",
            "metrics": "python tools/phase1_metrics.py && python tools/phase1_checks.py",
        },
        "capabilities": {
            "working": [
                "Content-hash capture binding and resolution-invariant fixed-view length",
                "One species decision entry across current frame, detail, status, CSV/JSON",
                "Tentative/experimental/pending/excluded ledger with one weight per identity",
                "Evidence times and provenance (input hash, model hashes, config source)",
                "Method-selected prediction intervals with calibration metadata",
            ],
            "notWorking": [
                "Automatic detection/measurement of fish that never fully enter the frame",
                "Per-fish weight accuracy on FishVIS (no weights)",
                "95% accepted precision proof at n=7",
                "Extended-window selection without audited mapping",
            ],
        },
        "models": {
            "detector": {"id": "fishvis-det-r5", "path": "models/fishvis-det-r5.onnx", "sha256": manifest.get("models", {}).get("fishvisDetector", {}).get("sha256"),
                         "preprocessing": "letterbox 640, RGB, /255"},
            "classifier": {"id": "fishial-cls-v9.2-fc", "path": "models/fishial-cls-v9.2-fp16.onnx", "sha256": manifest.get("models", {}).get("classifier", {}).get("sha256"),
                           "preprocessing": "resize 224, RGB, ImageNet mean/std"},
            "fishvisHead": {"id": "fishvis-head-stage2-2026-12-10", "path": "fishvis-heads.js", "featureDimension": 639, "classCount": 10,
                            "formula": "z = bias + coef @ raw_logits; no re-standardization"},
            "codRechecker": {"id": "cod-haddock-rechecker-v1-2026-12-10", "path": "fishvis-cod-rechecker.js", "threshold": 0.9,
                             "formula": "sigmoid(bias + coef @ ((logits-mean)/scale))"},
            "length": {"id": "fishvis-length-l0-2026-12-10", "path": "fishvis-length.js", "mmPerFeretPx": 1.573971825003355,
                       "referenceResolution": [678, 542]},
            "weight": {"LWR": "lwr-data.js", "direct": "direct-weight-data.js (FDWE only)"},
        },
        "parameterRegistry": config,
        "resultSchema": {
            "entity": ["entityId", "trackletIds", "mergedFrom", "superseded", "supersededBy", "detectionValid", "identityStatus",
                       "identityEvidence", "speciesDecision{source,accepted,reason,score,threshold,modelVersion,topK}",
                       "length{mm,px,definition,status,reason,calibrationId,calibrationRevision,profileId}",
                       "mass{g,lo,hi,status,method,modelVersion,interval{method,nominalCoverage,calibrationSplit,modelVersion,calibrationVersion},reasons}",
                       "evidence{bestFrameTime,bestAvailableFrameTime,validFrameTimes,measurementFrameTimes,speciesFrameTimes,rejectedFrames,timeOffsetSec}"],
            "summary": ["observedEntityCount", "confirmedIdentityCount", "tentativeEntityCount", "validWeightCount",
                        "experimentalWeightCount", "pendingWeightCount", "excludedTrackletCount", "validSubtotalG",
                        "experimentalSubtotalG", "completeTotalG", "completeReasons", "observedWeightCoverage"],
            "run": ["runId", "inputSha256", "captureProfile", "captureBinding", "analysisComplete", "rangeSec", "timeOffsetSec",
                    "framesPlanned", "framesProcessed", "modelBundleVersion", "modelHashes", "configSource"],
        },
        "samples": {
            "homepage": "assets/demo-videos/fishvis-b02-840-10s.mp4 (manifest-bound)",
            "regression13": "D:/fishfish/runs/stage2_r1/fishvis/upload-test.mp4 (hash in manifest)",
            "extended30": "D:/fishfish/runs/stage2_r1/fishvis/upload-test-30s.mp4 (unselected candidate)",
            "groundTruth": "validation/phase1/ground-truth.json",
            "dataManifest": "validation/phase1/data-manifest.json",
        },
        "metricDefinitions": metrics.get("metrics"),
        "selectedConfig": "configs/selected-pipeline.json",
        "dataManifest": "validation/phase1/data-manifest.json",
        "reports": ["reports/phase1-baseline.json", "reports/phase1-selected.json", "reports/phase1-comparison.md", "reports/phase1-checks.json"],
        "stage2": {
            "workflow": "python tools/run_demo_workflow.py --phase coverage --resume",
            "report": "reports/phase2-coverage.json",
            "status": "started; no executable candidate adds a correct object without a wrong-species weight",
            "blockedBranches": ["two-frame-object-31", "long-30s-extension", "local-visible-length"],
            "nextData": ["audited extended-window object mapping", "reviewed frames for object 31", "independent truncated-individual length truth"],
        },
        "checks": {"summary": checks.get("summary"), "openGaps": checks.get("openGaps")},
        "dataCollectionTasks": [
            {"priority": 1, "need": "Per-fish weights for a multi-species clip with full-body frames", "fields": ["videoId", "individualId", "species", "weightG", "captureProfile", "scaleOrProfile", "split"]},
            {"priority": 1, "need": "Official per-object mapping for the 30 s extended window", "fields": ["objectId", "species", "frame range", "box", "entity mapping"]},
            {"priority": 2, "need": "New recordings where every fish fully enters frame for at least 3 frames", "fields": ["profileId", "reference resolution", "fish fully-visible timestamps"]},
            {"priority": 2, "need": "Per-frame crops/logits for >=5 frames per individual", "fields": ["individualId", "frameIndex", "crop", "639 logits", "split by individual"]},
            {"priority": 2, "need": "Additional Haddock/cod individuals for the cod rechecker two-way thresholds", "fields": ["species", "individualId", "crop/logits", "split by capture session"]},
            {"priority": 3, "need": "Unknown-species acceptance set", "fields": ["species outside head", "video", "individualId", "annotation"]},
        ],
        "nextPhaseProducts": [
            "reports/phase1-selected.json per-entity records",
            "validation/phase1/upload-export.json (schema v4)",
            "validation/phase1/browser-export.json",
            "configs/selected-pipeline.json",
            "validation/phase1/metrics.json",
        ],
    }
    (HANDOFF / "phase1.json").write_text(json.dumps(handoff, ensure_ascii=False, indent=2), encoding="utf-8")

    md = f"""# FishFish 阶段一交接

生成：{now}
版本：`{cv['branch']}@{cv['commit']}`（dirty={cv['workingTreeDirty']}，digest={str(cv['workingTreeDigest'])[:16]}…）
Bundle：`{manifest.get('bundleVersion')}`

## 启动与验证

```bash
cd D:/fishfish/claude-track/site
py -3 -m http.server 8010 --bind 127.0.0.1
python tools/run_demo_workflow.py --phase core --resume
```

单项：

```bash
node tools/upload-regressions.test.cjs .
python tools/phase1_parity_check.py
node tools/phase1-browser-check.cjs http://127.0.0.1:8010/
node tools/phase1-upload-check.cjs D:/fishfish/runs/stage2_r1/fishvis/upload-test.mp4
python tools/phase1_metrics.py && python tools/phase1_checks.py
```

## 已修复

1. 鱼种决定：`species-decision.js` 单一入口（人工 > FishVIS 头+复核器 > FDWE > 通用），状态条/详情/导出共用。
2. 身份与重量：`entity-ledger.js` 分离 tentative / experimental / valid / pending / superseded；已确认离场保留；同个体多帧聚合后只计一次。
3. 拍摄配置：内容哈希 manifest 绑定；删除宽高比自动切换；按参考分辨率换算尺度；配置/标定变更使旧派生结果失效。
4. 预测区间：按方法选择 split-conformal 或 gaussian-log，保存覆盖率与校准元数据。
5. 证据时间：bestFrameTime/validFrameTimes/measurementFrameTimes/rejectedFrames 来自真实观测；保存时间偏移与输入哈希。
6. 模型版本：支持矩阵、类别顺序、科学名由部署头生成；JS/Python 概率一致（max diff {parity.get('maxAbsProbabilityDiff')}）。

## 当前结果（13 对象回归片段）

- 已发现 13，已确认 12，tentative 1；有效重量 7；实验性 0；待确认 5。
- 自动接受 7/7 正确；接受覆盖率 53.8%；有效重量覆盖率 53.8%。
- 有效小计 {g(sel_counts['validSubtotalG'])}；完整批次总重 null（存在 tentative/待确认）。
- 检查：{checks.get('summary', {})}；未达成项：{', '.join(checks.get('openGaps', []))}。

## 差距

- 5 尾鱼在本片段从未完整入画，不能产生可信长度；目标 80% 覆盖率未达成。
- 30 s 扩展片段有 12 个有效重量，但包含额外个体且缺少已审计映射，作为下一轮候选。
- n=7 无法证明 95% 精度；需更多独立个体。
- 本片段无逐鱼实称；Killifish 17 尾（独立）MAE {metrics.get('metrics', {}).get('weightAccuracy', {}).get('maeG')} g，MAPE {pct(metrics.get('metrics', {}).get('weightAccuracy', {}).get('mape'))}。

## 阶段二已开始

- 入口：`python tools/run_demo_workflow.py --phase coverage --resume`
- 报告：`reports/phase2-coverage.json` / `reports/phase2-coverage.md`
- 结论：保持 7/13；0.6 与 val 选出的 0.348 会把 Haddock E6 接受为 cod，产生错种重量。
- 阻断：31 号两帧规则待人工核验；30 s 扩展窗口缺已审计逐对象映射；局部可见测长缺独立截断真值。
- Killifish 基线已重算：fold 均值 MAPE 12.76%，全局中位 12.27%，发布 JSON 12.62%；LWR 13.51% 未优于同协议基线。

## 阶段二继续使用的产物

- `reports/phase1-selected.json`、`validation/phase1/upload-export.json`（schema v4）
- `validation/phase1/metrics.json`、`validation/phase1/interval-eval.json`
- `configs/selected-pipeline.json`、`handoff/phase1.json`
"""
    (HANDOFF / "phase1.md").write_text(md, encoding="utf-8")
    print(json.dumps({"selected": "reports/phase1-selected.json", "config": "configs/selected-pipeline.json",
                      "handoff": ["handoff/phase1.json", "handoff/phase1.md"], "checks": checks.get("summary")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
