/* Evidence supplement. The original FishVIS eligibility contract runs upstream. */
(function(root) {
  'use strict';
  const curves = [
    {name:'Haddock',species:'Melanogrammus aeglefinus',id:'cefas150-haddock-ibts3e',a:.0092,b:3.0126,range:[90,680],n:2725,old:[222,325],prior:[.00661,3.08]},
    {name:'Atlantic cod',species:'Gadus morhua',id:'cefas150-cod-ibts3e',a:.0081,b:3.0502,range:[160,1110],n:1085,old:[190,658],prior:[.00676,3.08]}
  ];
  const source='https://www.cefas.co.uk/publications/techrep/TechRep150.pdf#page=17';
  const priorSource='https://doi.org/10.1111/jai.12299';
  const notes = {
    species:'Confirm the species.', unsupported:'No reviewed study curve for this species.',
    scale:'Restore a reliable scale.', length:'A physical length is needed.',
    quality:'Check identity and both endpoints.', simulation:'Scale experiment only.',
    range:'Outside the study interval. Extrapolation is off.',
    scope:'The capture and total-length protocol do not establish a study match.',
    legacy:'Outside the original project window or blocked by the original audit.'
  };
  function evaluate(x={}) {
    const c=curves.find(r=>[r.name.toLowerCase(),r.species.toLowerCase()].includes(String(x.species).trim().toLowerCase()));
    const l=x.lengthMm, phone=x.mode==='phone', upload=x.mode==='upload', reasons=[];
    if(!x.accepted) reasons.push('species');
    if(!c) reasons.push('unsupported');
    if(!x.scale) reasons.push('scale');
    if(!(Number.isFinite(l)&&l>0)) reasons.push('length');
    if(x.quality!==true) reasons.push('quality');
    if(x.simulated) reasons.push('simulation');
    const inside=range=>l>=range[0]&&l<=range[1];
    const legacy=!upload && !phone && !reasons.length && inside(c.old) && Number.isFinite(x.legacyG) && x.legacyG>0;
    if(c && Number.isFinite(l) && !inside(c.range)) reasons.push('range');
    const protocol=phone && x.whole===true && x.pinchedTL===true && x.northSeaQ3GOV===true;
    const comparable=!reasons.length;
    // Cefas recorded cm rounded down. A hypothetical comparison uses the continuous input,
    // as in the transfer benchmark. A study-protocol record follows the survey convention.
    const cm=Number.isFinite(l)&&l>0?l/10:null;
    const referenceG=comparable&&!protocol?c.a*cm**c.b:null;
    const study=comparable&&protocol;
    const bin=area=>root.ResearchBins?.bins[c?.name]?.[area]?.slice(0,-3).filter(r=>Math.floor(l)>r.after && Math.floor(l)<=r.through) || [];
    const evidence=c && cm && inside(c.range)?{northSea:bin('north_sea_27.4'),skagerrakKattegat:bin('27.3.a'),source:'ICES DATRAS NS-IBTS 2024 Q1 + Q3',pairsSHA256:root.ResearchBins?.sha256}:null;
    if(evidence && root.ResearchBins?.holdout?.[c.name]){
      evidence.transfer=Object.fromEntries(Object.entries(root.ResearchBins.holdout[c.name]).map(([key,bins])=>
        [key,bins.find(t=>Math.floor(l)>=t.range[0] && Math.floor(l)<=t.range[1])]));
      evidence.holdoutSHA256=root.ResearchBins.holdoutSHA256;
    }
    if(!study && !legacy && comparable)reasons.push('scope');
    if(!upload && !phone && !legacy && comparable)reasons.push('legacy');
    const weightG=legacy?x.legacyG:study?c.a*Math.floor(cm)**c.b:null;
    return {version:'research-lwr-1',tier:weightG===null?'Withheld':'Literature-based estimate',
      reportingTier:x.simulated&&Number.isFinite(x.legacyG)&&x.legacyG>0?'Scale simulation':weightG===null?'Withheld':'Literature-based estimate',
      inputLengthMm:cm==null?null:l,binLengthMm:cm==null?null:Math.floor(l),
      weightG,referenceG,referenceTier:referenceG==null?null:'Literature-based estimate (study conditions only)',
      formulaId:legacy?'fishbase-v2':study?c.id:null,source:legacy?priorSource:source,
      studyFormula:c?{id:c.id,name:c.name,species:c.species,a:c.a,b:c.b,n:c.n,rangeMm:c.range,source,
        protocol:'Whole weight (g), pinched TL (cm), North Sea Q3 GOV'}:null,
      projectFormula:c&&!phone&&!upload?{a:c.prior[0],b:c.prior[1],windowMm:c.old,source:priorSource}:null,
      studyInputCm:study?Math.floor(cm):referenceG!=null?cm:null,
      evidence,reasons,assumptions:phone?{whole:!!x.whole,pinchedTL:!!x.pinchedTL,northSeaQ3GOV:!!x.northSeaQ3GOV}:null,
      validated:false,includeInValidatedTotals:false};
  }
  function html(r) {
    const curve=r.studyFormula, prev=r.projectFormula;
    const compare=r.referenceG!=null;
    const link=(href,label)=>'<a href="'+href+'" target="_blank" rel="noopener noreferrer" style="color:var(--accent)">'+label+'</a>';
    const evidence=(rows,area)=>{
      const s=rows?.[0];if(!s)return '';
      return '<div>'+area+' · ('+s.after+', '+s.through+'] mm · '+s.n+' pairs in '+s.hauls+' hauls'+
        (s.n?' · MAPE '+s.mapePct.toFixed(1)+'% · bias '+s.biasG.toFixed(1)+' g':'')+
        rows.slice(1).map(t=>' · Q'+t.quarter+' n='+t.n).join('')+'</div>';
    };
    const transfer=r.evidence?.transfer, s=transfer?.northSeaQ3Holdout;
    function spans(){
      if(!prev||!curve||r.studyInputCm==null)return '';
      const [lo,hi]=curve.rangeMm,[a,b]=prev.windowMm;
      const pct=x=>100*(x-lo)/(hi-lo)+'%';
      return '<div style="padding:9px 0 6px;color:var(--muted);font-variant-numeric:tabular-nums">'+
        '<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:3px"><span>Cefas '+lo+'–'+hi+' mm</span><b style="color:var(--accent)">FishVIS '+a+'–'+b+' mm</b><b style="color:var(--chart-warning)">This fish '+(10*r.studyInputCm).toFixed(1)+' mm</b></div>'+
        '<div style="position:relative;margin:8px 2px;height:8px;border-radius:2px;background:#557688">'+
        '<div style="position:absolute;inset:0 '+(100*(hi-b)/(hi-lo))+'% 0 '+pct(a)+';background:var(--accent)"></div>'+
        '<i style="position:absolute;top:-4px;height:16px;width:3px;left:'+pct(10*r.studyInputCm)+';background:var(--chart-warning);box-shadow:0 0 0 1px #081823"></i></div></div>';
    }
    const surveyed=t=>t.n+' pairs'+(t.n?' ('+t.minMm+'–'+t.maxMm+' mm, '+t.years.join(', ')+')':'');

    const title=compare?'Study comparison · '+r.referenceG.toFixed(1)+' g':
      r.reportingTier==='Scale simulation'?'Scale simulation':r.weightG!=null?'Weight formula':'Why no weight?';
    const brief=compare?'North Sea study only. Excluded from totals.':
      r.weightG!=null?'Estimated from total length.':notes[r.reasons[0]]||'No eligible estimate.';
    const formula=(label,url,f)=>'<div>'+link(url,label)+' · '+f.a+' × TL(cm)<sup>'+f.b+'</sup> g</div>';
    const sources=curve?'<details class="studySources"><summary>Formulas &amp; sources</summary>'+
      (prev?formula('FishBase',priorSource,prev)+'<div>FishVIS · 27.3.a, Q4 · Tail compression unverified.</div>':'')+
      formula('Cefas 150, Table 4',source,curve)+
      '<div>'+curve.name+' · '+curve.rangeMm.join('–')+' mm · n='+curve.n+'. Whole fish, North Sea Q3 GOV trawl. Compressed tail, rounded down to cm.</div>'+
      (r.studyInputCm!=null?'<div>Study input '+Number(r.studyInputCm.toFixed(3))+' cm'+(compare?' (continuous comparison)':'')+'.</div>':'')+'</details>':'';
    const datasets=s||r.evidence?.northSea?.length?'<details class="studyData"><summary>Survey data</summary>'+
      (s?'<div>North Sea Q3, 2019–23 and 2025 · '+s.range.join('–')+' mm · '+s.n+' pairs in '+s.hauls+' hauls'+
        (s.cefas?' · MAPE '+s.cefas.mapePct.toFixed(2)+'%':'')+'</div><div>27.3.a Q4 · BITS '+surveyed(transfer.targetQ4BITS)+' · CODS '+surveyed(transfer.targetQ4CODS)+'</div>':'')+
      (r.evidence?.northSea?.length?'<div>'+link('https://datras.ices.dk/WebServices/Webservices.aspx','ICES DATRAS 2024')+' · Q1 and Q3</div>'+
        evidence(r.evidence.northSea,'North Sea')+evidence(r.evidence.skagerrakKattegat,'27.3.a'):'')+
      '<div>Formula errors only. Whole-fish status unconfirmed.</div></details>':'';
    return '<details class="studyCurve"><summary>'+title+'</summary><div class="studyBody"><div>'+brief+'</div>'+
      (prev&&curve&&r.studyInputCm!=null?spans():curve?'<div>Cefas · '+curve.rangeMm.join('–')+' mm</div>':'')+
      '<div class="studyLinks">'+sources+datasets+'</div></div></details>';
  }
  root.ResearchLWR={evaluate,html,curves};
  if(typeof module!=='undefined')module.exports=root.ResearchLWR;
})(globalThis);
