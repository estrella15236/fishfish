"""Upload the local round4-fixes tree to GitHub via the Git Data API.

Direct github.com is unreachable from this host; api.github.com is reachable.
This script does NOT use any third-party relay. It reads a fine-grained PAT
with Contents: Read and write from GITHUB_TOKEN or D:/fishfish/.github_token.
It creates one commit on top of main containing the full local branch tree.
The local git history remains intact; this is an upload fallback.
"""
import os, sys, base64, subprocess, json
from pathlib import Path
import httpx

REPO='estrella15236/fishfish'
SITE=Path('D:/fishfish/claude-track/site')
TOKEN=os.environ.get('GITHUB_TOKEN') or os.environ.get('GH_TOKEN')
if not TOKEN:
    p=Path('D:/fishfish/.github_token')
    if p.exists(): TOKEN=p.read_text().strip()
if not TOKEN:
    print('No GITHUB_TOKEN / GH_TOKEN / D:/fishfish/.github_token found. Aborting without uploading.')
    sys.exit(2)
H={'Authorization':f'Bearer {TOKEN}','Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}
API='https://api.github.com'
def gh(method,path,**kw):
    r=httpx.request(method,API+path,headers=H,timeout=120,**kw)
    if r.status_code>=400:
        print(method,path,r.status_code,r.text[:500]); r.raise_for_status()
    return r.json()
base=gh('GET',f'/repos/{REPO}/git/ref/heads/main')['object']['sha']
base_commit=gh('GET',f'/repos/{REPO}/git/commits/{base}')
base_tree=base_commit['tree']['sha']
diff=subprocess.check_output(['git','diff','--name-status','main..round4-fixes'],cwd=SITE,text=True)
entries=[]
for line in diff.splitlines():
    parts=line.split('\t'); status=parts[0]; path=parts[1]
    if status=='D':
        entries.append({'path':path,'mode':'100644','type':'blob','sha':None}); continue
    data=(SITE/path).read_bytes()
    b=gh('POST',f'/repos/{REPO}/git/blobs',json={'content':base64.b64encode(data).decode(),'encoding':'base64'})
    entries.append({'path':path,'mode':'100644','type':'blob','sha':b['sha']})
    print('blob',path,b['sha'][:10])
tree=gh('POST',f'/repos/{REPO}/git/trees',json={'base_tree':base_tree,'tree':entries})
msg='R4 follow-up: FishVIS/GRIIDC real-video integration, public data diagnostics, interval/tracking reports\n\nUploaded from local branch round4-fixes (local history preserved).\n\nCo-Authored-By: Claude Code <noreply@anthropic.com>'
commit=gh('POST',f'/repos/{REPO}/git/commits',json={'message':msg,'tree':tree['sha'],'parents':[base]})
try:
    gh('POST',f'/repos/{REPO}/git/refs',json={'ref':'refs/heads/round4-fixes','sha':commit['sha']})
except Exception:
    gh('PATCH',f'/repos/{REPO}/git/refs/heads/round4-fixes',json={'sha':commit['sha'],'force':True})
print('uploaded branch round4-fixes ->',commit['sha'])
print('https://github.com/'+REPO+'/tree/round4-fixes')
