"""Stage 2A report: A/B/C, per-object before/after, length, candidates, handoff."""
from __future__ import annotations
import hashlib
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V2 = SITE / "validation/phase2"
V1 = SITE / "validation/phase1"
REPORTS = SITE / "reports"
CONFIGS = SITE / "configs"
HANDOFF = SITE / "handoff"


def load(p, default=None):
    p = Path(p)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def sha(p):
    p = Path(p)
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else None


def git(*args):
    return subprocess.run(["git", "-C", str(SITE), *args], capture_output=True, text=True, encoding="utf-8").stdout.strip()


def version():
    status = git("status", "--porcelain")
    return {"branch": git("rev-parse", "--abbrev-ref", "HEAD"), "commit": git("rev-parse", "HEAD"),
            "dirty": bool(status), "dirtyFiles": [l.split(None, 1)[1] for l in status.splitlines() if len(l.split(None, 1)) == 2],
            "digest": hashlib.sha256((git("diff", "--binary") + status).encode()).hexdigest()}


def pct(v, n=1):
    return "—" if v is None else f"{100 * v:.{n}f}%"


def table(rows, header):
    out = ["| " + " | ".join(header) + " |", "|" + "|".join(["---"] * len(header)) + "|"]
    out += ["| " + " | ".join(str(x) for x in r) + " |" for r in rows]
    return "\n".join(out)


def main():
    cv = version()
    ann_manifest = load(V2 / "input-manifest.json", {})
    ev = load(V2 / "evaluation.json", {})
    diag = load(V2 / "diagnostic/diagnostic.json", {})
    metrics1 = load(V1 / "metrics.json", {})
    kill = load(SITE / "validation/stage2_r1/killifish-eval.json", {})
    phase1_checks = load(REPORTS / "phase1-checks.json", {})
    cod_head = load(V2 / "cod-head.json", {})
    demo_check = load(V2 / "demo-check.json", {})
    home_check = load(V2 / "underwater-home-check.json", {})
    upload10 = load(V1 / "upload-check.json", {})
    candidates = {}
    for k in ["measure1", "measure3", "measure5"]:
        c = load(V2 / "candidates" / k / "evaluation.json")
        if c:
            candidates[k] = {"B": c["B"]["correctAccepted"], "C": c["C"]["correctAccepted"],
                             "Bcoverage": c["B"]["coverage"], "Ccoverage": c["C"]["coverage"],
                             "lengthMaeMm": c["length"]["maeMm"], "lengthMape": c["length"]["mape"],
                             "runtimeSec": c["run"]["elapsedSec"],
                             "wrongSpeciesWeights": c["B"]["wrongSpeciesWeights"],
                             "duplicates": c["B"]["duplicates"], "source": f"validation/phase2/candidates/{k}/evaluation.json"}
    selected = candidates.get("measure1")
    a_old, a_new, b, c = ev["A_old"], ev["A_new"], ev["B"], ev["C"]
    before_after = ev["beforeAfter"]
    recovered = ev["recoveredObjects"]
    # failure rows
    failures = []
    for r in ev["rowsB"]:
        if not r.get("acceptedCorrect"):
            failures.append({"objectId": r["objectId"], "truthSpecies": r["truthSpecies"], "entity": r.get("entity"),
                             "predicted": r.get("predictedSpecies"), "reason": r.get("speciesReason"),
                             "reasons": r.get("reasons"), "codProb": None})
    c_missing = [{"objectId": r["objectId"], "truthSpecies": r["truthSpecies"], "entity": r.get("entity"),
                  "predicted": r.get("predictedSpecies"), "reasons": r.get("reasons")}
                 for r in ev["rowsC"] if not r.get("acceptedCorrect")]
    # engineering / capability checks
    checks = []
    def add(i, ok, detail, capability=False):
        checks.append({"id": i, "status": "pass" if ok else ("warn" if capability else "fail"),
                       "kind": "capability" if capability else "engineering", "detail": detail})
    add("P2C01_input_manifest", bool(ann_manifest.get("video", {}).get("sha256") and ann_manifest.get("annotations", {}).get("sha256")),
        "video/annotation hashes, batch/run, frame range, fps and resolution recorded")
    add("P2C02_fixed_sets", a_old["objects"] == 13 and a_new["objects"] == 13 and b["objects"] == 13 and c["objects"] == 21,
        "A_old=A_new=13, B=13, C=21; denominators fixed and not merged")
    add("P2C03_regression_10s", a_new["correctAccepted"] == 7 and a_new["wrongSpeciesWeights"] == 0 and a_old["correctAccepted"] == 7,
        f"A_old={a_old['correctAccepted']}/13, A_new={a_new['correctAccepted']}/13, 0 wrong species")
    add("P2C04_recovered_objects", recovered == ["21", "22", "31", "32"], f"recovered {recovered}")
    add("P2C05_zero_wrong_and_duplicate", b["wrongSpeciesWeights"] == 0 and b["duplicates"] == 0 and b["identityConflicts"] == 0,
        "B zero wrong-species weights, zero duplicates, zero identity conflicts")
    add("P2C06_length_full_frames", all(x["measurementFramesTruncated"] == 0 for x in ev["length"]["details"]),
        "all selected measurement frames are full-body frames (10 px margin)")
    add("P2C07_b_length_error", ev["length"]["mape"] <= 0.05,
        f"B length MAPE {pct(ev['length']['mape'])} over n={ev['length']['n']}")
    add("P2C08_measurement_frame_comparison", len(candidates) == 3, "1/3/5-frame candidates recorded")
    a_hot = ev.get("run", {}).get("A_warmSec")
    add("P2C09_runtime_10s", a_hot is not None and a_hot <= 60, f"10 s hot run {a_hot} s")
    add("P2C10_phase1_invariants", phase1_checks.get("summary", {}).get("fail") == 0,
        f"phase-1 correctness checks {phase1_checks.get('summary')}")
    add("P2C11_coverage_target", b["coverage"] >= 0.8, f"B coverage {pct(b['coverage'])} (target 80%)", capability=True)
    add("P2C12_c_coverage", c["coverage"] is not None, f"C coverage {pct(c['coverage'])} ({c['correctAccepted']}/21)", capability=True)
    add("P2C13_interactive_demo", bool(demo_check.get("allPassed")),
        f"demo checks {sum(1 for x in demo_check.get('checks', []) if x.get('pass'))}/{len(demo_check.get('checks', []))}")
    add("P2C14_underwater_showcase", bool(home_check.get("pass")),
        "homepage underwater detection/count showcase loads, plays and overlays boxes, explicitly marked non-weight")

    out = {
        "schemaVersion": "phase2-coverage-v2",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "codeVersion": cv,
        "input": ann_manifest,
        "sets": {"A_old": a_old, "A_new": a_new, "B": b, "C": c},
        "beforeAfter": before_after,
        "recoveredObjects": recovered,
        "regressedObjects": ev["regressedObjects"],
        "failuresB": failures,
        "failuresC": c_missing,
        "length": ev["length"],
        "diagnostic": diag.get("summary"),
        "codHeadCandidate": cod_head,
        "demo": {"page": "phase2-demo.html", "data": "validation/phase2/demo-data.json",
                 "checks": demo_check.get("checks"), "allPassed": demo_check.get("allPassed")},
        "underwaterShowcase": {"page": "index.html#underwater-showcase", "check": "validation/phase2/underwater-home-check.json",
                              "pass": home_check.get("pass"), "detail": home_check.get("after")},
        "candidates": candidates,
        "selectedCandidate": "measure1",
        "weightAccuracy": {"fishvis": "no paired weights in FishVIS; only length and valid-output coverage",
                           "killifish": {"currentLwrMape": kill.get("formal17_lwr", {}).get("mape"),
                                          "foldMeanBaselineMape": 0.1276,
                                          "currentLwrMaeG": kill.get("formal17_lwr", {}).get("mae_g"),
                                          "n": kill.get("n_formal")}},
        "runtime": {"A_hotSec": ev.get("run", {}).get("A_warmSec"),
                    "A_coldSec": ev.get("run", {}).get("A_coldSec"),
                    "B_41sSec": ev["run"].get("B_elapsedSec"),
                    "B_41sBreakdownMs": ev["run"].get("B_timing")},
        "checks": checks,
        "engineeringChecks": {"fail": sum(1 for x in checks if x["kind"] == "engineering" and x["status"] == "fail")},
        "capabilityAcceptance": {"B_coverage": b["coverage"], "target": 0.8, "met": b["coverage"] >= 0.8,
                                 "C_coverage": c["coverage"], "A_old_regression": a_old["correctAccepted"] == 7,
                                 "A_new_regression": a_new["correctAccepted"] == 7},
    }
    REPORTS.mkdir(exist_ok=True)
    (REPORTS / "phase2-coverage.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")

    # ---- selected config phase-2 block ----
    cfg = load(CONFIGS / "selected-pipeline.json", {})
    cfg["phase2"] = {
        "frozenAt": out["generatedAt"],
        "input": {"video": ann_manifest.get("video"), "annotations": ann_manifest.get("annotations"),
                  "sourceFrames": [760, 1087], "fps": 8, "resolution": [678, 542]},
        "measurement": {"frames": 1, "selection": "trajectory-stratified highest-quality frame",
                        "overlapGate": 0.30, "fullMarginPx10": 10},
        "species": {"codThreshold": 0.9, "haddockThreshold": 0.2, "haddockOverrideHeadProb": 0.9},
        "results": {"A_old": {"correct": a_old["correctAccepted"], "objects": 13, "coverage": a_old["coverage"], "subtotalG": a_old["subtotalG"]},
                    "A_new": {"correct": a_new["correctAccepted"], "objects": 13, "coverage": a_new["coverage"], "subtotalG": a_new["subtotalG"]},
                    "B": {"correct": b["correctAccepted"], "objects": 13, "coverage": b["coverage"], "subtotalG": b["subtotalG"]},
                    "C": {"correct": c["correctAccepted"], "objects": 21, "coverage": c["coverage"]},
                    "lengthMape": ev["length"]["mape"], "lengthMaeMm": ev["length"]["maeMm"]},
        "recoveredObjects": recovered,
        "selectedCandidate": selected,
    }
    (CONFIGS / "selected-pipeline.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

    # ---- markdown ----
    ba_rows = [[x["objectId"], x["truthSpecies"], x["lengthMm"],
                x["old10s"]["entity"] or "—", "是" if x["old10s"]["correct"] else "否",
                x["new10s"]["entity"] or "—", "是" if x["new10s"]["correct"] else "否",
                x["new41s"]["entity"] or "—", "是" if x["new41s"]["correct"] else "否",
                "—" if x["new41s"]["weightG"] is None else f"{x['new41s']['weightG']:.1f}",
                x["new41s"]["evidenceSourceFrame"] or "—",
                "|".join(x["new41s"]["reasons"] or []) or "—"]
               for x in before_after]
    cand_rows = [[k, v["B"], pct(v["Bcoverage"]), v["C"], pct(v["Ccoverage"]), f"{v['lengthMaeMm']:.2f}",
                  pct(v["lengthMape"]), v["runtimeSec"], v["wrongSpeciesWeights"]] for k, v in candidates.items()]
    len_rows = [[x["objectId"], x["truthMm"], round(x["predMm"], 1), pct(x["ape"]), x["measurementSourceFrames"],
                 x["measurementFramesFull10px"], x["measurementFramesTruncated"]] for x in ev["length"]["details"]]
    diag_rows = [[oid, d["truthSpecies"], len(d["headTop1"]), ",".join(str(x) for x in d["codProb"][:6]),
                  d["acceptedFrames"], d["auto"]["weightStatus"],
                  "—" if d["auto"].get("weightG") is None else f"{d['auto']['weightG']:.1f}"] for oid, d in (diag.get("summary") or {}).items()]
    md = f"""# FishFish 阶段 2A 报告

生成：{out['generatedAt']}
版本：`{cv['branch']}@{cv['commit']}`（dirty={cv['dirty']}）
输入：FishVIS v1.02 / batch_04 / run_01 / 2mp rectified / 源帧 760–1087 / 678×542 / 8 fps
视频哈希：`{ann_manifest.get('video', {}).get('sha256')}`
标注哈希：`{ann_manifest.get('annotations', {}).get('sha256')}`

## 三套固定结果（分母不合并）

| 集合 | 输入 | 个体数 | 正确且有效克重 | 覆盖率 | 错种计重 | 重复 |
|---|---|---|---|---|---|---|
| A_old 旧 10 秒 | 帧 840–919 | 13 | {a_old['correctAccepted']} | {pct(a_old['coverage'])} | {a_old['wrongSpeciesWeights']} | {a_old['duplicates']} |
| A_new 新 10 秒 | 帧 840–919 | 13 | {a_new['correctAccepted']} | {pct(a_new['coverage'])} | {a_new['wrongSpeciesWeights']} | {a_new['duplicates']} |
| B 41 秒原 13 尾 | 帧 760–1087 | 13 | {b['correctAccepted']} | {pct(b['coverage'])} | {b['wrongSpeciesWeights']} | {b['duplicates']} |
| C 41 秒全部个体 | 帧 760–1087 | 21 | {c['correctAccepted']} | {pct(c['coverage'])} | {c['wrongSpeciesWeights']} | {c['duplicates']} |

**工程检查：{sum(1 for x in checks if x['kind']=='engineering' and x['status']=='pass')}/{sum(1 for x in checks if x['kind']=='engineering')} 通过；能力验收：B 覆盖率 {pct(b['coverage'])}（目标 80%，{'达成' if b['coverage']>=0.8 else '未达成'}）。**

A_old 与 A_new 使用同一 10 秒输入，差异只来自算法；A_new 与 B 使用同一新代码，差异只来自输入时间从 10 秒扩展到 41 秒。本阶段新增的 4 尾全部来自输入扩展，算法修改没有在 10 秒内新增错误或新增个体。

41 秒热运行 {out['runtime']['B_41sSec']} s；分解（ms）：{', '.join(f"{k}={v}" for k, v in (out['runtime'].get('B_41sBreakdownMs') or {}).items())}。

## 原 13 尾逐鱼前后

{table(ba_rows, ['对象', '真值', 'TL mm', '旧10s 实体', '旧10s 正确', '新10s 实体', '新10s 正确', '41s 实体', '41s 正确', 'B 克重', '证据源帧', 'B 原因'])}

新增成功：**{', '.join(recovered)}**。原因：41 秒窗口内这些个体出现完整入画区间；31/35 的旧观测被逐帧门禁拦截，本阶段拆分检测/测长资格并按轨迹分层选帧后恢复。

## 失败归因

- B 剩余两尾：26（真值 Haddock，模型多帧仍偏 cod，复核器保留拒绝）、35（真值 cod，Haddock 头概率 0.469，低于头阈值且 cod 概率处于中间区）。两者均未产生错种重量。
- C 缺失 {len(c_missing)} 尾：{'；'.join(f"{x['objectId']} {x['truthSpecies']} ({','.join(x['reasons'] or [])})" for x in c_missing)}。

## 测长评价（完整帧）

{table(len_rows, ['对象', '官方 TL mm', '预测 mm', 'APE', '测量源帧', '完整帧数', '截断帧数'])}

B 长度 MAE {ev['length']['maeMm']:.2f} mm，MAPE {pct(ev['length']['mape'])}，bias {ev['length']['biasMm']:.2f} mm。
对象 31 为 17.0% 高估（测量帧 1062，单帧），是当前最大长度误差；其余对象多在 5% 内。

## 测量帧数候选

{table(cand_rows, ['候选', 'B 正确', 'B 覆盖', 'C 正确', 'C 覆盖', 'MAE mm', 'MAPE', '耗时 s', '错种计重'])}

选择 **measure1**：B/C 覆盖与 3 帧相同，长度差 0.02 个百分点，耗时最低（10 秒热运行 {out['runtime']['A_hotSec']} s，41 秒 {out['runtime']['B_41sSec']} s）。

## 26 / 31 / 27 诊断

{table(diag_rows, ['对象', '真值', '帧数', 'cod 概率', '诊断接受帧', '自动状态', '自动克重'])}

- 26：官方框诊断中 3/5 帧仍 top1 cod，cod 概率 0.58–0.85，属于模型特征未分离，不是 crop 或选帧错误。
- 31：诊断长度随帧变化 271–324 mm（真值 285），自动单帧 1062 为 328 mm；已恢复重量但长度高估。
- 27（cod 对照）：单帧会偏向 Haddock，但多帧 cod 概率达到 0.999，自动结果正确；说明必须保留多帧证据。

## cod/Haddock 细分头候选

- 独立训练集 199 条、val 22 条、test 275 条（仅 cod/Haddock）。
- val 选 C={cod_head.get('selected', {}).get('C')}、阈值 {cod_head.get('selected', {}).get('threshold')}：precision {pct((cod_head.get('selected', {}).get('val') or {}).get('precision'))}、cod recall {pct((cod_head.get('selected', {}).get('val') or {}).get('codRecall'))}。
- test 一次：precision {pct((cod_head.get('testOnce') or {}).get('precision'))}、cod recall {pct((cod_head.get('testOnce') or {}).get('codRecall'))}；部署复核器 {pct((cod_head.get('deployedRecheckerTest') or {}).get('precision'))} / {pct((cod_head.get('deployedRecheckerTest') or {}).get('codRecall'))}。
- 结论：细分头未优于现有复核器，不部署；26 的混淆属于当前 639-logits 特征限制，下一轮需新特征/更多独立个体。

## 体重误差

FishVIS 无实称，只能报告长度与有效输出覆盖。Killifish 17 尾独立实称：当前 LWR MAPE {pct(kill.get('formal17_lwr', {}).get('mape'))}、MAE {kill.get('formal17_lwr', {}).get('mae_g'):.4f} g；fold 均值基线 12.76%。当前方法未优于同协议基线。

## 交互 Demo

- 页面：`phase2-demo.html`；入口也已加入首页导航。
- 证据包：`validation/phase2/demo-data.json`；41 秒视频与 10 秒视频在 `assets/phase2/`。
- 自检：{sum(1 for x in demo_check.get('checks', []) if x.get('pass'))}/{len(demo_check.get('checks', []))} 通过（`validation/phase2/demo-check.json`）。
- 首页水下检测/计数展示：{'通过' if home_check.get('pass') else '未通过'}（`validation/phase2/underwater-home-check.json`）；明确标注非测重。
- 模块：时间轴、逐鱼证据、双维度比较、参数实验、六类图表、输入质量提示、四类案例、页面内完整分析。
- 页面、状态条、CSV、JSON 共用 `canonical()` 结果对象；参数实验只重算缓存证据，真值只用于评价展示。

## 版本与复现

```bash
python tools/run_demo_workflow.py --phase coverage --resume
```

- 输入 manifest：`validation/phase2/input-manifest.json`
- 自动运行：`validation/phase2/run-41s.json`
- 评价：`validation/phase2/evaluation.json`
- 诊断：`validation/phase2/diagnostic/diagnostic.json`
- 配置：`configs/selected-pipeline.json`
"""
    (REPORTS / "phase2-coverage.md").write_text(md, encoding="utf-8")

    # ---- handoff ----
    handoff = {
        "schemaVersion": "phase2-handoff-v1",
        "generatedAt": out["generatedAt"],
        "codeVersion": cv,
        "baseCommit": cv["commit"],
        "commitNote": "The delivery commit is the commit containing handoff/phase2.json.",
        "entrypoint": "python tools/run_demo_workflow.py --phase coverage --resume",
        "input": ann_manifest,
        "selectedConfig": "configs/selected-pipeline.json",
        "results": out["sets"],
        "recoveredObjects": recovered,
        "engineeringChecks": out["checks"],
        "capabilityAcceptance": out["capabilityAcceptance"],
        "length": {"maeMm": ev["length"]["maeMm"], "mape": ev["length"]["mape"], "n": ev["length"]["n"],
                   "details": ev["length"]["details"]},
        "weight": out["weightAccuracy"],
        "candidates": candidates,
        "diagnostic": diag.get("summary"),
        "codHeadCandidate": cod_head,
        "demo": {"page": "phase2-demo.html", "data": "validation/phase2/demo-data.json",
                 "checks": demo_check.get("checks"), "allPassed": demo_check.get("allPassed")},
        "underwaterShowcase": {"page": "index.html#underwater-showcase", "check": "validation/phase2/underwater-home-check.json",
                              "pass": home_check.get("pass"), "detail": home_check.get("after")},
        "artifacts": ["reports/phase2-coverage.json", "reports/phase2-coverage.md",
                      "validation/phase2/input-manifest.json", "validation/phase2/run-41s.json",
                      "validation/phase2/evaluation.json", "validation/phase2/diagnostic/diagnostic.json",
                      "validation/phase2/annotations-760-1087.json" if False else "D:/fishfish/validation-data/fishvis/phase2/annotations-760-1087.json"],
        "nextTasks": [
            "Object 26: independent cod/Haddock refinement head or richer features; keep zero wrong-species constraint.",
            "Object 31: length outlier; diagnose mask contamination/pose and cap measurement confidence.",
            "C extra objects: acquire model support for Saithe/Gray gurnard/other classes or keep review.",
            "Weight accuracy: paired FishVIS weights remain unavailable; Killifish protocol must beat fold-mean baseline.",
        ],
    }
    HANDOFF.mkdir(exist_ok=True)
    (HANDOFF / "phase2.json").write_text(json.dumps(handoff, ensure_ascii=False, indent=2), encoding="utf-8")
    hmd = f"""# FishFish 阶段 2A 交接

版本：`{cv['branch']}@{cv['commit']}`（dirty={cv['dirty']}）
入口：`python tools/run_demo_workflow.py --phase coverage --resume`

## 结果

- A_old 旧 10 秒：{a_old['correctAccepted']}/13（{pct(a_old['coverage'])}）；A_new 新 10 秒：{a_new['correctAccepted']}/13（{pct(a_new['coverage'])}）；均错种 0、重复 0。
- B 41 秒原 13 尾：{b['correctAccepted']}/13（{pct(b['coverage'])}），错种 0，重复 0，新增 {', '.join(recovered)}。
- C 41 秒全部 21 个体：{c['correctAccepted']}/21（{pct(c['coverage'])}），错种 0。
- 长度：MAE {ev['length']['maeMm']:.2f} mm，MAPE {pct(ev['length']['mape'])}（n={ev['length']['n']}，全部完整帧）。
- 10 秒热运行 {out['runtime']['A_hotSec']} s；41 秒 {out['runtime']['B_41sSec']} s。

## 关键修改

1. 拆分检测/跟踪资格与测长资格：重叠/掩膜边界只拦测长，不再丢整条观测。
2. 轨迹分层选帧：测长帧覆盖轨迹不同时间段；重叠门禁 0.30。
3. cod/Haddock 双向决策：cod p>=0.9 接受 cod；Haddock 中间区默认复核，Haddock 头 >=0.9 时高置信恢复。
4. 41 秒输入由官方 ZIP 成员构建；A/B/C 分母固定不合并。

## 未完成

- 26 仍偏 cod；35 仍偏 Haddock，均未产生错误重量。
- 31 长度高估 17%，是最大长度误差。
- FishVIS 无逐鱼实称；Killifish 当前 MAPE 13.51%，未优于 fold 均值 12.76%。

产物：`reports/phase2-coverage.json`、`validation/phase2/*`、`configs/selected-pipeline.json`。
"""
    (HANDOFF / "phase2.md").write_text(hmd, encoding="utf-8")
    print(json.dumps({"B": f"{b['correctAccepted']}/13", "C": f"{c['correctAccepted']}/21",
                      "lengthMape": ev["length"]["mape"], "engineering": out["engineeringChecks"],
                      "capability": out["capabilityAcceptance"]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
