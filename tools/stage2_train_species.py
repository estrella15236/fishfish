"""Stage 2 / R1: EfficientNet-B0 species classifier on FishVIS crops.

Protocol: train batch_01-02, val batch_03 selects temperature/threshold,
test batch_04 once.  Unseen test classes are unknown negatives.
"""
from __future__ import annotations
import json, time, random
from pathlib import Path
import numpy as np, pandas as pd
import torch, torch.nn as nn
from torch.utils.data import Dataset, DataLoader
from torchvision import transforms, models
from PIL import Image
from sklearn.metrics import f1_score

ROOT=Path('D:/fishfish'); RUN=ROOT/'runs/stage2_r1'; PUB=ROOT/'claude-track/site/validation/stage2_r1'
SITE=ROOT/'claude-track/site'; CROPS=RUN/'fishvis'/'crops'
SEED=42
random.seed(SEED); np.random.seed(SEED); torch.manual_seed(SEED); torch.cuda.manual_seed_all(SEED)

def build_df():
 d=pd.read_csv(RUN/'fishvis'/'observations.csv')
 d['run_seg']=d.run.apply(lambda s: s.split('-')[1])
 d['file']=d.apply(lambda r:f"{r.batch}_{r.run_seg}_{r.object_id}.jpg",axis=1)
 d['path']=d.apply(lambda r:str(CROPS/r.split/r.file),axis=1)
 return d

class DS(Dataset):
 def __init__(self,df,tf): self.df=df.reset_index(drop=True); self.tf=tf
 def __len__(self): return len(self.df)
 def __getitem__(self,i):
  r=self.df.iloc[i]; im=Image.open(r.path).convert('RGB')
  return self.tf(im), int(r.label)

def make_tf(train):
 if train:
  return transforms.Compose([transforms.RandomResizedCrop(224,scale=(0.75,1.0),ratio=(0.8,1.25)),
                             transforms.RandomHorizontalFlip(),transforms.RandomRotation(10),
                             transforms.ColorJitter(0.15,0.15,0.1,0.03),
                             transforms.ToTensor(),transforms.Normalize([0.485,0.456,0.406],[0.229,0.224,0.225])])
 return transforms.Compose([transforms.Resize(256),transforms.CenterCrop(224),
                            transforms.ToTensor(),transforms.Normalize([0.485,0.456,0.406],[0.229,0.224,0.225])])

def evaluate(model,loader):
 model.eval(); logits=[]; ys=[]
 with torch.no_grad():
  for x,y in loader:
   x=x.cuda(); logits.append(model(x).cpu()); ys.append(y)
 return torch.cat(logits),torch.cat(ys)

def main():
 d=build_df(); tr=d[d.split=='train'].copy(); va=d[d.split=='val'].copy(); te=d[d.split=='test'].copy()
 classes=sorted(tr.species.unique()); c2i={c:i for i,c in enumerate(classes)}
 for x in (tr,va,te): x['label']=x.species.map(c2i).fillna(-1).astype(int)
 tr=tr[tr.label>=0]; va_known=va[va.label>=0]; te_known=te[te.label>=0]; te_unknown=te[te.label<0]
 print('classes',len(classes),'train',len(tr),'val',len(va),'val_known',len(va_known),'test',len(te),'test_known',len(te_known),'unknown',len(te_unknown))
 cnt=tr.label.value_counts().to_dict(); weights=torch.tensor([len(tr)/(len(classes)*cnt.get(i,1)) for i in range(len(classes))],dtype=torch.float32).cuda()
 model=models.efficientnet_b0(weights=models.EfficientNet_B0_Weights.DEFAULT)
 model.classifier[1]=nn.Linear(model.classifier[1].in_features,len(classes)); model=model.cuda()
 crit=nn.CrossEntropyLoss(weight=weights)
 opt=torch.optim.AdamW(model.parameters(),lr=1e-3)
 scaler=torch.cuda.amp.GradScaler()
 tl=DataLoader(DS(tr,make_tf(True)),batch_size=32,shuffle=True,num_workers=0)
 vl=DataLoader(DS(va_known,make_tf(False)),batch_size=64,shuffle=False)
 # stage 1: freeze backbone 3 epochs
 for p in model.features.parameters(): p.requires_grad=False
 hist=[]; best=(-1,None)
 for epoch in range(3):
  model.train(); t0=time.time(); tot=0; n=0
  for x,y in tl:
   x=x.cuda(); y=y.cuda(); opt.zero_grad()
   with torch.cuda.amp.autocast(): loss=crit(model(x),y)
   scaler.scale(loss).backward(); scaler.step(opt); scaler.update()
   tot+=loss.item()*len(x); n+=len(x)
  lg,ys=evaluate(model,vl); acc=(lg.argmax(1)==ys).float().mean().item()
  hist.append({'stage':1,'epoch':epoch+1,'loss':tot/n,'val_top1':acc,'sec':time.time()-t0}); print(hist[-1],flush=True)
  if acc>best[0]: best=(acc,{k:v.cpu().clone() for k,v in model.state_dict().items()})
 # stage 2: unfreeze last two stages
 for p in model.features.parameters(): p.requires_grad=False
 for blk in list(model.features)[-2:]:
  for p in blk.parameters(): p.requires_grad=True
 opt=torch.optim.AdamW([{'params':model.features.parameters(),'lr':1e-4},
                        {'params':model.classifier.parameters(),'lr':1e-3}])
 patience=0
 for epoch in range(12):
  model.train(); t0=time.time(); tot=0; n=0
  for x,y in tl:
   x=x.cuda(); y=y.cuda(); opt.zero_grad()
   with torch.cuda.amp.autocast(): loss=crit(model(x),y)
   scaler.scale(loss).backward(); scaler.step(opt); scaler.update()
   tot+=loss.item()*len(x); n+=len(x)
  lg,ys=evaluate(model,vl); acc=(lg.argmax(1)==ys).float().mean().item()
  hist.append({'stage':2,'epoch':epoch+1,'loss':tot/n,'val_top1':acc,'sec':time.time()-t0}); print(hist[-1],flush=True)
  if acc>best[0]+1e-6:
   best=(acc,{k:v.cpu().clone() for k,v in model.state_dict().items()}); patience=0
  else:
   patience+=1
   if patience>=4: break
 model.load_state_dict(best[1]); model.eval()
 # temperature calibration on val
 lg,ys=evaluate(model,vl); bestT=(1e9,1.0)
 for T in np.linspace(0.5,3.0,51):
  p=torch.softmax(lg/float(T),1); nll=nn.functional.nll_loss(torch.log(p+1e-9),ys).item()
  if nll<bestT[0]: bestT=(nll,float(T))
 T=bestT[1]; p=torch.softmax(lg/T,1); conf, pred=p.max(1),p.argmax(1); ok=(pred==ys)
 # threshold sweep: precision >= .95, maximize coverage
 rows=[]; chosen=None
 for th in np.linspace(0.5,0.999,200):
  m=conf>=th; acc=ok[m].mean().item() if m.sum() else 0; cov=m.float().mean().item()
  rows.append({'threshold':float(th),'coverage':cov,'precision':acc,'accepted':int(m.sum())})
  if m.sum() and acc>=0.95:
   if chosen is None or cov>chosen['coverage']: chosen={'threshold':float(th),'coverage':cov,'precision':acc}
 policy=chosen is not None and chosen['coverage']>=0.80
 th=chosen['threshold'] if chosen else 1.01
 # test once
 def eval_set(df,name):
  if len(df)==0: return {'n':0}
  dl=DataLoader(DS(df,make_tf(False)),batch_size=64,shuffle=False); l,y=evaluate(model,dl)
  pr=torch.softmax(l/T,1); c,p=pr.max(1),pr.argmax(1); m=c>=th; ok=(p==y)
  return {'n':len(y),'top1':ok.float().mean().item(),'macro_f1':f1_score(y.numpy(),p.numpy(),average='macro'),
          'accepted':int(m.sum()),'coverage':m.float().mean().item(),
          'precision':ok[m].float().mean().item() if m.sum() else None,
          'threshold':th,'temperature':T}
 test=eval_set(te_known,'test'); val=eval_set(va_known,'val')
 if len(te_unknown):
  dl=DataLoader(DS(te_unknown,make_tf(False)),batch_size=64,shuffle=False); l,y=evaluate(model,dl)
  c=torch.softmax(l/T,1).max(1)[0]; m=c>=th
  unknown={'n':len(te_unknown),'accepted':int(m.sum()),'false_accept_rate':m.float().mean().item()}
 else: unknown={'n':0}
 out={'modelVersion':'fishvis-effb0-stage2-2026-12-10','architecture':'efficientnet_b0','classes':classes,
      'n_train':len(tr),'n_val':len(va_known),'n_test':len(te_known),'n_unknown':len(te_unknown),
      'temperature':T,'threshold':th,'policyEnabled':bool(policy),'selection':chosen,
      'val':val,'test_once':test,'unknown':unknown,'history':hist,
      'protocol':'train batch_01-02, val batch_03, test batch_04 once; run_02 excluded; unseen test classes are unknown'}
 (PUB/'species-eval.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf-8')
 # export
 dummy=torch.randn(1,3,224,224).cuda()
 torch.onnx.export(model,dummy,str(SITE/'models'/'fishvis-species-effb0.onnx'),opset_version=17,
                   input_names=['input'],output_names=['logits'],dynamic_axes=None)
 print('saved',json.dumps({k:out[k] for k in ('temperature','threshold','policyEnabled','val','test_once','unknown')},indent=1))
 # save per-object val/test scores for audit
 for name,df in [('val',va_known),('test',te_known)]:
  if len(df)==0: continue
  dl=DataLoader(DS(df,make_tf(False)),batch_size=64,shuffle=False); l,y=evaluate(model,dl)
  pr=torch.softmax(l/T,1); c,p=pr.max(1),pr.argmax(1)
  rows=[]
  for i,r in enumerate(df.itertuples()):
   rows.append({'file':r.file,'split':name,'species':r.species,'length_mm':r.length_mm,
                'pred':classes[int(p[i])],'prob':float(c[i]),'accepted':bool(c[i]>=th),'correct':bool(p[i]==y[i])})
  pd.DataFrame(rows).to_csv(PUB/f'species-{name}.csv',index=False)

if __name__=='__main__': main()
