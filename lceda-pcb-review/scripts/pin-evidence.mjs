import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {documents,parseV3LogDocument} from './extract-bundle.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const records=(doc,type)=>doc.records.filter(r=>r.head.type===type);
function attrs(doc){
  const map=new Map();
  for(const {body:b} of records(doc,'ATTR')){
    const key=JSON.stringify([b.parentId,b.key]);
    if(map.has(key))map.set(key,undefined);
    else map.set(key,b.value);
  }
  return (id,k)=>map.get(JSON.stringify([id,k]));
}
function meta(doc){
  if(!doc||doc.deletedDoc||doc.parseErrorCount||records(doc,'META').length!==1)throw Error('Invalid document '+doc?.docUuid);
  return records(doc,'META')[0].body;
}
function pins(doc){
  meta(doc);
  const get=attrs(doc),seen=new Set();
  return records(doc,'PIN').map(({head:{id},body})=>{
    const num=String(get(id,'Pin Number')??'').trim(),name=get(id,'Pin Name');
    if(!num||seen.has(num))throw Error('Missing or duplicate pin '+doc.docUuid);
    seen.add(num);
    return {...body,id,num,name};
  });
}
export function tip(c,p){
  if(c.isMirror||!['up','down',undefined].includes(c.yAxisDirection)||![c.x,c.y,p.x,p.y].every(Number.isFinite))throw Error('Unsupported mirror or coordinate');
  const xy={0:[p.x,p.y],90:[p.y,-p.x],180:[-p.x,-p.y],270:[-p.y,p.x]}[c.yAxisDirection==='up'?(360-(c.rotation??0))%360:c.rotation??0];
  if(!xy)throw Error('Unsupported rotation');
  return [c.x+xy[0],c.y+xy[1]];
}

// Join segment endpoints and T junctions, never infer a node at a bare crossing.
export function topology(lines,points){
  const parent=new Map(),coords=new Map();
  const key=(x,y)=>{
    if(![x,y].every(Number.isFinite))throw Error('Invalid point');
    const pair=[x,y].map(v=>Math.round(v*1e5)),k=pair.join(',');
    coords.set(k,pair);
    return k;
  };
  function root(k){
    while(parent.has(k))k=parent.get(k);
    return k;
  }
  function join(a,b){
    a=root(a);b=root(b);
    if(a!==b)parent.set(b,a);
  }
  const nodes=points.map(p=>({...p,k:key(p.x,p.y)}));
  const edges=lines.map(l=>[key(l.startX,l.startY),key(l.endX,l.endY)]);
  for(const [a,b] of edges){
    const [x,y]=coords.get(a),[u,v]=coords.get(b);
    for(const [k,[i,j]] of coords)
      if(i>=Math.min(x,u)&&i<=Math.max(x,u)&&j>=Math.min(y,v)&&j<=Math.max(y,v)&&
         (i-x)*(v-y)===(j-y)*(u-x))join(a,k);
  }
  for(const {k,label} of nodes)if(label)join(k,'label:'+label);
  const wired=new Set(edges.map(([k])=>root(k))),groups=new Map();
  for(const {k,label,pin} of nodes){
    const id=root(k);
    if(!groups.has(id))groups.set(id,{names:new Set(),pins:[]});
    const g=groups.get(id);
    if(label)g.names.add(label);
    if(pin)g.pins.push(pin);
  }
  const nets=[],unconnected=[];
  for(const [id,g] of groups){
    if(!g.pins.length)continue;
    if(!g.names.size&&!wired.has(id)&&g.pins.length===1){unconnected.push(g.pins[0]);continue}
    nets.push({pins:g.pins,name:[...g.names][0]??null,labels:[...g.names],conflict:g.names.size>1||g.pins.some(p=>p.nc)});
  }
  return {nets,unconnected};
}

export function extract(raw,schematic){
  const docs=documents(raw),byId=new Map();
  for(const doc of docs){
    if(byId.has(doc.docUuid))throw Error('Duplicate document '+doc.docUuid);
    byId.set(doc.docUuid,doc);
  }
  const pages=docs.filter(d=>d.docType==='SCH_PAGE');
  if(pages.length!==1||!schematic||meta(pages[0]).schematic!==schematic)throw Error('Schematic mismatch');
  const page=pages[0],get=attrs(page),points=[],devices=Object.create(null);
  if(records(page,'ATTR').some(r=>r.body.key==='_NETLABEL_'&&r.body.value))
    throw Error('Unsupported detached label');
  const wires=new Set(records(page,'WIRE').map(w=>w.head.id));
  const lines=records(page,'LINE').map(r=>r.body).filter(l=>wires.has(l.lineGroup));
  for(const l of lines){
    const label=get(l.lineGroup,'NET');
    if(label)points.push({x:l.startX,y:l.startY,label});
  }
  for(const {head:{id},body:c} of records(page,'COMPONENT')){
    const symbol=get(id,'Symbol'),doc=byId.get(symbol),ref=get(id,'Designator');
    if(doc?.docType!=='SYMBOL')throw Error('Missing symbol '+symbol);
    const m=meta(doc);
    if(!ref){
      const label=get(id,'Global Net Name')||(/^Netport-/i.test(m.title)&&get(id,'Name'));
      if(label)points.push({x:c.x,y:c.y,label});
      else if(records(doc,'PIN').length)throw Error('Unsupported port '+m.title);
      continue;
    }
    if(devices[ref])throw Error('Duplicate ref '+ref);
    const device=byId.get(get(id,'Device'));
    const attr=device?.docType==='DEVICE'?meta(device).attributes:null;
    const list=pins(doc);
    if(!list.length||records(doc,'PART').length!==1||list.some(p=>p.partId!==records(doc,'PART')[0].head.id))throw Error('Unsupported symbol unit '+ref);
    devices[ref]={symbol,source:m.source,mpn:attr?.Symbol===symbol?attr['Manufacturer Part']:null,
      local:Object.fromEntries(list.map(p=>[p.num,p.name]))};
    for(const p of list){
      const [x,y]=tip(c,p);
      points.push({x,y,pin:{ref,num:p.num,name:p.name,nc:get(id+'-'+p.id,'NO_CONNECT')==='yes'}});
    }
  }
  return {schema:'pin-evidence/1',schematic,page:page.docUuid,sha256:hash(raw),devices,...topology(lines,points)};
}

const unzip=String.raw`import sys,zipfile,io,json
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
 if sum(i.file_size for i in z.infolist())>16000000: raise ValueError('Large library')
 [file]=[n for n in z.namelist() if n.endswith('.elibu')]
 data=json.loads(z.read('symbol2.json'))['symbols']
 sys.stdout.buffer.write(json.dumps([data,z.read(file).decode('utf-8-sig')]).encode())`;
export function libraryPins(manifest,raw,id,lib){
  const docs=documents(raw);
  if(docs.some(d=>d.parseErrorCount))throw Error('Incomplete library document');
  if(manifest[id]?.path!==lib||manifest[id]?.uuid!==id||!docs.length||
     docs.some(d=>d.docType!=='SYMBOL'||d.docUuid!==id||d.deletedDoc)||
     docs.filter(d=>records(d,'PIN').length).length!==1)throw Error('Library identity mismatch');
  return Object.fromEntries(pins(parseV3LogDocument(raw)).map(p=>[p.num,p.name]));
}

async function download(e,session,cli){
  const ctl=await import('../../lceda-online-edit/scripts/lceda-ctl.mjs');
  const bin=ctl.findCli(cli,Boolean(cli));
  ctl.ensureClientVersionGate(bin,{minVersion:ctl.MIN_FULL_VERSION});
  const cache=new Map();
  for(const d of Object.values(e.devices)){
    if(!/^[a-f0-9]{32}\|[a-f0-9]{32}$/i.test(d.source??''))continue;
    const [id,lib]=d.source.split('|');
    for(let attempt=1;attempt<=2&&!cache.has(d.source);attempt++){
      try{
        const code="const f=await eda.sys_FileManager.getSymbolFileBySymbolUuid('"+id+"','"+lib+"','elibz2');"+
          "if(!f||f.size>1000000)return null;const a=new Uint8Array(await f.arrayBuffer());let s='';for(let i=0;i<a.length;i+=8192)s+=String.fromCharCode(...a.slice(i,i+8192));return btoa(s);";
        const r=ctl.invokeReadOnlyScript(bin,session,code,{timeout:30000});
        if(!r.ok||!r.value)throw Error(r.error?.message||'Unavailable');
        const bytes=Buffer.from(r.value,'base64');
        const [manifest,raw]=JSON.parse(execFileSync('python',['-I','-c',unzip],{input:bytes,maxBuffer:32000000}));
        cache.set(d.source,{library:libraryPins(manifest,raw,id,lib),
          librarySha256:hash(bytes),updated:manifest[id].updateTime,attempt});
      }catch(err){
        if(attempt===1&&err.message==='Incomplete library document')continue;
        cache.set(d.source,{error:String(err.message).slice(0,180),attempt});
      }
    }
    Object.assign(d,cache.get(d.source));
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {values:v}=parseArgs({options:Object.fromEntries(['dir','board','sch','session','cli','out'].map(k=>[k,{type:'string'}]))});
  const base=path.join(v.dir,'sch');
  const files=fs.readdirSync(base,{recursive:true}).filter(f=>/\.esch2$/i.test(f));
  if(files.length!==1)throw Error('Requires a single schematic page');
  const b=JSON.parse(fs.readFileSync(path.join(v.board,'board-meta.json'),'utf8'));
  const e=extract(fs.readFileSync(path.join(base,files[0]),'utf8'),b.schematicUuid);
  const folder=path.join(v.dir,'pcb');
  const boards=fs.readdirSync(folder,{recursive:true}).filter(f=>/\.epcb2$/i.test(f))
    .flatMap(f=>documents(fs.readFileSync(path.join(folder,f),'utf8')))
    .filter(d=>d.docType==='PCB'&&d.docUuid===b.uuid&&!d.deletedDoc&&!d.parseErrorCount);
  if(!b.uuid||boards.length!==1)throw Error('PCB mismatch');
  e.board=b.uuid;
  const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
  const pcb=read(path.join(v.board,'pcb-netlist.json'));
  const sch=read(v.sch??path.resolve(v.board,'../../sch-netlist.json'));
  if(!pcb.projectId||pcb.projectId!==sch.projectId)throw Error('Project mismatch');
  e.capture=hash(JSON.stringify([sch,pcb,read(path.join(v.board,'pcb-geometry.json'))]));
  if(v.session)await download(e,v.session,v.cli);
  fs.writeFileSync(v.out,JSON.stringify(e,null,2),{flag:'wx'});
  const all=Object.values(e.devices);
  console.log({parts:all.length,external:all.filter(d=>d.library).length,nets:e.nets.length,isolated:e.unconnected.length,error:all.find(d=>d.error)?.error});
}
