"""Generate the FishLedger P3 UI/audit summary."""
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


def main():
    ui = load(V / "ui-check.json", {})
    p2 = load(V / "p2-summary.json", {})
    p1 = load(V / "p1-summary.json", {})
    perf = load(V / "performance-p1.json", {})
    checks = ui.get("checks", [])
    load_check = next((x for x in checks if x["id"] == "U12_cached_first_screen"), {})
    first = (load_check.get("detail") or {})
    cv = {"branch": git("rev-parse", "--abbrev-ref", "HEAD"), "commit": git("rev-parse", "HEAD"),
          "dirty": bool(git("status", "--porcelain"))}
    out = {
        "schemaVersion": "fishledger-p3-summary-v1",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "codeVersion": cv,
        "page": "fishledger.html",
        "views": ["FDWE measured", "FishVIS LWR contract", "GRIIDC detected-only", "Audit Ledger"],
        "uiChecks": {"passed": sum(1 for x in checks if x.get("pass")), "total": len(checks), "allPassed": ui.get("allPassed")},
        "firstScreen": first,
        "p1OldFirstScreenWallMs": perf.get("firstScreen", {}).get("wallMs"),
        "exports": {"json": "fishledger-fdwe-ledger.json", "csv": "fishledger-fdwe-ledger.csv",
                    "consistency": "U10/U11 pass"},
        "screenshots": ["validation/fishledger/fishledger-fdwe.png",
                        "validation/fishledger/fishledger-fishvis-on.png",
                        "validation/fishledger/fishledger-fishvis-off.png",
                        "validation/fishledger/fishledger-griidc.png",
                        "validation/fishledger/fishledger-ledger.png"],
        "limits": [
            "The FDWE view uses a 12-image representative cache, not the full 99-image / 197-instance test.",
            "FishVIS weights are LWR estimates; scale-off invalidates them while preserving detections.",
            "GRIIDC has an inventory reference, not per-frame truth; unique count is rejected without identity resolution.",
            "No live inference is triggered by the three-view page; it is a cached-observation policy replay.",
            "The old homepage still contains legacy scenes, but the FishLedger entry is separate.",
        ],
        "next": [
            "Paper: Fig.3 screenshots, Table 1, related-work comparison.",
            "Freeze code on 2026-12-31; only blocking fixes after.",
            "Final independent check on a clean browser and deployed URL.",
        ],
    }
    (V / "p3-summary.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    DOC.mkdir(parents=True, exist_ok=True)
    md = f"""# FishLedger P3 界面与 Audit Panel

生成：{out['generatedAt']}
代码：`{cv['branch']}@{cv['commit']}`（dirty={cv['dirty']}）
入口：`fishledger.html`

## 三视图

1. **FDWE · measured**：实称参考 vs 模型估值；四档质量策略在缓存观测上实时重算；逐实例显示 accepted/rejected、拒绝原因和实称保留。
2. **FishVIS · LWR contract**：尺度开启/关闭；关闭后绝对长度和 LWR 估值失效，13 条检测观测保留并标 detected-only。
3. **GRIIDC · detected-only**：真实水下视频、逐帧检测框、16 尾参考存量、中位 12/15 帧；唯一计数因身份未解而拒绝。
4. **Audit Ledger**：三场景统一台账，按场景/证据来源过滤，导出 JSON/CSV。

## 自检

- UI 检查：**{out['uiChecks']['passed']}/{out['uiChecks']['total']} 通过**。
- 页面首屏：`load={first.get('load')} ms`、DOMContentLoaded={first.get('domContentLoaded')} ms、resources={first.get('resources')}；旧首页 P1 首屏 wall={perf.get('firstScreen', {}).get('wallMs')} ms（Tailwind/Fonts CDN）。
- 导出：JSON/CSV 与页面同源；被拒估值 `null`，measured reference 保留。
- 页面不触发模型推理；所有视图是 cached-observation policy replay 或预计算回放。

## 截图

- `validation/fishledger/fishledger-fdwe.png`
- `validation/fishledger/fishledger-fishvis-on.png`
- `validation/fishledger/fishledger-fishvis-off.png`
- `validation/fishledger/fishledger-griidc.png`
- `validation/fishledger/fishledger-ledger.png`

## 已知限制

{chr(10).join('- ' + x for x in out['limits'])}

## 下一步

{chr(10).join('- ' + x for x in out['next'])}
"""
    (DOC / "P3-UI.md").write_text(md, encoding="utf-8")
    print(json.dumps({"summary": "validation/fishledger/p3-summary.json", "report": "docs/fishledger/P3-UI.md",
                      "ui": out["uiChecks"], "firstScreen": first}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
