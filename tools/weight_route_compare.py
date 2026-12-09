import json, math
import numpy as np
from pathlib import Path
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
heads=json.loads((SITE/'fdwe-heads.js').read_text(encoding='utf-8').split('=',1)[1].strip().rstrip(';'))
dw=json.loads((SITE/'direct-weight-data.js').read_text(encoding='utf-8').split('=',1)[1].strip().rstrip(';'))
sc=np.array(heads['speciesHead']['coef']); sb=np.array(heads['speciesHead']['bias']); wc=np.array(heads['weightHead']['coef']); wb=float(heads['weightHead']['bias'])
d=np.load(ROOT/'tools'/'fdwe-logits.npz',allow_pickle=True)
X=d['test_logits']; meta=list(d['test_meta']); y=np.array([m['c'] for m in meta]); w=np.array([m['wt']*1000 for m in meta])
def softmax(z):
    e=np.exp(z-z.max(1,keepdims=True)); return e/e.sum(1,keepdims=True)
p=softmax(X@sc.T+sb); pred=p.argmax(1)
geo=np.array([[math.log(m['w']),math.log(m['h']),math.log(m['w']*m['h'])] for m in meta])
est_head=np.exp(wc@np.c_[X,geo].T+wb)*1000
def direct(sp_arr):
    names=heads['speciesNames']
    off=np.array([dw['species'][names[int(i)]]['offset'] for i in sp_arr])
    ar=np.array([dw['species'][names[int(i)]]['area'] for i in sp_arr])
    lw=np.log(np.array([m['w'] for m in meta])/1.08); lh=np.log(np.array([m['h'] for m in meta])/1.08); la=lw+lh
    z=dw['offset']+dw['b1']*lw+dw['b2']*lh+off+ar*la
    return np.exp(z)*1000
est_predsp=direct(pred)
est_truesp=direct(y)
def metrics(est,name):
    mape=float(np.mean(np.abs(est-w)/w)); mae=float(np.mean(np.abs(est-w)))
    by={}
    for mm,e,yy in zip(meta,est,w):
        by.setdefault(mm['img'],[0,0]); by[mm['img']][0]+=e; by[mm['img']][1]+=yy
    rel=np.array([abs(a-b)/b for a,b in by.values()])
    out={'name':name,'n':len(w),'mape':mape,'mae_g':mae,'batch_mae_rel':float(rel.mean()),'batch_p90_rel':float(np.percentile(rel,90)),'output_rate':1.0}
    print(out); return out
out=[metrics(est_head,'logits+geo head (v2, species-agnostic)'),metrics(est_predsp,'geometry species-conditioned (predicted species)'),metrics(est_truesp,'geometry species-conditioned (true species, diagnostic only)')]
(SITE/'validation'/'weight-route-comparison.json').write_text(json.dumps({'protocol':'Same 197 FDWE test GT crops. Both routes output a mass for every crop (no rejection). Truth only scoring. Head coefficients fitted train+val with frozen protocol; geometry table fitted train+val.','routes':out,'note':'Geometry route uses the predicted FDWE species from the head; the true-species variant is a diagnostic upper bound, not deployable.'},ensure_ascii=False,indent=1),encoding='utf-8')
