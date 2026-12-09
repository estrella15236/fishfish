import json, math
import numpy as np
from pathlib import Path
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
heads=json.loads((SITE/'fdwe-heads.js').read_text(encoding='utf-8').split('=',1)[1].strip().rstrip(';'))
sc=np.array(heads['speciesHead']['coef']); sb=np.array(heads['speciesHead']['bias']); wc=np.array(heads['weightHead']['coef']); wb=float(heads['weightHead']['bias']); th=float(heads['acceptThreshold']); q=float(heads['interval']['q90Log'])
d=np.load(ROOT/'tools'/'fdwe-logits.npz',allow_pickle=True)
X=d['test_logits']; meta=list(d['test_meta']); y=np.array([m['c'] for m in meta]); w=np.array([m['wt']*1000 for m in meta])
def softmax(z):
    e=np.exp(z-z.max(1,keepdims=True)); return e/e.sum(1,keepdims=True)
p=softmax(X@sc.T+sb); pred=p.argmax(1); conf=p.max(1); accepted=conf>=th
geo=np.array([[math.log(m['w']),math.log(m['h']),math.log(m['w']*m['h'])] for m in meta])
est=np.exp(wc@np.c_[X,geo].T+wb)*1000
covered=np.abs(np.log(est/w))<=q
N=len(y); K=int(accepted.sum()); C=int((accepted&covered).sum()); Kc=int((accepted&(pred==y)).sum()); Cc=int((accepted&(pred==y)&covered).sum())
gt={'N':N,'K':K,'C':C,'output_rate':K/N,'conditional_coverage':C/K if K else None,'overall_success':C/N,
    'K_correct_species':Kc,'C_correct_species':Cc,'conditional_coverage_correct_species':Cc/Kc if Kc else None,'overall_correct_species_and_interval':Cc/N,
    'interval_width_rel_median':2*math.sinh(q),'q90Log':q,'acceptThreshold':th,'note':'GT boxes; accepted species outputs only. N=all 197 GT test fish.'}
# e2e matched accepted
e=json.load(open(SITE/'validation'/'fdwe-e2e-live-conf025.json',encoding='utf-8'))
matched=[f for im in e['batches'] for f in im['fishes'] if f['matched']]
acc=[f for f in matched if f['accepted']]
cov=[f for f in acc if abs(math.log(f['estW']/f['trueW']))<=q]
N2=197; K2=len(acc); C2=len(cov); Kc2=sum(1 for f in acc if f['species']==f['trueSpecies']); Cc2=sum(1 for f in acc if f['species']==f['trueSpecies'] and abs(math.log(f['estW']/f['trueW']))<=q)
e2e={'N':N2,'K':K2,'C':C2,'output_rate':K2/N2,'conditional_coverage':C2/K2 if K2 else None,'overall_success':C2/N2,
     'K_correct_species':Kc2,'C_correct_species':Cc2,'conditional_coverage_correct_species':Cc2/Kc2 if Kc2 else None,'overall_correct_species_and_interval':Cc2/N2,
     'matched':len(matched),'accepted_matched':K2,'interval_width_rel_median':2*math.sinh(q),'q90Log':q,'acceptThreshold':th,
     'note':'Actual detector boxes; N=197 GT fish, K=accepted matched outputs, C=covered. FP intervals are reported separately.'}
out={'gt_boxes':gt,'end_to_end':e2e,'definition':'interval output rate=K/N; conditional coverage=C/K; overall success=C/N. K is a valid mass+interval output for a real GT fish; missed/rejected fish stay in N.'}
(SITE/'validation'/'interval-nkc-report.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
print(json.dumps(out,indent=1,ensure_ascii=False))
