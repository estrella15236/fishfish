"""Stage-wise loss record for the FDWE detector -> classifier -> weight chain.

Stages: raw candidates -> score filter (0.25) -> NMS (0.45, cap 10) ->
geometric match -> box-level quality gate -> species acceptance -> valid mass
-> counted. Each missed GT fish is assigned one mutually exclusive primary
reason (the furthest stage it failed). Offline; GT is used for scoring only.
"""
import json, math, glob
from pathlib import Path
from collections import defaultdict, Counter
import numpy as np, cv2, onnxruntime as ort
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
GT=Path('D:/fishfish/validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset')
sess_det=ort.InferenceSession(str(SITE/'models/fishial-det-fp16.onnx'),providers=['CPUExecutionProvider'])
sess_cls=ort.InferenceSession(str(SITE/'models/fishial-cls-v9.2-fp16.onnx'),providers=['CPUExecutionProvider'])
det_in=sess_det.get_inputs()[0].name; cls_in=sess_cls.get_inputs()[0].name
heads=json.loads((SITE/'fdwe-heads.js').read_text(encoding='utf-8').split('=',1)[1].strip().rstrip(';'))
names=heads['speciesNames']; sc=np.array(heads['speciesHead']['coef']); sb=np.array(heads['speciesHead']['bias'])
wc=np.array(heads['weightHead']['coef']); wb=float(heads['weightHead']['bias']); th=float(heads.get('acceptThreshold',0.8)); q=float(heads['interval']['q90Log'])
def softmax(a):
    a=np.asarray(a,dtype=np.float64); e=np.exp(a-a.max()); return e/e.sum()
def letterbox(img,size=640):
    h,w=img.shape[:2]; r=min(size/w,size/h); nw,nh=int(round(w*r)),int(round(h*r)); dw,dh=(size-nw)//2,(size-nh)//2
    canvas=np.full((size,size,3),114,np.uint8); canvas[dh:dh+nh,dw:dw+nw]=cv2.resize(img,(nw,nh),interpolation=cv2.INTER_LINEAR)
    return canvas,(r,dw,dh)
def nms(boxes,scores,thr=0.45,cap=10):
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
    lf=GT/'labels/test'/(Path(img).stem+'.txt'); out=[]
    if not lf.exists(): return out
    for line in open(lf):
        p=line.split()
        if len(p)<6: continue
        c=int(p[0]); cx,cy,w,h,wt=map(float,p[1:6]); out.append((c,wt*1000.0,(cx-w/2)*1280,(cy-h/2)*1280,(cx+w/2)*1280,(cy+h/2)*1280))
    return out
def classify(crop):
    a=cv2.resize(crop,(224,224),interpolation=cv2.INTER_LINEAR).astype(np.float32)/255.0
    a=(a-np.array([0.485,0.456,0.406]))/np.array([0.229,0.224,0.225])
    logits=sess_cls.run(None,{cls_in:a.transpose(2,0,1)[None].astype(np.float32)})[0][0].astype(np.float64)
    spz=sc@logits+sb; prob=float(softmax(spz).max()); cls=int(np.argmax(spz))
    w=float(np.exp(wc@np.r_[logits,[0,0,0]]+wb))  # replaced below with bbox
    return logits,cls,prob
def weight_from_logits(logits,w,h):
    geo=np.array([math.log(w),math.log(h),math.log(w*h)])
    return float(np.exp(wc@np.r_[logits,geo]+wb))
rows=[]; reason_mass=defaultdict(float); reason_count=Counter(); reason_fp=Counter(); total_true=0; total_matched=0; total_valid=0; total_fp_pred=0
for ip in sorted(glob.glob(str(GT/'images/test/*.png'))):
    img=cv2.imread(ip); H,W=img.shape[:2]; gts=load_gt(ip)
    lb,(r,dw,dh)=letterbox(img); x=lb[:,:,::-1].transpose(2,0,1).astype(np.float32)[None]/255.0
    out=sess_det.run(None,{det_in:x})[0][0]
    cx,cy,bw,bh,score=out[0],out[1],out[2],out[3],out[4]
    raw_boxes=np.stack([cx-bw/2,cy-bh/2,cx+bw/2,cy+bh/2],1)
    raw_boxes[:,[0,2]]=(raw_boxes[:,[0,2]]-dw)/r; raw_boxes[:,[1,3]]=(raw_boxes[:,[1,3]]-dh)/r
    # score filter
    sm=score>=0.25; sboxes=raw_boxes[sm]; sscores=score[sm]
    keep=nms(sboxes,sscores,0.45,10)
    kboxes=sboxes[keep]; kscores=sscores[keep]
    # gate: box touches edge or overlaps another kept box >0.15 (box-level)
    gated=np.zeros(len(kboxes),dtype=bool)
    for i,b in enumerate(kboxes):
        if b[0]<=3 or b[1]<=3 or b[2]>=W-3 or b[3]>=H-3: gated[i]=True
        for j,c in enumerate(kboxes):
            if i!=j and iou(b,c)>0.15: gated[i]=True
    used=set(); per_img=[]
    for c,wt,gx1,gy1,gx2,gy2 in gts:
        g=(c,wt,gx1,gy1,gx2,gy2)
        total_true+=wt
        raw_iou=max((iou(b,g[2:]) for b in raw_boxes),default=0)
        s_iou=max((iou(b,g[2:]) for b in sboxes),default=0)
        k_iou=max((iou(b,g[2:]) for b in kboxes),default=0)
        if raw_iou<0.5:
            reason='no_candidate'; total_matched+=0
        elif s_iou<0.5:
            reason='score_filter'
        elif k_iou<0.5:
            reason='nms'
        else:
            # matched: find kept box with best IoU, skip if already used
            best=-1; bi=-1
            for i,b in enumerate(kboxes):
                if i in used: continue
                v=iou(b,g[2:])
                if v>best: best=v; bi=i
            if bi<0:
                reason='duplicate_match'
            else:
                used.add(bi); total_matched+=wt
                if gated[bi]:
                    reason='quality_gate'
                else:
                    b=kboxes[bi]; bwid=b[2]-b[0]; bhe=b[3]-b[1]
                    mw=bwid*0.04; mh=bhe*0.04
                    x1=max(0,int(b[0]-mw)); y1=max(0,int(b[1]-mh)); x2=min(W,int(b[2]+mw)); y2=min(H,int(b[3]+mh))
                    crop=img[y1:y2,x1:x2][:,:,::-1]
                    logits,cls,prob=classify(crop)
                    if prob<th:
                        reason='classification'
                    else:
                        predW=weight_from_logits(logits,bwid,bhe)*1000.0
                        total_valid+=wt
                        reason='valid'
        reason_count[reason]+=1; reason_mass[reason]+=wt
        per_img.append({'gt':[c,wt,g[2],g[3],g[4],g[5]],'reason':reason,'raw_iou':float(raw_iou),'score_iou':float(s_iou),'nms_iou':float(k_iou)})
    # false positives: kept, not matched to any GT
    for i,b in enumerate(kboxes):
        if i in used: continue
        reason_fp['false_positive']+=1
        # assign predicted weight if species accepted
        bwid=b[2]-b[0]; bhe=b[3]-b[1]; mw=bwid*0.04; mh=bhe*0.04
        x1=max(0,int(b[0]-mw)); y1=max(0,int(b[1]-mh)); x2=min(W,int(b[2]+mw)); y2=min(H,int(b[3]+mh))
        crop=img[y1:y2,x1:x2][:,:,::-1]
        logits,cls,prob=classify(crop)
        if prob>=th: total_fp_pred+=weight_from_logits(logits,bwid,bhe)*1000.0
    rows.append({'img':Path(ip).name,'n_gt':len(gts),'n_kept':len(kboxes),'n_gated':int(gated.sum()),'fishes':per_img})
summary={'n_images':len(rows),'n_gt_fish':sum(r['n_gt'] for r in rows),'total_true_mass_g':total_true,
 'mass_detection_coverage':total_matched/total_true if total_true else None,
 'mass_contribution_coverage':total_valid/total_true if total_true else None,
 'mass_contribution_coverage_ungated':(total_valid+reason_mass.get('quality_gate',0))/total_true if total_true else None,
 'quality_gate_policy':'box-level edge/overlap gate (not applied by the FDWE homepage mode; reported separately)',
 'reason_count':dict(reason_count),'reason_true_mass_g':{k:float(v) for k,v in reason_mass.items()},
 'reason_true_mass_share':{k:float(v/total_true) for k,v in reason_mass.items()} if total_true else {},
 'false_positive_count':dict(reason_fp),'false_positive_pred_mass_g':total_fp_pred,
 'thresholds':{'det_conf':0.25,'nms_iou':0.45,'det_cap':10,'species_accept':th,'gate':'box touches edge or overlaps another kept box >0.15'},
 'note':'Primary reason is the furthest stage reached; mutually exclusive. GT used only for scoring; no truth enters inference.'}
json.dump({'summary':summary,'batches':rows},open(SITE/'validation/fdwe-stagewise-loss.json','w'),ensure_ascii=False,indent=1)
print(json.dumps(summary,indent=1,ensure_ascii=False))
