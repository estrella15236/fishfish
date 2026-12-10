"""Stage 2 / R1: extract one 224x224 crop per FishVIS run_01 object."""
from pathlib import Path
import json, zipfile
import numpy as np, cv2

ROOT=Path('D:/fishfish'); FV=ROOT/'validation-data/fishvis'; RUN=ROOT/'runs/stage2_r1'
ZIP=FV/'images-2mp-rectified.zip.part'
OUT=RUN/'fishvis'/'crops'
d=np.load(FV/'fishvis-logits-full.npz',allow_pickle=True)

def main():
 for s in ('train','val','test'):
  (OUT/s).mkdir(parents=True,exist_ok=True)
 n=0
 with zipfile.ZipFile(ZIP) as zf:
  for split in ('train','val','test'):
   meta=list(d[f'{split}_meta'])
   for m in meta:
    member=m['member']
    try: data=zf.read(member)
    except KeyError: continue
    im=cv2.imdecode(np.frombuffer(data,np.uint8),cv2.IMREAD_COLOR)
    if im is None: continue
    H,W=im.shape[:2]; x1,y1,x2,y2=m['bbox']; pad=0.04
    mw=(x2-x1)*pad; mh=(y2-y1)*pad
    x1=max(0,int(x1-mw)); y1=max(0,int(y1-mh)); x2=min(W,int(x2+mw)); y2=min(H,int(y2+mh))
    crop=im[y1:y2,x1:x2]
    if crop.size==0: continue
    # preserve aspect ratio, pad to square with ImageNet-ish gray
    h,w=crop.shape[:2]; s=224/max(h,w); nw,nh=max(1,int(round(w*s))),max(1,int(round(h*s)))
    r=cv2.resize(crop,(nw,nh),interpolation=cv2.INTER_AREA)
    canvas=np.full((224,224,3),114,np.uint8); dx=(224-nw)//2; dy=(224-nh)//2
    canvas[dy:dy+nh,dx:dx+nw]=r
    name=f"{m['batch']}_{m['run'].split('-')[1]}_{m['object_id']}.jpg"
    cv2.imwrite(str(OUT/split/name),canvas,[cv2.IMWRITE_JPEG_QUALITY,95])
    n+=1
 print('wrote',n)

if __name__=='__main__': main()
