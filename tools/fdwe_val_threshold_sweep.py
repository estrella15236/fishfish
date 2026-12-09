"""Select a detector working point on FDWE val only.

Grid: score threshold x detection cap, fixed NMS 0.45. Metrics are geometric
(no classifier): geometric recall, precision, mass detection coverage. The
test set is NOT touched here. A rule is fixed before looking at test:
choose the config with precision >= 0.80 and the highest mass coverage, then
the higher precision / lower FP count as tie-break.
"""
import json, glob
from pathlib import Path
from collections import defaultdict
import numpy as np, cv2, onnxruntime as ort
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
GT=Path('D:/fishfish/validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset')
sess=ort.InferenceSession(str(SITE/'models/fishial-det-fp16.onnx'),providers=['CPUExecutionProvider']); inp=sess.get_inputs()[0].name
def letterbox(img,size=640):
    h,w=img.shape[:2]; r=min(size/w,size/h); nw,nh=int(round(w*r)),int(round(h*r)); dw,dh=(size-nw)//2,(size-nh)//2
    canvas=np.full((size,size,3),114,np.uint8); canvas[dh:dh+nh,dw:dw+nw]=cv2.resize(img,(nw,nh),interpolation=cv2.INTER_LINEAR)
    return canvas,(r,dw,dh)
def nms(boxes,scores,thr=0.45,cap=20):
    order=np.argsort(-scores); keep=[]
    while order.size and len(keep)<cap:
        i=order[0]; keep.append(i)
        xx1=np.maximum(boxes[i,0],boxes[order[1:],0]); yy1=np.maximum(boxes[i,1],boxes[order[1:],1])
        xx2=np.minimum(boxes[i,2],boxes[order[1:],2]); yy2=np.minimum(boxes[i,3],boxes[order[1:],3])
        inter=np.maximum(0,xx2-xx1)*np.maximum(0,yy2-yy1)
        ua=(boxes[i,2]-boxes[i,0])*(boxes[i,3]-boxes[i,1])+(boxes[order[1:],2]-boxes[order[1:],0])*(boxes[order[1:],3]-boxes[order[1:],1])-inter
        order=order[1:][inter/(ua+1e-9)<=thr]
    return np.array(keep,dtype=int)
def iou(a,b):
    x1=max(a[0],b[0]); y1=max(a[1],b[1]); x2=min(a[2],b[2]); y2=min(a[3],b[3])
    inter=max(0,x2-x1)*max(0,y2-y1); ua=(a[2]-a[0])*(a[3]-a[1]); ub=(b[2]-b[0])*(b[3]-b[1])
    return inter/(ua+ub-inter+1e-9)
def load_gt(img):
    lf=GT/'labels/val'/(Path(img).stem+'.txt'); out=[]
    if not lf.exists(): return out
    for line in open(lf):
        p=line.split()
        if len(p)<6: continue
        c=int(p[0]); cx,cy,w,h,wt=map(float,p[1:6]); out.append((c,wt*1000.0,(cx-w/2)*1280,(cy-h/2)*1280,(cx+w/2)*1280,(cy+h/2)*1280))
    return out
# cache raw outputs for val
raws=[]
for ip in sorted(glob.glob(str(GT/'images/val/*.png'))):
    img=cv2.imread(ip); H,W=img.shape[:2]; gts=load_gt(ip)
    lb,(r,dw,dh)=letterbox(img); x=lb[:,:,::-1].transpose(2,0,1).astype(np.float32)[None]/255.0
    o=sess.run(None,{inp:x})[0][0]; cx,cy,bw,bh,score=o[0],o[1],o[2],o[3],o[4]
    boxes=np.stack([cx-bw/2,cy-bh/2,cx+bw/2,cy+bh/2],1)
    boxes[:,[0,2]]=(boxes[:,[0,2]]-dw)/r; boxes[:,[1,3]]=(boxes[:,[1,3]]-dh)/r
    raws.append((boxes,score,gts))
print('val images',len(raws),'gt',sum(len(g) for _,_,g in raws))
out=[]
for conf in (0.25,0.20,0.15,0.10,0.05):
    for cap in (10,20):
        tp_mass=0.0; all_mass=0.0; tp=fp=fn=0
        for boxes,score,gts in raws:
            m=score>=conf; b=boxes[m]; s=score[m]; keep=nms(b,s,0.45,cap); kb=b[keep]
            used=set(); all_mass+=sum(g[1] for g in gts)
            for g in gts:
                best=-1; bi=-1
                for i,k in enumerate(kb):
                    if i in used: continue
                    v=iou(k,g[2:])
                    if v>best: best=v; bi=i
                if best>=0.5: used.add(bi); tp+=1; tp_mass+=g[1]
                else: fn+=1
            fp+=len(kb)-len(used)
        rec=tp/(tp+fn) if tp+fn else None; prec=tp/(tp+fp) if tp+fp else None
        out.append({'conf':conf,'cap':cap,'nms':0.45,'tp':tp,'fp':fp,'fn':fn,'recall':rec,'precision':prec,
                    'mass_detection_coverage':tp_mass/all_mass if all_mass else None,'true_mass_g':all_mass})
        print(out[-1])
# fixed selection rule
eligible=[r for r in out if r['precision'] is not None and r['precision']>=0.80]
selected=max(eligible,key=lambda r:(r['mass_detection_coverage'],r['precision'])) if eligible else None
print('SELECTED',selected)
json.dump({'protocol':'FDWE val only; model/weights frozen; NMS 0.45; grid conf x cap; rule: precision>=0.80 then max mass detection coverage. Test not used.','grid':out,'selected':selected},open(SITE/'validation/fdwe-val-threshold-sweep.json','w'),ensure_ascii=False,indent=1)
