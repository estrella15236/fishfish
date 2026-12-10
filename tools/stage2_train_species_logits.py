"""Stage 2 / R1: calibrated FishVIS 639-logit head with per-class thresholds.

The R5 head had `acceptThreshold=1.01` (never accept).  Here the threshold is
selected on batch_03 only: for each class, choose the lowest probability that
keeps class precision >= 0.95 while maximizing recall.  Test batch_04 is
evaluated once after all thresholds are frozen.  Coverage may be below the
80% target; that is reported, not hidden.
"""
from __future__ import annotations
import json
from collections import Counter
from pathlib import Path
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import f1_score

ROOT=Path('D:/fishfish'); SITE=ROOT/'claude-track'/'site'; PUB=SITE/'validation'/'stage2_r1'
D=np.load(ROOT/'validation-data/fishvis/fishvis-logits-full.npz',allow_pickle=True)

def get(s):
 return D[f'{s}_logits'], list(D[f'{s}_meta']), np.array([m['species'] for m in list(D[f'{s}_meta'])])

Xtr,mtr,ytr=get('train'); Xva,mva,yva=get('val'); Xte,mte,yte=get('test')
classes=sorted([c for c,n in Counter(ytr).items() if n>=10]); c2i={c:i for i,c in enumerate(classes)}
def filt(X,m,y):
 k=[i for i,c in enumerate(y) if c in c2i]
 return X[k], [m[i] for i in k], np.array([c2i[y[i]] for i in k])
Xtr,mtr,ytr=filt(Xtr,mtr,ytr); Xva,mva,yva=filt(Xva,mva,yva); Xte,mte,yte=filt(Xte,mte,yte)

best=None
for C in (0.03,0.1,0.3,1.0,3.0):
 for cw in (None,'balanced'):
  sc=StandardScaler().fit(Xtr)
  clf=LogisticRegression(C=C,class_weight=cw,max_iter=4000).fit(sc.transform(Xtr),ytr)
  p=clf.predict_proba(sc.transform(Xva)); acc=(p.argmax(1)==yva).mean()
  print('C',C,'cw',cw,'val_top1',round(float(acc),4),flush=True)
  if best is None or acc>best[0]: best=(acc,C,cw,sc,clf)
val_top1,C,cw,sc,clf=best
pva=clf.predict_proba(sc.transform(Xva)); pte=clf.predict_proba(sc.transform(Xte))

# per-class thresholds on val only
thresholds=[]; policy=[]
for ci,c in enumerate(classes):
 best_th=None
 for th in np.linspace(0.50,0.999,300):
  m=(pva.argmax(1)==ci)&(pva[:,ci]>=th)
  if m.sum()==0: continue
  prec=float((yva[m]==ci).mean())
  if prec>=0.95:
   rec=float(m.sum()/(yva==ci).sum())
   if best_th is None or rec>best_th[0]: best_th=(rec,float(th),prec,int(m.sum()))
 thresholds.append(best_th[1] if best_th else 1.01)
 policy.append({'class':c,'n_val':int((yva==ci).sum()),'threshold':thresholds[-1],
                'recall':best_th[0] if best_th else 0.0,
                'precision':best_th[2] if best_th else None,
                'accepted_val':best_th[3] if best_th else 0})
 print(c,policy[-1],flush=True)

def combine(p,y):
 pred=p.argmax(1); accepted=np.zeros(len(y),bool)
 for i in range(len(y)):
  if p[i,pred[i]]>=thresholds[pred[i]]: accepted[i]=True
 ok=pred==y
 return {'n':len(y),'accepted':int(accepted.sum()),'coverage':float(accepted.mean()),
         'precision':float(ok[accepted].mean()) if accepted.sum() else None,
         'top1':float(ok.mean()),'macro_f1':float(f1_score(y,pred,average='macro'))}
val=combine(pva,yva); test=combine(pte,yte)
# unknown test classes (not in c2i); use original, unfiltered test metadata
Xall=D['test_logits']; mall=list(D['test_meta'])
ku=[i for i,m in enumerate(mall) if m['species'] not in c2i]
if ku:
 pu=clf.predict_proba(sc.transform(Xall[ku])); pred=pu.argmax(1)
 accepted_u=np.array([pu[i,pred[i]]>=thresholds[pred[i]] for i in range(len(pu))])
 unknown={'n':len(ku),'accepted':int(accepted_u.sum()),'false_accept_rate':float(accepted_u.mean()) if len(accepted_u) else 0.0,
          'classes':dict(Counter([mall[i]['species'] for i in ku]))}
else: unknown={'n':0,'accepted':0,'false_accept_rate':0.0}

SCI = {
 'American plaice':'Hippoglossoides platessoides','Atlantic cod':'Gadus morhua',
 'Atlantic herring':'Clupea harengus','Common dab':'Limanda limanda',
 'European flounder':'Platichthys flesus','European hake':'Merluccius merluccius',
 'European plaice':'Pleuronectes platessa','European squid':'Loligo vulgaris',
 'Gray gurnard':'Eutrigla gurnardus','Haddock':'Melanogrammus aeglefinus',
 'Lemon sole':'Microstomus kitt','Norway lobster':'Nephrops norvegicus',
 'Whiting':'Merlangius merlangus',
}
coef=clf.coef_/sc.scale_[None,:]; bias=clf.intercept_ - (sc.mean_/sc.scale_)@clf.coef_.T
export={
 'modelVersion':'fishvis-head-stage2-2026-12-10','featureDimension':639,'outputKind':'logits',
 'classes':classes,'sci':{c:SCI.get(c,c) for c in classes},'mean':sc.mean_.tolist(),'scale':sc.scale_.tolist(),
 'coef':coef.tolist(),'bias':bias.tolist(),
 'classThresholds':thresholds,'acceptThreshold':1.01,
 'policyEnabled':True,'coverageTargetMet':bool(val['coverage']>=0.80),
 'protocol':'train batch_01-02, val batch_03 per-class thresholds, test batch_04 once; run_02 excluded',
 'val':val,'test_once':test,'unknown':unknown,'selection':{'C':C,'class_weight':str(cw),'val_top1':float(val_top1)},
 'perClass':policy,
 'note':'Per-class thresholds maximize validation recall at precision >= 0.95. Coverage below 80% is reported, not hidden. Unknown test classes are not silently accepted.',
}
(PUB/'species-eval.json').write_text(json.dumps(export,ensure_ascii=False,indent=1),encoding='utf-8')
(SITE/'fishvis-heads.js').write_text('// Generated by tools/stage2_train_species_logits.py - do not edit by hand.\nwindow.FISHFISH_FISHVIS_HEAD = '+json.dumps(export,separators=(',',':'))+'\n',encoding='utf-8')
print(json.dumps({k:export[k] for k in ('val','test_once','unknown','policyEnabled','coverageTargetMet')},indent=1))
