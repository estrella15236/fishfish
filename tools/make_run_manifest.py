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

def h_or_missing(p):
    p=Path(p)
    if p.exists(): return h(p)
    return {'path':str(p).replace('\\','/'),'status':'missing'}
man['new_data_sources']={
 'griidc':{'source':'GRIIDC R6.x804.000:0048; DOI 10.7266/P99AAVCN; CC0',
   'video':h_or_missing('D:/fishfish/validation-data/griidc/GOPR0080.MP4'),
   'sample':h_or_missing('D:/fishfish/validation-data/griidc/griidc-15-30s-5fps.mp4'),
   'tables':{k:h_or_missing(f'D:/fishfish/validation-data/griidc/table_{k}') for k in ('199476','199482','199483','199484')},
   'reference_total_g':5473.6,'reference_count':16,'reference_kind':'same_cohort_total_from_measured_group_means','count_mode':'closed_tank_inventory'},
 'rockfish':{'source':'Dryad 10.5061/dryad.ghx3ffbnk; CC0; author commit 30e3fe39fe7d03ce865a2c9b17b2b0bb700547d5',
   'csv':{k:h_or_missing(f'D:/fishfish/validation-data/rockfish/{k}') for k in ('Fish_Measurement_Data_Final.csv','20171129_ActivityData.csv','Black_Weight.csv','Copper_Weight.csv')},
   'candidates':{'BY_20150630_Bucket1_AM':{'weights_g':[1.20,1.71],'total_g':2.91,'species_seq':['Black','Yellowtail']},
                 'CQ_20150710_Bucket1_AM':{'weights_g':[0.14,0.25,0.20,0.17],'total_g':0.76,'species_seq':['Copper','Quillback','Copper','Quillback']}},
   'video_status':'official BY_2/CQ_2 packages downloaded; BY_20150630_AM 2/2 fish verified -> 2.91 g whole-bucket label registered; CQ_20150710_AM 3/4 verified -> 0.76 g NOT registered; per-fish mapping tentative','videos':{'BY_AM':{'path':'validation-data/rockfish/videos/20150630_AM_Bucket1.m4v','sha256':'4ce2032d7e3d6fcfc51a496910d1ff28b243c152e9c0a14c25ab45035dc2b867'},'CQ_AM':{'path':'validation-data/rockfish/videos/20150710_AM_Bucket1.MOV','sha256':'ec98c289b824c0bd9bf7f72ffbd631b8d1d49ac3c3317a8811a5f738a6d43179'},'CQ_PM':{'path':'validation-data/rockfish/videos/20150710_PM_Bucket1.MOV','sha256':'4aada3af3f6f9a42b5a3209b4204266d7dd16cac842b4807e38f73c8477a315c'}},'candidate_videos':{'BY_20150630_Bucket1_AM':{'file':'20150630_AM_Bucket1.MOV','package':'Feeding_Videos_BY_2.zip','file_id':645295},'CQ_20150710_Bucket1_AM':{'file':'20150710_AM_Bucket1.MOV','package':'Feeding_Videos_CQ_2.zip','file_id':645293}}},
 'fishvis':{'source':'Zenodo 21682300 v1.02; CC BY 4.0','requested':'images-2mp-rectified.zip + annotations-2mp-rectified.zip',
   'status':'window available; full annotations available; full images 9,134,813,243 B partially downloaded (2.3 GB) but selected members are fetched via Range','full_annotations':h_or_missing('D:/fishfish/validation-data/fishvis/annotations-2mp-rectified.zip.part'),'full_manifest':h_or_missing('D:/fishfish/claude-track/site/validation/fishvis-full-manifest.json'),'split':h_or_missing('D:/fishfish/claude-track/site/validation/fishvis-split.json'),'image_zip_members':73173,'pilot':h_or_missing('D:/fishfish/claude-track/site/validation/fishvis-pilot.json'),
   'api':'https://zenodo-rdm.web.cern.ch/api/records/21682300'},
 'killifish':{'source':'Dryad 10.5061/dryad.xwdbrv1pt; CC0; version 353693',
   'video_package':{'id':3967941,'bytes':14019213456,'status':'missing: Dryad 403'},
   'csv':{'id':3967942,'status':'missing: Dryad 403'},
   'status':'no local files; preview only','minimal_subset':{'names':['amhp2','amko2','aphp12'],'files':['AMHP2pre.MP4','AMHP2post.MP4','AMKO2pre.MP4','AMKO2post.MP4','APHP12pre.MP4','APHP12post.MP4'],'csv_file_ids':[3967942,3967943]}}
}

man['new_data_sources']['public_evidence']={
 'zip':h_or_missing('D:/fishfish/6pro_instructions/fishfish-public-data-evidence.zip'),
 'fishvis_video':h_or_missing('D:/fishfish/6pro_instructions/fishfish-fishvis-multispecies-10s.mp4'),
 'griidc_sample':h_or_missing('D:/fishfish/6pro_instructions/fishfish-griidc-real-video-15s.mp4'),
 'fishvis_annotations':h_or_missing('D:/fishfish/validation-data/public-evidence/fishfish-public-data-evidence/fishvis/window_original_annotations.json'),
 'fishvis_frames':len(glob.glob('D:/fishfish/validation-data/public-evidence/fishfish-public-data-evidence/fishvis/frames/*.jpg')),
 'note':'Two real videos and FishVIS 80 frames/labels; Rockfish/killifish videos are not in the package.'
}
man['new_data_sources']['griidc']['provided_sample']=h_or_missing('D:/fishfish/6pro_instructions/fishfish-griidc-real-video-15s.mp4')
man['new_data_sources']['fishvis']['local_window']={'frames':80,'fps':8,'annotations':h_or_missing('D:/fishfish/validation-data/public-evidence/fishfish-public-data-evidence/fishvis/window_original_annotations.json'),'status':'available'}

(SITE/'validation/run-manifest.json').write_text(json.dumps(man,ensure_ascii=False,indent=1),encoding='utf-8')
print(json.dumps({'commit':commit,'branch':branch,'dirty':bool(dirty),'models':{k:(v['sha256'][:16] if v else None) for k,v in man['models'].items()}},indent=1))
