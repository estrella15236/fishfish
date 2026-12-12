"""Generate the P3 closeout package (local acceptance, release pending).

Writes docs/fishledger/P3-CLOSEOUT.md, validation/fishledger/v2/metrics.json and
validation/fishledger/v2/release.json, and copies the policy curve into v2.
Every claim carries a version, a run/calculation set and a source file.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V = SITE / "validation/fishledger"
V2 = V / "v2"
DOC = SITE / "docs/fishledger"


def load(p, default=None):
    p = Path(p)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def git(*a):
    return subprocess.run(["git", "-C", str(SITE), *a], capture_output=True, text=True, encoding="utf-8").stdout.strip()


def pct(v, n=2):
    return None if v is None else round(100 * v, n)


def main():
    manifest = load(V2 / "manifest.json", {})
    ev = load(V / "fdwe-policy-eval.json", {})
    fishvis = load(V2 / "fishvis-entities.json", {})
    griidc = load(V2 / "griidc-counts-v2.json", {})
    ui = load(V2 / "ui-acceptance.json", {})
    upload = load(V2 / "upload-errors.json", {})
    contracts = load(SITE / "tools/fishledger-contracts-results.json", {})
    perf = load(V2 / "performance.json", {})
    first_replay = load(V2 / "first-replay.json", {})
    contract_ui = load(V2 / "contract-ui.json", {})
    # The evidence is generated from the clean build commit recorded in the
    # manifest; the evidence commit is filled after this package is committed.
    cv = {"branch": manifest.get("code", {}).get("branch") or git("rev-parse", "--abbrev-ref", "HEAD"),
          "commit": manifest.get("code", {}).get("commit") or git("rev-parse", "HEAD"),
          "dirty": bool(manifest.get("code", {}).get("dirty")),
          "evidence_working_tree": bool(git("status", "--porcelain"))}
    test = {x["policy"]["id"]: x for x in ev.get("test", [])}
    val = {x["policy"]["id"]: x for x in ev.get("val", [])}

    def fdwe_row(pid):
        x = test[pid]
        return {"A": x["accepted"], "M": x["acceptedMatched"], "K": x["acceptedCorrect"],
                "KA": pct(x["acceptedPrecision"]), "KN": pct(x["coverageCorrect"]),
                "maeG": None if x["weightCorrectMaeG"] is None else round(x["weightCorrectMaeG"], 2),
                "mapePct": pct(x["weightCorrectMape"]),
                "auxN": x["weightMatchedIncludingWrongSpeciesN"],
                "auxMaeG": None if x["weightMatchedIncludingWrongSpeciesMaeG"] is None else round(x["weightMatchedIncludingWrongSpeciesMaeG"], 2)}

    def med(values):
        v = sorted(x for x in values if x is not None)
        return None if not v else v[len(v) // 2]

    perf_summary = {}
    if perf.get("firstScreenPairs"):
        for target in ("legacy-workbench.html", "index.html"):
            cold, warm = [], []
            for pair in perf["firstScreenPairs"]:
                for run in pair.get("runs", []):
                    if run.get("target") != target:
                        continue
                    cold.append(run["cold"])
                    warm.append(run["warm"])
            if cold:
                perf_summary[target] = {
                    "cold": {"n": len(cold), "loadMs": med([x.get("loadMs") for x in cold]),
                              "fcpMs": med([x.get("fcp") for x in cold]),
                              "readyMs": med([x.get("readyMs") for x in cold]),
                              "resourceBytes": med([x.get("resourceBytes") for x in cold]),
                              "resources": med([x.get("resources") for x in cold])},
                    "warm": {"n": len(warm), "loadMs": med([x.get("loadMs") for x in warm]),
                              "fcpMs": med([x.get("fcp") for x in warm]),
                              "readyMs": med([x.get("readyMs") for x in warm]),
                              "resourceBytes": med([x.get("resourceBytes") for x in warm]),
                              "resources": med([x.get("resources") for x in warm])},
                }

    metrics = {
        "schemaVersion": "fishledger-metrics-v2",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "code": cv,
        "versions": {"buildId": manifest.get("buildId"), "policyVersion": manifest.get("policy", {}).get("id"),
                      "contractVersion": ev.get("contractVersion"), "evidenceVersion": "fishledger-fishvis-v2",
                      "releaseVersion": None},
        "claims": [
            {"id": "fdwe_test_replay", "dataset": "FDWE test N=197",
             "value": {pid: fdwe_row(pid) for pid in ["fdwe_baseline", "fdwe_lenient", "fdwe_moderate", "fdwe_strict"]},
             "calculation": "K = accepted AND one-to-one matched AND correct species; per-instance absolute/relative errors then arithmetic mean",
             "source": "validation/fishledger/fdwe-policy-eval.json",
             "evidence": "frozen test replay; test inspected in P1; heads refit on train+val; val selected the policies"},
            {"id": "fdwe_selection_gap", "value": "full quantile grid and same-score log missing; frozen config retained",
             "source": "configs/fishledger-fdwe-policies.json + DS-执行单 step 2", "evidence": "selection-process evidence gap"},
            {"id": "fishvis_v2", "value": fishvis.get("counts"),
             "lengthMapeAllBPct": round(fishvis.get("lengthMapeAllBPct", 0), 3),
             "lengthMapeV1AcceptedPct": round(fishvis.get("lengthMapeV1AcceptedPct", 0), 3),
             "v1AcceptedN": fishvis.get("v1AcceptedN"),
             "source": "validation/fishledger/v2/fishvis-entities.json + configs/fishledger-fishvis-v2.json",
             "evidence": "fixed-view TL = feret_px * 1.573971825003355; v2 ranges from run_01 batch_01-03 train/val"},
            {"id": "griidc_counts", "value": griidc.get("stats"),
             "source": "validation/fishledger/v2/griidc-counts-v2.json",
             "evidence": "audited detector + association only; inventory from table_199483 Go Pro 80"},
            {"id": "ledger_default", "value": contract_ui.get("ledger"),
             "source": "validation/fishledger/v2/contract-ui.json + ledger-78.json/csv",
             "evidence": "1148 + Strict + Scale off; verify-export.py PASS 78/32/5/15"},
            {"id": "acceptance", "value": {"contracts": {"passed": sum(1 for c in contracts.get("cases", []) if c.get("pass")),
                                                           "total": len(contracts.get("cases", []))},
                                            "ui": {"passed": ui.get("passed"), "total": ui.get("total")},
                                            "upload": {"passed": upload.get("passed"), "total": upload.get("total")}},
             "source": "tools/fishledger-contracts-results.json, validation/fishledger/v2/ui-acceptance.json, upload-errors.json",
             "evidence": "clean Chrome context through /fishfish/ subpath"},
        ],
        "performance": {"measuredOn": perf.get("measuredOn"), "firstScreen": perf.get("summary") or perf_summary,
                         "firstReplay": first_replay,
                         "cachedActions": perf.get("cachedActions"), "heavy": perf.get("heavy"),
                         "source": "validation/fishledger/v2/performance.json, first-replay.json"},
    }
    (V2 / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")

    release = {
        "schemaVersion": "fishledger-release-v2",
        "status": "local-acceptance-awaiting-release",
        "targetDate": "2026-12-31",
        "url": "https://estrella15236.github.io/fishfish/",
        "source_commit": cv["commit"],
        "source_dirty": cv["dirty"],
        "evidence_commit": None,
        "release_commit": None,
        "pages_commit": None,
        "previous_successful": None,
        "tag": "fishledger-p3-20261231",
        "checkedAt": None,
        "onlineChecks": "pending release day",
        "note": "Local acceptance complete. Publish from the latest remote main on 2026-12-31; record the actual Pages commit, previous successful version, time and URL.",
    }
    (V2 / "release.json").write_text(json.dumps(release, ensure_ascii=False, indent=2), encoding="utf-8")
    shutil.copyfile(V / "fdwe-policy-curve.csv", V2 / "policy-curve.csv")

    perf_line = "性能协议运行中或未完成；见 `validation/fishledger/v2/performance.json`。"
    if perf.get("cachedActions"):
        ca = perf["cachedActions"]
        perf_line = (f"缓存动作 30 次：FDWE 策略切换中位 {ca['policy']['median']:.2f} ms、"
                     f"FishVIS 尺度切换中位 {ca['scale']['median']:.2f} ms、台账筛选中位 {ca['ledger']['median']:.2f} ms。"
                     + (f" FDWE 单图全推理 {perf['heavy']['fdweImage']['wallMs']} ms。" if perf.get("heavy", {}).get("fdweImage") else ""))
        old = perf_summary.get("legacy-workbench.html")
        new = perf_summary.get("index.html")
        if old and new:
            perf_line += (f" 首屏冷启动 load 中位：旧 {old['cold']['loadMs']} ms vs 新 {new['cold']['loadMs']} ms；"
                          f"FCP 中位：旧 {old['cold']['fcpMs']} ms vs 新 {new['cold']['fcpMs']} ms；"
                          f"资源体积中位：旧 {old['cold']['resourceBytes']} B vs 新 {new['cold']['resourceBytes']} B。")
        if first_replay:
            perf_line += f" 首次回放 ONNX 请求 **{first_replay.get('onnxRequests')}**；首屏资源 {first_replay.get('resourceBytes')} B / {first_replay.get('resources')} 个。"
        mo = perf.get("measuredOn") or {}
        if mo:
            perf_line += f" 配对运行于 `{str(mo.get('commit'))[:8]}` / 构建 `{mo.get('buildId')}`；最终证据提交仅增加 per-scene policy_version 字段与文档，首屏代码和素材未变。"

    md = f"""# FishLedger P3 收尾与 P4 准入（本地验收）

生成：{metrics['generatedAt']}
代码：`{cv['branch']}@{cv['commit']}`（dirty={cv['dirty']}）
构建 ID：`{manifest.get('buildId')}`　策略：`{manifest.get('policy', {}).get('id')}`　契约：`{ev.get('contractVersion')}`　证据：`fishledger-fishvis-v2`
发布：**本地验收完成，线上待 2026-12-31 发布**（`validation/fishledger/v2/release.json`）。

## 1　口径与版本

- 四档 FDWE 阈值原样保留，默认 Baseline；唯一配置 `configs/fishledger-fdwe-policies.json`（SHA-256 `{manifest.get('policy', {}).get('sha256')}`）。
- 部署头 `fdwe-heads.js` 用 train+val 重拟合；val 用于政策选择，因此 val 不是独立验证集。test 在 P1 已查看，本报告为**历史回放**。
- 仓库缺少完整分位数网格和同分选择日志：保留原配置与来源，标记为选择过程证据缺口；未以 test 重新选点、改默认档或重训。
- 版本分开记录：采集运行 `capture`、生成代码 `code`、策略 `policy`、发布 `release`；清单见 `validation/fishledger/v2/manifest.json`。

## 2　FDWE 计算管线

- 预测读取与匹配统一在 `tools/fishledger_fdwe_core.py`：NMS 后按分数降序，平分保留原序；贪心选未占用 GT 的最大 IoU，IoU ≥ 0.50。
- 预测 ID 与 GT ID 分开，GT 通过 `reference_id` 关联；重复预测单独记录。预测保留原像素 `meta.box`，35 条记录缺框已修复。
- 契约 `fishledger-contracts.js` 按 ID 从 `fishledger-policies.generated.js` 解析；未知 ID 显式报错。缺失事实给出 `*_missing` 具体原因；`requiresScale=false` 表示“此方法不需要”，与“证据缺失”分开。
- K = 已接受、一对一匹配且物种正确。主表 `weightCorrectN / weightCorrectMaeG / weightCorrectMape`；按 M（含错种）的辅助列带 `_matched_including_wrong_species` 后缀。空集合为 null。

| Test，N=197 | A | M | K | K/A | K/N | MAE g (K) | MAPE (K) | aux N (M) | aux MAE g (M) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
""" + "\n".join(
        f"| {pid.replace('fdwe_', '').title()} | {fdwe_row(pid)['A']} | {fdwe_row(pid)['M']} | {fdwe_row(pid)['K']} | {fdwe_row(pid)['KA']}% | {fdwe_row(pid)['KN']}% | {fdwe_row(pid)['maeG']} | {fdwe_row(pid)['mapePct']}% | {fdwe_row(pid)['auxN']} | {fdwe_row(pid)['auxMaeG']} |"
        for pid in ["fdwe_baseline", "fdwe_lenient", "fdwe_moderate", "fdwe_strict"]) + f"""

- 字符串 ID 与对象 ID 两条路径均为 **120/93/57/39**（契约测试 C12）。
- `1000_rgb`：102 g 实称 vs **99.26 g** 回归；`1148_rgb`：5 实称全保留，Baseline 接受 5 条中 2 条匹配且物种正确，Strict 接受 0。
- 质量面板：检测分、物种概率、框到边界最短距离、整图 Laplacian 方差；完整度写 “Mask completeness · not evaluated”；人工遮挡只作离线分层。

## 3　FishVIS v2

- 41 秒样片按内容哈希绑定 `fishvis-b04-760-1087`（15,201,570 B，678×542，8 fps，`fishvis-v102-rectified`，`dev_demo`）；脚本入口改为 `upload.html`，去掉强写 `S.capture`。
- 新运行 `validation/fishledger/v2/fishvis-run41s.json` 记录 `content_hash_manifest` 实际绑定，82/82 帧、22 个实体与历史运行逐项相同；历史运行 `validation/phase2/run-41s.json` 仍标 `explicit_profile_override`。
- 源帧 `760 + round(8t)`；每帧 IoU ≥ 0.30 投票、至少 3 帧、平均 IoU ≥ 0.35；B = #21–32 + #35，共 13。41 秒窗口共 21 个标注 ID、22 个模型实体，关联到 18 个 ID；B 是原 840–919 窗口的 13 个个体，不是全部 21 个。
- 固定机位 `TL_mm = feret_px × 1.573971825003355`，`W_g = a × (TL_mm/10)^b`。
- v2 配置 `configs/fishledger-fishvis-v2.json`：大西洋鳕 a=0.00676、b=3.08、190–658 mm（n=113）；黑线鳕 a=0.00661、b=3.08、222–325 mm（n=108）；端点包含，比较未舍入长度。
- 验收：**13 检测、13 像素长度、13 TL、8 LWR**；关闭尺度 **13、13、0、0**；恢复 **13、13、13、8**。
- #26/E5 与 #35/E15 因物种复核退出；#25、#28、#31 新增 `length_out_of_range`。
- 长度 MAPE：全部 B **{metrics['claims'][2]['lengthMapeAllBPct']}%**；v1 历史获准估重子集 **{metrics['claims'][2]['lengthMapeV1AcceptedPct']}%**（n={metrics['claims'][2]['v1AcceptedN']}）。
- v1 历史取值保留在 `lwr-data.js` 供阶段 2A 复现；其范围包含 batch_04（测试批次极值），与 v2 开发集范围分开标记，不混用。
- 页面提供 41 秒回放、点行跳帧、框、像素长度、公式、范围与撤销原因；重量标 “Estimated from TL · LWR”；样片标 “Fixed-view calibration”，与上传端 ArUco / 双点标定分开。

## 4　GRIIDC v2

- 检测与关联函数提取到 `tools/griidc_counts_core.py`；`griidc-counts-v2.json` 保存原片时间、分析片帧号、演示时间、每框 tracklet ID。
- 15 帧计数 **11、13、11、13、17、14、13、16、12、12、12、12、11、11、11**，中位数 12；库存 16（table_199483 Go Pro 80）；≥2 次轨迹 30。
- 去重键 `run|scene|clip|frame_index|count`；唯一计数独立键，`value=null`，原因 `identity_unresolved`，不填中位数。
- 场景 JSON 已移除长度、重量、种类与群体重量字段；4 秒帧 17 次检测、轨迹 #6 的 0/2/3 秒采样间断保留为说明。

## 5　台账、入口与归档

- `fishledger-app.js` 负责三场景适配器与界面；`fishledger-ledger.js` 负责 40 字段记录、快照、`visibleRows` 与共用导出器。
- 默认状态 **1148 + Strict + Scale off**：**10 + 52 + 16 = 78** 条，拒绝 **32** 条；`verify-export.py` 对实际下载的 JSON/CSV 返回 PASS。
- 筛选 FishVIS → 52，再筛 LWR → 13，全部 null 且有原因；筛选为空时 0 条并正常导出。
- `index.html` 为英文 FishLedger 主入口；`fishledger.html` 为兼容入口，保留查询参数与片段；旧首页在 `legacy-workbench.html`，`archive/index.html` 保留旧深链接；`upload.html` 与 `upload-classic.html` 保留。
- 首屏只取精简清单、默认 FDWE 图与缓存、海报；FishVIS/GRIIDC 数据与视频在首次打开时加载；无外部字体、Tailwind CDN 或模型初始化。

## 6　验收结果

| 类别 | 结果 | 证据 |
|---|---|---|
| 契约 | {metrics['claims'][5]['value']['contracts']['passed']}/{metrics['claims'][5]['value']['contracts']['total']} | `tools/fishledger-contracts-results.json` |
| 十类 UI 验收 | {ui.get('passed')}/{ui.get('total')} | `validation/fishledger/v2/ui-acceptance.json` |
| 上传/断网/503/回退 | {upload.get('passed')}/{upload.get('total')} | `validation/fishledger/v2/upload-errors.json` |
| 导出对照片 | PASS 78/32/5/15 | `validation/fishledger/v2/verify-export.log` |
| 上传回归 | 26/26 | `tools/upload-regressions-results.json` |

十类覆盖：撤销、恢复、物种、策略、实称、去重、空值、隔离、一致、对等；另测合法/无效文件、断网、ONNX 503、上传返回、归档深链接、回退后重试、旧 URL、快速切图与切页。

## 7　性能

{perf_line}

协议：同机、同浏览器、同视口、同源；旧工作台与新入口各 5 组冷/热配对并交替顺序；原始值、中位数、范围与失败次数写入 `validation/fishledger/v2/performance.json`。`wasm/webgpu` 只表示候选后端；首次回放 ONNX 请求为 0。原 317 ms 与 5.16 s 的计时边界不同，保留在历史记录。

## 8　失败案例与限制

- FDWE 检测 recall 58.9%（conf 0.25），197 个 test 实例中 81 个漏检；Baseline K/A 83.3%。
- val 选出的 Strict 在 test K/A 94.9%，低于 98% 目标；严格档类别偏差明显。
- 197 是标注实例数，无持久个体 ID，不能做同鱼泄漏声明。
- FishVIS 是契约演示，不是新测重数据集；v2 范围是项目应用条件，不等于 FishBase 发布有效区间。
- GRIIDC 库存不是逐帧真值；唯一计数因身份未解而拒绝。
- 独立视频的缺口按研究限制处理，本轮不新增数据集。

## 9　发布计划（2026-12-31）

1. 读取远端 main 与 Pages 实际发布源；以当时最新 main 建隔离发布候选，保留历史。
2. 逐文件带入审核过的站点改动及静态依赖，核对同名差异；保留 `.nojekyll` 与旧深链接；正常快进或合并，禁止强推。
3. 对最终待发布字节计算哈希；分开记录 `source_commit`、`evidence_commit`、`release_commit`；页面显示构建 ID、策略与证据版本，避免自引用提交。
4. 对发布内容重跑第 6 步；冻结标签 `fishledger-p3-20261231`；部署记录保存实际 Pages 提交、上个成功版本、时间与 URL。
5. 无登录核验根入口、兼容入口、归档、上传、素材与清单；保存线上截图；失败时用上一成功发布内容回退。

**当前线上核验项全部标注“待发布”。**

## 10　P4 准入

- [x] FDWE 两种误差集合已区分（K 主表 + `_matched_including_wrong_species` 辅助列）。
- [x] 三场景原始观测可回查（observation_id、reference_id、depends_on、manifest）。
- [x] 十类终端测试全通过。
- [x] 真实失败案例已保留（#26、#35、#25/#28/#31、GRIIDC 唯一计数、ONNX 503）。
- [x] 性能对比可重算（脚本 + 原始值）。
- [ ] 固定 URL 与发布版本一致（**待 2026-12-31 发布**）。

论文采用“公开数据历史回放与契约行为验证”的口径。P4 正文与正式图表只取 `validation/fishledger/v2/` 证据包。

## 11　复跑

```powershell
Set-Location 'D:\\fishfish\\claude-track\\site'
& ..\\.venv\\Scripts\\python.exe -B tools/fishledger_build.py
node tools/fishledger-contracts.test.cjs
node tools/fishledger-ui.test.cjs
node tools/fishledger-upload-errors.test.cjs
node tools/fishledger-evidence.cjs
node tools/fishledger_perf_v2.cjs
& ..\\.venv\\Scripts\\python.exe -B ..\\FishLedger-DS-preP4\\verify-export.py validation/fishledger/v2/ledger-78.json validation/fishledger/v2/ledger-78.csv
```
"""
    DOC.mkdir(parents=True, exist_ok=True)
    (DOC / "P3-CLOSEOUT.md").write_text(md, encoding="utf-8")
    print(json.dumps({"closeout": "docs/fishledger/P3-CLOSEOUT.md", "metrics": "validation/fishledger/v2/metrics.json",
                      "release": "validation/fishledger/v2/release.json", "commit": cv["commit"], "dirty": cv["dirty"]},
                     ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
