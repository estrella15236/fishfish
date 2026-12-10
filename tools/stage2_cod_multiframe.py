"""Evaluate cod/haddock binary rechecker with 1/5-frame aggregation."""
import json,zipfile,collections
from pathlib import Path
import numpy as np,cv2,onnxruntime as ort
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
ROOT=Path('D:/fishfish');SITE=ROOT/'claude-track'/'site';FV=ROOT/'validation-data/fishvis';RUN=ROOT/'runs/stage2_r1'
D=np.load(FV/'fishvis-logits-full.npz',allow_pickle=True)
def sub(s):
 X=D[f'{s}_logits'];m=list(D[f'{s}_meta']);y=np.array([x['species'] for x in m]);k=np.array([q in ('Atlantic cod','Haddock') for q in y]);return X[k],(y[k]=='Atlantic cod').astype(int),m
Xtr,ytr,_=sub('train');sc=StandardScaler().fit(Xtr);clf=LogisticRegression(C=1.0,class_weight='balanced',max_iter=4000).fit(sc.transform(Xtr),ytr)
MEAN=np.array([0.485,0.456,0.406],np.float32);STD=np.array([0.229,0.224,0.225],np.float32)
sess=ort.InferenceSession(str(SITE/'models/fishial-cls-v9.2-fp16.onnx'),providers=['CPUExecutionProvider']);inp=sess.get_inputs()[0].name
ZIP=FV/'images-2mp-rectified.zip.part'
def run(split,runname):
 X,y,meta=sub(split);root=__import__('xml.etree.ElementTree',fromlist=['ET']).parse(FV/f'annotations_extracted/rectified/{runname}/annotations.xml').getroot()
 frames=collections.defaultdict(list)
 for tr in root.findall('track'):
  a={x.get('name'):x.text for x in tr.findall('attribute')};oid=a.get('object_id')
  for b in tr.findall('polygon'):
   if b.get('outside')=='1':continue
   pts=[]
   for xy in (b.get('points') or '').split(';'):
    if ',' in xy:
     xx,yy=xy.split(',')[:2];pts.append((float(xx),float(yy)))
   if len(pts)<3:continue
   xs=[p[0] for p in pts];ys=[p[1] for p in pts];frames[oid].append((int(b.get('frame')),[min(xs),min(ys),max(xs),max(ys)]))
 rows=[]
 with zipfile.ZipFile(ZIP) as zf:
  for i,m in enumerate(meta):
   if m['species'] not in ('Atlantic cod','Haddock'):continue
   oid=str(m['object_id']);fl=frames.get(oid,[])
   if not fl:continue
   fl.sort();picks=[fl[int(round(k*(len(fl)-1)/4))] for k in range(5)] if len(fl)>=5 else fl
   ps=[]
   for f,bb in picks:
    try:im=cv2.imdecode(np.frombuffer(zf.read(f'rectified/{runname}/{f:06d}.jpg'),np.uint8),1)
    except:continue
    x1,y1,x2,y2=map(int,bb);x1=max(0,x1);y1=max(0,y1);x2=min(im.shape[1],x2);y2=min(im.shape[0],y2)
    if x2-x1<8 or y2-y1<8: continue
    a=cv2.resize(im[y1:y2,x1:x2],(224,224)).astype(np.float32)/255.0;a=(a-MEAN)/STD
    l=sess.run(None,{inp:a.transpose(2,0,1)[None].astype(np.float32)})[0][0];ps.append(float(clf.predict_proba(sc.transform([l]))[0,1]))
   if ps:rows.append({'object':oid,'species':m['species'],'y':int(m['species']=='Atlantic cod'),'n':len(ps),'single':ps[0],'mean':float(np.mean(ps)),'median':float(np.median(ps)),'max':float(np.max(ps))})
 return rows
for split,runname in [('val','20231213-batch_03-run_01-no_occlusion'),('test','20231213-batch_04-run_01-no_occlusion')]:
 rows=run(split,runname);print(split,'n',len(rows));json.dump(rows,open(RUN/f'cod-{split}-multiframe.json','w'),indent=1)
 for agg in ['single','mean','median','max']:
  p=np.array([r[agg] for r in rows]);yy=np.array([r['y'] for r in rows])
  for th in [0.9,0.93,0.95]:
   m=p>=th;tp=((yy==1)&m).sum();fp=((yy==0)&m).sum();print(' ',agg,th,'acc',int(m.sum()),'prec',round(float(tp/(tp+fp)),3) if tp+fp else None,'rec',round(float(tp/(yy==1).sum()),3))
