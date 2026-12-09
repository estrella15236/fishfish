"""Extract Fishial logits for one best frame per FishVIS unique object, via ZIP Range.

Uses the public v1.02 image ZIP central directory (already indexed) and only
fetches the selected JPEG members. No full 9 GB download required.
"""
import json, struct, zlib, time, os
from pathlib import Path
import numpy as np, cv2, httpx, onnxruntime as ort
import xml.etree.ElementTree as ET
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
FV=Path('D:/fishfish/validation-data/fishvis'); IDX=FV/'image-zip-index.json'; ANN=FV/'annotations_extracted/rectified'
URL='https://zenodo-rdm.web.cern.ch/api/records/21682300/files/images-2mp-rectified.zip/content'
idx=json.load(open(IDX,encoding='utf-8')); byname={e['name']:e for e in idx['entries']}
split=json.load(open(SITE/'validation/fishvis-split.json',encoding='utf-8'))
# best frame per object from run_01 XMLs
objects={}
for run in sorted(ANN.iterdir()):
    if '-run_01-' not in run.name: continue
    xml=run/'annotations.xml'
    if not xml.exists(): continue
    for event,el in ET.iterparse(xml,events=('end',)):
        if el.tag=='track':
            tid=el.get('id'); label=el.get('label'); attrs={a.get('name'):a.text for a in el.findall('attribute')}
            best=None
            for b in el.findall('polygon'):
                if b.get('outside')=='1': continue
                pts=[]
                for xy in (b.get('points') or '').split(';'):
                    if ',' in xy:
                        x,y=xy.split(',')[:2]; pts.append((float(x),float(y)))
                if len(pts)<3: continue
                xs=[p[0] for p in pts]; ys=[p[1] for p in pts]
                area=0.5*abs(sum(xs[i]*ys[(i+1)%len(xs)]-xs[(i+1)%len(xs)]*ys[i] for i in range(len(xs))))
                if best is None or area>best[0]: best=(area,int(b.get('frame')),min(xs),min(ys),max(xs),max(ys))
            if best:
                objects[(run.name,str(tid))]={'run':run.name,'object_id':str(tid),'label':label,'species':attrs.get('species'),'fao':attrs.get('fao_code'),'length_mm':attrs.get('length_mm'),'frame':best[1],'bbox':[best[2],best[3],best[4],best[5]],'n_frames':len(el.findall('polygon'))}
            el.clear()
print('run_01 objects',len(objects),flush=True)
# split lookup
splitmap={}
for o in split['objects']: splitmap[(o['run'],str(o['object_id']))]=o['split']
# classifier
cls=ort.InferenceSession(str(SITE/'models/fishial-cls-v9.2-fp16.onnx'),providers=['CPUExecutionProvider']); cin=cls.get_inputs()[0].name
MEAN=[0.485,0.456,0.406]; STD=[0.229,0.224,0.225]
def fetch(entry):
    start=entry['offset']; end=start+30+len(entry['name'].encode())+entry['compressed_size']+200
    # local header name/extra lengths unknown; fetch a safe header+payload range
    for _ in range(3):
        try:
            r=httpx.get(URL,headers={'Range':f'bytes={start}-{end}'},timeout=60,follow_redirects=True)
            if r.status_code!=206: raise RuntimeError('range '+str(r.status_code))
            p=r.content; fields=struct.unpack_from('<IHHHHHIIIHH',p,0)
            if fields[0]!=0x04034B50: raise RuntimeError('bad local header')
            name_len,extra_len=fields[-2:]; body=30+name_len+extra_len
            comp=p[body:body+entry['compressed_size']]
            data=zlib.decompress(comp,-15) if entry['compression']==8 else comp
            if len(data)!=entry['size'] or (zlib.crc32(data)&0xffffffff)!=entry['crc32']: raise RuntimeError('crc/size')
            return data
        except Exception as e:
            time.sleep(1)
    raise RuntimeError('fetch failed '+entry['name'])
out={s:{'logits':[],'meta':[]} for s in ('train','val','test','excluded')}
LIMIT=int(os.environ.get('LIMIT','0'))
SHARD_INDEX=int(os.environ.get('SHARD_INDEX','0')); SHARD_COUNT=int(os.environ.get('SHARD_COUNT','1')); OUT_PATH=os.environ.get('OUT_PATH',str(FV/'fishvis-logits.npz')); WORKERS=int(os.environ.get('WORKERS','1'))
PARTIAL=FV/f'fishvis-logits-partial-{SHARD_INDEX}.npz'
done_keys=set()
if PARTIAL.exists() and os.environ.get('NO_RESUME')!='1':
    try:
        z=np.load(PARTIAL,allow_pickle=True)
        for s in ('train','val','test','excluded'):
            if f'{s}_logits' in z:
                out[s]['logits']=list(z[f'{s}_logits']); out[s]['meta']=list(z[f'{s}_meta'])
                done_keys.update((m['run'],str(m['object_id'])) for m in out[s]['meta'])
        print('resume from partial',len(done_keys),flush=True)
    except Exception as e: print('partial load failed',e,flush=True)
def save_out(path):
    payload={}
    for s,v in out.items():
        if v['logits']:
            payload[f'{s}_logits']=np.stack(v['logits']); payload[f'{s}_meta']=v['meta']
    np.savez_compressed(path,**payload)
from concurrent.futures import ThreadPoolExecutor, as_completed
t0=time.time(); done=0
def work(item):
  try:
    (run,oid),o=item
    sp=splitmap.get((run,oid))
    if sp not in out: return None
    name=f'rectified/{run}/{o["frame"]:06d}.jpg'
    e=byname.get(name)
    if not e: return ('missing',name)
    try: data=fetch(e)
    except Exception as ex: return ('fetch_error',name,str(ex))
    im=cv2.imdecode(np.frombuffer(data,np.uint8),cv2.IMREAD_COLOR)
    if im is None: return ('decode_error',name)
    H,W=im.shape[:2]; x1,y1,x2,y2=o['bbox']; pad=0.04
    mw=(x2-x1)*pad; mh=(y2-y1)*pad; x1=max(0,int(x1-mw)); y1=max(0,int(y1-mh)); x2=min(W,int(x2+mw)); y2=min(H,int(y2+mh))
    crop=im[y1:y2,x1:x2][:,:,::-1]
    if crop.size==0: return ('empty_crop',name)
    a=cv2.resize(crop,(224,224)).astype(np.float32)/255.0; a=(a-np.array(MEAN))/np.array(STD)
    logits=cls.run(None,{cin:a.transpose(2,0,1)[None].astype(np.float32)})[0][0].astype(np.float32)
    return (sp,logits,{**o,'member':name})
  except Exception as e:
    return ('worker_error',str(item)[:80],str(e)[:160])
items=[item for item in sorted(objects.items()) if (item[0][0],str(item[0][1])) not in done_keys]
items=[it for i,it in enumerate(items) if i%SHARD_COUNT==SHARD_INDEX]
print('todo',len(items),flush=True)
with ThreadPoolExecutor(max_workers=WORKERS) as ex:
    futs=[ex.submit(work,item) for item in items]
    for f in as_completed(futs):
        r=f.result()
        if r is None: continue
        if r[0] in ('missing','fetch_error','decode_error','empty_crop'):
            if r[0]!='missing': print(r,flush=True)
            continue
        sp,logits,meta=r; out[sp]['logits'].append(logits); out[sp]['meta'].append(meta); done+=1
        if done%50==0:
            print('done',done,'elapsed',round(time.time()-t0,1),flush=True)
            save_out(PARTIAL)
save_out(Path(OUT_PATH))
print('saved',FV/'fishvis-logits.npz',{s:len(v['logits']) for s,v in out.items()},'elapsed',round(time.time()-t0,1))
