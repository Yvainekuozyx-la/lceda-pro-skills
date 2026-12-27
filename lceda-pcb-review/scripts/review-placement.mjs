import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {statSync} from 'node:fs';
function matches(path,hashes){
  try {
    const stat=statSync(path);
    return stat.isFile() && stat.size>0 && stat.size<=128*1024*1024 &&
      hashes?.[path]===createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {return false;}
}
import {readFileSync,writeFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

const text=x=>typeof x==='string' && x.trim().length>0;
const point=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite);
const key=e=>JSON.stringify([e.profile,e.lcsc,e.footprint,e.side]);
const check=(ok,msg)=>{if(!ok) throw Error(msg);};

export function packaging(table,mpn,pkg,pins) {
  // TI-style text rows. Other layouts need visual reading of the original page.
  if(![table,mpn,pkg].every(text)||!Number.isInteger(pins)) return null;
  const rows=table.trim().split(/\r?\n/).map(l=>l.trim().split(/\s+/))
    .filter(a=>a[0]===mpn && a[1]===pkg && Number(a[3])===pins);
  const values=new Set(rows.map(a=>a.at(-1)));
  return values.size===1 && /^Q[1-4]$/.test(rows[0].at(-1)) ? rows[0].at(-1) : null;
}

export function compare(v) {
  const checks=[];
  const {pad,part,tolerancePx}=v;
  if(![pad,part].every(point)||!Number.isFinite(tolerancePx)||tolerancePx<0||v.registered!==true)
    return {checks:['VIEW_UNVERIFIED']};
  const distancePx=Math.hypot(part[0]-pad[0],part[1]-pad[1]);
  if(distancePx>tolerancePx) checks.push('CENTER_MISMATCH');
  if(v.polarized===true){
    if(!point(v.pad1)||!point(v.pin1)) checks.push('PIN_UNVERIFIED');
    else {
      const vector=(p,c)=>p.map((x,i)=>x-c[i]);
      const a=vector(v.pad1,pad),b=vector(v.pin1,part);
      if([...a,...b].some(n=>!Number.isFinite(n)||Math.abs(n)<=tolerancePx)) checks.push('PIN_UNVERIFIED');
      else if(a.some((n,i)=>n*b[i]<0)) checks.push('PIN_QUADRANT_MISMATCH');
      else {
        const deg=Math.abs(Math.atan2(a[0]*b[1]-a[1]*b[0],a[0]*b[0]+a[1]*b[1]))*180/Math.PI;
        if(!Number.isFinite(deg)||deg>25) checks.push('PIN_DIRECTION_REVIEW');
      }
    }
  } else if(v.polarized!==false || !text(v.reason)) checks.push('POLARITY_UNVERIFIED');
  return {distancePx,checks};
}

export function review(report,evidence,library=[]) {
  check(['PREVIEW','ENGINEERING'].includes(evidence.stage)&&text(evidence.image),'Missing stage or image');
  check(Array.isArray(library)&&Array.isArray(report.checklist)&&report.checklist.length,'Invalid inputs');
  const receipt=evidence.confirmation;
  const approved=receipt?.mode==='MANUAL' && receipt.status==='APPROVED' &&
    text(receipt.source) && receipt.revision===evidence.revision &&
    receipt.board===evidence.board && receipt.image===evidence.image;
  const listed=new Set(report.checklist.map(x=>x.ref));
  const required=report.details.filter(x=>!['DNP','MECHANICAL'].includes(x.exclude));
  const active=required.filter(x=>x.exclude!=='HAND');
  const supplied=Object.keys(evidence.parts??{});
  const files=Object.keys(report.hashes??{});
  const i=report.inputs;
  const expected=i?.board ? [i.sch??join(i.board,'sch-netlist.json'),join(i.board,'pcb-netlist.json'),
    join(i.board,'pcb-geometry.json'),i.bom,i.cpl,i.rules,
    ...(i.offline?[join(i.offline,'board-meta.json'),join(i.offline,'pcb-geometry.json'),join(i.board,'board-meta.json')]:[]),
    ...(i.library?[i.library]:[])] : [];
  const original=expected.length>=6 && expected.every(x=>text(x)&&files.includes(x)) &&
    files.every(f=>matches(f,report.hashes));
  const documents=matches(evidence.image,evidence.hashes)&&matches(receipt?.source,evidence.hashes);
  const complete=supplied.length===active.length && active.every(x=>supplied.includes(x.ref)) && listed.size===report.checklist.length && required.length===listed.size &&
    new Set(required.map(x=>x.ref)).size===required.length &&
    required.every(x=>text(x.ref) && listed.has(x.ref));
  const results=[], additions=[];
  for(const item of report.checklist){
    const ref=item.ref, v=evidence.parts?.[ref]??{};
    if(report.details.some(x=>x.ref===ref && x.exclude==='HAND')){
      results.push({ref,checks:[],manualTask:'HAND_ORIENTATION'});continue;
    }
    const {distancePx,checks}=compare(v);
    if(!original || !documents || !matches(v.pcbView,evidence.hashes) ||
      (v.polarized && !matches(v.datasheet,evidence.hashes))) checks.push('FILE_INTEGRITY_REQUIRED');
    const d=report.details.find(x=>x.ref===ref);
    if(!text(d?.mpn)||!text(v.mpn)||[d.mpn,d.bom?.mpn,d.pcb?.mpn].filter(Boolean)
      .some(x=>x.trim().toUpperCase()!==v.mpn.trim().toUpperCase())) checks.push('MPN_UNVERIFIED');
    const q=packaging(v.table,v.mpn,v.package,v.pins);
    if(v.polarized===true && (!text(v.datasheet)||!text(v.feed)||!text(v.mark)||
      !(q || text(v.manualPackaging)))) checks.push('PACKAGING_UNVERIFIED');
    if(v.polarized && v.table && (!q || (v.quadrant && v.quadrant!==q))) checks.push('PACKAGE_ROW_CONFLICT');
    if(evidence.stage==='PREVIEW') checks.push('REFERENCE_ONLY');
    else if(!approved) checks.push('MANUAL_RECEIPT_REQUIRED');
    if(!complete) checks.push('CHECKLIST_MISMATCH');
    if(!text(evidence.revision)||!text(evidence.board)||!text(evidence.profile)||
      !text(v.reviewer)||v.confirmed!==true||v.reviewedRevision!==evidence.revision||
      !text(v.pcbView)||!text(v.orientationEvidence)) checks.push('CONFIRMATION_REQUIRED');
    if(['board','revision','profile'].some(k=>report.design?.[k]!==evidence[k])) checks.push('DESIGN_MISMATCH');
    if(report.status!=='FILES_ALIGNED'||report.issues?.length!==0||!d?.cpl||d.exclude) checks.push('FILE_REVIEW_REQUIRED');
    const k=d?.calibration;
    const side=({TOP:'T',BOTTOM:'B',T:'T',B:'B','1':'T','2':'B','顶层':'T','底层':'B','TOP LAYER':'T','BOTTOM LAYER':'B'})[String(d?.cpl?.layer).toUpperCase()];
    const lcsc=d?.lcsc?.[3];
    if(!['T','B'].includes(side)||!/^C\d+$/.test(lcsc)||!text(d?.footprint)||
      ![1,-1].includes(k?.sign)||!Number.isFinite(k?.zeroDeg)||!text(k?.source)||
      v.lcsc!==lcsc||v.side!==side||v.footprint!==d?.footprint||
      (k?.profile && k.profile!==evidence.profile)) checks.push('IDENTITY_UNVERIFIED');
    if(!checks.length && v.polarized===true){
      const record={lcsc,mpn:d.mpn,hashes:evidence.hashes,footprint:d.footprint,side,profile:evidence.profile,sign:k.sign,
        zeroDeg:k.zeroDeg,verified:true,source:[evidence.board,evidence.revision,ref,evidence.image,
          v.reviewer,v.orientationEvidence,k.source].join(' / '),datasheet:v.datasheet,quadrant:q,
        feed:v.feed,mark:v.mark,manualPackaging:v.manualPackaging};
      const old=[...library,...additions].filter(x=>key(x)===key(record));
      if(!old.length) additions.push(record);
      else if(old.length!==1 || old[0].verified!==true || old[0].mpn!==record.mpn || old[0].zeroDeg!==record.zeroDeg || old[0].sign!==record.sign)
        checks.push('LIBRARY_CONFLICT');
    }
    results.push({ref,distancePx,quadrant:q,checks});
  }
  const blocked=!complete || !active.length || results.some(x=>x.checks.length);
  return {stage:evidence.stage,status:blocked?'BLOCKED':'EVIDENCE_RECORDED',results,
    additions:blocked?[]:additions};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const {values:v}=parseArgs({options:Object.fromEntries(['audit','evidence','library','save'].map(k=>[k,{type:'string'}]))});
    const read=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
    const old=v.library?read(v.library):[];
    const result=review(read(v.audit),read(v.evidence),old);
    if(v.save && result.additions.length)
      writeFileSync(v.save,JSON.stringify([...old,...result.additions],null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify(result,null,2));
    if(result.status==='BLOCKED') process.exitCode=1;
  } catch(e){console.error(e.message);process.exitCode=2;}
}
