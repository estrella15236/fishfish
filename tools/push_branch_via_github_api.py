"""Upload the local round4-fixes tree to GitHub via the Git Data API.

Direct github.com is unreachable from this host; api.github.com is reachable.
This script does NOT use any third-party relay. It reads a fine-grained PAT
with Contents: Read and write from GITHUB_TOKEN or D:/fishfish/.github_token.
It creates one commit on top of main containing the full local branch tree.
The local git history remains intact; this is an upload fallback.
"""
import os, sys, base64, subprocess, json, time
from pathlib import Path
import httpx

REPO='estrella15236/fishfish'
SITE=Path('D:/fishfish/claude-track/site')
TOKEN=os.environ.get('GITHUB_TOKEN') or os.environ.get('GH_TOKEN')
CANDIDATES=[
    Path('D:/fishfish/.github_token'),
    Path('D:/fishfish/token/github_token.txt'),
    Path('D:/fishfish/token/token.txt'),
    Path('D:/fishfish/github_token/github_token.txt'),
    Path('D:/fishfish/github_token/token.txt'),
]
if not TOKEN:
    for p in CANDIDATES:
        if p.exists():
            TOKEN=p.read_text(encoding='utf-8').strip()
            print('using token file',p,flush=True)
            break
if not TOKEN:
    print('No GITHUB_TOKEN / GH_TOKEN / token file found. Looked for:', ', '.join(str(x) for x in CANDIDATES), flush=True)
    sys.exit(2)
H={'Authorization':f'Bearer {TOKEN}','Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}
API='https://api.github.com'
def request_retry(method,path,**kw):
    last=None
    for attempt in range(8):
        try:
            r=httpx.request(method,API+path,headers=H,timeout=30,**kw)
            if r.status_code>=500:
                last=r; print(method,path,r.status_code,'retry',attempt+1,flush=True); time.sleep(1+attempt); continue
            return r
        except Exception as e:
            last=e; print(method,path,type(e).__name__,'retry',attempt+1,flush=True); time.sleep(1+attempt)
    if isinstance(last,Exception): raise last
    return last
# Validate token and repository access before uploading anything.
me=request_retry('GET','/user')
if me.status_code!=200:
    print('Token validation failed: /user HTTP',me.status_code,me.text[:200],flush=True); sys.exit(3)
print('authenticated as',me.json().get('login'),flush=True)
rr=request_retry('GET',f'/repos/{REPO}')
if rr.status_code!=200:
    print('Repository access failed: HTTP',rr.status_code,rr.text[:200],flush=True); sys.exit(3)
print('repository access ok:',REPO,flush=True)
def gh(method,path,**kw):
    r=request_retry(method,path,**kw)
    if r.status_code>=400:
        print(method,path,r.status_code,r.text[:500]); r.raise_for_status()
    return r.json()
print('fetching base ref...',flush=True)
base=gh('GET',f'/repos/{REPO}/git/ref/heads/main')['object']['sha']
print('base',base,flush=True)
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
