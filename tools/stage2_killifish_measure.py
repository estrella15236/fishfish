"""Stage 2 / R1: automatic Killifish pixel-length measurement + blind weight.

Pipeline per video:
  - sample 1 fps at 640x360
  - median background (fish moves; tank/gravel static)
  - absdiff + threshold + morphology
  - track one plausible fish component (area 80-2500, y<300, aspect 1.2-8)
  - Feret of the component, scaled to original pixels
Per individual: median over pre/post.
Training folds fit TL_mm = a * feret_px + b on TRAIN individuals only.
Prediction: LWR W = 0.01917 * TL_cm^2.401.
"""
from __future__ import annotations
import argparse, json, os, csv, math
from pathlib import Path
import numpy as np, cv2

ROOT=Path('D:/fishfish'); RAW=ROOT/'validation-data/killifish'; RUN=ROOT/'runs/stage2_r1'/'killifish'; PUB=ROOT/'claude-track/site/validation/stage2_r1'
VID=RAW/'videos'; PAIR=ROOT/'claude-track/site/validation/r5/killifish-pairing.json'
LWR_A=0.01917; LWR_B=2.401


def measure_video(path, step_sec=1.0):
    cap=cv2.VideoCapture(str(path)); fps=cap.get(cv2.CAP_PROP_FPS) or 30; n=int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); dur=n/fps
    idxs=[int(round(t*fps)) for t in np.arange(0,dur,step_sec)]
    frames=[]
    for i in idxs:
        cap.set(cv2.CAP_PROP_POS_FRAMES,i); ok,im=cap.read()
        if ok: frames.append(cv2.resize(im,(640,360)))
    cap.release()
    if len(frames)<5: return {'status':'no_frames','n':len(frames)}
    bg=np.median(np.stack(frames),axis=0).astype(np.uint8)
    dets=[]; last=None
    for k,im in enumerate(frames):
        d=cv2.absdiff(im,bg); g=cv2.cvtColor(d,cv2.COLOR_BGR2GRAY)
        _,th=cv2.threshold(g,22,255,cv2.THRESH_BINARY)
        th=cv2.morphologyEx(th,cv2.MORPH_OPEN,np.ones((3,3),np.uint8))
        th=cv2.morphologyEx(th,cv2.MORPH_CLOSE,np.ones((7,7),np.uint8))
        cnts,_=cv2.findContours(th,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        cands=[]
        for c in cnts:
            area=cv2.contourArea(c)
            if not (80<=area<=2500): continue
            x,y,w,h=cv2.boundingRect(c)
            if y<15 or y+h>300 or x<5 or x+w>635: continue
            asp=max(w,h)/max(1,min(w,h))
            if not (1.2<=asp<=8): continue
            pts=c.reshape(-1,2).astype(float)
            # Feret on contour points
            fer=0.0
            for i in range(0,len(pts),2):
                fer=max(fer,float(np.linalg.norm(pts-pts[i],axis=1).max()))
            if not (20<=fer<=180): continue
            cx,cy=x+w/2,y+h/2
            cands.append({'area':float(area),'bbox':[x,y,w,h],'feret':fer,'cx':cx,'cy':cy})
        if not cands: continue
        if last is not None:
            cands.sort(key=lambda z:(z['cx']-last[0])**2+(z['cy']-last[1])**2)
            pick=cands[0]
            if (pick['cx']-last[0])**2+(pick['cy']-last[1])**2>120**2:
                pick=max(cands,key=lambda z:z['area'])
        else:
            pick=max(cands,key=lambda z:z['area'])
        last=(pick['cx'],pick['cy'])
        dets.append({**pick,'t':k*step_sec})
    if not dets: return {'status':'no_detection','n':len(frames)}
    fers=np.array([d['feret'] for d in dets])*2.0  # 640x360 -> original 1280x720
    return {'status':'ok','n_frames':len(frames),'n_det':len(dets),'feret_median_px':float(np.median(fers)),
            'feret_iqr_px':[float(np.quantile(fers,.25)),float(np.quantile(fers,.75))],
            'feret_min_px':float(fers.min()),'feret_max_px':float(fers.max()),'detections':dets}


def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--pilot',action='store_true'); ap.add_argument('--all',action='store_true')
    args=ap.parse_args()
    pair=json.load(open(PAIR,encoding='utf-8')); lab={k.lower():v for k,v in pair['lab_table'].items()}
    vids=sorted(VID.glob('*.MP4'))
    if args.pilot:
        wanted={'amhp2','amko2','aphp12'}
        vids=[v for v in vids if any(v.name.upper().startswith(w.upper()) for w in wanted)]
    print('videos',len(vids),flush=True)
    out={}
    for v in vids:
        base=v.name.upper().replace('PRE.MP4','').replace('POST.MP4','').lower()
        if base not in lab: print('skip no label',v.name,flush=True); continue
        print('measure',v.name,flush=True)
        r=measure_video(v); r['individual']=base; r['video']=v.name
        out[v.name]=r
        print(v.name,r.get('status'),r.get('n_det'),r.get('feret_median_px'),flush=True)
    RUN.mkdir(parents=True,exist_ok=True)
    (RUN/'measurements.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
    # aggregate per individual
    inds={}
    for v,r in out.items():
        if r.get('status')!='ok': continue
        inds.setdefault(r['individual'],[]).append(r['feret_median_px'])
    agg={k:{'feret_px':float(np.median(v)),'videos':len(v),'tl_mm':float(np.mean(lab[k]['tl_mm'])),'weight_g':float(np.mean(lab[k]['weight_g']))} for k,v in inds.items() if k in lab}
    (RUN/'individual_feret.json').write_text(json.dumps(agg,ensure_ascii=False,indent=1),encoding='utf-8')
    print('individuals measured',len(agg)); print(json.dumps(agg,ensure_ascii=False,indent=1))


if __name__=='__main__': main()
