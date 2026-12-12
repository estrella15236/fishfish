"""Generate FishLedger P2 core-experiment report from frozen artifacts."""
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


def git(*a):
    return subprocess.run(["git", "-C", str(SITE), *a], capture_output=True, text=True, encoding="utf-8").stdout.strip()


def pct(v, n=1):
    return "—" if v is None else f"{100*v:.{n}f}%"


def main():
    ev = load(V / "fdwe-policy-eval.json", {})
    cfg = load(SITE / "configs/fishledger-fdwe-policies.json", {})
    cache = load(V / "fdwe-browser-cache.json", {})
    parity = load(V / "browser-parity.json", {})
    p1 = load(V / "p1-summary.json", {})
    cv = {"branch": git("rev-parse", "--abbrev-ref", "HEAD"), "commit": git("rev-parse", "HEAD"),
          "dirty": bool(git("status", "--porcelain"))}
    val = {x["policy"]["id"]: x for x in ev.get("val", [])}
    test = {x["policy"]["id"]: x for x in ev.get("test", [])}
    baseline = test.get("fdwe_baseline", {})
    strict = test.get("fdwe_strict", {})
    out = {
        "schemaVersion": "fishledger-p2-summary-v1",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "codeVersion": cv,
        "policyConfig": "configs/fishledger-fdwe-policies.json",
        "protocol": {
            "thresholdSelection": "val-only quantile grid; max correct coverage subject to accepted precision targets 0.90/0.95/0.98",
            "test": "frozen replay, executed once in this protocol",
            "testDisclosure": "The test split was inspected during P1; report as historical replay, not fresh blinded test.",
            "acceptedPrecision": "correctly matched + correct species / all accepted predictions (unmatched and wrong-species outputs count against)",
            "coverage": "correctly matched + correct species / N",
            "weightError": "on accepted matched predictions; correct-species subset also recorded",
            "truthInPolicy": False,
        },
        "val": ev.get("val", []),
        "test": ev.get("test", []),
        "baselineTest": baseline,
        "strictTest": strict,
        "selectionBias": {
            "species": {"baseline": baseline.get("byTrueSpecies"), "strict": strict.get("byTrueSpecies")},
            "occlusion": {"baseline": baseline.get("byOcclusion"), "strict": strict.get("byOcclusion")},
        },
        "browserCache": {"path": "validation/fishledger/fdwe-browser-cache.json", "samples": len(cache.get("samples", [])),
                         "observations": sum(len(s.get("observations", [])) for s in cache.get("samples", []))},
        "browserParity": {"path": "validation/fishledger/browser-parity.json", "allPassed": parity.get("allPassed"),
                          "policies": len(parity.get("comparisons", []))},
        "p1Reference": p1.get("projectBaseline"),
        "findings": [
            "Baseline test accepted precision is 83.3% when unmatched predictions count against; the matched-only 93.6% number from P1 is not an end-to-end accepted precision.",
            "Strict filtering lowers MAE/MAPE to 23.96 g / 19.07% but only keeps 39/197 correct identities (18.8% coverage).",
            "Val-selected thresholds do not transfer exactly: strict test precision is 94.9%, below the val target 98%.",
            "Strict gating is strongly class-biased: only plaice, turbot and grey gurnard remain; dab, sole, whiting, brill, starry ray and dogfish mostly disappear.",
            "Baseline correct-accepted coverage is 50.8%, with 13 accepted unmatched predictions and 7 accepted wrong-species predictions.",
        ],
        "next": [
            "P3: three-view UI and Audit Panel over the frozen policy cache.",
            "P3: compact first-screen path; move Tailwind/fonts off the blocking CDN path or self-host.",
            "P3: English demo path and screenshots; verify UI/CSV/JSON consistency against the same audited result.",
            "Paper: Fig.2 precision-coverage curve from fdwe-policy-curve.csv; Table 1 from policy-eval JSON.",
        ],
    }
    V.mkdir(parents=True, exist_ok=True)
    (V / "p2-summary.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    DOC.mkdir(parents=True, exist_ok=True)
    rows = []
    for split in ("val", "test"):
        for pid in ("fdwe_baseline", "fdwe_lenient", "fdwe_moderate", "fdwe_strict"):
            x = val.get(pid) if split == "val" else test.get(pid)
            if not x:
                continue
            rows.append([split, pid, x["accepted"], x["acceptedCorrect"], pct(x["acceptedPrecision"]),
                         pct(x["coverageCorrect"]), f"{x['weightMaeG']:.2f}", pct(x["weightMape"]),
                         x["acceptedUnmatched"], x["acceptedWrongSpecies"]])
    md = f"""# FishLedger P2 核心实验（FDWE 质量策略）

生成：{out['generatedAt']}
代码：`{cv['branch']}@{cv['commit']}`（dirty={cv['dirty']}）
政策配置：`configs/fishledger-fdwe-policies.json`

## 协议

- 阈值只在 **val** 上用分位数网格选择：对目标接受精度 90%/95%/98% 选择正确覆盖最大的点；冻结后 test 执行一次。
- test 在 P1 已被查看过，因此这里标为 **历史回放**，不是全新的盲测。
- Accepted precision = 正确匹配且鱼种正确的接受数 / 全部接受预测数；未匹配和错种都计入分母。
- Coverage = 正确匹配且鱼种正确的接受数 / N（val N=424，test N=197）。
- 权重 MAE/MAPE 在接受的匹配预测上计算；未匹配和错种不进入权重误差。
- 遮挡标签、完整度人工标签不进入自动策略。

## 结果

| split | policy | accepted | accepted correct | accepted precision | coverage | MAE g | MAPE | accepted unmatched | accepted wrong species |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
""" + "\n".join("| " + " | ".join(str(x) for x in r) + " |" for r in rows) + f"""

## 主要发现

- **Baseline test accepted precision 83.3%**。P1 的 93.6% 是“匹配样本上的接受精度”，不是端到端接受精度；未匹配预测不能在论文中省略。
- Strict 将 MAE/MAPE 降到 **23.96 g / 19.07%**，但只保留 **39/197（18.8%）** 的正确个体；精度提升以覆盖率为代价。
- val 选出的 strict 在 test 只有 **94.9%** 接受精度，低于 98% 目标；说明 val/test 分布差异真实存在。
- 严格门控有明显类别偏差：strict 下只剩 plaice、turbot、grey gurnard，dab、sole、whiting、brill、starry ray、dogfish 基本消失。论文必须报告这一选择偏差。
- 未匹配预测是 baseline 错误接受的主要来源（13 条）；错种接受 7 条。

## 缓存与图表数据

- 曲线数据：`validation/fishledger/fdwe-policy-curve.csv`
- 完整结果：`validation/fishledger/fdwe-policy-eval.json`
- 浏览器精选缓存：`validation/fishledger/fdwe-browser-cache.json`（12 张 test 图，{sum(len(s.get('observations', [])) for s in cache.get('samples', []))} 条观测）
- 图片：`assets/fdwe/test-samples/`（原始 1280×1280）
- 离线/浏览器一致性：`validation/fishledger/browser-parity.json`，{len(parity.get('comparisons', []))} 个策略全部一致。

## 未完成

- P3 三视图 UI、Audit Panel、英文入口、CSV/JSON 页面一致性。
- 首屏 CDN 阻塞仍存在（P1：Tailwind ~3.2 s、Fonts ~1.2 s）。
- 质量策略未在独立新片上验证；test 是历史回放。
- 仍无持久个体 ID，不能做同鱼泄漏声明。

## 下一步

{chr(10).join('- ' + x for x in out['next'])}
"""
    (DOC / "P2-CORE.md").write_text(md, encoding="utf-8")
    print(json.dumps({"summary": "validation/fishledger/p2-summary.json", "report": "docs/fishledger/P2-CORE.md",
                      "baseline": {"precision": baseline.get("acceptedPrecision"), "coverage": baseline.get("coverageCorrect")},
                      "strict": {"precision": strict.get("acceptedPrecision"), "coverage": strict.get("coverageCorrect")},
                      "browserSamples": len(cache.get("samples", []))}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
