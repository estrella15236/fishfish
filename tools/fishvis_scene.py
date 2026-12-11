"""Run the site detector/classifier/tracker on the FishVIS 80-frame window.

Writes site/assets/demo-videos/fishvis-scene.json for the homepage and a
validation JSON. Official labels are reference-only (not model input).
"""
import json, math
from pathlib import Path
import numpy as np, cv2, onnxruntime as ort
import os
ROOT=Path(os.environ.get('FISHFISH_SITE_ROOT', Path(__file__).resolve().parents[1])); SITE=ROOT
BASE=Path(os.environ.get('FISHFISH_PUBLIC_EVIDENCE', SITE.parent.parent/'validation-data/public-evidence/fishfish-public-data-evidence/fishvis'))
ann=json.load(open(BASE/'window_original_annotations.json'))
labels=json.load(open(SITE/'models/fishial-cls-v9.2-labels.json'))
def _load_js(fname, var):
    t=(SITE/fname).read_text(encoding='utf-8'); i=t.index('=',t.index('window.'+var)); return json.JSONDecoder().raw_decode(t[i+1:].lstrip())[0]
HW=_load_js('fishvis-heads.js','FISHFISH_FISHVIS_HEAD')
COD=_load_js('fishvis-cod-rechecker.js','FISHFISH_COD_RECHECKER')
HCOEF=np.array(HW['coef'],np.float32); HBIAS=np.array(HW['bias'],np.float32)
HCLS=HW['classes']; HSCI=HW['sci']; HTHR=HW['classThresholds']
def head_from_logits(logits):
    z=HCOEF@logits+HBIAS; e=np.exp(z-z.max()); p=e/e.sum(); k=int(p.argmax()); common=HCLS[k]
    cp=None
    if common in ('Atlantic cod','Haddock'):
        zc=COD['bias']+np.dot(np.array(COD['coef'],np.float32),(logits-np.array(COD['mean'],np.float32))/np.array(COD['scale'],np.float32))
        cp=float(1/(1+np.exp(-zc)))
        if cp>=COD['threshold']:
            return {'name':'Gadus morhua','sci':'Gadus morhua','commonName':'Atlantic cod','prob':cp,'accepted':True,
                    'threshold':COD['threshold'],'modelVersion':COD['modelVersion'],'source':'fishvis_head+cod_rechecker','reason':'accepted_cod_rechecker'}
        if common=='Atlantic cod':
            return {'name':'Gadus morhua','sci':'Gadus morhua','commonName':'Atlantic cod','prob':cp,'accepted':False,
                    'threshold':COD['threshold'],'modelVersion':COD['modelVersion'],'source':'fishvis_head+cod_rechecker','reason':'rejected_cod_rechecker'}
    return {'name':HSCI.get(common,common),'sci':HSCI.get(common,common),'commonName':common,'prob':float(p[k]),
            'accepted':bool(p[k]>=HTHR[k]),'threshold':float(HTHR[k]),'modelVersion':HW['modelVersion'],
            'source':'fishvis_head','reason':'accepted_fishvis_head' if p[k]>=HTHR[k] else 'fishvis_below_threshold'}
det=ort.InferenceSession(str(SITE/'models/fishial-det-fp16.onnx'),providers=['CPUExecutionProvider']); din=det.get_inputs()[0].name
cls=ort.InferenceSession(str(SITE/'models/fishial-cls-v9.2-fp16.onnx'),providers=['CPUExecutionProvider']); cin=cls.get_inputs()[0].name
MEAN=[0.485,0.456,0.406]; STD=[0.229,0.224,0.225]
def letterbox(img,size=640):
    h,w=img.shape[:2]; r=min(size/w,size/h); nw,nh=int(round(w*r)),int(round(h*r)); dw,dh=(size-nw)//2,(size-nh)//2
    c=np.full((size,size,3),114,np.uint8); c[dh:dh+nh,dw:dw+nw]=cv2.resize(img,(nw,nh),interpolation=cv2.INTER_LINEAR); return c,(r,dw,dh)
def nms(boxes,scores,thr=.45,cap=30):
    order=np.argsort(-scores); keep=[]
    while order.size and len(keep)<cap:
        i=order[0]; keep.append(i)
        xx1=np.maximum(boxes[i,0],boxes[order[1:],0]); yy1=np.maximum(boxes[i,1],boxes[order[1:],1]); xx2=np.minimum(boxes[i,2],boxes[order[1:],2]); yy2=np.minimum(boxes[i,3],boxes[order[1:],3])
        inter=np.maximum(0,xx2-xx1)*np.maximum(0,yy2-yy1); ua=(boxes[i,2]-boxes[i,0])*(boxes[i,3]-boxes[i,1])+(boxes[order[1:],2]-boxes[order[1:],0])*(boxes[order[1:],3]-boxes[order[1:],1])-inter
        order=order[1:][inter/(ua+1e-9)<=thr]
    return np.array(keep,dtype=int)
def detect(img,conf=.25):
    lb,(r,dw,dh)=letterbox(img); x=lb[:,:,::-1].transpose(2,0,1).astype(np.float32)[None]/255.0
    o=det.run(None,{din:x})[0][0]; cx,cy,bw,bh,sc=o[0],o[1],o[2],o[3],o[4]
    b=np.stack([cx-bw/2,cy-bh/2,cx+bw/2,cy+bh/2],1); b[:,[0,2]]=(b[:,[0,2]]-dw)/r; b[:,[1,3]]=(b[:,[1,3]]-dh)/r
    m=sc>=conf; b=b[m]; s=sc[m]; k=nms(b,s,.45,30); return b[k],s[k]
def classify(img,box):
    H,W=img.shape[:2]; pad=round(.04*max(box[2]-box[0],box[3]-box[1])); x1=max(0,int(box[0]-pad)); y1=max(0,int(box[1]-pad)); x2=min(W,int(box[2]+pad)); y2=min(H,int(box[3]+pad))
    crop=img[y1:y2,x1:x2][:,:,::-1]
    if crop.size==0: return None
    a=cv2.resize(crop,(224,224)).astype(np.float32)/255.0; a=(a-np.array(MEAN))/np.array(STD)
    logits=cls.run(None,{cin:a.transpose(2,0,1)[None].astype(np.float32)})[0][0]; e=np.exp(logits-logits.max()); p=e/e.sum(); idx=np.argsort(-p)[:5]
    return [{'name':labels.get(str(int(i)),str(i)),'prob':float(p[i])} for i in idx], logits
def iou(a,b):
    x1=max(a[0],b[0]); y1=max(a[1],b[1]); x2=min(a[2],b[2]); y2=min(a[3],b[3]); inter=max(0,x2-x1)*max(0,y2-y1)
    ua=(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-inter; return inter/(ua+1e-9)
def near(a,b):
    if iou(a,b)>=.2: return True
    ca=[(a[0]+a[2])/2,(a[1]+a[3])/2]; cb=[(b[0]+b[2])/2,(b[1]+b[3])/2]; d=math.hypot(ca[0]-cb[0],ca[1]-cb[1]); diag=math.hypot(a[2]-a[0],a[3]-a[1]); ar=((a[2]-a[0])*(a[3]-a[1]))/max(1e-9,(b[2]-b[0])*(b[3]-b[1]))
    return d<.55*diag and .4<ar<2.5
frames=[]; refs={}
for fk in sorted(ann['original_frame_annotations'],key=int):
    img=cv2.imread(str(BASE/'frames'/f'{int(fk):06d}.jpg'))
    if img is None: continue
    b,s=detect(img); obs=[]
    for k,sc in zip(b,s): obs.append({'box':[float(v) for v in k],'score':float(sc)})
    ref=[]
    for o in ann['original_frame_annotations'][fk]:
        pts=np.array(o['polygon_points']); x1,y1=pts.min(0); x2,y2=pts.max(0)
        ref.append({'objectId':o['object_id'],'species':o['species'],'fao':o['fao_code'],'lengthMm':o['length_mm'],'full':o.get('full'),'label':o['label'],'bbox':[float(x1),float(y1),float(x2),float(y2)]})
    frames.append({'frame':int(fk),'t':(int(fk)-2532)/8.0,'img':img,'obs':obs,'ref':ref})
tracks=[]; nid=1
for fi,fr in enumerate(frames):
    used=set()
    for o in sorted(fr['obs'],key=lambda z:-z['score']):
        tr=next((t for t in tracks if fi-t['last']<=3 and t['id'] not in used and near(t['box'],o['box'])),None)
        if tr is None: tr={'id':nid,'last':fi,'box':o['box'],'first':fi,'obs':[]}; tracks.append(tr); nid+=1
        used.add(tr['id']); tr['last']=fi; tr['box']=o['box']; tr['obs'].append((fi,o))
res=[]; frame_out=[]
for tr in tracks:
    if len(tr['obs'])<2: continue
    fi,o=max(tr['obs'],key=lambda z:z[1]['score']); fr=frames[fi]; sp,logits=classify(fr['img'],o['box'])
    ht=head_from_logits(logits)
    # reference match at best frame
    ref=None; best=0
    for r in fr['ref']:
        v=iou(o['box'],r['bbox'])
        if v>best: best=v; ref=r
    res.append({'trackId':tr['id'],'frames':len(tr['obs']),'firstT':frames[tr['first']]['t'],'lastT':frames[tr['last']]['t'],'bestT':fr['t'],'box':o['box'],'score':o['score'],'speciesTop5':sp,'fishvisHead':ht,'refSpecies':ref['species'] if ref and best>=.5 else None,'refLengthMm':ref['lengthMm'] if ref and best>=.5 else None,'refIou':float(best) if ref and best>=.5 else None})
# frames for scene
for fr in frames:
    fishes=[]
    for tr in tracks:
        for fi,o in tr['obs']:
            if fi==frames.index(fr):
                fishes.append({'trackId':tr['id'],'bbox':o['box'],'score':o['score']}); break
    frame_out.append({'t':fr['t'],'fishes':fishes,'reference':fr['ref']})
scene={'fps':8,'duration':10,'name':'fishvis','generatedBy':'Fishial detector + tracker + FishVIS stage-2 target-domain head (639 logits); 80 original frames','classifier':'fishvis-head-stage2 on Fishial v9.2 raw logits + cod/haddock rechecker','headModelVersion':HW['modelVersion'],'frames':frame_out,'tracks':res,
 'referenceSummary':{'uniqueObjects':14,'species':8,'note':'Official FishVIS window labels; reference-only, not model input.'}}
(SITE/'assets'/'demo-videos'/'fishvis-scene.json').write_text(json.dumps(scene,ensure_ascii=False),encoding='utf-8')
(SITE/'validation'/'fishvis-scene-eval.json').write_text(json.dumps({'tracks':res,'n_frames':len(frames),'n_official_objects':14,'note':'Model boxes/tracks/classifier on the 80-frame FishVIS window; official labels used only for reference matching. No weight/scale truth.'},ensure_ascii=False,indent=1),encoding='utf-8')
print('frames',len(frames),'tracks',len(res),'model dets median',np.median([len(f['obs']) for f in frames]))
print('tracks sample',json.dumps(res[:5],indent=1))
