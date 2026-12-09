"""Tracking ablation on the Ifremer 60-70 s clip.

A: GT boxes -> current tracker (no GT IDs), score=1
B: scene detections -> current tracker
C: identical scene detections -> supervision ByteTrack
Self-check: GT boxes + GT IDs as predictions -> metrics must be perfect.

Metrics: IDF1/IDP/IDR, MOTA, IDSW, Frag, HOTA/DetA/AssA (alpha 0.5:0.95),
GT-track fragmentation and predicted-ID/GT-ID multiplicity. Offline only.
"""
import json, csv, math
from pathlib import Path
from collections import defaultdict, Counter
import numpy as np
from scipy.optimize import linear_sum_assignment
import supervision as sv
from trackers import ByteTrackTracker
ROOT=Path('D:/fishfish/claude-track')
scene=json.load(open(ROOT/'site'/'assets'/'demo-videos'/'ifremer-scene.json',encoding='utf-8'))
with open(ROOT/'site'/'assets'/'demo-videos'/'ifremer-trawl-labels-60-70s.csv',encoding='utf-8') as f:
    rows=list(csv.DictReader(f.read().splitlines()))
gt=defaultdict(list)
for r in rows:
    try:
        t=float(r['time_s(shifted)']); x1,y1,x2,y2=[float(r[k]) for k in ('x1','y1','x2','y2')]
        gt[r['# 1: Detection or Track-id']].append((t,x1,y1,x2,y2))
    except Exception: continue
for k in gt: gt[k].sort()
frame_times=[float(fr['t']) for fr in scene['frames']]
def gt_at(t):
    out=[]
    for tid,arr in gt.items():
        b=min(arr,key=lambda z:abs(z[0]-t))
        if abs(b[0]-t)<=0.11: out.append((tid,b[1],b[2],b[3],b[4]))
    return out
def iou(a,b):
    x1=max(a[0],b[0]); y1=max(a[1],b[1]); x2=min(a[2],b[2]); y2=min(a[3],b[3])
    inter=max(0,x2-x1)*max(0,y2-y1); ua=(a[2]-a[0])*(a[3]-a[1]); ub=(b[2]-b[0])*(b[3]-b[1])
    return inter/(ua+ub-inter+1e-9)
def match_frame(gts,preds,thr=0.5):
    if not gts or not preds: return []
    cost=np.ones((len(gts),len(preds)))
    for i,g in enumerate(gts):
        for j,p in enumerate(preds): cost[i,j]=1-iou(g[1:5],p[1:5])
    ri,ci=linear_sum_assignment(cost)
    return [(i,j) for i,j in zip(ri,ci) if cost[i,j]<=1-thr]
def current_tracker(det_frames):
    tracks=[]; next_id=1; out=[]
    def near(a,b):
        if iou(a,b)>=0.2: return True
        ca=[(a[0]+a[2])/2,(a[1]+a[3])/2]; cb=[(b[0]+b[2])/2,(b[1]+b[3])/2]
        d=math.hypot(ca[0]-cb[0],ca[1]-cb[1]); diag=math.hypot(a[2]-a[0],a[3]-a[1])
        ar=((a[2]-a[0])*(a[3]-a[1]))/max(1e-9,(b[2]-b[0])*(b[3]-b[1]))
        return d<0.55*diag and 0.4<ar<2.5
    for fi,dets in enumerate(det_frames):
        used=set(); fr=[]
        for d in sorted(dets,key=lambda z:-z[5]):
            box=d[1:5]
            tr=next((t for t in tracks if fi-t['last']<=2 and t['id'] not in used and near(t['box'],box)),None)
            if tr is None:
                tr={'id':next_id,'last':fi,'box':box}; tracks.append(tr); next_id+=1
            used.add(tr['id']); tr['last']=fi; tr['box']=box
            fr.append((tr['id'],*box,d[5]))
        out.append(fr)
    return out
def byte_tracker(det_frames):
    tracker=ByteTrackTracker(lost_track_buffer=30,frame_rate=10,track_activation_threshold=0.25,minimum_consecutive_frames=1,minimum_iou_threshold=0.1,high_conf_det_threshold=0.5)
    out=[]
    for dets in det_frames:
        if dets:
            xyxy=np.array([[d[1],d[2],d[3],d[4]] for d in dets],dtype=np.float32)
            conf=np.array([d[5] for d in dets],dtype=np.float32)
            cid=np.zeros(len(dets),dtype=int)
            ds=sv.Detections(xyxy=xyxy,confidence=conf,class_id=cid)
            tr=tracker.update(ds, timestamp=float(len(out))/10.0)
            fr=[]
            for i in range(len(tr)):
                tid=tr.tracker_id[i] if tr.tracker_id is not None else None
                if tid is None: continue
                b=tr.xyxy[i]; fr.append((int(tid),float(b[0]),float(b[1]),float(b[2]),float(b[3]),float(tr.confidence[i]) if tr.confidence is not None else 1.0))
            out.append(fr)
        else:
            empty=sv.Detections(xyxy=np.empty((0,4),dtype=np.float32),confidence=np.empty(0,dtype=np.float32),class_id=np.empty(0,dtype=int)); tracker.update(empty, timestamp=float(len(out))/10.0); out.append([])
    return out
def evaluate(pred_frames,gt_frames):
    # per-alpha HOTA, plus alpha=0.5 counts for IDF1/MOTA
    hotas=[]; detas=[]; assas=[]
    for alpha in np.arange(0.5,0.96,0.05):
        tp=fp=fn=0; pair_tp=Counter(); pair_frames=defaultdict(set); gt_frameset=defaultdict(set); pr_frameset=defaultdict(set)
        for fi,(g,p) in enumerate(zip(gt_frames,pred_frames)):
            for gid,*_ in g: gt_frameset[gid].add(fi)
            for pid,*_ in p: pr_frameset[pid].add(fi)
            m=match_frame(g,p,alpha)
            matched_g={i for i,j in m}; matched_p={j for i,j in m}
            tp+=len(m); fp+=len(p)-len(matched_p); fn+=len(g)-len(matched_g)
            for i,j in m:
                gid=g[i][0]; pid=p[j][0]; pair_tp[(gid,pid)]+=1; pair_frames[(gid,pid)].add(fi)
        detA=tp/(tp+fp+fn) if tp+fp+fn else 0
        ass=[]
        for (gid,pid),tpa in pair_tp.items():
            # GT frames not matched to this pred
            fna=len(gt_frameset[gid]-pair_frames[(gid,pid)])
            fpa=len(pr_frameset[pid]-pair_frames[(gid,pid)])
            ass.append(tpa/(tpa+fna+fpa))
        assA=float(np.mean(ass)) if ass else 0
        hotas.append(math.sqrt(detA*assA)); detas.append(detA); assas.append(assA)
        if abs(alpha-0.5)<1e-9:
            tp50,fp50,fn50=tp,fp,fn; pair_tp50=pair_tp
    # IDF1 at alpha 0.5
    pids=sorted({pid for fr in pred_frames for pid,*_ in fr}); gids=sorted({gid for fr in gt_frames for gid,*_ in fr})
    C=np.zeros((len(pids),len(gids)))
    for (gid,pid),c in pair_tp50.items(): C[pids.index(pid),gids.index(gid)]=c
    ri,ci=linear_sum_assignment(-C); idtp=sum(C[i,j] for i,j in zip(ri,ci))
    idfp=sum(len(fr) for fr in pred_frames)-idtp; idfn=sum(len(fr) for fr in gt_frames)-idtp
    idf1=2*idtp/(2*idtp+idfp+idfn) if 2*idtp+idfp+idfn else 0; idp=idtp/(idtp+idfp) if idtp+idfp else 0; idr=idtp/(idtp+idfn) if idtp+idfn else 0
    # ID switches / frag
    seq=defaultdict(list)
    for fi,(g,p) in enumerate(zip(gt_frames,pred_frames)):
        for i,j in match_frame(g,p,0.5): seq[g[i][0]].append((fi,p[j][0]))
    idsw=0; frag=0; frag_ids=[]
    for gid,s in seq.items():
        ids=[]
        for _,pid in s:
            if not ids or ids[-1]!=pid: ids.append(pid)
        idsw+=max(0,len(ids)-1); frag+=max(0,len(ids)-1); frag_ids.append(len(set(ids)))
    mota=1-((fn50+fp50+idsw)/sum(len(fr) for fr in gt_frames)) if gt_frames else None
    # multiplicity
    gid_to_pids=defaultdict(set); pid_to_gids=defaultdict(set)
    for (gid,pid),c in pair_tp50.items():
        if c>0: gid_to_pids[gid].add(pid); pid_to_gids[pid].add(gid)
    matched_gids={gid for gid,_ in pair_tp50.keys()}; matched_pids={pid for _,pid in pair_tp50.keys()}
    return {'HOTA':float(np.mean(hotas)),'DetA':float(np.mean(detas)),'AssA':float(np.mean(assas)),
            'gt_ids_matched':len(matched_gids),'gt_ids_unmatched':len(gids)-len(matched_gids),'pred_ids_matched':len(matched_pids),'pred_ids_unmatched':len(pids)-len(matched_pids),
            'IDF1':idf1,'IDP':idp,'IDR':idr,'MOTA':mota,'IDSW':idsw,'Frag':frag,
            'gt_detections':sum(len(fr) for fr in gt_frames),'pred_detections':sum(len(fr) for fr in pred_frames),
            'matched_05':int(sum(pair_tp50.values())),'gt_ids':len(gids),'pred_ids':len(pids),
            'mean_pred_ids_per_matched_gt':float(np.mean([len(v) for v in gid_to_pids.values()])) if gid_to_pids else None,
            'gt_with_multiple_pred_ids':int(sum(1 for v in gid_to_pids.values() if len(v)>1)),
            'pred_ids_matched_to_multiple_gt':int(sum(1 for v in pid_to_gids.values() if len(v)>1))}
# build frames
gt_frames=[gt_at(t) for t in frame_times]
scene_frames=[]
for fr in scene['frames']:
    scene_frames.append([(f['trackId'],f['bbox'][0]*1920,f['bbox'][1]*1080,(f['bbox'][0]+f['bbox'][2])*1920,(f['bbox'][1]+f['bbox'][3])*1080,f['score']) for f in fr.get('fishes',[])])
# self-check
self_pred=[[(gid,*box,1.0) for gid,*box in fr] for fr in gt_frames]
self_eval=evaluate(self_pred,gt_frames)
# A: GT boxes -> current tracker
A=current_tracker([[(None,*box,1.0) for gid,*box in fr] for fr in gt_frames])
A_eval=evaluate(A,gt_frames)
# B: scene detections -> current tracker
B=current_tracker(scene_frames)
B_eval=evaluate(B,gt_frames)
# C: scene detections -> ByteTrack
C=byte_tracker(scene_frames)
C_eval=evaluate(C,gt_frames)
out={'protocol':'Ifremer 60-70s, 10 fps, 100 frames, GT nearest annotation <=0.11s, IoU>=0.5 Hungarian. A uses current IoU/center tracker with GT boxes (score=1); B uses the precomputed scene detections with the same tracker; C uses supervision ByteTrack on the identical scene detections. Self-check uses GT boxes+IDs as predictions.',
 'self_check':self_eval,'A_gt_boxes_current':A_eval,'B_scene_det_current':B_eval,'C_scene_det_bytetrack':C_eval,
 'note':'Offline diagnostic. C uses trackers 2.7.1 ByteTrackTracker (an implementation of ByteTrack), not the original FoundationVision repository; version recorded. A is the most important diagnostic: perfect boxes, current association.'}
(ROOT/'site'/'validation'/'ifremer-tracking-ablation.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
print(json.dumps(out,indent=1,ensure_ascii=False))
