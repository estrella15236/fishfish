"""Choose a rejection threshold on Smartbay valid; evaluate once on test.

The Ifremer 3-class head was not trained on Smartbay. Smartbay valid is used
for threshold calibration only; Smartbay test is evaluated once. The goal is
to reduce unknown-species false acceptance while keeping target coverage.
"""
import json, glob, re
from pathlib import Path
from collections import defaultdict, Counter
import numpy as np, cv2, onnxruntime as ort
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
SB=Path('D:/fishfish/validation-data/smartbay/extracted/smartbay.v115i.yolov8')
names=['Aurelia_aurita','Belone_belone','Brachyura','Chelidonichthys_lucerna','Chelon_sp','Clupea_harengus','Conger_conger','Ctenolabrus_rupestris','Cyclopterus_lumpus','Dicentrarchus_labrax','Entelurus_aequoreus','Eutrigla_gurnardus','Fish','Gadidae','Hippocampus_guttulatus','Labridae','Labrus_bergylta','Labrus_mixtus','Lophius_piscatorius','Maja_brachydactyla','Merlangius_merlangus','Mullus_barbatus','Mullus_surmuletus','Mustelus_asterias','Parablennius_gattorugine','Phoca_vitulina','Platichthys_flesus','Pleuronectes_platessa','Pollachius_pollachius','Pomatoschistus_pictus','Raja_clavata','Raja_undulata','Scophthalmus_maximus','Scyliorhinus_canicula','Solea_solea','Spondyliosoma_cantharus','Squalus_acanthias','Squatina_squatina','Starfish','Symphodus_melops','Trachurus_trachurus','Trisopterus_luscus','Trisopterus_minutus','Trisopterus_sp','Zeugopterus_punctatus']
T=names.index('Trachurus_trachurus')
cls=ort.InferenceSession(str(SITE/'models/fishial-cls-v9.2-fp16.onnx'),providers=['CPUExecutionProvider']); cin=cls.get_inputs()[0].name
head=json.loads((SITE/'validation'/'ifremer-heads.js').read_text(encoding='utf-8').split('=',1)[1].strip().rstrip(';'))
hc=np.array(head['speciesHead']['coef']); hb=np.array(head['speciesHead']['bias'])
def softmax(a):
    e=np.exp(a-a.max()); return e/e.sum()
def logits_for(crop):
    a=cv2.resize(crop,(224,224),interpolation=cv2.INTER_LINEAR).astype(np.float32)/255.0
    a=(a-np.array([0.485,0.456,0.406]))/np.array([0.229,0.224,0.225])
    return cls.run(None,{cin:a.transpose(2,0,1)[None].astype(np.float32)})[0][0].astype(np.float64)
unk_classes=['Dicentrarchus_labrax','Eutrigla_gurnardus','Merlangius_merlangus','Platichthys_flesus','Pleuronectes_platessa','Solea_solea','Scophthalmus_maximus','Clupea_harengus','Trisopterus_minutus','Trisopterus_luscus','Trisopterus_sp','Pollachius_pollachius','Chelon_sp','Mullus_barbatus','Scyliorhinus_canicula','Squalus_acanthias','Gadidae','Labrus_bergylta']
unk_idx={names.index(x) for x in unk_classes}
def collect(split):
    target=[]; unknown=[]
    for lf in sorted(glob.glob(str(SB/split/'labels/*.txt'))):
        imgp=SB/split/'images'/(Path(lf).stem+'.jpg')
        if not imgp.exists(): imgp=SB/split/'images'/(Path(lf).stem+'.png')
        img=cv2.imread(str(imgp)); H,W=img.shape[:2]
        for line in open(lf):
            p=line.split()
            if len(p)<5: continue
            c=int(p[0]); cx,cy,w,h=map(float,p[1:5])
            x1=max(0,int((cx-w/2)*W)); y1=max(0,int((cy-h/2)*H)); x2=min(W,int((cx+w/2)*W)); y2=min(H,int((cy+h/2)*H))
            if x2-x1<16 or y2-y1<10: continue
            mw=(x2-x1)*0.04; mh=(y2-y1)*0.04
            x1=max(0,int(x1-mw)); y1=max(0,int(y1-mh)); x2=min(W,int(x2+mw)); y2=min(H,int(y2+mh))
            crop=img[y1:y2,x1:x2][:,:,::-1]
            if crop.size==0: continue
            if c==T: target.append(crop)
            elif c in unk_idx and len(unknown)<600: unknown.append(crop)
    return target,unknown
def probs_for(crops):
    out=[]
    for crop in crops:
        lg=logits_for(crop); z=hc@lg+hb; p=softmax(z); out.append(p)
    return np.array(out) if out else np.zeros((0,3))
va_t,va_u=collect('valid'); te_t,te_u=collect('test')
print('counts valid',len(va_t),len(va_u),'test',len(te_t),len(te_u))
# The head was trained on Ifremer; Smartbay train is also external. Use valid for calibration (as requested), test for final.
vp_t=probs_for(va_t); vp_u=probs_for(va_u)
rows=[]
for th in np.linspace(0.5,0.995,100):
    t_acc=(vp_t.max(1)>=th); u_acc=(vp_u.max(1)>=th)
    cov=float(t_acc.mean()) if len(vp_t) else None
    prec=float((vp_t.argmax(1)[t_acc]==0).mean()) if t_acc.sum() else None
    far=float(u_acc.mean()) if len(vp_u) else None
    rows.append({'threshold':float(th),'target_coverage':cov,'target_precision':prec,'unknown_false_accept':far})
eligible=[r for r in rows if r['unknown_false_accept'] is not None and r['unknown_false_accept']<=0.05 and r['target_coverage'] is not None]
sel=max(eligible,key=lambda r:r['target_coverage']) if eligible else min(rows,key=lambda r:r['unknown_false_accept'])
print('selected',sel)
# apply to test
te_rows=json.load(open(SITE/'validation'/'smartbay-classification-external.json',encoding='utf-8'))
test_t=te_rows['target']['rows']; test_u=te_rows['unknown']['rows']
def apply(rows,is_target):
    acc=[r for r in rows if r['target_prob']>=sel['threshold']]
    if is_target:
        correct=sum(1 for r in acc if r['target_head']=='trachurus_trachurus')
        return {'n':len(rows),'accepted':len(acc),'coverage':len(acc)/len(rows) if rows else None,'precision_on_accepted':correct/len(acc) if acc else None,'top1':sum(1 for r in rows if r['target_head']=='trachurus_trachurus')/len(rows) if rows else None}
    return {'n':len(rows),'accepted':len(acc),'false_accept_rate':len(acc)/len(rows) if rows else None}
test_t_sum=apply(test_t,True); test_u_sum=apply(test_u,False)
print('TEST target',test_t_sum,'unknown',test_u_sum)
out={'protocol':'Ifremer 3-class head; Smartbay valid used only to select a max-probability rejection threshold (unknown FAR<=0.05, max target coverage); Smartbay test evaluated once. Head was trained on Ifremer only; Smartbay is an external source.',
 'valid_counts':{'target':len(va_t),'unknown':len(va_u)},'test_counts':{'target':len(te_t),'unknown':len(te_u)},
 'curve':rows,'selected':sel,'test':{'target':test_t_sum,'unknown':test_u_sum},
 'note':'Unknown false acceptance is measured on non-target fish classes; a 3-class softmax always outputs one of three, so rejection is essential.'}
(SITE/'validation'/'smartbay-rejection-calibration.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
