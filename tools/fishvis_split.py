import json
from collections import Counter,defaultdict
m=json.load(open('D:/fishfish/claude-track/site/validation/fishvis-full-manifest.json',encoding='utf-8'))
# unique individuals: run_01 only (run_02 repeats physical fish)
objs=[o for o in m['objects'] if '-run_01-' in o['run']]
def split(o):
    b=o['batch']
    return 'train' if b in ('batch_01','batch_02') else 'val' if b=='batch_03' else 'test' if b=='batch_04' else 'excluded'
for o in objs: o['split']=split(o)
counts=defaultdict(Counter)
for o in objs: counts[o['split']][o['species']]+=1
summary={s:{'n_objects':sum(c.values()),'classes':dict(c)} for s,c in counts.items()}
out={'protocol':'FishVIS v1.02 unique-individual split: run_01 only; train batch_01-02, val batch_03, test batch_04. run_02 excluded because it repeats the same physical fish; no batch crosses splits.','objects':objs,'summary':summary,'rare_classes_note':'Classes <10 objects in train are listed but should be reported with uncertainty; do not tune on test.'}
open('D:/fishfish/claude-track/site/validation/fishvis-split.json','w').write(json.dumps(out,ensure_ascii=False,indent=1))
print(json.dumps(summary,indent=1,ensure_ascii=False))
