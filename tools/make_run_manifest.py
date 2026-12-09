import json, hashlib, subprocess, glob
from pathlib import Path
ROOT=Path('D:/fishfish/claude-track'); SITE=ROOT/'site'
def h(p):
    p=Path(p)
    try: rel=str(p.relative_to(ROOT)).replace('\\','/')
    except Exception: rel=str(p).replace('\\','/')
    return {'path':rel,'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
def labels_hash(pattern):
    hs=[]
    for p in sorted(glob.glob(pattern)):
        hs.append(hashlib.sha256(open(p,'rb').read()).hexdigest())
    return hashlib.sha256(''.join(hs).encode()).hexdigest()
def count(pattern): return len(glob.glob(pattern))
fdwe='D:/fishfish/validation-data/fdwe/dataset/Fish_Detection_and_Weight_Estimation_dataset'
commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=SITE,text=True).strip()
branch=subprocess.check_output(['git','rev-parse','--abbrev-ref','HEAD'],cwd=SITE,text=True).strip()
dirty=subprocess.check_output(['git','status','--porcelain'],cwd=SITE,text=True).strip()
man={
 'run_id':'r4-followup-2026-12-09','generated':'2026-12-09',
 'git':{'branch':branch,'commit':commit,'dirty':bool(dirty),'dirty_files':dirty.splitlines()[:20]},
 'models':{
  'detector':h(SITE/'models/fishial-det-fp16.onnx'),
  'segmentation':h(SITE/'models/fishial-seg-fp16.onnx'),
  'classifier':h(SITE/'models/fishial-cls-v9.2-fp16.onnx'),
  'classifier_labels':h(SITE/'models/fishial-cls-v9.2-labels.json'),
  'fdwe_heads':h(SITE/'fdwe-heads.js'),
  'ifremer_target_head':h(SITE/'validation/ifremer-heads.js') if (SITE/'validation/ifremer-heads.js').exists() else None,
  'direct_weight':h(SITE/'direct-weight-data.js')},
 'data':{
  'fdwe':{'source':'4TU DOI 10.4121/a6d5a40e-0358-47cf-9ec1-335df0e4a3c3.v3','license':'CC BY 4.0',
   'splits':{'train':{'images':count(fdwe+'/images/train/*.png'),'labels':count(fdwe+'/labels/train/*.txt'),'labels_sha256':labels_hash(fdwe+'/labels/train/*.txt')},
             'val':{'images':count(fdwe+'/images/val/*.png'),'labels':count(fdwe+'/labels/val/*.txt'),'labels_sha256':labels_hash(fdwe+'/labels/val/*.txt')},
             'test':{'images':count(fdwe+'/images/test/*.png'),'labels':count(fdwe+'/labels/test/*.txt'),'labels_sha256':labels_hash(fdwe+'/labels/test/*.txt')}},
   'input':'1280x1280 PNG; GT boxes normalized; detector input 640 letterbox; classifier crop 4% margin -> 224 RGB ImageNet norm; weight head uses 1280-px box w/h'},
  'ifremer':{'source':'FishTrack23 / Ifremer Game of Trawls GP024711-F3072; CC BY 4.0',
   'video':h('D:/fishfish/validation/inputs/fishtrack23/ifremer/IFREMER-Trawl-GP024711-F3072/IFREMER-Trawl-GP024711-F3072.mp4'),
   'annotations':h('D:/fishfish/validation/inputs/fishtrack23/ifremer/IFREMER-Trawl-GP024711-F3072/annotations.viame.csv'),
   'clip':h(SITE/'assets/demo-videos/ifremer-trawl-10s.mp4'),
   'clip_labels':h(SITE/'assets/demo-videos/ifremer-trawl-labels-60-70s.csv'),
   'clip_spec':'60-70 s, 10 fps, 1280x720; original 1920x1080; annotation times are 5 fps; boxes scale by 1280/1920 and 720/1080; clip/original corr 0.968, uniform scale'},
  'ifremer_target_split':{'protocol':'same-session track-level: train <55 s, val 55-60 s, test 60-70 s; no track crosses a split','tracks':{'train':116,'val':12,'test':30},'crops':{'train':2747,'val':100,'test':353}}},
 'metrics_denominators':{
  'fdwe_detection':'recall = matched GT detections / all GT detections (IoU>=0.5, per image); precision = matched predictions / all predictions. n_gt=197, n_det=137, n_matched=115.',
  'fdwe_species':'top1 = correct / matched detections with GT species (n=115); GT-box head top1 = correct / 197 GT crops.',
  'fdwe_auto_accept':'precision = correct accepted / accepted; coverage = accepted / eligible matched targets. GT-box locked: accepted 186/197; end-to-end matched: 109/115.',
  'fdwe_weight':'conditional MAPE = mean(|pred-true|/true) over matched targets with valid output; output rate = valid outputs / all eligible GT. GT-box n=197; end-to-end matched n=115. Batch APE uses all GT mass in each closed image batch (n=99).',
  'fdwe_interval':'N = all GT targets; K = targets with a valid interval; C = covered. GT-box locked: N=197,K=197,C=175 (88.8%). End-to-end matched: N=115,K=115,C=95 (82.6%).',
  'ifremer_identity':'n_gt=2007 detections, n_pred=911, matched=573 (IoU>=0.5, Hungarian per frame, nearest annotation <=0.11 s). IDF1 uses global ID assignment.',
  'ifremer_targeted':'test=353 track-level crops (T. trachurus 298, Sardina 22, Engraulis 33); baseline top1=0/353; targeted top1=319/353 (90.4%).'},
 'commands':{
  'regression':'node site/tools/upload-regressions.test.cjs site',
  'fdwe_protocol':'.venv/Scripts/python.exe tools/export_fdwe_heads_protocol.py',
  'fdwe_e2e':'.venv/Scripts/python.exe tools/eval_fdwe_e2e.py',
  'fdwe_error_decomposition':'.venv/Scripts/python.exe tools/fdwe_error_decomposition.py',
  'ifremer_zero49':'.venv/Scripts/python.exe tools/ifremer_zero49_diagnostic.py',
  'ifremer_identity':'.venv/Scripts/python.exe tools/ifremer_identity_eval.py',
  'ifremer_targeted':'.venv/Scripts/python.exe tools/train_ifremer_target_head.py',
  'checkpoint_diagnostic':'.venv/Scripts/python.exe tools/diagnose_fdwe_checkpoint.py D:/fishfish/fdwe-detection-weight2.pt',
  'layout_search':'.venv/Scripts/python.exe tools/fdwe_layout_search.py',
  'perf_matrix':'node tests/perf-matrix.cjs'},
 'environment':{'python':'3.12.10','torch':'2.15.0+cpu','onnxruntime':'CPUExecutionProvider','browser':'Chrome/Edge headless on Windows 11','notes':'development-machine measurements; not a production guarantee'}
}
(SITE/'validation/run-manifest.json').write_text(json.dumps(man,ensure_ascii=False,indent=1),encoding='utf-8')
print(json.dumps({'commit':commit,'branch':branch,'dirty':bool(dirty),'models':{k:(v['sha256'][:16] if v else None) for k,v in man['models'].items()}},indent=1))
