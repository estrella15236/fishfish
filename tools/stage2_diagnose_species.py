"""Stage 2 / R1: species crop/class-index diagnostic.

Compares the training crop protocol (official polygon bbox + 4% margin,
224x224 stretch) with the browser protocol (model detection box, no margin).
Also reports top1/probability/class threshold for each entity, so a correct
top1 that is rejected can be distinguished from a wrong top1.
"""
from __future__ import annotations
import json, re, zipfile
from pathlib import Path
import numpy as np, cv2, onnxruntime as ort

ROOT=Path('D:/fishfish'); SITE=ROOT/'claude-track'/'site'; FV=ROOT/'validation-data/fishvis'
RUN=ROOT/'runs/stage2_r1'; PUB=SITE/'validation/stage2_r1'
CLS=SITE/'models/fishial-cls-v9.2-fp16.onnx'
MEAN=np.array([0.485,0.456,0.406],np.float32); STD=np.array([0.229,0.224,0.225],np.float32)
HEAD=json.loads(re.search(r'=\s*(\{.*\})\s*;?\s*$',(SITE/'fishvis-heads.js').read_text(encoding='utf-8'),re.S).group(1))
sess=ort.InferenceSession(str(CLS),providers=['CPUExecutionProvider']); inp=sess.get_inputs()[0].name
ZIP=FV/'images-2mp-rectified.zip.part'

def official_boxes(run):
 root=__import__('xml.etree.ElementTree',fromlist=['ET']).parse(FV/f'annotations_extracted/rectified/{run}/annotations.xml').getroot()
 out={}
 for tr in root.findall('track'):
  a={x.get('name'):x.text for x in tr.findall('attribute')}; oid=a.get('object_id')
  for b in tr.findall('polygon'):
   if b.get('outside')=='1': continue
   f=int(b.get('frame')); pts=[]
   for xy in (b.get('points') or '').split(';'):
    if ',' in xy:
     x,y=xy.split(',')[:2]; pts.append((float(x),float(y)))
   if len(pts)<3: continue
   xs=[p[0] for p in pts]; ys=[p[1] for p in pts]
   out[(f,oid)]=(a.get('species'),[min(xs),min(ys),max(xs),max(ys)])
 return out

def classify(im,box,margin):
 h,w=im.shape[:2]; x1,y1,x2,y2=box; pad=margin*max(x2-x1,y2-y1)
 x1=max(0,int(x1-pad)); y1=max(0,int(y1-pad)); x2=min(w,int(x2+pad)); y2=min(h,int(y2+pad))
 crop=im[y1:y2,x1:x2]
 if crop.size==0: return None
 a=cv2.resize(crop,(224,224)).astype(np.float32)/255.0; a=(a-MEAN)/STD
 logits=sess.run(None,{inp:a.transpose(2,0,1)[None].astype(np.float32)})[0][0]
 z=[]
 for k in range(len(HEAD['classes'])):
  s=HEAD['bias'][k]
  for j,v in enumerate(logits): s+=HEAD['coef'][k][j]*(v-HEAD['mean'][j])/HEAD['scale'][j]
  z.append(s)
 z=np.array(z); e=np.exp(z-z.max()); p=e/e.sum(); best=int(p.argmax())
 return {'top1':HEAD['classes'][best],'sci':HEAD.get('sci',{}).get(HEAD['classes'][best],HEAD['classes'][best]),
         'prob':float(p[best]),'threshold':float(HEAD['classThresholds'][best]),
         'accepted':bool(p[best]>=HEAD['classThresholds'][best])}

def main():
 with zipfile.ZipFile(ZIP) as zf:
  full=json.load(open(RUN/'predictions/home-entities-full.json',encoding='utf-8'))
  off=official_boxes('20231212-batch_02-run_01-no_occlusion')
  wanted={'E1':'29','E12':'31','E13':'32','E6':'28','E7':'26','E14':'33'}
  rows=[]
  for e in full['entities']:
   eid=e['entityId']
   if eid not in wanted: continue
   t=e['bestT']; f=840+round(t*8); oid=wanted[eid]; sp,ob=off[(f,oid)]
   im=cv2.imdecode(np.frombuffer(zf.read(f'rectified/20231212-batch_02-run_01-no_occlusion/{f:06d}.jpg'),np.uint8),1)
   mb=[e['bestBox']['x1'],e['bestBox']['y1'],e['bestBox']['x2'],e['bestBox']['y2']]
   row={'entity':eid,'frame':f,'t':t,'official_object':oid,'official_species':sp,
        'official_box':[round(x,1) for x in ob],'model_box':[round(x,1) for x in mb]}
   for label,box,m in [('official_m0',ob,0.0),('official_m04',ob,0.04),('model_m0',mb,0.0),('model_m04',mb,0.04)]:
    r=classify(im,box,m); row[label]=r
   rows.append(row)
   # save crop pairs for visual audit
   outdir=RUN/'browser-evidence/species-crops'; outdir.mkdir(parents=True,exist_ok=True)
   for label,box in [('official',ob),('model',mb)]:
    x1,y1,x2,y2=map(int,box); x1=max(0,x1);y1=max(0,y1);x2=min(im.shape[1],x2);y2=min(im.shape[0],y2)
    cv2.imwrite(str(outdir/f'{eid}_{label}.jpg'),im[y1:y2,x1:x2])
  (PUB/'species-crop-diagnostic.json').write_text(json.dumps(rows,ensure_ascii=False,indent=1),encoding='utf-8')
  print(json.dumps(rows,indent=1,ensure_ascii=False))

  # upload-test per-entity top1/threshold
  up=json.load(open(RUN/'predictions/upload-test-full.json',encoding='utf-8'))
  import csv as _csv
  ident={r['entity']:r for r in _csv.DictReader(open(RUN/'predictions/upload-test-identity-audit.csv',encoding='utf-8'))}
  sci2th={HEAD.get('sci',{}).get(c,c):HEAD['classThresholds'][i] for i,c in enumerate(HEAD['classes'])}
  rows2=[]
  for e in up['entities']:
   r=e['result']; sp=r['species']; sci=sp.get('scientificName'); ir=ident.get(e['entityId'],{})
   rows2.append({'entity':e['entityId'],'official_object':ir.get('official_object'),'official_species':ir.get('official_species'),
      'top1':sci,'score':sp.get('score'),'decision':sp.get('decision'),'accepted':sp.get('decision')=='accepted',
      'threshold':sci2th.get(sci)})
  (PUB/'upload-test/species-threshold-diagnostic.json').write_text(json.dumps(rows2,ensure_ascii=False,indent=1),encoding='utf-8')
  print(json.dumps(rows2,indent=1,ensure_ascii=False))

if __name__=='__main__': main()
