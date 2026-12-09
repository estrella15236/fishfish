"""External-source classification check on Smartbay/DIGI4ECO.

The Ifremer target head was trained on Ifremer only; Smartbay is an unseen
source. We also run a set of non-target fish through the 3-class head to
measure unknown false acceptance. Truth is used only for scoring.
"""
import json, glob, os, re
from pathlib import Path
from collections import defaultdict, Counter
import numpy as np, cv2, onnxruntime as ort
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
SB=Path('D:/fishfish/validation-data/smartbay/extracted/smartbay.v115i.yolov8')
names=['Aurelia_aurita','Belone_belone','Brachyura','Chelidonichthys_lucerna','Chelon_sp','Clupea_harengus','Conger_conger','Ctenolabrus_rupestris','Cyclopterus_lumpus','Dicentrarchus_labrax','Entelurus_aequoreus','Eutrigla_gurnardus','Fish','Gadidae','Hippocampus_guttulatus','Labridae','Labrus_bergylta','Labrus_mixtus','Lophius_piscatorius','Maja_brachydactyla','Merlangius_merlangus','Mullus_barbatus','Mullus_surmuletus','Mustelus_asterias','Parablennius_gattorugine','Phoca_vitulina','Platichthys_flesus','Pleuronectes_platessa','Pollachius_pollachius','Pomatoschistus_pictus','Raja_clavata','Raja_undulata','Scophthalmus_maximus','Scyliorhinus_canicula','Solea_solea','Spondyliosoma_cantharus','Squalus_acanthias','Squatina_squatina','Starfish','Symphodus_melops','Trachurus_trachurus','Trisopterus_luscus','Trisopterus_minutus','Trisopterus_sp','Zeugopterus_punctatus']
T=names.index('Trachurus_trachurus')
cls=ort.InferenceSession(str(SITE/'models/fishial-cls-v9.2-fp16.onnx'),providers=['CPUExecutionProvider']); cin=cls.get_inputs()[0].name
site_labels=json.load(open(SITE/'models/fishial-cls-v9.2-labels.json')); site_name_to_idx={v:int(k) for k,v in site_labels.items()}
T_SITE=site_name_to_idx['Trachurus trachurus']
head=json.loads((SITE/'validation'/'ifremer-heads.js').read_text(encoding='utf-8').split('=',1)[1].strip().rstrip(';'))
hc=np.array(head['speciesHead']['coef']); hb=np.array(head['speciesHead']['bias']); hth=float(head['acceptThreshold']); hclasses=head['classes']
def softmax(a):
    e=np.exp(a-a.max()); return e/e.sum()
def logits_for(crop):
    a=cv2.resize(crop,(224,224),interpolation=cv2.INTER_LINEAR).astype(np.float32)/255.0
    a=(a-np.array([0.485,0.456,0.406]))/np.array([0.229,0.224,0.225])
    return cls.run(None,{cin:a.transpose(2,0,1)[None].astype(np.float32)})[0][0].astype(np.float64)
def target_head(logits):
    z=hc@logits+hb; p=softmax(z); i=int(np.argmax(p)); return i,float(p[i])
def original(logits):
    p=softmax(logits); i=int(np.argmax(p)); top5=[int(j) for j in np.argsort(-p)[:5]]
    return i,float(p[i]),top5
# collect boxes
target=[]; unknown=[]
unk_classes=['Dicentrarchus_labrax','Eutrigla_gurnardus','Merlangius_merangus','Merlangius_merlangus','Platichthys_flesus','Pleuronectes_platessa','Solea_solea','Scophthalmus_maximus','Clupea_harengus','Trisopterus_minutus','Trisopterus_luscus','Trisopterus_sp','Pollachius_pollachius','Chelon_sp','Mullus_barbatus','Scyliorhinus_canicula','Squalus_acanthias','Gadidae','Labrus_bergylta']
unk_idx={names.index(x) for x in unk_classes if x in names}
for lf in sorted(glob.glob(str(SB/'test/labels/*.txt'))):
    imgp=SB/'test/images'/(Path(lf).stem+'.jpg')
    if not imgp.exists(): imgp=SB/'test/images'/(Path(lf).stem+'.png')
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
        rec={'file':Path(lf).stem,'source':re.split(r'[_.]',Path(lf).stem)[0],'true_class':names[c],'box':[x1,y1,x2,y2]}
        if c==T: target.append(rec)
        elif c in unk_idx and len([u for u in unknown if u['true_class']==names[c]])<30: unknown.append(rec)
print('target boxes',len(target),'unknown boxes',len(unknown),'sources',Counter(r['source'] for r in target))
def eval_set(items,is_target):
    rows=[]; by_src=defaultdict(lambda:[0,0,0,0]); by_cls=defaultdict(lambda:[0,0,0,0])
    for r in items:
        imgp=SB/'test/images'/(r['file']+'.jpg')
        if not imgp.exists(): imgp=SB/'test/images'/(r['file']+'.png')
        img=cv2.imread(str(imgp)); x1,y1,x2,y2=r['box']; crop=img[y1:y2,x1:x2][:,:,::-1]
        lg=logits_for(crop)
        oi,op,ot5=original(lg); ti,tp=target_head(lg)
        accepted=tp>=hth
        if is_target:
            ok_orig=oi==T_SITE; ok_top5=T_SITE in ot5; ok_head=ti==0; ok_acc=accepted and ti==0
        else:
            ok_orig=False; ok_top5=False; ok_head=False; ok_acc=False  # any confirm is a false acceptance
        rows.append({**r,'orig_top1':site_labels[str(oi)],'orig_prob':op,'orig_top1_is_target':ok_orig,'orig_top5_has_target':ok_top5,
                     'target_head':hclasses[ti],'target_prob':tp,'target_accepted':accepted,'correct_head':ok_head})
        k=r['source'] if is_target else r['true_class']
        d=by_src if is_target else by_cls
        d[k][0]+=1; d[k][1]+=int(ok_orig); d[k][2]+=int(ok_head); d[k][3]+=int(accepted)
    n=len(items)
    return {'n':n,'orig_top1_target':sum(1 for x in rows if x['orig_top1_is_target']),'orig_top5_target':sum(1 for x in rows if x['orig_top5_has_target']),
            'head_top1_target':sum(1 for x in rows if x['correct_head']),'head_accepted':sum(1 for x in rows if x['target_accepted']),
            'head_accepted_correct':sum(1 for x in rows if x['target_accepted'] and x['correct_head']),
            'by_group':{k:{'n':v[0],'orig_top1':v[1],'head_top1':v[2],'head_accepted':v[3]} for k,v in sorted((by_src if is_target else by_cls).items())},
            'rows':rows}
te=eval_set(target,True); ue=eval_set(unknown,False)
out={'source':'Smartbay/DIGI4ECO v115i test split, CC BY 4.0, MD5 4fe57259298db187f4a46d1719a8e68f',
 'target':te,'unknown':ue,
 'summary':{'target_n':te['n'],'target_orig_top1':te['orig_top1_target'],'target_head_top1':te['head_top1_target'],'target_head_accepted':te['head_accepted'],'target_head_precision_on_accepted':te['head_accepted_correct']/te['head_accepted'] if te['head_accepted'] else None,
            'target_head_coverage':te['head_accepted']/te['n'] if te['n'] else None,
            'unknown_n':ue['n'],'unknown_confirmed':ue['head_accepted'],'unknown_false_accept_rate':ue['head_accepted']/ue['n'] if ue['n'] else None,
            'unknown_raw_target_top1':ue['orig_top1_target']},
 'note':'External source for the Ifremer target head. Truth only scoring. Smartbay labels are mixed-source and may contain noise.'}
(SITE/'validation'/'smartbay-classification-external.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
print(json.dumps(out['summary'],indent=1))
print('target by source',json.dumps(te['by_group'],indent=1))
print('unknown by class',json.dumps(ue['by_group'],indent=1)[:2000])
