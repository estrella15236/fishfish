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
    for attempt in range(4):
        try:
            r=httpx.get(URL,headers={'Range':f'bytes={start}-{end}','Accept-Encoding':'identity'},timeout=60,follow_redirects=True)
            if r.status_code==429:
                time.sleep(float(r.headers.get('Retry-After','2')) if attempt else 1); continue
            if r.status_code!=206: raise RuntimeError('range '+str(r.status_code))
            cr=r.headers.get('Content-Range','')
            # Content-Range: bytes start-end/total ; the served range must start at the requested offset
            if not cr.startswith('bytes '): raise RuntimeError('missing Content-Range')
            span=cr[6:].split('/')[0]; a,b=span.split('-')
            if int(a)!=start: raise RuntimeError(f'wrong range start {a}')
            p=r.content
            if len(p)!=(int(b)-int(a)+1): raise RuntimeError('short range body')
            fields=struct.unpack_from('<IHHHHHIIIHH',p,0)
            if fields[0]!=0x04034B50: raise RuntimeError('bad local header')
            name_len,extra_len=fields[-2:]; body=30+name_len+extra_len
            comp=p[body:body+entry['compressed_size']]
            data=zlib.decompress(comp,-15) if entry['compression']==8 else comp
            if len(data)!=entry['size'] or (zlib.crc32(data)&0xffffffff)!=entry['crc32']: raise RuntimeError('crc/size')
            return data
        except Exception as e:
            last=e; time.sleep(1+attempt)
    raise RuntimeError('fetch failed '+entry['name']+' '+str(last))
out={s:{'logits':[],'meta':[]} for s in ('train','val','test','excluded')}
LIMIT=int(os.environ.get('LIMIT','0'))
SHARD=int(os.environ.get('SHARD_INDEX','0')); NSHARD=max(1,int(os.environ.get('SHARD_COUNT','1')))
OUT_PATH=Path(os.environ.get('OUT_PATH',str(FV/'fishvis-logits.npz')))
PARTIAL_PATH=OUT_PATH.with_name(OUT_PATH.stem+'-partial.npz')
from concurrent.futures import ThreadPoolExecutor, as_completed
t0=time.time(); done=0
# Stable partition: the same object always lands in the same shard regardless
# of which objects failed earlier, so restarts keep shard ownership.
all_items=sorted(objects.items())
shard_items=all_items[SHARD::NSHARD]
print(f'shard {SHARD}/{NSHARD}: {len(shard_items)} of {len(all_items)} objects -> {OUT_PATH}',flush=True)
def save(path, payload):
    tmp=path.with_name(path.name+'.tmp')
    with open(tmp,'wb') as fh: np.savez_compressed(fh,**payload)
    os.replace(tmp,path)
def work(item):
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
WORKERS=max(1,int(os.environ.get('WORKERS','4')))
failed=[]
with ThreadPoolExecutor(max_workers=WORKERS) as ex:
    futs=[ex.submit(work,item) for item in shard_items]
    for f in as_completed(futs):
        r=f.result()
        if r is None: continue
        if r[0] in ('missing','fetch_error','decode_error','empty_crop'):
            if r[0]!='missing': print(r,flush=True)
            failed.append(r)
            continue
        sp,logits,meta=r; out[sp]['logits'].append(logits); out[sp]['meta'].append(meta); done+=1
        if done%50==0:
            print('done',done,'elapsed',round(time.time()-t0,1),flush=True)
            # checkpoint so a killed process loses at most one batch
            payload={f'{s}_logits':np.stack(v['logits']) for s,v in out.items() if v['logits']}
            payload.update({f'{s}_meta':v['meta'] for s,v in out.items() if v['logits']})
            if payload: save(PARTIAL_PATH,payload)
payload={}
for s,v in out.items():
    if v['logits']:
        payload[f'{s}_logits']=np.stack(v['logits']); payload[f'{s}_meta']=v['meta']
save(OUT_PATH,payload)
print('saved',OUT_PATH,{s:len(v['logits']) for s,v in out.items()},'failed',len(failed),'elapsed',round(time.time()-t0,1),flush=True)
