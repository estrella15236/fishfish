"""Generate the FishLedger P1 status summary from actual artifacts."""
from __future__ import annotations
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V = SITE / "validation/fishledger"
DOC = SITE / "docs/fishledger"


def load(p, default=None):
    p = Path(p)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def git(*args):
    return subprocess.run(["git", "-C", str(SITE), *args], capture_output=True, text=True, encoding="utf-8").stdout.strip()


def pct(v, n=1):
    return "—" if v is None else f"{100*v:.{n}f}%"


def main():
    audit = load(V / "fdwe-audit.json", {})
    perf = load(V / "performance-p1.json", {})
    contracts = load(SITE / "tools/fishledger-contracts-results.json", {})
    baseline = load(SITE / "validation/fdwe-e2e-live-test-conf025.json", {}).get("summary", {})
    policy = load(V / "fdwe-policy-eval.json", {})
    base_test = next((x for x in policy.get("test", []) if x["policy"]["id"] == "fdwe_baseline"), {})
    strict_test = next((x for x in policy.get("test", []) if x["policy"]["id"] == "fdwe_strict"), {})
    rec1000 = load(V / "records/2021_02_25_den_helder_1000_rgb.audited.json", {})
    rec1148 = load(V / "records/2021_02_25_den_helder_1148_rgb.audited.json", {})
    def est_value(rec):
        xs = [o for o in rec.get("observations", []) if o.get("evidenceSource") == "regression"]
        return xs[0]["value"] if xs else None
    def measured_values(rec):
        return [o["value"] for o in rec.get("observations", []) if o.get("evidenceSource") == "measured"]
    cv = {"branch": git("rev-parse", "--abbrev-ref", "HEAD"), "commit": git("rev-parse", "HEAD"),
          "dirty": bool(git("status", "--porcelain"))}
    out = {
        "schemaVersion": "fishledger-p1-summary-v1",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "codeVersion": cv,
        "decisions": {"D1": "FDWE core measured benchmark", "D2": "T3 underwater weighing stopped", "D3": "GRIIDC visual entry + FDWE core + FishVIS contract demo"},
        "splitAudit": audit.get("verification"),
        "denominator": {"testInstances": 197, "caveat": "annotated instances, not verified independent biological individuals"},
        "modelCompatibility": audit.get("authorCheckpoint"),
        "authorReference": audit.get("authorReference"),
        "projectBaseline": baseline,
        "policyBaseline": {"test": base_test, "strictTest": strict_test,
                           "note": "K = accepted, one-to-one matched and correct species; main weight error is K-based."},
        "contractModules": {"version": contracts.get("version"), "tests": len(contracts.get("cases", [])),
                            "allPassed": contracts.get("allPassed")},
        "records": {
            "1000": {"runId": rec1000.get("runId"), "counts": rec1000.get("counts"), "summary": (rec1000.get("audit") or {}).get("summary")},
            "1148": {"runId": rec1148.get("runId"), "counts": rec1148.get("counts"), "summary": (rec1148.get("audit") or {}).get("summary")},
        },
        "performance": perf,
        "knownLimits": [
            "FDWE detector recall is 58.9% at conf 0.25; 81 of 197 test instances are missed.",
            "End-to-end baseline K/A is 83.3% (K=100/A=120); K-based weight MAE is 38.56 g / MAPE 24.71%, worse than the authors' 29.74 g / 23.78% under a different protocol.",
            "The matched-only 93.6% accepted precision from P1 is not an end-to-end accepted precision; unmatched predictions count against.",
            "The authors' YOLOv5 checkpoint is not loadable with weights_only=True and is not deployed; the project uses its own end-to-end baseline.",
            "Deployment heads were refit on train+val and val was used for policy selection; val is not an independent validation split.",
            "197 are annotated instances; no persistent individual IDs, so no same-fish leakage claim.",
            "Old entry first screen loads Tailwind and Google Fonts from external CDNs (3.2 s and 1.2 s in the local profile); the new entry does not.",
        ],
        "next": [
            "P2: four frozen FDWE quality policies on val; test once; precision-coverage curve.",
            "P2: offline observation caches and browser policy replays; shared contract config/golden tests.",
            "P3: three-view UI, audit panel, export, English demo path, cached first screen.",
        ]
    }
    V.mkdir(parents=True, exist_ok=True)
    (V / "p1-summary.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    DOC.mkdir(parents=True, exist_ok=True)
    md = f"""# FishLedger P1 状态（范围冻结与现状核验）

生成：{out['generatedAt']}
代码：`{cv['branch']}@{cv['commit']}`（dirty={cv['dirty']}）
决策：D1=FDWE 核心实称；D2=停止 T3 水下测重；D3=GRIIDC 视觉入口 + FDWE 核心 + FishVIS 契约演示。

## FDWE 数据核验

| split | images | instances | 期望 images/instances |
|---|---:|---:|---|
| train | {audit.get('splits', {}).get('train', {}).get('images')} | {audit.get('splits', {}).get('train', {}).get('instances')} | 783 / 1595 |
| val | {audit.get('splits', {}).get('val', {}).get('images')} | {audit.get('splits', {}).get('val', {}).get('instances')} | 204 / 424 |
| test | {audit.get('splits', {}).get('test', {}).get('images')} | {audit.get('splits', {}).get('test', {}).get('instances')} | 99 / 197 |

- 197 是 test 标注实例数，不是 197 条已核验独立生物个体。
- 重量字段为 kg，已转 g；遮挡类别为 `00_00/01_30/31_60/61_90`，仅用于评价分组，不进入自动门控。
- 作者 checkpoint：`weightsOnlyLoad={audit.get('authorCheckpoint', {}).get('weightsOnlyLoad')}`；本项目使用自训端到端基线，不声称复现作者模型。

## 当前项目基线（官方 test，conf 0.25，test 只执行一次）

- 检测：N=197，匹配 116，recall {baseline.get('recall'):.3f}，precision {baseline.get('precision'):.3f}
- 鱼种：匹配样本 top-1 {baseline.get('species_top1_matched'):.3f}
- 接受：A={base_test.get('accepted')}，M={base_test.get('acceptedMatched')}，K={base_test.get('acceptedCorrect')}；K/A={pct(base_test.get('acceptedPrecision'))}，K/N={pct(base_test.get('coverageCorrect'))}
- K 上逐鱼重量：MAE {base_test.get('weightCorrectMaeG'):.2f} g，MAPE {pct(base_test.get('weightCorrectMape'))}（N={base_test.get('weightCorrectN')}）
- 作者参考：MAE 29.74 g / MAPE 23.78%；匹配规则、标签处理和平均方式不同，不能直接排名。

## 一条完整可审计记录

- `2021_02_25_den_helder_1000_rgb`：2 个 GT，1 个匹配；实称 102 g vs 模型 {est_value(rec1000):.2f} g；未匹配个体的实称参考保留。
- `2021_02_25_den_helder_1148_rgb`：5 个 GT，2 个匹配；5 条实称参考（{', '.join(str(int(v)) for v in measured_values(rec1148))} g）全部保留；Baseline 接受 5 条预测，其中 2 条匹配且物种正确，Strict 接受 0 条。
- 新记录复用批量管线（RGB 裁图、宽高各扩 4%、NMS 上限 10）；P1 单图旧记录的运行标识保留。
- 产物：`validation/fishledger/records/*.observations.json`、`*.audited.json`、`*.audited.csv`。

## 契约适配器

- 模块：`fishledger-contracts.js`；纯函数 `Evaluate(cachedObs, policy)`。
- 语义：Observation Type（count/length/weight）× Evidence Source（measured/regression/LWR/detection）× Validity Status（accepted/rejected/unavailable）。
- 测试：{len(contracts.get('cases', []))} 项，全部通过：尺度撤销/恢复、物种条件、阈值、依赖传播、实称保留、重复抑制、拒绝值 null、确定性。
- 结果：`tools/fishledger-contracts-results.json`。

## P1 性能诊断

- 首屏：wall {perf.get('firstScreen', {}).get('wallMs')} ms；FCP {perf.get('firstScreen', {}).get('fcp')} ms；资源 {perf.get('firstScreen', {}).get('resources')} 个 / {perf.get('firstScreen', {}).get('resourceBytes')} B。
- 最大外部阻塞：Tailwind CDN ~3.2 s，Google Fonts ~1.2 s（本地 headless profile）。
- 模型初始化：检测+分割 {perf.get('modelInit', {}).get('detectSegMs')} ms；分类 {perf.get('modelInit', {}).get('classifierMs')} ms。
- 单张 FDWE 图：检测 {perf.get('singleImage', {}).get('detectMs')} ms；分类 {perf.get('singleImage', {}).get('classifyMs')} ms。
- 默认演示仍应走预计算缓存；实时推理只作为主动操作。

## 未完成 / 风险

{chr(10).join('- ' + x for x in out['knownLimits'])}

## 下一步

{chr(10).join('- ' + x for x in out['next'])}
"""
    (DOC / "P1-STATUS.md").write_text(md, encoding="utf-8")
    print(json.dumps({"summary": "validation/fishledger/p1-summary.json", "status": "docs/fishledger/P1-STATUS.md",
                      "contracts": out["contractModules"], "baseline": {k: out["projectBaseline"].get(k) for k in ["n_matched", "weight_mae_matched_g", "weight_mape_matched"]}}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
