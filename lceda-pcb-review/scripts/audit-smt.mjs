import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

function read(p) {
  const bytes = readFileSync(p);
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
  const separator = data.split('\n',1)[0].includes('\t') ? '\t' : ',';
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
    requireData(ids.length<=1 && (ids.length || ['part','qty','dnp'].includes(key)),path+' 缺列或重列 '+key);
    return [key,ids[0]];
  });
  return rows.map((r,i)=>{
    requireData(r.length===header.length,path+' CSV 记录列数异常 '+(i+2));
    return {record:i+2,...Object.fromEntries(columns.map(([k,j])=>[k,r[j]]))};
  });
}

function audit() {
  const {values:v} = parseArgs({options:Object.fromEntries(['board','sch','bom','cpl','rules'].map(k=>[k,{type:'string'}]))});
  for (const k of ['board','bom','cpl']) requireData(v[k],'缺少 --'+k);
  const rules = v.rules ? json(v.rules) : {};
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
    if (n.anomalies?.duplicateRefdes?.length) flag('*',label+'_DUPLICATES',n.anomalies.duplicateRefdes);
    return index(n.parts,'ref',label);
  }
  const sch = net(v.sch ?? join(v.board,'sch-netlist.json'),'SCH');
  const pcb = net(join(v.board,'pcb-netlist.json'),'PCB');
  const geo = index(json(join(v.board,'pcb-geometry.json')).components,'designator','GEOMETRY');
  const ref = 'DESIGNATOR|DESIGNATORS|REFDES|REFERENCE|位号|元件位号';
  const bom = index(csv(v.bom,{ref,part:'LCSC|LCSC#|LCSCPART|LCSCPART#|LCSCPARTNUMBER|JLCPCBPART#|SUPPLIERPART|供应商编号|立创编号|嘉立创编号',qty:'QTY|QUANTITY|数量',dnp:'DNP|不贴'}).flatMap(b=>{
    const refs=b.ref.split(/[,，;；、\s]+/).filter(Boolean);
    requireData(refs.length,'BOM 空位号 '+b.record);
    if (b.qty!==undefined && number(b.qty)!==refs.length) flag(b.ref,'BOM_QUANTITY',b,'CONFLICT');
    return refs.map(ref=>({...b,ref}));
  }),'ref','BOM');
  const cpl = index(csv(v.cpl,{ref,x:'MIDX|CENTERX|X|中心X|中心坐标X',y:'MIDY|CENTERY|Y|中心Y|中心坐标Y',layer:'LAYER|SIDE|层|所在层',angle:'ROTATION|ANGLE|旋转|角度|旋转角度'}),'ref','CPL');
  const exceptions = rules.exclude ?? {}, calibration = rules.calibration ?? {};
  for (const r of new Set([...sch.keys(),...pcb.keys(),...geo.keys(),...bom.keys(),...cpl.keys(),...Object.keys(exceptions),...Object.keys(calibration)])) {
    const s=sch.get(r), p=pcb.get(r), g=geo.get(r), b=bom.get(r), c=cpl.get(r);
    const d={ref:r,bom:b,cpl:c,pcb:g && {x:g.x,y:g.y,angle:g.rotation,layer:g.layer},exclude:exceptions[r]};
    details.push(d);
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
    if (!side(g.layer) || !side(c.layer)) flag(r,'UNKNOWN_LAYER',d);
    else if (side(g.layer)!==side(c.layer)) flag(r,'SIDE_MISMATCH',d,'CONFLICT');
    const k=calibration[r];
    const xy=[c.x,c.y].map(x=>number(x.replace(/\s*mm$/i,'')));
    const angle=number(c.angle.replace(/°$/,''));
    if (![...xy,angle,number(g.x),number(g.y),number(g.rotation)].every(valid)) {
      flag(r,'INVALID_POSITION_OR_ANGLE',d);
      continue;
    }
    d.deltaRaw=[xy[0]-g.x*0.0254,xy[1]-g.y*0.0254,angle-g.rotation];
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
  return {inputs:v,status:issues.length?'BLOCKED':'FILES_ALIGNED',manualPreviewRequired:true,issues,details};
}
try {
  const report=audit();
  console.log(JSON.stringify(report,null,2));
  if (report.issues.length) process.exitCode=1;
} catch(e) {
  console.log(JSON.stringify({status:'BLOCKED',error:e.message}));
  process.exitCode=2;
}

