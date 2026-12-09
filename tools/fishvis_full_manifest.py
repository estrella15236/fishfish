import json, re
from pathlib import Path
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
BASE=Path('D:/fishfish/validation-data/fishvis/annotations_extracted/rectified')
out={'runs':{},'objects':[]}
for run in sorted(BASE.iterdir()):
    xml=run/'annotations.xml'
    if not xml.exists(): continue
    tracks=[]; meta={}
    for event,el in ET.iterparse(xml,events=('end',)):
        if el.tag=='track':
            tid=el.get('id'); label=el.get('label'); attrs={a.get('name'):a.text for a in el.findall('attribute')}
            boxes=el.findall('box')
            frames=[int(b.get('frame')) for b in boxes]
            tracks.append({'object_id':tid,'label':label,'species':attrs.get('species'),'fao':attrs.get('fao_code'),'length_mm':attrs.get('length_mm'),'n_frames':len(boxes),'first':min(frames) if frames else None,'last':max(frames) if frames else None})
            el.clear()
    out['runs'][run.name]={'path':str(run),'n_objects':len(tracks),'objects':tracks}
    for t in tracks:
        out['objects'].append({'run':run.name,'batch':run.name.split('-')[1] if '-' in run.name else run.name,**t})
    print(run.name,'objects',len(tracks),flush=True)
# summaries
classes=Counter(o['species'] for o in out['objects'])
batches=Counter(o['batch'] for o in out['objects'])
out['summary']={'n_runs':len(out['runs']),'n_objects':len(out['objects']),'classes':dict(classes),'batches':dict(batches),'identity_key':'batch + object_id; same batch run1/run2 are repeated physical fish'}
Path('D:/fishfish/claude-track/site/validation/fishvis-full-manifest.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
print(json.dumps(out['summary'],indent=1,ensure_ascii=False))
