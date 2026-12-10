"""Publish the current stage2/r1 tree to GitHub main via the Git Data API.

Direct github.com is unreachable from this host; api.github.com is reachable.
The remote main already contains the R5 tree, so only the stage2 diff
(a2f1323..HEAD) is uploaded.  The token is read from a file and never printed.
"""
import os, sys, base64, subprocess, json, time
from pathlib import Path
import httpx

REPO = "estrella15236/fishfish"
SITE = Path("D:/fishfish/claude-track/site")
TOKEN = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
if not TOKEN:
    for p in [Path("D:/fishfish/github_token/github_token.txt"), Path("D:/fishfish/.github_token")]:
        if p.exists():
            TOKEN = p.read_text(encoding="utf-8").strip()
            break
if not TOKEN:
    print("no token file"); sys.exit(2)
H = {"Authorization": f"Bearer {TOKEN}", "Accept": "application/vnd.github+json",
     "X-GitHub-Api-Version": "2022-11-28"}
API = "https://api.github.com"


def req(method, path, **kw):
    last = None
    for attempt in range(8):
        try:
            r = httpx.request(method, API + path, headers=H, timeout=120, **kw)
            if r.status_code >= 500:
                last = r; print(method, path, r.status_code, "retry", attempt + 1, flush=True)
                time.sleep(1 + attempt); continue
            return r
        except Exception as e:
            last = e; print(method, path, type(e).__name__, "retry", attempt + 1, flush=True)
            time.sleep(1 + attempt)
    if isinstance(last, Exception):
        raise last
    return last


def gh(method, path, **kw):
    r = req(method, path, **kw)
    if r.status_code >= 400:
        print(method, path, r.status_code, r.text[:300], flush=True)
        r.raise_for_status()
    return r.json()


print("auth", flush=True)
me = req("GET", "/user")
if me.status_code != 200:
    print("token invalid", me.status_code); sys.exit(3)
print("authenticated as", me.json().get("login"), flush=True)
base = gh("GET", f"/repos/{REPO}/git/ref/heads/main")["object"]["sha"]
print("base", base, flush=True)
base_commit = gh("GET", f"/repos/{REPO}/git/commits/{base}")
base_tree = base_commit["tree"]["sha"]

diff = subprocess.check_output(["git", "diff", "--name-status", "a2f1323..HEAD"], cwd=SITE, text=True)
entries = []
for line in diff.splitlines():
    parts = line.split("\t")
    status, path = parts[0], parts[1]
    if status == "D":
        entries.append({"path": path, "mode": "100644", "type": "blob", "sha": None}); continue
    data = (SITE / path).read_bytes()
    b = gh("POST", f"/repos/{REPO}/git/blobs",
           json={"content": base64.b64encode(data).decode(), "encoding": "base64"})
    entries.append({"path": path, "mode": "100644", "type": "blob", "sha": b["sha"]})
    print("blob", path, len(data), b["sha"][:10], flush=True)
print("files", len(entries), flush=True)
tree = gh("POST", f"/repos/{REPO}/git/trees", json={"base_tree": base_tree, "tree": entries})
msg = ("Stage2 R1: live FishVIS video workbench with fixed-view length and per-class species head\n\n"
       "Deployed from local stage2/r1. Includes docs/stage2_r1, validation/stage2_r1, "
       "fishvis-length.js, new demo clip, and live homepage.\n\n"
       "Co-Authored-By: Claude Code <noreply@anthropic.com>")
commit = gh("POST", f"/repos/{REPO}/git/commits", json={"message": msg, "tree": tree["sha"], "parents": [base]})
gh("PATCH", f"/repos/{REPO}/git/refs/heads/main", json={"sha": commit["sha"], "force": True})
print("DEPLOYED", commit["sha"], flush=True)
print("https://estrella15236.github.io/fishfish/", flush=True)
