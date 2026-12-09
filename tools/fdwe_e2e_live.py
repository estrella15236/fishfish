"""Actual-prediction FDWE end-to-end run at a frozen detector threshold.

No precomputed detection JSON: runs the Fishial detector ONNX, crops, runs the
classifier ONNX, applies the frozen FDWE heads, and scores against GT.
Usage: python tools/fdwe_e2e_live.py 0.25 0.15
"""
import sys, os, json, math, glob
from pathlib import Path
from collections import defaultdict
import numpy as np, cv2, onnxruntime as ort
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
SPLIT=os.environ.get('FDWE_SPLIT','test')
GT=Path('D:/fishfish/validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset')
heads=json.loads((SITE/'fdwe-heads.js').read_text(encoding='utf-8').split('=',1)[1].strip().rstrip(';'))
names=heads['speciesNames']; sc=np.array(heads['speciesHead']['coef']); sb=np.array(heads['speciesHead']['bias'])
wc=np.array(heads['weightHead']['coef']); wb=float(heads['weightHead']['bias']); th=float(heads.get('acceptThreshold',0.8)); q=float(heads['interval']['q90Log'])
det=ort.InferenceSession(str(SITE/'models/fishial-det-fp16.onnx'),providers=['CPUExecutionProvider']); din=det.get_inputs()[0].name
cls=ort.InferenceSession(str(SITE/'models/fishial-cls-v9.2-fp16.onnx'),providers=['CPUExecutionProvider']); cin=cls.get_inputs()[0].name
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
    lf=GT/'labels'/SPLIT/(Path(img).stem+'.txt'); out=[]
    if not lf.exists(): return out
    for line in open(lf):
        p=line.split()
        if len(p)<6: continue
        c=int(p[0]); cx,cy,w,h,wt=map(float,p[1:6]); out.append((c,wt*1000.0,(cx-w/2)*1280,(cy-h/2)*1280,(cx+w/2)*1280,(cy+h/2)*1280))
    return out
def classify(crop,w,h):
    a=cv2.resize(crop,(224,224),interpolation=cv2.INTER_LINEAR).astype(np.float32)/255.0
    a=(a-np.array([0.485,0.456,0.406]))/np.array([0.229,0.224,0.225])
    logits=cls.run(None,{cin:a.transpose(2,0,1)[None].astype(np.float32)})[0][0].astype(np.float64)
    spz=sc@logits+sb; p=np.exp(spz-spz.max()); p/=p.sum(); sp=int(np.argmax(p)); prob=float(p[sp])
    geo=np.array([math.log(w),math.log(h),math.log(w*h)])
    W=float(np.exp(wc@np.r_[logits,geo]+wb))*1000.0
    return sp,prob,W
def run(conf):
    rows=[]; per_img=[]
    for ip in sorted(glob.glob(str(GT/'images'/SPLIT/'*.png'))):
        img=cv2.imread(ip); H,W=img.shape[:2]; gts=load_gt(ip)
        lb,(r,dw,dh)=letterbox(img); x=lb[:,:,::-1].transpose(2,0,1).astype(np.float32)[None]/255.0
        o=det.run(None,{din:x})[0][0]; cx,cy,bw,bh,score=o[0],o[1],o[2],o[3],o[4]
        boxes=np.stack([cx-bw/2,cy-bh/2,cx+bw/2,cy+bh/2],1)
        boxes[:,[0,2]]=(boxes[:,[0,2]]-dw)/r; boxes[:,[1,3]]=(boxes[:,[1,3]]-dh)/r
        m=score>=conf; b=boxes[m]; s=score[m]; keep=nms(b,s,0.45,10); kb=b[keep]; ks=s[keep]
        dets=[]
        for di,k in enumerate(kb):
            bwid=k[2]-k[0]; bhe=k[3]-k[1]; mw=bwid*0.04; mh=bhe*0.04
            x1=max(0,int(k[0]-mw)); y1=max(0,int(k[1]-mh)); x2=min(W,int(k[2]+mw)); y2=min(H,int(k[3]+mh))
            crop=img[y1:y2,x1:x2][:,:,::-1]
            sp,prob,est=classify(crop,bwid,bhe)
            dets.append({'bbox':[float(k[0]),float(k[1]),float(k[2]),float(k[3])],'score':float(ks[di]),
                         'species':names[sp],'speciesProb':prob,'estW':est,'lo':est*math.exp(-q),'hi':est*math.exp(q),'accepted':prob>=th})
        used=[False]*len(gts); preds=[]
        for d in dets:
            best=-1; bi=-1
            for j,g in enumerate(gts):
                if used[j]: continue
                v=iou(d['bbox'],g[2:])
                if v>best: best=v; bi=j
            matched=best>=0.5
            if matched: used[bi]=True; gt=gts[bi]
            preds.append({**d,'matched':matched,'trueW':gt[1] if matched else None,'trueSpecies':names[gt[0]] if matched else None,'iou':float(best) if matched else None})
        for j,u in enumerate(used):
            if not u: pass
        true_mass=sum(g[1] for g in gts); pred_mass=sum(p['estW'] for p in preds)
        matched=[p for p in preds if p['matched']]; accepted=[p for p in matched if p['accepted']]
        valid_mass=sum(p['estW'] for p in accepted); matched_mass=sum(g[1] for j,g in enumerate(gts) if used[j])
        fp_mass=sum(p['estW'] for p in preds if not p['matched'] and p['accepted'])
        missed_mass=sum(g[1] for j,g in enumerate(gts) if not used[j])
        per_img.append({'img':Path(ip).name,'n_gt':len(gts),'n_det':len(dets),'n_matched':len(matched),'n_accepted':len(accepted),
            'true_mass_g':true_mass,'pred_mass_g':pred_mass,'rel_err':(pred_mass-true_mass)/true_mass if true_mass else None,
            'matched_mass_g':matched_mass,'valid_mass_g':valid_mass,'fp_mass_g':fp_mass,'missed_mass_g':missed_mass,
            'fishes':preds})
    n_gt=sum(p['n_gt'] for p in per_img); n_det=sum(p['n_det'] for p in per_img); n_matched=sum(p['n_matched'] for p in per_img)
    matched=[p for im in per_img for p in im['fishes'] if p['matched']]
    accepted=[p for p in matched if p['accepted']]
    sp_ok=sum(1 for p in matched if p['species']==p['trueSpecies']); acc_ok=sum(1 for p in accepted if p['species']==p['trueSpecies'])
    werr=[abs(p['estW']-p['trueW'])/p['trueW'] for p in matched]
    wmae=[abs(p['estW']-p['trueW']) for p in matched]
    cover=[abs(math.log(p['estW']/p['trueW']))<=q for p in matched]
    rels=[im['rel_err'] for im in per_img if im['rel_err'] is not None]
    total_true=sum(im['true_mass_g'] for im in per_img); total_pred=sum(im['pred_mass_g'] for im in per_img)
    total_match=sum(im['matched_mass_g'] for im in per_img); total_valid=sum(im['valid_mass_g'] for im in per_img)
    total_fp=sum(im['fp_mass_g'] for im in per_img); total_miss=sum(im['missed_mass_g'] for im in per_img)
    out={'conf':conf,'n_gt':n_gt,'n_det':n_det,'n_matched':n_matched,'recall':n_matched/n_gt if n_gt else None,'precision':n_matched/n_det if n_det else None,
        'species_top1_matched':sp_ok/len(matched) if matched else None,'accepted_n':len(accepted),'accepted_coverage_matched':len(accepted)/len(matched) if matched else None,
        'accepted_precision_matched':acc_ok/len(accepted) if accepted else None,
        'weight_mape_matched':float(np.mean(werr)) if werr else None,'weight_mae_matched_g':float(np.mean(wmae)) if wmae else None,
        'interval_output_matched':len(matched),'interval_covered_matched':int(sum(cover)),'interval_conditional_coverage':float(np.mean(cover)) if cover else None,
        'mass_detection_coverage':total_match/total_true if total_true else None,'mass_contribution_coverage':total_valid/total_true if total_true else None,
        'batch_mae_rel':float(np.mean(np.abs(rels))),'batch_p90_rel':float(np.percentile(np.abs(rels),90)),'batch_bias':float(np.mean(rels)),
        'total_true_g':total_true,'total_pred_g':total_pred,'total_fp_g':total_fp,'total_missed_g':total_miss,'n_batches':len(per_img),
        'note':'Actual detector+classifier+heads; no truth in inference. Per-image closed batches; matched metrics conditional on IoU>=0.5.'}
    fn=SITE/'validation'/f'fdwe-e2e-live-{SPLIT}-conf{str(conf).replace(".","")}.json'
    fn.write_text(json.dumps({'summary':out,'batches':per_img},ensure_ascii=False,indent=1),encoding='utf-8')
    print(json.dumps(out,indent=1)); return out
if __name__=='__main__':
    for c in [float(x) for x in sys.argv[1:]] or [0.25]:
        run(c)
