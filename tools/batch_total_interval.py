import json, math
import numpy as np
from pathlib import Path
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
def load(split):
    p=SITE/'validation'/f'fdwe-e2e-live-{split}-conf025.json'
    d=json.load(open(p,encoding='utf-8'))
    return d['batches']
va=load('val'); te=load('test')
def ratios(b): return np.array([abs(math.log(b['pred_mass_g']/b['true_mass_g'])) for b in b if b['true_mass_g']>0 and b['pred_mass_g']>0])
q=float(np.quantile(ratios(va),0.90))
print('val batches',len(va),'q90 batch log',q)
def eval(b,name):
    n=len(b); pred=np.array([x['pred_mass_g'] for x in b]); true=np.array([x['true_mass_g'] for x in b])
    ape=np.abs(pred-true)/np.where(true>0,true,np.nan); wape=np.nansum(np.abs(pred-true))/np.nansum(true); bias=np.nansum(pred-true)/np.nansum(true)
    lo=pred*np.exp(-q); hi=pred*np.exp(q); covered=(true>=lo)&(true<=hi)
    out={'n_batches':n,'mean_batch_APE':float(np.nanmean(ape)),'P90_batch_APE':float(np.nanpercentile(ape,90)),'WAPE':float(wape),'signed_bias':float(bias),
         'interval_K':int(n),'interval_C':int(np.sum(covered)),'conditional_coverage':float(np.mean(covered)),'overall_success':float(np.mean(covered)),
         'median_interval_width_rel':float(np.median((hi-lo)/np.maximum(pred,1e-9))),'q90Log_batch':q,
         'empty_or_zero_pred_batches':int(np.sum(pred<=0)),'note':'Batch interval is pred_total * exp(+/-q), q calibrated on val batch totals; per-fish intervals are not summed.'}
    print(name,json.dumps(out,indent=1)); return out
val=eval(va,'VAL'); test=eval(te,'TEST')
out={'definition':'Batch total interval: q90 of |log(pred_total/true_total)| on val; applied to test totals. N/K/C are batches (K=N here; zero-pred batches are counted separately).','val':val,'test':test}
(SITE/'validation'/'batch-total-interval.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
