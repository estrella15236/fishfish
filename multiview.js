'use strict';
(()=>{
const $=id=>document.getElementById(id), view=$('view'),ctx=view.getContext('2d');
const saved=[], species=['Haddock','Atlantic cod','Whiting','European hake','European plaice','Common dab','Atlantic herring','European flounder','American plaice','Norway lobster','Horse mackerel','Saithe','Other / unknown'];
for(const name of species)$('name').add(new Option(name,name));
const conditions=['size','whole','pinchedTL','northSeaQ3GOV'];
const reasons={
 insufficient_marker_views:'Keep all four printed markers visible from more angles. No reliable scale.',
 no_usable_fish_masks:'No complete outline. Keep head and tail clear of the image edges.',
 multiple_fish_detected:'More than one fish detected. Capture a single fish to link the views.',
 insufficient_surface_support:'Too few matched surface points. Try even light and more overlap.',
 insufficient_valid_fish_views:'Keep the full outline visible in at least three calibrated views.',
 insufficient_pose_views:'Show the entire reference card while changing camera angle.',
 anatomical_endpoints_need_review:'Check the same snout and tail tip in at least three frames.',
 repositioned_fish:'The fish was repositioned. Compare species and pixels only.',
 insufficient_endpoint_views:'Mark both endpoints in at least three calibrated views.',
 endpoint_views_inconsistent:'Endpoint locations disagree across views. Recheck the marks.',
 endpoint_length_unstable:'Length changes too much when a view is omitted.',
 intrinsics_fit_unstable:'Camera calibration was unstable. Change the tilt and lock zoom.',
 video_decode_failed:'Cannot decode this file. Try an H.264 MP4.',
};
let data,idx=0,cloud=false,overlay=true,yaw=-.25,tilt=.54,drag,box,mode='',manual='',marks={},pending=null,history=[],file,controller,example,weight,original,runId;
const frame=()=>data.frames[idx],board=()=>data.subject==='board',mm=x=>Number.isFinite(x)?x.toFixed(2)+' mm':'Withheld';
const el=(tag,txt,klass)=>{const e=document.createElement(tag);e.textContent=txt;if(klass)e.className=klass;return e};
const row=(dest,label,value,pct)=>{const e=el('div',label,'row');e.append(el('b',value));if(pct!=null)e.style.setProperty('--pct',pct+'%');$(dest).append(e)};
const event=(action,details)=>history.push({action,at:new Date().toISOString(),...details});
const drawLine=(a,b,color,width=1)=>{ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke()};
function point([x,y],r,color){ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.fill()}
function ends(a,b){
 drawLine(a,b,'#071925',5);drawLine(a,b,'#ffc27d',2.5);
 for(const p of [a,b]){point(p,7,'#0a2131');point(p,5,'#ffc27d')}
}
function draw(){
 const w=view.clientWidth,h=view.clientHeight,d=Math.min(devicePixelRatio,2);
 view.width=w*d;view.height=h*d;ctx.scale(d,d);box=null;
 if(!data||!frame())return;
 if(cloud){
  const r=data.reconstruction,ps=r.points||[],ep=r.endpoints;
  const coords=ps.map(p=>p.xyz);if(ep)coords.push(ep.head,ep.tail);
  if(!coords.length)return;
  const mid=[0,1,2].map(i=>{const v=coords.map(p=>p[i]);return (Math.max(...v)+Math.min(...v))/2});
  const rel=p=>p.map((v,i)=>v-mid[i]),radius=Math.max(1,...coords.map(p=>Math.hypot(...rel(p))));
  const s=Math.min(w*.42,h*.48)/radius,cs=Math.cos(yaw),sn=Math.sin(yaw),ct=Math.cos(tilt),st=Math.sin(tilt);
  function project(p){const [x,y,z]=rel(p),u=x*cs-y*sn,v=x*sn+y*cs;
   return [w/2+u*s,h/2+(ct*v-st*z)*s,(st*v+ct*z)/radius]}
  const dots=ps.map(p=>({pos:project(p.xyz),p})).sort((a,b)=>a.pos[2]-b.pos[2]);
  if(board())for(let i=0;i<dots.length;i++)for(const b of dots.slice(i+1)){
    const a=dots[i];if(Math.hypot(...a.p.xyz.map((x,j)=>x-b.p.xyz[j]))<21)drawLine(a.pos,b.pos,'#47788c',1.4)
  }
  for(const {pos,p} of dots){const size=(board()?5:2.5)*(1+.28*pos[2]);point(pos,size+1,'#326279');point(pos,size,'rgb('+p.rgb.join(',')+')')}
  if(ep&&overlay){
    const a=project(ep.head),b=project(ep.tail);ends(a,b);
    ctx.textAlign='center';ctx.font='bold 15px Segoe UI';ctx.fillStyle='#ffd291';ctx.fillText(mm(r.length_mm),w/2,h-21)
  }
  return
 }
 const f=frame(),image=$('strip').children[idx]?.querySelector('img');
 if(!image?.naturalWidth)return;
 const scale=Math.min(w/f.width,h/f.height),x=(w-f.width*scale)/2,y=(h-f.height*scale)/2;
 box={x,y,scale};ctx.drawImage(image,x,y,f.width*scale,f.height*scale);
 const pos=([u,v])=>[x+scale*u,y+scale*v];
 if(!overlay&&!mode)return;
 if(!board()&&f.bbox){const [a,b,c,d]=f.bbox;ctx.strokeStyle='#84ebdf';ctx.lineWidth=1.6;ctx.strokeRect(...pos([a,b]),(c-a)*scale,(d-b)*scale)}
 const m=marks[f.id]||f;
 if(m.head_xy&&m.tail_xy)ends(pos(m.head_xy),pos(m.tail_xy));
 if(pending)point(pos(pending),6,'#fff')
}
new ResizeObserver(draw).observe(view);
view.onpointerdown=e=>{
 if(cloud){drag=[e.clientX,e.clientY];view.setPointerCapture(e.pointerId);return}
 if(!mode||!box)return;
 const rect=view.getBoundingClientRect(),p=[(e.clientX-rect.left-box.x)/box.scale,(e.clientY-rect.top-box.y)/box.scale];
 if(p[0]<0||p[1]<0||p[0]>=frame().width||p[1]>=frame().height)return;
 if(!pending){pending=p;mode='Select the longest tail tip';render();return}
 if(Math.hypot(p[0]-pending[0],p[1]-pending[1])<8)return;
 marks[frame().id]={frame_id:frame().id,head_xy:pending,tail_xy:p};mode='';pending=null;render()
};
view.onpointermove=e=>{if(!drag)return;yaw+=(e.clientX-drag[0])*.012;tilt+=(e.clientY-drag[1])*.012;drag=[e.clientX,e.clientY];draw()};
view.onlostpointercapture=()=>drag=null;
view.onkeydown=e=>{if(cloud&&e.key.startsWith('Arrow')){e.preventDefault();yaw+=e.key==='ArrowLeft'?-.12:e.key==='ArrowRight'?.12:0;tilt+=e.key==='ArrowUp'?-.12:e.key==='ArrowDown'?.12:0;draw()}};
$('reset').onclick=()=>{yaw=-.25;tilt=.54;draw()};
$('overlay').onclick=()=>{overlay=!overlay;render()};
function choose(i,is3d){idx=i;cloud=is3d;mode='';pending=null;render()}
$('source').onclick=()=>choose(idx,false);
$('cloud').onclick=()=>choose(idx,true);
function changedMarks(){
 const last=history.findLast(e=>e.action==='triangulate');
 return JSON.stringify(last?.points||{})!==JSON.stringify(marks)
}
function estimate(){
 if(board())return null;
 const input=Object.fromEntries(conditions.map(k=>[k,$(k).checked]));
 const checked=data.status==='reviewed'&&data.measurement?.endpoint_source==='manual_review'&&!changedMarks()&&
   data.reconstruction?.quality?.valid_fish_views>=3;
 return ResearchLWR.evaluate({...input,mode:'phone',species:manual,accepted:!!manual&&manual!=='Other / unknown',
  scale:data.calibration.status==='camera_calibrated'&&input.size,quality:checked&&input.pinchedTL&&input.whole,
  lengthMm:data.measurement?.length_mm??null});
}
function render(){
 const f=frame(),m=data.measurement,c=data.calibration,b=board(),r=data.reconstruction;
 const has3d=!!(r?.points?.length||r?.endpoints),canMark=!!file&&f?.board_pose&&!data.reasons.includes('multiple_fish_detected');
 $('title').textContent=b?'Calibration check':data.source.name;
 $('badge').textContent=cloud?(r.points.length?r.points.length+' measured points':'Endpoint pair only'):(f?.source_file||f?.image||'No frames');
 $('reset').hidden=!cloud;$('cloud').disabled=!has3d;
 $('view').className=cloud?'rotating':mode?'marking':'';
 $('cloud').setAttribute('aria-pressed',cloud);$('source').setAttribute('aria-pressed',!cloud);
 $('overlay').textContent=overlay?'Hide marks':'Show marks';
 $('hint').textContent=mode||(cloud?'Drag to rotate or use arrow keys.':f?('View '+(idx+1)+' of '+data.frames.length+(f.pixel_length?' · '+f.pixel_length.toFixed(1)+' px':'')+(f.reason?' · '+f.reason.replaceAll('_',' '):'')):'No readable views');
 Array.from($('strip').children).forEach((btn,i)=>btn.setAttribute('aria-pressed',!cloud&&idx===i));
 $('edits').hidden=!canMark||cloud;$('clear').disabled=!marks[f?.id];$('mark').textContent=mode?'Cancel marking':'Mark head and tail';
 $('markCount').textContent=Object.keys(marks).length+' marked views · minimum 3';$('rerun').disabled=Object.keys(marks).length<3;
 $('metrics').replaceChildren(el('small',b?'Grid distance':m?(changedMarks()?'Previous span · rebuild to update':data.status==='reviewed'?'Reviewed 3D span':'Provisional 3D span'):'Physical length'),el('strong',mm(m?.length_mm)));
 if(b){row('metrics','Known span',mm(m.reference_mm));row('metrics','Absolute error',mm(Math.abs(m.length_mm-m.reference_mm)))}
 else if(f?.pixel_length)row('metrics','This frame',f.pixel_length.toFixed(1)+' px');
 row('metrics','Calibrated views',(c.pose_frames||0)+' / '+data.frames.length);
 if(r)row('metrics','Surface points',r.points.length);
 if(m?.endpoint_quality)row('metrics','Parallax',m.endpoint_quality.parallax_deg.toFixed(1)+'°');
 $('why').textContent=b?'Calibration target only. This test checks distances on a flat grid.':data.reasons.map(k=>reasons[k]||k.replaceAll('_',' ')).join(' ');
 $('species').hidden=b;
 if(!b){
   const pred=data.suggestion;$('prediction').replaceChildren(el('strong',pred?.ok?'Review only · outside FishVIS':'Automatic identification withheld'),
    el('small',pred?pred.agreement+' of '+pred.count+' views favor '+pred.name+'. Model scores before cod recheck.':'No joint suggestion. Check the individual views.'));
   for(const [name,p] of pred?.top3||[])row('prediction',name,(100*p).toFixed(1)+'%',100*p);
   if(f?.suggestion)row('prediction','Selected view',f.suggestion.name);
   $('decision').textContent=manual?'Reviewed as '+manual:'Human confirmation required.';
   $('restore').disabled=!manual;$('confirm').disabled=!$('name').value;
   $('conditions').hidden=!m;
   weight=estimate();$('weight').innerHTML=ResearchLWR.html(weight);
   if(weight.weightG!=null)$('weight').prepend(el('b',weight.weightG.toFixed(1)+' g · literature only'));
   if(m&&(data.status!=='reviewed'||changedMarks()))$('weight').prepend(el('p','Rebuild from manually marked views before estimating weight.'));
   if(m&&r?.quality?.valid_fish_views<3)$('weight').prepend(el('p','Weight requires at least three views with complete fish outlines.'));
 }else weight=null;
 $('facts').replaceChildren(el('p',data.method));
 if(c.rms_px!=null)row('facts','Calibration RMS',c.rms_px.toFixed(3)+' px');
 if(c.marker_mm)row('facts','Marker side',c.marker_mm+' mm');
 if(f?.marker_ids)row('facts','Detected markers',f.marker_ids.length+' / 4');
 if(m?.endpoint_quality?.reprojection_px!=null)row('facts','Reprojection',m.endpoint_quality.reprojection_px+' px');
 if(m?.endpoint_quality?.leave_one_view_out_mm)row('facts','Omit one view',m.endpoint_quality.leave_one_view_out_mm.join('–')+' mm');
 if(data.benchmark)row('facts','24 test spans · MAE',mm(data.benchmark.triangulation.mae_mm));
 for(const [n,p] of f?.suggestion?.top3||[])row('facts',n,(p*100).toFixed(1)+'%');
 if(f?.suggestion)row('facts','Cod recheck',(100*f.suggestion.cod).toFixed(1)+'%');
 if(data.processing_s)row('facts','Geometry time',data.processing_s+' s');
 $('credit').replaceChildren();
 if(data.source.url){const a=el('a','AutoFish');a.href=data.source.url;a.target='_blank';a.rel='noopener';$('credit').append(a,b?' · Bengtson et al. · CC BY 4.0 · 20 mm squares. Eight held-out views, with the measured corners excluded from pose fitting.':' · Bengtson et al. · CC BY 4.0 · Four annotated crops. Species suggestions use the FishVIS model.')}
 else $('credit').textContent='Local analysis · '+(data.source.sha256?.slice(0,16)||'No digest')+' · '+data.frames.length+' sampled views';
 draw()
}
function display(result,key,blob,restored){
 data=result;example=key;file=blob;idx=0;cloud=!!data.reconstruction;overlay=true;mode='';pending=null;
 marks=restored?.marks||{};manual=restored?.manual||'';history=restored?.history||[];original=restored?.original||null;
 runId=restored?.runId||crypto.randomUUID();
 $('name').value=manual;
 for(const k of conditions)$(k).checked=restored?.checks?.[k]||false;
 for(const btn of $('examples').children)btn.setAttribute('aria-pressed',btn.dataset.example===key);
 $('strip').replaceChildren();
 data.frames.forEach((f,i)=>{
  const btn=el('button',''),img=new Image();img.alt='';img.onload=()=>{if(i===idx)draw()};img.src=f.src;
  btn.append(img,Number.isFinite(f.time_s)?f.time_s.toFixed(1)+' s':'View '+(i+1));btn.onclick=()=>choose(i,false);$('strip').append(btn)
 });
 $('error').textContent='';$('save').disabled=false;$('reset').click();render()
}
async function load(key,blob,rebuild=false){
 if(controller)return;
 controller=new AbortController();const signal=controller.signal;
 $('activity').textContent=blob||key==='video'?'Sampling video and checking the card…':'Loading measured views…';
 $('error').textContent='';$('wait').hidden=false;$('clip').disabled=true;
 try{
  if(key==='video'&&!blob){
   const v=await fetch('assets/demo-videos/killifish-lab-8s.mp4',{signal});if(!v.ok)throw Error('Sample unavailable.');
   blob=new File([await v.blob()],'Killifish · lab video.mp4')
  }
  if(blob?.size>150*1024**2)throw Error('Choose a video under 150 MB.');
  const resp=blob?await fetch('scan',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Endpoints':JSON.stringify(rebuild?Object.values(marks):[])},body:blob,signal}):
   await fetch(key==='board'?'board.json':'scan-'+key+'.json',{signal});
  if(!resp.ok)throw Error((await resp.json().catch(()=>null))?.error||'Open the research preview on port 8193 for local video analysis.');
  const result=await resp.json();
  if(blob)result.source.name=blob.name;
  if(rebuild){
   event('triangulate',{points:structuredClone(marks),prior:data.measurement,result:result.measurement});
   display(result,key,blob,{marks,manual,history,original:original||data,runId});
  }else display(result,key,blob);
 }catch(e){$('error').textContent=signal.aborted?'Scan canceled.':e.message}
 finally{controller=null;$('wait').hidden=true;$('clip').disabled=false}
}
$('cancel').onclick=()=>controller?.abort();
$('clip').onchange=e=>{if(e.target.files[0])load('upload',e.target.files[0]);e.target.value=''};
for(const btn of $('examples').children)btn.onclick=()=>load(btn.dataset.example);
$('name').onchange=()=>{$('confirm').disabled=!$('name').value};
$('confirm').onclick=()=>{event('species',{from:manual,to:$('name').value,previous:weight});manual=$('name').value;render()};
$('restore').onclick=()=>{event('restore species',{previous:weight,from:manual});manual='';$('name').value='';render()};
for(const k of conditions)$(k).onchange=()=>{event('condition',{key:k,value:$(k).checked,previous:weight});render()};
$('mark').onclick=()=>{mode=mode?'':'Select the snout';pending=null;render()};
$('clear').onclick=()=>{delete marks[frame().id];mode='';pending=null;render()};
$('rerun').onclick=()=>load(example,file,true);
function records(){
 $('ledgerJump').textContent='Scan ledger ('+saved.length+')';$('entries').replaceChildren();
 for(const [i,s] of saved.entries()){
  const d=s.data,b=d.subject==='board',r=el('div','#'+(i+1)+' · '+d.source.name+' · '+(b?'Calibration':s.manual||'Unconfirmed')+' · '+mm(d.measurement?.length_mm)+' · '+(s.weight?.tier||'Grid only'),'record');
  const go=el('button','Inspect');go.onclick=()=>{if(controller)return;const copy=structuredClone(s);display(copy.data,copy.example,null,copy);$('stage').scrollIntoView({block:'center'})};
  const remove=el('button','Remove');remove.onclick=async()=>{
    if(!confirm('Remove this saved scan and its frames from this browser?'))return;
    try{if(s.id)await ScanArchive('delete',s.id);saved.splice(saved.indexOf(s),1);records()}
    catch{$('archiveStatus').textContent='Could not remove the record.'}
  };
  const buttons=el('div','','actions');buttons.append(go,remove);r.append(buttons);$('entries').append(r)
 }
 $('json').disabled=$('csv').disabled=!saved.length
}
$('save').onclick=async()=>{
 if(!data||controller)return;
 const checks=Object.fromEntries(conditions.map(k=>[k,$(k).checked]));
 const item=structuredClone({runId,savedAt:new Date().toISOString(),example,data,weight,manual,checks,history,marks,original,pendingMarks:changedMarks()});
 $('save').disabled=true;
 try{item.id=await ScanArchive('add',item);$('archiveStatus').textContent='Saved on this device.'}
 catch{$('archiveStatus').textContent='Storage unavailable. Export before leaving this tab.'}
 saved.push(item);$('save').disabled=false;
 records();$('records').scrollIntoView({block:'nearest'})
};
function download(kind){
 const csv=kind==='csv',cells=s=>'"'+String(s??'').replace(/^[=+@\-\t\r]/,"'$&").replaceAll('"','""')+'"';
 const rows=saved.map(({data:d,runId,savedAt,weight:w,manual,history,checks,pendingMarks})=>({
  runId,savedAt,subject:d.subject,source:d.source.name,sha256:d.source.sha256,method:d.method,status:d.status,
  model_suggestion:d.suggestion?.name,manual_species:manual,pending_marks:pendingMarks,fish_span_mm:d.subject==='fish'&&!pendingMarks?d.measurement?.length_mm:null,
  board_distance_mm:d.subject==='board'?d.measurement.length_mm:null,weight_g:w?.weightG,tier:w?.tier,reference_g:w?.referenceG,
  formula:w?.formulaId,study_formula:w?.studyFormula?.id,weight_reasons:w?.reasons?.join('|'),reasons:d.reasons.join('|'),frames:JSON.stringify(d.frames.map(({src,...f})=>f)),
  checks:JSON.stringify(checks),research:JSON.stringify(w),revisions:JSON.stringify(history)
 }));
 const content=csv?[Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(r=>r.map(cells).join(',')).join('\r\n'):JSON.stringify({schema:'fishledger-scan-v1',records:saved});
 const a=document.createElement('a');a.download='FishLedger-scans.'+kind;
 a.href=URL.createObjectURL(new Blob([content],{type:csv?'text/csv':'application/json'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)
}
$('json').onclick=()=>download('json');$('csv').onclick=()=>download('csv');
$('save').disabled=true;records();
ScanArchive('getAll').then(items=>{
 saved.unshift(...items);records();
 if(location.hash==='#records')$('records').scrollIntoView()
}).catch(()=>{$('archiveStatus').textContent='Storage unavailable. Export before leaving this tab.'});
const local=location.origin==='http://127.0.0.1:8193';
$('localCapture').hidden=!local;
$('sampleOnly').hidden=local;
document.querySelector('[data-example="video"]').hidden=!local;
$('clip').disabled=!local;
load('board')
})();
