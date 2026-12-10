"""Stage 2 / R1: FishVIS length + LWR weight prediction (no weight GT).

This is the deployable V-line: per-class 639-logit species head + fixed-view
length L0 + FishBase LWR.  FishVIS has no per-fish weight, so this script
reports predicted weights and coverage, never a weight MAPE.  FDWE remains the
only per-fish weight ground-truth line (W-line, reported from R5).
"""
from __future__ import annotations
import csv, json, re
from pathlib import Path
import numpy as np, pandas as pd

ROOT=Path('D:/fishfish'); SITE=ROOT/'claude-track'/'site'; RUN=ROOT/'runs'/'stage2_r1'; PUB=SITE/'validation'/'stage2_r1'
D=np.load(ROOT/'validation-data/fishvis/fishvis-logits-full.npz',allow_pickle=True)
HEAD=json.loads(re.search(r'=\s*(\{.*\})\s*;?\s*$',(SITE/'fishvis-heads.js').read_text(encoding='utf-8'),re.S).group(1))
LEN=json.loads(re.search(r'=\s*(\{.*\})\s*;?\s*$',(SITE/'fishvis-length.js').read_text(encoding='utf-8'),re.S).group(1))
sup=pd.read_csv(PUB/'species-support.csv')
LWR={r.scientific_name:{'a':float(r.a),'b':float(r.b),'min':float(r.min_cm),'max':float(r.max_cm)} for r in sup.itertuples() if r.weight_eligible=='yes'}

def softmax(z):
 z=np.asarray(z,float); e=np.exp(z-z.max()); return e/e.sum()

def predict(logits):
 z=[]
 for k in range(len(HEAD['classes'])):
  s=HEAD['bias'][k]
  for j,v in enumerate(logits): s+=HEAD['coef'][k][j]*(v-HEAD['mean'][j])/HEAD['scale'][j]
  z.append(s)
 p=softmax(z); best=int(np.argmax(p)); common=HEAD['classes'][best]
 sci=(HEAD.get('sci') or {}).get(common,common)
 th=HEAD['classThresholds'][best] if HEAD.get('classThresholds') else HEAD.get('acceptThreshold',1.01)
 return {'class':common,'sci':sci,'prob':float(p[best]),'accepted':bool(p[best]>=th),'threshold':float(th)}

def main():
 obs=pd.read_csv(RUN/'fishvis'/'observations.csv')
 obs['key']=obs.batch.astype(str)+'|'+obs.object_id.astype(str)
 meta=[]
 for s in ('train','val','test'):
  for m in list(D[f'{s}_meta']): meta.append({**m,'split':s,'key':f"{m['batch']}|{m['object_id']}"})
 rows=[]
 for s in ('val','test'):
  X=D[f'{s}_logits']; ms=list(D[f'{s}_meta'])
  for i,m in enumerate(ms):
   key=f"{m['batch']}|{m['object_id']}"
   o=obs[obs.key==key]
   if len(o)==0: continue
   o=o.iloc[0]; pr=predict(X[i]); length=float(o.feret_px)*float(LEN['mm_per_feret_px'])
   lw=LWR.get(pr['sci'])
   w=None; status='ok'
   if not pr['accepted']: status='species_not_accepted'
   elif not lw: status='no_weight_model'
   elif length/10 < lw['min'] or length/10 > lw['max']: status='length_out_of_range'
   else: w=lw['a']*(length/10)**lw['b']
   rows.append({'split':s,'individual_key':key,'batch':o.batch,'species_true':o.species,
                'species_pred':pr['sci'],'accepted':pr['accepted'],'prob':pr['prob'],'threshold':pr['threshold'],
                'length_true_mm':o.length_mm,'length_pred_mm':length,'weight_g':w,'status':status})
 out=pd.DataFrame(rows); out.to_csv(PUB/'weight-eval.csv',index=False)
 def summ(s):
  d=out[out.split==s]; w=d[d.weight_g.notna()]
  return {'n':len(d),'accepted':int(d.accepted.sum()),'species_coverage':float(d.accepted.mean()),
          'weighed':int(len(w)),'weight_coverage':float(len(w)/len(d)) if len(d) else 0,
          'weight_g_sum':float(w.weight_g.sum()) if len(w) else 0,
          'weight_g_median':float(w.weight_g.median()) if len(w) else None,
          'length_mape':float(np.mean(np.abs(d.length_pred_mm-d.length_true_mm)/d.length_true_mm)) if len(d) else None}
 rep={'dataset':'FishVIS v1.02 run_01','weight_gt':'none','protocol':'species head + L0 length + FishBase LWR',
      'val':summ('val'),'test':summ('test'),'note':'No per-fish weight GT; weight MAPE is N/A. FDWE is the only weight-GT line.'}
 (PUB/'weight-eval-summary.json').write_text(json.dumps(rep,ensure_ascii=False,indent=1),encoding='utf-8')
 # per-batch biomass, predicted only
 bio=[]
 for (s,b),d in out.groupby(['split','batch']):
  w=d[d.weight_g.notna()]
  bio.append({'split':s,'batch':b,'entities':len(d),'weighed':len(w),'subtotal_g':float(w.weight_g.sum()) if len(w) else None,
              'complete':bool(len(w)==len(d) and len(d)>0)})
 pd.DataFrame(bio).to_csv(PUB/'biomass-eval.csv',index=False)
 print(json.dumps(rep,ensure_ascii=False,indent=1))

if __name__=='__main__': main()
