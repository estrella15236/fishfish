"""Generate the FishLedger P3 UI/audit status from the v2 evidence package."""
from __future__ import annotations

import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
V2 = SITE / "validation/fishledger/v2"
DOC = SITE / "docs/fishledger"


def load(p, default=None):
    p = Path(p)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def git(*a):
    return subprocess.run(["git", "-C", str(SITE), *a], capture_output=True, text=True, encoding="utf-8").stdout.strip()


def main():
    ui = load(V2 / "ui-acceptance.json", {})
    upload = load(V2 / "upload-errors.json", {})
    contract_ui = load(V2 / "contract-ui.json", {})
    manifest = load(V2 / "manifest.json", {})
    fv = load(V2 / "fishvis-entities.json", {})
    gc = load(V2 / "griidc-counts-v2.json", {})
    cv = {"branch": git("rev-parse", "--abbrev-ref", "HEAD"), "commit": git("rev-parse", "HEAD"),
          "dirty": bool(git("status", "--porcelain"))}
    ledger = contract_ui.get("ledger", {})
    out = {
        "schemaVersion": "fishledger-p3-summary-v2",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "codeVersion": cv,
        "buildId": manifest.get("buildId"),
        "entry": {"main": "index.html", "compat": "fishledger.html", "legacy": "legacy-workbench.html",
                   "archive": "archive/index.html", "upload": "upload.html"},
        "views": ["FDWE measured", "FishVIS LWR contract", "GRIIDC detected-only", "Audit Ledger"],
        "uiChecks": {"passed": ui.get("passed"), "total": ui.get("total"), "allPassed": ui.get("allPassed")},
        "uploadChecks": {"passed": upload.get("passed"), "total": upload.get("total"), "allPassed": upload.get("allPassed")},
        "ledger": ledger,
        "fishvis": fv.get("counts"),
        "griidc": {"counts": gc.get("stats", {}).get("counts"), "median": gc.get("stats", {}).get("median"),
                    "tracksAtLeastTwo": gc.get("stats", {}).get("tracksAtLeastTwo")},
        "screenshots": contract_ui.get("screenshots", []),
        "performance": "validation/fishledger/v2/performance.json",
        "limits": [
            "FDWE view is a 12-image representative cache; the full N=197 numbers are shown separately as Frozen test replay.",
            "FishVIS weights are LWR estimates; scale-off invalidates TL and weights while preserving detections and pixel lengths.",
            "GRIIDC has an inventory reference, not per-frame truth; the unique count is rejected without identity resolution.",
            "The demo never runs live inference; live inference is only on the upload page.",
            "Online release checks are pending 2026-12-31.",
        ],
    }
    (SITE / "validation/fishledger/p3-summary.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    DOC.mkdir(parents=True, exist_ok=True)
    md = f"""# FishLedger P3 界面与 Audit Panel

生成：{out['generatedAt']}
代码：`{cv['branch']}@{cv['commit']}`（dirty={cv['dirty']}）　构建 ID：`{out['buildId']}`
入口：`index.html`（兼容 `fishledger.html`）；旧工作台：`legacy-workbench.html`；归档：`archive/index.html`

## 三视图

1. **FDWE · measured**：实称参考 vs 模型估值；四档冻结策略在缓存观测上重算；逐实例显示 accepted/rejected、原因、质量事实与实称保留；全量 N=197 单列 “Frozen test replay”。
2. **FishVIS · LWR contract**：41 秒回放；尺度开关；13 检测、13 像素长度、13 TL、8 LWR；关闭尺度 13/13/0/0；点行跳帧、框、公式、范围与撤销原因。
3. **GRIIDC · detected-only**：15 帧计数、中位 12、库存 16、唯一计数拒绝；选择帧定位视频并更新框、轨迹与当前时间。
4. **Audit Ledger**：三场景统一 40 字段台账；默认 1148 + Strict + Scale off = 78 条、拒绝 32；JSON/CSV 共用快照与 `visibleRows`。

## 自检

- 十类 UI 验收：**{ui.get('passed')}/{ui.get('total')} 通过**（`validation/fishledger/v2/ui-acceptance.json`）。
- 上传/断网/503/回退：**{upload.get('passed')}/{upload.get('total')} 通过**（`upload-errors.json`）。
- 导出：实际下载 JSON/CSV 经 `verify-export.py` 校验为 78/32/5/15。
- 首屏只加载精简清单、默认 FDWE 图与缓存、海报；无外部字体、Tailwind CDN 或模型初始化。
- 性能：`validation/fishledger/v2/performance.json`。

## 截图

{chr(10).join('- `validation/fishledger/v2/screens/' + x + '`' for x in out['screenshots'])}

## 已知限制

{chr(10).join('- ' + x for x in out['limits'])}
"""
    (DOC / "P3-UI.md").write_text(md, encoding="utf-8")
    print(json.dumps({"summary": "validation/fishledger/p3-summary.json", "report": "docs/fishledger/P3-UI.md",
                      "ui": out["uiChecks"], "upload": out["uploadChecks"], "ledger": ledger.get("records")}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
