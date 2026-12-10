"""Stage 2 / R1: trace official objects not matched by any model entity.

For each official object in the upload-test window, run fishvis-det-r5 on the
same 40 sampled frames, measure IoU with the official polygon bbox, and
separate:
  - no detection at all (detector miss)
  - detection below conf 0.25 (threshold miss)
  - detection >= conf but no tracked observation (association/filter)
  - tracked observation but detValid=false (quality filter)
"""
from __future__ import annotations
import json, collections, zipfile, csv
from pathlib import Path
import numpy as np, cv2, onnxruntime as ort

ROOT=Path('D:/fishfish'); SITE=ROOT/'claude-track'/'site'; FV=ROOT/'validation-data/fishvis'; RUN=ROOT/'runs/stage2_r1'; PUB=SITE/'validation/stage2_r1'
ZIP=FV/'images-2mp-rectified.zip.part'; DET=SITE/'models/fishvis-det-r5.onnx'
RUNNAME='20231213-batch_04-run_01-no_occlusion'
TIMES=[(k+0.5)*10/40 for k in range(40)]
FRAMES=[840+round(t*8) for t in TIMES]

def letterbox(im,size=640):
 h,w=im.shape[:2];r=min(size/w,size/h);nw,nh=int(round(w*r)),int(round(h*r));dw,dh=(size-nw)//2,(size-nh)//2
 out=np.full((size,size,3),0,np.uint8);out[dh:dh+nh,dw:dw+nw]=cv2.resize(im,(nw,nh))
 x=out[:,:,::-1].astype(np.float32)/255.0;return np.transpose(x,(2,0,1))[None],r,dw,dh
def iou(a,b):
 x1=max(a[0],b[0]);y1=max(a[1],b[1]);x2=min(a[2],b[2]);y2=min(a[3],b[3]);inter=max(0,x2-x1)*max(0,y2-y1)
 ua=(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-inter;return inter/ua if ua>0 else 0
def detect(sess,im):
 x,r,dw,dh=letterbox(im);out=sess.run(None,{sess.get_inputs()[0].name:x})[0];N=out.shape[2];d=out[0];boxes=[]
 for i in range(N):
  s=float(d[4,i])
  if s<0.01:continue
  cx,cy,bw,bh=map(float,(d[0,i],d[1,i],d[2,i],d[3,i]));x1=(cx-bw/2-dw)/r;y1=(cy-bh/2-dh)/r;x2=(cx+bw/2-dw)/r;y2=(cy+bh/2-dh)/r
  if x2-x1<8 or y2-y1<8:continue
  boxes.append([x1,y1,x2,y2,s])
 return boxes
def main():
 import xml.etree.ElementTree as ET
 root=ET.parse(FV/f'annotations_extracted/rectified/{RUNNAME}/annotations.xml').getroot();off=collections.defaultdict(list)
 for tr in root.findall('track'):
  a={x.get('name'):x.text for x in tr.findall('attribute')};oid=a.get('object_id');sp=a.get('species')
  for b in tr.findall('polygon'):
   if b.get('outside')=='1':continue
   f=int(b.get('frame'))
   if f not in FRAMES:continue
   pts=[]
   for xy in (b.get('points') or '').split(';'):
    if ',' in xy:
     x,y=xy.split(',')[:2];pts.append((float(x),float(y)))
   if len(pts)<3:continue
   xs=[p[0] for p in pts];ys=[p[1] for p in pts];off[(f,oid)]=(sp,[min(xs),min(ys),max(xs),max(ys)])
 sess=ort.InferenceSession(str(DET),providers=['CPUExecutionProvider']);det_cache={}
 with zipfile.ZipFile(ZIP) as zf:
  for f in FRAMES:
   im=cv2.imdecode(np.frombuffer(zf.read(f'rectified/{RUNNAME}/{f:06d}.jpg'),np.uint8),1);det_cache[f]=detect(sess,im)
 # tracked observations from the fixed run
 full=json.load(open(RUN/'predictions/upload-test-fixed-head.json',encoding='utf-8'))
 tracked=collections.defaultdict(list)  # oid -> [(entity,valid,iou,score)]
 for e in full['entities']:
  for o in e['observations']:
   f=840+round(o['t']*8);box=[o['box']['x1'],o['box']['y1'],o['box']['x2'],o['box']['y2']]
   for (ff,oid),(sp,ob) in off.items():
    if ff!=f:continue
    v=iou(box,ob)
    if v>=0.3:tracked[oid].append((e['id'],o['valid'],v,None))
 rows=[]
 for oid in sorted({k[1] for k in off}):
  vis=[f for (f,o),(sp,ob) in off.items() if o==oid]
  sp=next(sp for (f,o),(sp,ob) in off.items() if o==oid)
  hits=0;max_iou=0;max_score=0;below=0
  for f in vis:
   cands=[(iou([d[0],d[1],d[2],d[3]],off[(f,oid)][1]),d[4]) for d in det_cache.get(f,[])]
   if not cands:continue
   bi,bs=max(cands,key=lambda x:x[0])
   max_iou=max(max_iou,bi);max_score=max(max_score,bs)
   if bi>=0.3:hits+=1
   if bs<0.25:below+=1
  obs=tracked.get(oid,[])
  valid=[x for x in obs if x[1]]
  if hits==0:
   reason='no_detection_iou>=0.3'
  elif max_score<0.25:
   reason='detection_below_conf_0.25'
  elif not obs:
   reason='detected_but_no_track'
  elif not valid:
   reason='tracked_but_observations_filtered'
  else:
   reason='tracked'
  rows.append({'official_object':oid,'species':sp,'visible_sampled_frames':len(vis),'detection_hits_iou03':hits,
               'max_iou':round(max_iou,3),'max_score':round(max_score,3),'frames_below_conf':below,
               'tracked_observations':len(obs),'valid_tracked_observations':len(valid),'reason':reason})
 with open(PUB/'upload-test/unmatched-trace.csv','w',newline='',encoding='utf-8') as f:
  w=csv.DictWriter(f,fieldnames=list(rows[0].keys()));w.writeheader();w.writerows(rows)
 (PUB/'upload-test/unmatched-trace.json').write_text(json.dumps(rows,ensure_ascii=False,indent=1),encoding='utf-8')
 print(json.dumps(rows,ensure_ascii=False,indent=1))
if __name__=='__main__': main()
