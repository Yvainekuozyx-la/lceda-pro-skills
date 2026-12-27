import {createHash} from 'node:crypto';
import {compareBoards} from './check-client.mjs';
const hashes={};
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

function read(p) {
  const bytes = readFileSync(p);
  hashes[p]=createHash('sha256').update(bytes).digest('hex');
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : 'utf-8';
  return new TextDecoder(encoding, {fatal:true}).decode(bytes);
}
const json = p => JSON.parse(read(p));
const norm = s => String(s ?? '').trim().toUpperCase();
const side = s => ({1:'T',2:'B',TOP:'T',BOTTOM:'B',T:'T',B:'B','顶层':'T','底层':'B','TOP LAYER':'T','BOTTOM LAYER':'B'})[norm(s)];
const number = s => /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(String(s).trim()) ? Number(s) : NaN;
const valid = n => Number.isFinite(n);
function requireData(ok, message) { if (!ok) throw Error(message); }

// CSV including quoted lists, escaped quotes and embedded newlines.
function csv(path, fields) {
  const data = read(path).replace(/\r\n?/g, '\n');
  const headerLine = data.split('\n',1)[0].replace(/"(?:[^"]|"")*"/g,'');
  const separator = headerLine.includes('\t') ? '\t' : headerLine.includes(';') ? ';' : ',';
  requireData(!/[\uFFFD\x00]/.test(data), path+' 请转为 UTF-8');
  const rows = [];
  let row = [], cell = '', quoted = false, closed = false;
  for (let i=0; i<=data.length; i++) {
    const c = data[i] ?? '\n';
    if (quoted) {
      if (c !== '"') cell += c;
      else if (data[i+1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === separator || c === '\n') {
      row.push(cell.trim());
      cell = ''; closed = false;
      if (c === '\n') {
        if (row.length > 1 || row[0]) rows.push(row);
        row = [];
      }
    } else if (c === '"' && !cell && !closed) quoted = true;
    else {
      requireData(!closed && c !== '"', path+' CSV 引号异常');
      cell += c;
    }
  }
  requireData(!quoted && rows.length>1, path+' 无数据或引号未闭合');
  const header = rows.shift().map(x=>norm(x).replace(/\s/g,''));
  const columns = Object.entries(fields).map(([key,aliases])=>{
    const ids = header.flatMap((h,i)=>aliases.split('|').includes(h)?[i]:[]);
    requireData(ids.length<=1 && (ids.length || ['mpn','footprint','part','qty','dnp','refX','refY','smd'].includes(key)),path+' 缺列或重列 '+key);
    return [key,ids[0]];
  });
  return rows.map((r,i)=>{
    requireData(r.length===header.length,path+' CSV 记录列数异常 '+(i+2));
    return {record:i+2,...Object.fromEntries(columns.map(([k,j])=>[k,r[j]]))};
  });
}

function expand(value) {
  const tokens=norm(value).replace(/\s*[-–~～至]\s*/g,'-').split(/[,，;；、\s]+/).filter(Boolean);
  const refs=[];
  for (const token of tokens) {
    const range=/^([A-Z]+)(\d+)-([A-Z]*)(\d+)$/.exec(token);
    if (!range) {
      requireData(!token.includes('-'),'Ambiguous reference '+token);
      refs.push(token);
      continue;
    }
    const [,prefix,start,endPrefix,end]=range;
    const padded=/^0\d/.test(start) || /^0\d/.test(end);
    requireData((!endPrefix || prefix===endPrefix) && Number.isSafeInteger(+end) &&
      +start<=+end && +end-+start<10000 && (!padded || start.length===end.length),
      'Invalid range '+token);
    for(let n=+start;n<=+end;n++) refs.push(prefix+String(n).padStart(padded?start.length:1,'0'));
  }
  return refs;
}

// Only reuse orientation. Origin and center offsets are specific to the board.
function lookup(entries,part,footprint,layer,profile,offset,mpn) {
  if (!/^C\d+$/.test(part) || !footprint || !layer || !profile || !offset) return;
  const matches=entries.filter(e=>e.verified===true && e.source?.trim() &&
    norm(e.lcsc)===part && e.footprint===footprint && e.side===layer && e.profile===profile);
  if(matches.length!==1 || (matches[0].mpn && norm(matches[0].mpn)!==mpn)) return;
  const {sign,zeroDeg,source}=matches[0];
  return {sign,zeroDeg,source,dxMm:offset.dxMm,dyMm:offset.dyMm,profile,footprint};
}

function audit() {
  const {values:v} = parseArgs({options:Object.fromEntries(['board','sch','bom','cpl','rules','library','checklist','offline'].map(k=>[k,{type:'string'}]))});
  for (const k of ['board','bom','cpl']) requireData(v[k],'缺少 --'+k);
  const rules = v.rules ? json(v.rules) : {};
  const library=v.library ? json(v.library) : [];
  requireData(Array.isArray(library),"Invalid library");
  const issues = [], details = [];
  const flag = (ref,code,evidence,status='UNVERIFIED')=>issues.push({ref,code,status,evidence});
  function index(rows,key,source) {
    requireData(Array.isArray(rows) && rows.length,source+' 空数据');
    const map = new Map();
    for (const row of rows) {
      const ref = norm(row[key]);
      requireData(ref,source+' 空位号');
      if (map.has(ref)) flag(ref,'DUPLICATE_'+source,[map.get(ref).record,row.record],'CONFLICT');
      else map.set(ref,row);
    }
    return map;
  }
  function net(path,label) {
    const n=json(path);
    if(n.anomalies?.pinNetConflicts?.length) flag('*',label+'_PIN_CONFLICT',n.anomalies.pinNetConflicts);
    if (n.anomalies?.duplicateRefdes?.length) flag('*',label+'_DUPLICATES',n.anomalies.duplicateRefdes);
    return index(n.parts,'ref',label);
  }
  const sch = net(v.sch ?? join(v.board,'sch-netlist.json'),'SCH');
  const pcb = net(join(v.board,'pcb-netlist.json'),'PCB');
  const geometry=json(join(v.board,'pcb-geometry.json'));
  let pairedOrigin;
  if (v.offline) {
    const off={meta:json(join(v.offline,'board-meta.json')),geometry:json(join(v.offline,'pcb-geometry.json'))};
    const live={meta:json(join(v.board,'board-meta.json')),geometry};
    const comparison=compareBoards(off,live);
    if (comparison.issues.length) flag('*','OFFLINE_MISMATCH',comparison.issues,'CONFLICT');
    else pairedOrigin=comparison.canvasOrigin;
  }
  const geo = index(geometry.components,'designator','GEOMETRY');
  const ref = 'DESIGNATOR|DESIGNATORS|REF|REFERENCES|元件编号|REFDES|REFERENCE|位号|元件位号';
  const bom = index(csv(v.bom,{ref,mpn:'MPN|MANUFACTURERPART|MANUFACTURERPARTNUMBER|制造商料号',footprint:'FOOTPRINT|封装|PACKAGE',part:'LCSC|LCSC#|LCSC料号|立创商城编号|LCSCPART|LCSCPART#|LCSCPARTNUMBER|JLCPCBPART#|SUPPLIERPART|供应商编号|立创编号|嘉立创编号',qty:'QTY|QTYPERBOARD|用量|QUANTITY|数量',dnp:'DNP|不贴'}).flatMap(b=>{
    const refs=expand(b.ref);
    requireData(refs.length,'BOM 空位号 '+b.record);
    if (b.qty!==undefined && number(b.qty)!==refs.length) flag(b.ref,'BOM_QUANTITY',b,'CONFLICT');
    return refs.map(ref=>({...b,ref}));
  }),'ref','BOM');
  const cpl = index(csv(v.cpl,{ref,refX:'REFX',refY:'REFY',smd:'SMD',x:'MIDX|CENTERX|X|中心X|中心坐标X',y:'MIDY|CENTERY|Y|中心Y|中心坐标Y',layer:'LAYER|SIDE|层|所在层',angle:'ROTATION|ANGLE|旋转|角度|旋转角度'}),'ref','CPL');
  const exceptions = rules.exclude ?? {}, calibration = rules.calibration ?? {};
  for (const r of new Set([...sch.keys(),...pcb.keys(),...geo.keys(),...bom.keys(),...cpl.keys(),...Object.keys(exceptions),...Object.keys(calibration)])) {
    const s=sch.get(r), p=pcb.get(r), g=geo.get(r), b=bom.get(r), c=cpl.get(r);
    const d={ref:r,bom:b,cpl:c,pcb:g && {x:g.x,y:g.y,angle:g.rotation,layer:g.layer},exclude:exceptions[r]};
    details.push(d);
    const models=[s?.mpn,p?.mpn,b?.mpn].map(norm).filter(Boolean);
    d.mpn=models[0];
    if(new Set(models).size>1) flag(r,'MPN_CONFLICT',models,'CONFLICT');
    const feature = exceptions[r]==='MECHANICAL' && (s || p || g);
    if ((!s || !p || !g) && !feature) flag(r,'DESIGN_SCOPE',{sch:!!s,pcb:!!p,geometry:!!g});
    if (exceptions[r]) {
      requireData(['DNP','HAND','MECHANICAL'].includes(exceptions[r]),'排除类型无效 '+r);
      if (b || c) flag(r,'EXCLUDED_IN_EXPORT',d,'CONFLICT');
      continue;
    }
    if (!b || !c) flag(r,'MISSING_EXPORT',{bom:!!b,cpl:!!c},b||c?'CONFLICT':'UNVERIFIED');
    if ([s,p,g].some(a=>a?.addIntoBom===false || a?.dnp===true || /\b(DNP|DNI|NO_POP)\b/i.test(a?.name??'')) ||
        (b?.dnp && !/^(0|NO|FALSE|否|N)$/i.test(b.dnp))) flag(r,'CHECK_DNP',d);
    const ids=[s?.lcsc,p?.lcsc,g?.supplierId,b?.part].map(norm);
    d.lcsc=ids;
    const known=ids.filter(x=>/^C\d+$/.test(x));
    if (new Set(known).size>1) flag(r,'LCSC_MISMATCH',ids,'CONFLICT');
    if (!known.includes(ids[3]) || !ids.slice(0,3).some(x=>known.includes(x))) flag(r,'LCSC_INCOMPLETE',ids);
    if (!c || !g) continue;
    if (c.smd && !/^(YES|TRUE|1|Y|是)$/i.test(c.smd.trim())) flag(r,'CHECK_ASSEMBLY_METHOD',c.smd);
    if (!side(g.layer) || !side(c.layer)) flag(r,'UNKNOWN_LAYER',d);
    else if (side(g.layer)!==side(c.layer)) flag(r,'SIDE_MISMATCH',d,'CONFLICT');
    const footprint=s?.footprint || p?.footprint || b?.footprint;
    d.footprint=footprint;
    if (new Set([s?.footprint,p?.footprint,b?.footprint].filter(Boolean)).size>1)
      flag(r,'CHECK_FOOTPRINT',[s?.footprint,p?.footprint,b?.footprint]);
    const k=calibration[r] ?? lookup(library,ids[3],footprint,side(c.layer),rules.profile,rules.offsets?.[r],d.mpn);
    const xy=[c.x,c.y].map(x=>number(x.replace(/\s*mm$/i,'')));
    const angle=number(c.angle.replace(/°$/,''));
    if (![...xy,angle,number(g.x),number(g.y),number(g.rotation)].every(valid)) {
      flag(r,'INVALID_POSITION_OR_ANGLE',d);
      continue;
    }
    d.deltaRaw=[xy[0]-g.x*0.0254,xy[1]-g.y*0.0254,angle-g.rotation];
    // Diagnostic only. Neither Ref nor Mid defines the feeder's zero angle.
    const origin=pairedOrigin??geometry.canvasOrigin;
    if (origin?.source==='V3 CANVAS' && [origin.xMil,origin.yMil].every(valid)) {
      const delta=([x,y])=>[x-(g.x-origin.xMil)*0.0254,y-(g.y-origin.yMil)*0.0254];
      const reference=[c.refX,c.refY].map(x=>number(String(x??'').replace(/mm$/i,'')));
      d.canvasCheck={midMm:delta(xy),referenceMm:reference.every(valid)?delta(reference):null};
    }
    if (!k?.source?.trim() || ![k.dxMm,k.dyMm,k.zeroDeg].every(valid) || ![1,-1].includes(k.sign)) {
      flag(r,'CHECK_ORIGIN_AND_ZERO',d.deltaRaw);
      continue;
    }
    const diff=angle-(k.sign*g.rotation+k.zeroDeg);
    d.residual=[d.deltaRaw[0]-k.dxMm,d.deltaRaw[1]-k.dyMm,((diff%360+540)%360)-180];
    d.calibration=k;
    if (![rules.mmTol,rules.degTol].every(x=>valid(x)&&x>=0) || !d.residual.every(valid)) flag(r,'CHECK_TOLERANCE',d);
    else if (Math.hypot(...d.residual.slice(0,2))>rules.mmTol+1e-9 || Math.abs(d.residual[2])>rules.degTol+1e-9) flag(r,'CHECK_PLACEMENT',d);
  }
  const pending=new Map();
  function queue(ref,code) {
    if(!pending.has(ref)) pending.set(ref,new Set());
    pending.get(ref).add(code);
  }
  for(const issue of issues) queue(issue.ref,issue.code);
  for(const d of details) {
    if(d.exclude==='DNP'||d.exclude==='MECHANICAL') continue;
    queue(d.ref,d.exclude==='HAND'?'HAND_ORIENTATION':'PREVIEW_ORIENTATION');
  }
  const byRef=new Map(details.map(d=>[d.ref,d]));
  const checklist=Array.from(pending,([ref,codes])=>{
    const d=byRef.get(ref);
    return {ref,checks:[...codes],layer:d?.cpl?.layer,footprint:d?.footprint,
      bomRecord:d?.bom?.record,cplRecord:d?.cpl?.record,pcb:d?.pcb,
      evidence:{pcbView:null,datasheetPage:null,assemblyPreview:null,observation:null,status:'UNVERIFIED'}};
  });
  return {hashes,design:{board:rules.board,revision:rules.revision,profile:rules.profile},inputs:v,checklist,status:issues.length?'BLOCKED':'FILES_ALIGNED',manualPreviewRequired:true,issues,details};
}
try {
  const report=audit();
  if(report.inputs.checklist) {
    const clean=x=>String(x??'—').replace(/[|<>\r\n]/g,' ');
    const rows=['# SMT 逐位号复核 / Assembly review', '',
      'File status: '+report.status+' · Manual preview required','',
      '| Ref | BOM / CPL | Side | Footprint | Checks | PCB / Datasheet / Preview | Status |',
      '| --- | --- | --- | --- | --- | --- | --- |'];
    for(const item of report.checklist) rows.push('| '+[item.ref,
      (item.bomRecord??'-')+' / '+(item.cplRecord??'-'),item.layer,item.footprint,
      item.checks.join(', '),'',item.evidence.status].map(clean).join(' | ')+' |');
    writeFileSync(report.inputs.checklist,rows.join('\n')+'\n',{flag:'wx'});
  }
  console.log(JSON.stringify(report,null,2));
  if (report.issues.length) process.exitCode=1;
} catch(e) {
  console.log(JSON.stringify({status:'BLOCKED',error:e.message}));
  process.exitCode=2;
}

