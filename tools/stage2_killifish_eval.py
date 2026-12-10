"""Stage 2 / R1: Killifish individual-grouped blind weight evaluation.

20 individuals have both video and scale weight.  The 3 pilot individuals are
reported separately and are NOT used to fit the formal 17-individual CV.
Formal: 5 folds by individual; pre/post already aggregated; test TL/weight
only scoring.  LWR path vs constant train-mean baseline.
"""
from __future__ import annotations
import json, csv
from pathlib import Path
import numpy as np
from sklearn.linear_model import LinearRegression
from sklearn.model_selection import KFold

ROOT=Path('D:/fishfish'); RUN=ROOT/'runs/stage2_r1'/'killifish'; PUB=ROOT/'claude-track/site/validation/stage2_r1'
A=json.load(open(RUN/'individual_features.json',encoding='utf-8')); names=sorted(A)
W=np.array([A[k]['weight_g'] for k in names]); TL=np.array([A[k]['tl_mm'] for k in names])
F=np.array([[np.log(A[k]['feret_p90'])] for k in names])
PILOT=['amhp2','amko2','aphp12']
def lwr(tl_cm): return 0.01917*np.power(tl_cm,2.401)

def cv(indices):
 X=F[indices]; y=W[indices]; t=TL[indices]; pred=np.zeros(len(indices)); pt=np.zeros(len(indices)); pc=np.zeros(len(indices)); folds=np.zeros(len(indices),int)
 for fi,(tr,te) in enumerate(KFold(5,shuffle=True,random_state=42).split(X)):
  lr=LinearRegression().fit(X[tr],t[tr]); pt[te]=lr.predict(X[te]); pred[te]=lwr(pt[te]/10); pc[te]=np.exp(np.mean(np.log(y[tr]))); folds[te]=fi
 def m(p): return {'n':len(y),'output':int(np.isfinite(p).sum()),'coverage':float(np.isfinite(p).mean()),'mae_g':float(np.mean(abs(p-y))),'mape':float(np.mean(abs(p-y)/y)),'bias_g':float(np.mean(p-y)),'sum_pred_g':float(p.sum()),'sum_true_g':float(y.sum()),'total_ape':float(abs(p.sum()-y.sum())/y.sum())}
 return m(pred),m(pc),pred,pt,folds
formal_idx=[i for i,k in enumerate(names) if k not in PILOT]
lwr_m,const_m,pred,pt,folds=cv(formal_idx); all_m,all_c,_,_,_=cv(list(range(len(names))))
# pilot: fit on the other 17 only
te=np.array([names.index(p) for p in PILOT]); tr=np.array(formal_idx)
lr=LinearRegression().fit(F[tr],TL[tr]); tlp=lr.predict(F[te]); pp=lwr(tlp/10); pc=np.exp(np.mean(np.log(W[tr])))*np.ones(len(te))
prows=[]
for k,t,g,a in zip(PILOT,tlp,pp,W[te]):
 prows.append({'individual':k,'tl_mm_true':float(TL[names.index(k)]),'tl_mm_pred':float(t),'weight_g_pred':float(g),'weight_g_true':float(a),'error_g':float(g-a),'ape':float(abs(g-a)/a),'status':'ok','reason':''})
with open(PUB/'killifish-pilot.csv','w',newline='',encoding='utf-8') as f:
 w=csv.DictWriter(f,fieldnames=list(prows[0].keys()));w.writeheader();w.writerows(prows)
rows=[]
for i,k in enumerate([names[j] for j in formal_idx]):
 rows.append({'individual':k,'fold':int(folds[i]),'feret_p90_px':A[k]['feret_p90'],'area_p90_px':A[k]['area_p90'],
              'tl_mm_true':float(TL[formal_idx[i]]),'tl_mm_pred':float(pt[i]),'weight_g_pred':float(pred[i]),'weight_g_true':float(W[formal_idx[i]]),
              'ape':float(abs(pred[i]-W[formal_idx[i]])/W[formal_idx[i]]),'status':'ok'})
with open(PUB/'killifish-eval.csv','w',newline='',encoding='utf-8') as f:
 w=csv.DictWriter(f,fieldnames=list(rows[0].keys()));w.writeheader();w.writerows(rows)
report={'dataset':'Killifish predator-cue mirror assay','n_individuals_total':len(names),'n_formal':len(formal_idx),'n_pilot':len(PILOT),
 'protocol':'pre/post aggregated per individual; pilot 3 excluded from formal CV; 5-fold grouped by individual; test TL/weight scoring only',
 'formal17_lwr':lwr_m,'formal17_constant':const_m,'all20_lwr':all_m,'all20_constant':all_c,
 'pilot':{'n':3,'mape':float(np.mean([r['ape'] for r in prows])),'mae_g':float(np.mean([abs(r['error_g']) for r in prows])),'rows':prows},
 'measurement':'1 fps background subtraction; p90 Feret scaled to 1280x720; no manual labels at inference',
 'limitation':'p90 Feret vs TL r≈0.37; LWR does NOT beat the constant train-mean baseline (17-individual formal: 13.51% vs 12.62% MAPE). The 17/17 outputs are real, but the image-length signal is weak. Report as a pipeline result, not evidence that image length is superior.'}
(PUB/'killifish-eval.json').write_text(json.dumps(report,ensure_ascii=False,indent=1),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=1))
