import cv2, numpy as np, onnxruntime as ort, json, math
SITE='D:/fishfish/claude-track/site'; VID='D:/fishfish/validation-data/griidc/griidc-15-30s-5fps.mp4'
ROI=(317,80,1505,1034); PX_MM=4.167
det=ort.InferenceSession(SITE+'/models/fishial-det-fp16.onnx',providers=['CPUExecutionProvider']); din=det.get_inputs()[0].name
seg=ort.InferenceSession(SITE+'/models/fishial-seg-fp16.onnx',providers=['CPUExecutionProvider']); sin=seg.get_inputs()[0].name
cls=ort.InferenceSession(SITE+'/models/fishial-cls-v9.2-fp16.onnx',providers=['CPUExecutionProvider']); cin=cls.get_inputs()[0].name
labels=json.load(open(SITE+'/models/fishial-cls-v9.2-labels.json')); MEAN=[0.485,0.456,0.406]; STD=[0.229,0.224,0.225]
def letterbox(img,size=640):
    h,w=img.shape[:2]; r=min(size/w,size/h); nw,nh=int(round(w*r)),int(round(h*r)); dw,dh=(size-nw)//2,(size-nh)//2
    c=np.full((size,size,3),114,np.uint8); c[dh:dh+nh,dw:dw+nw]=cv2.resize(img,(nw,nh),interpolation=cv2.INTER_LINEAR); return c,(r,dw,dh)
def nms(boxes,scores,thr=.45,cap=80):
    order=np.argsort(-scores); keep=[]
    while order.size and len(keep)<cap:
        i=order[0]; keep.append(i)
        xx1=np.maximum(boxes[i,0],boxes[order[1:],0]); yy1=np.maximum(boxes[i,1],boxes[order[1:],1]); xx2=np.minimum(boxes[i,2],boxes[order[1:],2]); yy2=np.minimum(boxes[i,3],boxes[order[1:],3])
        inter=np.maximum(0,xx2-xx1)*np.maximum(0,yy2-yy1); ua=(boxes[i,2]-boxes[i,0])*(boxes[i,3]-boxes[i,1])+(boxes[order[1:],2]-boxes[order[1:],0])*(boxes[order[1:],3]-boxes[order[1:],1])-inter
        order=order[1:][inter/(ua+1e-9)<=thr]
    return np.array(keep,dtype=int)
def detect(img,conf=.15):
    lb,(r,dw,dh)=letterbox(img); x=lb[:,:,::-1].transpose(2,0,1).astype(np.float32)[None]/255.0
    o=det.run(None,{din:x})[0][0]; cx,cy,bw,bh,sc=o[0],o[1],o[2],o[3],o[4]
    b=np.stack([cx-bw/2,cy-bh/2,cx+bw/2,cy+bh/2],1); b[:,[0,2]]=(b[:,[0,2]]-dw)/r; b[:,[1,3]]=(b[:,[1,3]]-dh)/r
    m=sc>=conf; return b[m],sc[m]
def tiled(img,tiles=4,conf=.15):
    H,W=img.shape[:2]; bb=[]; ss=[]
    for iy in range(tiles):
        for ix in range(tiles):
            x0=int(ix*W/tiles); y0=int(iy*H/tiles); x1=int((ix+1)*W/tiles); y1=int((iy+1)*H/tiles); ov=.2
            x0=max(0,int(x0-ov*W/tiles)); y0=max(0,int(y0-ov*H/tiles)); x1=min(W,int(x1+ov*W/tiles)); y1=min(H,int(y1+ov*H/tiles))
            b,s=detect(img[y0:y1,x0:x1],conf); b[:,[0,2]]+=x0; b[:,[1,3]]+=y0; bb.append(b); ss.append(s)
    b=np.vstack(bb); s=np.concatenate(ss); k=nms(b,s,.45,80); b=b[k]; s=s[k]
    keep=[]
    for i,k in enumerate(b):
        cx=(k[0]+k[2])/2; cy=(k[1]+k[3])/2; w=k[2]-k[0]; h=k[3]-k[1]
        if ROI[0]<=cx<=ROI[2] and ROI[1]<=cy<=ROI[3] and 30<=w<=300 and 12<=h<=300: keep.append(i)
    return b[keep],s[keep]
def segment(img,box):
    H,W=img.shape[:2]; pad=round(.12*max(box[2]-box[0],box[3]-box[1])); x1=max(0,int(box[0]-pad)); y1=max(0,int(box[1]-pad)); x2=min(W,int(box[2]+pad)); y2=min(H,int(box[3]+pad))
    cw,ch=x2-x1,y2-y1
    if cw<8 or ch<8: return None
    a=cv2.resize(img[y1:y2,x1:x2],(416,416)).astype(np.float32)/255.0; a=(a-np.array(MEAN))/np.array(STD)
    logits=seg.run(None,{sin:a.transpose(2,0,1)[None].astype(np.float32)})[0][0,0]
    m=(logits>0).astype(np.uint8); m=cv2.resize(m,(cw,ch),interpolation=cv2.INTER_NEAREST)
    n,lab,stats,cent=cv2.connectedComponentsWithStats(m,8)
    if n<=1: return None
    idx=1+int(np.argmax(stats[1:,cv2.CC_STAT_AREA])); mm=(lab==idx).astype(np.uint8)
    cnts,_=cv2.findContours(mm,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE); c=max(cnts,key=cv2.contourArea); w,h=cv2.minAreaRect(c)[1]
    return {'len_px':max(w,h),'area':int(stats[idx,cv2.CC_STAT_AREA])}
def classify(img,box):
    H,W=img.shape[:2]; pad=round(.04*max(box[2]-box[0],box[3]-box[1])); x1=max(0,int(box[0]-pad)); y1=max(0,int(box[1]-pad)); x2=min(W,int(box[2]+pad)); y2=min(H,int(box[3]+pad))
    crop=img[y1:y2,x1:x2][:,:,::-1]
    if crop.size==0: return None
    a=cv2.resize(crop,(224,224)).astype(np.float32)/255.0; a=(a-np.array(MEAN))/np.array(STD)
    logits=cls.run(None,{cin:a.transpose(2,0,1)[None].astype(np.float32)})[0][0]; e=np.exp(logits-logits.max()); p=e/e.sum(); idx=np.argsort(-p)[:5]
    return [{'name':labels.get(str(int(i)),str(i)),'prob':float(p[i])} for i in idx]
def iou(a,b):
    x1=max(a[0],b[0]); y1=max(a[1],b[1]); x2=min(a[2],b[2]); y2=min(a[3],b[3]); inter=max(0,x2-x1)*max(0,y2-y1)
    ua=(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-inter; return inter/(ua+1e-9)
def near(a,b):
    if iou(a,b)>=.2: return True
    ca=[(a[0]+a[2])/2,(a[1]+a[3])/2]; cb=[(b[0]+b[2])/2,(b[1]+b[3])/2]; d=math.hypot(ca[0]-cb[0],ca[1]-cb[1]); diag=math.hypot(a[2]-a[0],a[3]-a[1]); ar=((a[2]-a[0])*(a[3]-a[1]))/max(1e-9,(b[2]-b[0])*(b[3]-b[1]))
    return d<.55*diag and .4<ar<2.5
cap=cv2.VideoCapture(VID); frames=[]; n=0
while True:
    ok,img=cap.read()
    if not ok: break
    if n%5==0:
        b,s=tiled(img); obs=[]
        for k,sc in zip(b,s): obs.append({'box':[float(v) for v in k],'score':float(sc),'seg':segment(img,k)})
        frames.append({'t':n/5.0,'img':img.copy(),'obs':obs})
    n+=1
cap.release(); print('frames',len(frames),'median dets',np.median([len(f['obs']) for f in frames]))
tracks=[]; nid=1
for fi,fr in enumerate(frames):
    used=set()
    for o in sorted(fr['obs'],key=lambda z:-z['score']):
        tr=next((t for t in tracks if fi-t['last']<=2 and t['id'] not in used and near(t['box'],o['box'])),None)
        if tr is None: tr={'id':nid,'last':fi,'box':o['box'],'first':fi,'obs':[]}; tracks.append(tr); nid+=1
        used.add(tr['id']); tr['last']=fi; tr['box']=o['box']; tr['obs'].append((fi,o))
res=[]
for tr in tracks:
    if len(tr['obs'])<2: continue
    cand=[(fi,o) for fi,o in tr['obs'] if o['seg']]
    if not cand: continue
    fi,o=max(cand,key=lambda z:z[1]['seg']['len_px']); img=frames[fi]['img']; sp=classify(img,o['box'])
    fl=o['seg']['len_px']*PX_MM/10.0; W=0.018*(fl**2.85) if 5<fl<100 else None
    res.append({'trackId':tr['id'],'frames':len(tr['obs']),'first':frames[tr['first']]['t'],'last':frames[tr['last']]['t'],'bestT':frames[fi]['t'],'box':o['box'],'score':o['score'],'FL_cm':fl,'weight_g':W,'species_top5':sp})
valid=[r for r in res if r['weight_g'] is not None]; pred=sum(r['weight_g'] for r in valid); ref=5473.6; refc=16; refmean=ref/refc
out={'video':VID,'n_analysis_frames':len(frames),'median_detections_per_frame':float(np.median([len(f['obs']) for f in frames])),'unique_tracks_ge2':len(res),'valid_weight_tracks':len(valid),'weight_output_rate':len(valid)/len(res) if res else None,'pred_total_g':pred,'reference_total_g':ref,'reference_count':refc,'reference_group_mean_g':refmean,'total_rel_error':(pred-ref)/ref if pred else None,'fixed_mean_x_median_count_g':refmean*float(np.median([len(f['obs']) for f in frames])),'fixed_mean_x_unique_tracks_g':refmean*len(res),'scale_mm_per_px':PX_MM,'lwr':{'species':'Coryphaena hippurus','a':0.018,'b':2.85,'length_type':'FL','source':'Gatt et al. 2015'},'tracks':res,'note':'1 fps analysis, 4x4 tiling, ROI filter; reference total from same-cohort group means, not individual weights, evaluation only. Count is closed tank inventory; unique tracks may fragment.'}
open(SITE+'/validation/griidc-analysis.json','w').write(json.dumps(out,ensure_ascii=False,indent=1))
print(json.dumps({k:v for k,v in out.items() if k!='tracks'},indent=1)); print('tracks',json.dumps(res[:5],indent=1))
