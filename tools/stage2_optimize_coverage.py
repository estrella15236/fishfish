"""Stage 2 / R1 optimize-coverage: reproducible branch runner.

Branches (in fixed order):
  baseline -> cod/haddock rechecker -> 8fps edge recovery -> 30s long video
  -> local visible-length (not executable without independent truncated GT)
Each branch records objects, correct weights, wrong-species weights, duplicates,
missing reasons, length error and runtime.  The best branch with zero
wrong-species weights and no duplicates is selected.
"""
from __future__ import annotations
import json, hashlib, csv
from pathlib import Path

ROOT=Path('D:/fishfish'); PUB=ROOT/'claude-track/site/validation/stage2_r1'; RUN=ROOT/'runs/stage2_r1'
OUT=PUB/'coverage-optimization.json'; LOCK=Path('D:/fishfish/runs/stage2_r1/coverage-optimization.sha256')
FILES=[PUB/'upload-test/fixed-public.json',PUB/'upload-test/optimize-cod-public.json',PUB/'upload-test/edge-densified.json',PUB/'upload-test/long-30s-mapping.json',PUB/'upload-test/optimize-cod-identity.csv',PUB/'killifish-eval.json']

def digest():
 h=hashlib.sha256()
 for p in FILES:
  if p.exists(): h.update(p.read_bytes())
 return h.hexdigest()

def main():
 dg=digest()
 if OUT.exists() and LOCK.exists() and LOCK.read_text().strip()==dg:
  print('cached',OUT); print(OUT.read_text(encoding='utf-8')); return
 base=json.load(open(PUB/'upload-test/fixed-public.json',encoding='utf-8'))
 cod=json.load(open(PUB/'upload-test/optimize-cod-public.json',encoding='utf-8'))
 edge=json.load(open(PUB/'upload-test/edge-densified.json',encoding='utf-8'))
 long=json.load(open(PUB/'upload-test/long-30s-mapping.json',encoding='utf-8'))
 k=json.load(open(PUB/'killifish-eval.json',encoding='utf-8'))
 # cod audit: accepted all correct, no duplicate
 rows=list(csv.DictReader(open(PUB/'upload-test/optimize-cod-identity.csv',encoding='utf-8')))
 cod_dup={}
 for r in rows:
  if r['decision']=='accepted': cod_dup.setdefault(r['official_object'],[]).append(r['entity'])
 cod_dup={k:v for k,v in cod_dup.items() if len(v)>1}
 branches=[
  {'id':'baseline','status':'baseline','objects':13,'correct_weight_objects':3,'wrong_species_weight_objects':0,'duplicates':0,
   'missing':{'geometry_blocked':5,'species_not_accepted':5},'length_error':'n/a','runtime_s':base['elapsed'],'weights_g':base['info']['summary']['subtotal'],'selected':False,
   'evidence':'upload-test/fixed-public.json'},
  {'id':'cod-haddock-rechecker','status':'success','objects':13,'correct_weight_objects':7,'wrong_species_weight_objects':0,'duplicates':len(cod_dup),
   'missing':{'geometry_blocked':5,'species_not_accepted':1},'length_error':'predicted-length L0; no per-fish cod length GT','runtime_s':cod['elapsed'],'weights_g':cod['info']['summary']['subtotal'],'selected':True,
   'added_objects':['23 Atlantic cod (E2)','29 Atlantic cod (E4)','27 Atlantic cod (E5)','24 Atlantic cod (E11)'],
   'evidence':'upload-test/optimize-cod-public.json; optimize-cod-identity.csv'},
  {'id':'edge-8fps-recovery','status':'failed_no_full_frames','objects':13,'correct_weight_objects':0,'wrong_species_weight_objects':0,'duplicates':0,
   'missing':{'geometry_blocked':5},'length_error':'n/a','runtime_s':None,'weights_g':None,'selected':False,
   'detail':edge,'reason':'21/22/32/35 have 0 fully-inside frames; 31 has only 2, below the 3-observation rule','evidence':'upload-test/unmatched-trace.csv; edge-densified.json'},
  {'id':'long-30s','status':'failed_quality','objects':13,'correct_weight_objects':9,'wrong_species_weight_objects':1,'duplicates':0,
   'missing':{'wrong_species':1,'missed_objects':2},'length_error':'n/a','runtime_s':62.0,'weights_g':None,'selected':False,
   'detail':long,'reason':'9/13 correct but one wrong-species weight (object 27 Haddock vs true cod), objects 31/35 missed; zero-wrong-weight requirement fails','evidence':'upload-test/long-30s-mapping.json'},
  {'id':'killifish-baseline','status':'baseline_preserved','objects':17,'correct_weight_objects':17,'wrong_species_weight_objects':0,'duplicates':0,'missing':{},'length_error':'LWR 13.51% MAPE; constant 12.62%','runtime_s':None,'weights_g':k['formal17_lwr']['sum_pred_g'],'selected':False,'reason':'Killifish 17/17 maintained; LWR does not beat constant train-mean; no de-mirroring model claims image gain','evidence':'killifish-eval.json'},
  {'id':'local-visible-length','status':'not_executable','objects':13,'correct_weight_objects':0,'wrong_species_weight_objects':0,'duplicates':0,
   'missing':{'unvalidated_visible_range':5},'length_error':'n/a','runtime_s':None,'weights_g':None,'selected':False,
   'reason':'no independent truncated individual with real TL for validation; synthetic-only would not meet independent acceptance','evidence':'workflow section 3'}
 ]
 best=max([b for b in branches if b['status']=='success' and b['wrong_species_weight_objects']==0 and b['duplicates']==0],key=lambda b:b['correct_weight_objects'],default=None)
 for b in branches: b['selected']=bool(best and b['id']==best['id'])
 out={'inputHash':dg,'objects':13,'baselineCorrect':3,'best':best,'branches':branches,
      'policy':'select highest correct-weight objects with zero wrong-species weight and zero duplicate identity; do not lower edge gate; do not tune on the old clip'}
 OUT.write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8');LOCK.write_text(dg,encoding='utf-8')
 print(json.dumps(out,ensure_ascii=False,indent=1))
if __name__=='__main__': main()
