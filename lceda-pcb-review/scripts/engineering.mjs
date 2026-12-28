// Supplemental calculations only. Never authorizes fabrication.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const positive = x => Number.isFinite(x) && x > 0;
const text = x => typeof x === 'string' && !!x.trim();
function index(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const id = row[key];
    if (!text(id) || map.has(id)) throw Error('Missing or duplicate '+key+' '+id);
    map.set(id,row);
  }
  return map;
}

export function analyze({pcb,geometry,sch={parts:[]},sheets=[],spec={},previous,evidence,uuid}) {
  const parts=index(pcb.parts,'ref'), symbols=index(sch.parts,'ref');
  const locations=index(geometry.components,'designator');
  if (!parts.size) throw Error('Empty PCB');
  const pins=new Map(), nets=new Map();
  function add(ref,num,source,net,name,conflict=false) {
    if (!text(ref) || num==null || !String(num).trim()) throw Error('Invalid pin');
    const key=ref+'.'+num;
    if (!pins.has(key)) pins.set(key,{key,ref,num:String(num)});
    const row=pins.get(key);
    if (row.ref!==ref||row.num!==String(num))throw Error('Ambiguous pin key');
    if (row[source] || conflict) row.conflict=true;
    row[source]={net,name};
    if (source==='pcb' && text(net)) {
      if (!nets.has(net)) nets.set(net,new Set());
      nets.get(net).add(ref);
    }
  }
  for (const [source,map] of [['pcb',parts],['sch',symbols]])
    for (const [ref,p] of map)
      for (const [num,pin] of Object.entries(p.pins))
        add(ref,num,source,pin.net,pin.name,pin.hasConflict);
  if(evidence){
    const capture=createHash('sha256').update(JSON.stringify([sch,pcb,geometry])).digest('hex');
    if(evidence.capture!==capture||sheets.length||evidence.schema!=='pin-evidence/1'||!uuid||uuid!==evidence.board||
        !pcb.projectId||pcb.projectId!==sch.projectId)throw Error('Mixed or unbound pin evidence');
    const groups=new Map();
    for(const row of pins.values()){
      const n=row.sch?.net;
      if(!text(n))continue;
      if(!groups.has(n))groups.set(n,new Set());
      groups.get(n).add(row.key);
    }
    for(const net of evidence.nets){
      const keys=net.pins.map(p=>p.ref+'.'+p.num);
      const name=pins.get(keys[0])?.sch?.net,expected=groups.get(name);
      const exact=expected?.size===keys.length&&new Set(keys).size===keys.length&&keys.every(k=>expected.has(k));
      const anonymous=net.name===null&&keys.length>=2&&/^\$\d+N\d+$/.test(name);
      for(const p of net.pins){
        add(p.ref,p.num,'static',anonymous&&exact?name:net.name,p.name,
          !exact||net.conflict||p.nc||net.labels.length>1||(!anonymous&&net.labels[0]!==net.name));
        const row=pins.get(p.ref+'.'+p.num);
        row.static.labels=net.labels;
        if(symbols.get(p.ref)?.pins[p.num]?.noConnected)row.conflict=true;
        row.static.byEndpoints=anonymous&&exact;
        const alias=row.pcb?.net;
        if(anonymous&&exact&&alias!==name&&/^\$\d+N\d+$/.test(alias)){
          const same=[...pins.values()].filter(q=>q.pcb?.net===alias);
          row.renumbered=same.length===keys.length&&same.every(q=>expected.has(q.key)&&!q.conflict);
        }
      }
    }
    for(const p of evidence.unconnected){
      add(p.ref,p.num,'static','',p.name);
      const row=pins.get(p.ref+'.'+p.num);
      row.nc=p.nc===true&&symbols.get(p.ref)?.pins[p.num]?.noConnected===true&&row.sch?.net===''&&row.pcb?.net==='';
      if(row.sch?.net||row.pcb?.net)row.conflict=true;
    }
  }
  for (const page of sheets) for (const net of page.nets)
    for (const p of net.pins) add(p.ref,p.num,'static',net.name,p.name);
  for (const row of pins.values()) {
    const values=[row.pcb,row.sch,row.static].map(x=>x?.net).filter(text);
    row.status=row.conflict?'CONFLICT':row.renumbered?'AUTO_NAME_REVIEW':new Set(values).size>1 ? 'CONFLICT' :
      row.nc ? 'EXPLICIT_NC' : values.length===3 ? 'MATCH' : 'UNVERIFIED';
  }
  const pinChecks=[];
  for (const [ref,device] of Object.entries(spec.devices??{})) {
    const info=evidence?.devices[ref];
    const library=evidence?info?.library:device.library;
    const librarySource=evidence?(!info?.error&&info?.mpn===device.mpn&&/^[a-f0-9]{32}\|[a-f0-9]{32}$/i.test(info?.source)&&
      /^[a-f0-9]{64}$/.test(info.librarySha256)?info.source:undefined):device.librarySource;
    const numbers=new Set([...Object.keys(device.datasheet??{}),...Object.keys(library??{}),
      ...[...pins.values()].filter(p=>p.ref===ref).map(p=>p.num)]);
    if (!numbers.size) throw Error('No pins '+ref);
    for (const num of numbers) {
      const row=pins.get(ref+'.'+num);
      const pads=geometry.componentPads.filter(p=>p.designator===ref && String(p.padNumber)===num);
      const names=[device.datasheet?.[num],library?.[num],row?.sch?.name];
      if(evidence)names.push(info?.local?.[num],row?.static?.name);
      const identified=text(device.mpn) && parts.get(ref)?.mpn===device.mpn &&
        symbols.get(ref)?.mpn===device.mpn && text(device.source) && text(librarySource);
      const status=!identified || !names.every(text) || !pads.length ? 'UNVERIFIED' :
        new Set(names).size>1 || pads.some(p=>p.net!==row?.pcb?.net) || row?.status==='CONFLICT'
          ? 'REVIEW' : ['MATCH','EXPLICIT_NC'].includes(row?.status) ? row.status : 'UNVERIFIED';
      pinChecks.push({ref,num,names,pads:pads.map(p=>p.net),status,source:device.source,librarySource,librarySha256:info?.librarySha256,netStatus:row?.status});
    }
  }
  const groups={};
  for (const [ref,p] of parts) {
    const label=[p.name,p.mpn,...Object.values(p.pins).map(x=>x.net)].join(' ');
    const group=/USB|VBUS|D\+|D-/i.test(label)?'USB':/SDA|SCL|MOSI|MISO|UART|CAN[HL]/i.test(label)?'bus':
      /XTAL|OSC|CLK/i.test(label)?'clock':/ADC|DAC|VREF/i.test(label)?'analog':
      /VCC|VDD|VIN|VOUT|\dV\d?/i.test(label)?'power':'other';
    (groups[group]??=[]).push(ref);
  }
  const powerNets=[...nets].filter(([name])=>/^(?:V(?:CC|DD|IN|OUT|BAT|BUS|REF)|[+-]?\d+(?:\.\d+)?V\d*)/i.test(name))
    .map(([net,refs])=>({net,members:[...refs]}));
  const rails=(spec.rails??[]).map(r=>{
    const loads=r.loads??[];
    const members=[...(nets.get(r.output)??[])];
    const valid=r.input!==r.output && nets.get(r.input)?.has(r.ref) && members.includes(r.ref)
      && loads.length && new Set(loads.map(x=>x.ref)).size===loads.length
      && loads.every(x=>x.ref!==r.ref && members.includes(x.ref) && positive(x.amps))
      && [r.vin,r.vout,r.limitA].every(positive) && text(r.source);
    const edge={ref:r.ref,input:r.input,output:r.output,members,source:r.source};
    if (!valid) return {...edge,status:'UNVERIFIED'};
    const amps=loads.reduce((sum,x)=>sum+x.amps,0);
    const marginA=r.limitA-amps;
    const result={...edge,amps,marginA,status:marginA<0?'OVERLOAD':'ESTIMATE'};
    if (r.kind==='LDO') {
      if (r.vin<=r.vout) return {...edge,status:'REVIEW'};
      result.lossW=(r.vin-r.vout)*amps;
      if (positive(r.thetaJA) && Number.isFinite(r.ambientC)) {
        result.junctionC=r.ambientC+r.thetaJA*result.lossW;
        if (Number.isFinite(r.maxC) && result.junctionC>r.maxC) result.status='OVERHEAT';
      }
    }
    return result;
  });
  // Follow explicitly supplied regulator edges. A loop or multiple drivers needs review.
  const byOutput=new Map();
  for (const rail of rails) {
    if (!byOutput.has(rail.output)) byOutput.set(rail.output,[]);
    byOutput.get(rail.output).push(rail);
  }
  for (const rail of rails) {
    const chain=[rail.output];
    let cursor=rail;
    while (cursor) {
      chain.unshift(cursor.input);
      if (byOutput.get(cursor.output).length!==1 || chain.slice(1).includes(cursor.input)) {
        rail.topology='REVIEW';
        break;
      }
      cursor=byOutput.get(cursor.input)?.[0];
    }
    rail.chain=chain;
  }
  const analog=(spec.analog??[]).map(a=>{
    const item={ref:a.ref,kind:a.kind,source:a.source,status:'ESTIMATE'};
    if (parts.has(a.ref) && text(a.source)) {
      if (a.kind==='crystal' && Array.isArray(a.caps) && a.caps.length===2 &&
          new Set(a.caps).size===2 && Number.isFinite(a.strayPf) && a.strayPf>=0) {
        const legs=Object.values(parts.get(a.ref).pins).map(p=>p.net).filter(text);
        const caps=a.caps.map(ref=>parts.get(ref));
        const pf=caps.map(c=>Number(/^([0-9.]+)\s*pF$/i.exec(c?.name)?.[1]));
        const signals=caps.map(c=>Object.values(c?.pins??{}).map(p=>p.net));
        if (pf.every(positive) && !legs.includes('GND') && new Set(legs).size===2 &&
            signals.every(s=>s.length===2 && s.includes('GND') && s.some(n=>legs.includes(n))) &&
            legs.every(n=>signals.some(s=>s.includes(n))))
          return {...item,loadPf:pf[0]*pf[1]/(pf[0]+pf[1])+a.strayPf};
      }
      if (a.kind==='RC' && positive(a.ohms) && positive(a.farads))
        return {...item,cutoffHz:1/(2*Math.PI*a.ohms*a.farads)};
      if (a.kind==='noninverting' && [a.rf,a.rg,a.gbwHz].every(positive)) {
        const gain=1+a.rf/a.rg;
        return {...item,gain,bandwidthHz:a.gbwHz/gain};
      }
      if (a.kind==='ADC' && positive(a.vref) && Number.isInteger(a.bits) && a.bits>0 && a.bits<=32 && Number.isFinite(a.inputV))
        return {...item,lsbV:a.vref/2**a.bits,status:a.inputV<0 || a.inputV>a.vref?'OUT_OF_RANGE':'ESTIMATE'};
    }
    return {...item,status:'UNVERIFIED'};
  });
  const alternatives=(spec.alternatives??[]).map(a=>{
    const p=parts.get(a.ref), device=spec.devices?.[a.ref];
    const checks=pinChecks.filter(x=>x.ref===a.ref);
    const complete=p && text(p.footprint) && text(a.footprint) && text(a.mpn) && text(a.source)
      && [a.requiredV,a.requiredA,a.maxV,a.maxA].every(positive) && checks.length &&
      checks.every(x=>x.status==='MATCH') && a.pins;
    return {ref:a.ref,mpn:a.mpn,status:!complete?'UNVERIFIED':
      p.footprint!==a.footprint || a.maxV<a.requiredV || a.maxA<a.requiredA ||
      Object.keys(a.pins).length!==checks.length || checks.some(x=>device.datasheet[x.num]!==a.pins[x.num])
        ? 'INCOMPATIBLE':'MANUAL_REVIEW'};
  });
  const snapshot=Object.fromEntries([...new Set([...parts.keys(),...locations.keys(),...symbols.keys()])].sort().map(ref=>{
    const p=parts.get(ref), g=locations.get(ref);
    return [ref,{identity:[p?.name,p?.mpn,p?.lcsc,p?.footprint,p?.addIntoBom],
      placement:[g?.x,g?.y,g?.rotation,g?.layer],
      pins:[...pins.values()].filter(x=>x.ref===ref).sort((a,b)=>a.key.localeCompare(b.key))}];
  }));
  let changes=null;
  if (previous) {
    if (previous.schema!=='engineering/1' || !previous.snapshot) throw Error('Invalid baseline');
    changes=[];
    for (const ref of new Set([...Object.keys(previous.snapshot),...Object.keys(snapshot)])) {
      const before=Object.hasOwn(previous.snapshot,ref) && previous.snapshot[ref];
      const now=Object.hasOwn(snapshot,ref) && snapshot[ref];
      if (!before || !now) changes.push({ref,change:now?'added':'removed'});
      else for (const field of Object.keys(now))
        if (JSON.stringify(before[field])!==JSON.stringify(now[field])) changes.push({ref,change:field});
    }
  }
  return {schema:'engineering/1',status:'MANUAL_REVIEW',spec,groups,powerNets,rails,analog,alternatives,pinChecks,
    pinEvidence:evidence,discrepancies:[...pins.values()].filter(x=>x.status!=='MATCH'),snapshot,changes};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {values:v}=parseArgs({options:Object.fromEntries(['board','sch','static','evidence','spec','previous'].map(k=>[k,{type:'string'}]))});
  const read=f=>f?JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')):undefined;
  const result=analyze({uuid:v.evidence?read(path.join(v.board,'board-meta.json')).uuid:undefined,pcb:read(path.join(v.board,'pcb-netlist.json')),geometry:read(path.join(v.board,'pcb-geometry.json')),
    sch:read(v.sch),sheets:read(v.static),evidence:read(v.evidence),spec:read(v.spec),previous:read(v.previous)});
  console.log(JSON.stringify(result,null,2));
}
