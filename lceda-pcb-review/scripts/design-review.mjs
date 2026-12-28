import {physical} from './physical.mjs';
import {branchPath,closestTracks,inspectConnections} from './board-checks.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {analyze} from './engineering.mjs';
import {render} from './review-html.mjs';

const finite=Number.isFinite, mm=0.0254;
const point=p=>finite(p?.x)&&finite(p?.y);
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)*mm;
const round=x=>finite(x)?+x.toFixed(4):null;
const text=x=>typeof x==='string'&&x.trim().length>0;
const segment=(p,a,b)=>{
  const dx=b.x-a.x,dy=b.y-a.y;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));
  return dist(p,{x:a.x+t*dx,y:a.y+t*dy});
};

// Only trace unbranched centerlines. Never infer connectivity through a pour.
export function route(g,net,ends) {
  const lines=g.tracks.filter(t=>t.net===net);
  const vias=g.vias.filter(v=>v.net===net);
  const summary={net,vias:vias.length,segments:lines.length,status:'UNVERIFIED'};
  if (!lines.length || lines.some(t=>![t.x1,t.y1,t.x2,t.y2,t.layer].every(finite))) return summary;
  const graph=new Map(), key=(x,y,z)=>[x.toFixed(4),y.toFixed(4),z].join(',');
  const link=(a,b,len)=>{
    for(const [u,v] of [[a,b],[b,a]]) {
      if(!graph.has(u)) graph.set(u,[]);
      graph.get(u).push([v,len]);
    }
  };
  let total=0;
  for(const t of lines){
    const length=Math.hypot(t.x1-t.x2,t.y1-t.y2)*mm;
    total+=length;
    link(key(t.x1,t.y1,t.layer),key(t.x2,t.y2,t.layer),length);
  }
  summary.totalMm=round(total);
  if(!Array.isArray(g.arcs)||!Array.isArray(g.pours)||!Array.isArray(ends)||ends.length!==2 || g.arcs?.some(a=>a.net===net)||g.pours?.some(p=>p.net===net))return summary;
  for(const v of vias){
    if(!point(v)||v.viaType!==0)return summary;
    link(key(v.x,v.y,1),key(v.x,v.y,2),0);
  }
  const ids=ends.map(id=>{
    const pads=g.componentPads.filter(p=>p.designator+'.'+p.padNumber===id&&p.net===net);
    if(pads.length!==1||!point(pads[0]))return;
    const p=pads[0];
    const matches=[...graph.keys()].filter(k=>{
      const [x,y,z]=k.split(',').map(Number);
      return z===p.layer&&Math.hypot(p.x-x,p.y-y)<0.072;
    });
    if(matches.length===1)return matches[0];
  });
  if(!ids.every(Boolean)||ids[0]===ids[1]||[...graph.values()].some(v=>v.length>2))return summary;
  let node=ids[0],length=0;
  const seen=new Set();
  while(node!==ids[1]){
    seen.add(node);
    const next=graph.get(node).filter(([k])=>!seen.has(k));
    if(next.length!==1)return summary;
    node=next[0][0];length+=next[0][1];
  }
  if(seen.size+1!==graph.size||graph.get(node).length!==1)return summary;
  return {...summary,status:'PLANAR_ONLY',pathMm:round(length)};
}

export function review(input){
  const {pcb,geometry:g,spec:s={},uuid,previous,mechanical}=input;
  if(!Array.isArray(g.tracks)||!Array.isArray(g.vias)||!Array.isArray(g.componentPads))throw Error('Missing geometry');
  if(!text(uuid)|| previous&&(previous.uuid!==uuid||previous.schema!=='design/1'))throw Error('Missing board ID or wrong baseline');
  const checked=structuredClone(s);
  const conflicts=[];
  for(const [ref,doc] of Object.entries(input.pdf??{})){
    const d=checked.devices?.[ref];
    if(!d||d.mpn!==doc.mpn||!doc.mpn||!d.source||!/^[a-f0-9]{64}$/.test(doc.sha256))throw Error('PDF identity mismatch '+ref);
    for(const [num,p] of Object.entries(doc.pins)){
      if(!text(p.name)||!Number.isInteger(p.page)||p.page<1)throw Error('Invalid PDF pin');
      const old=d.datasheet?.[num];
      if(old&&old!==p.name)conflicts.push([ref,num,old,p]);
      (d.datasheet??={})[num]=p.name;
    }
  }
  const base=analyze({...input,spec:checked,previous:previous?.base});
  base.pdf=input.pdf;
  for(const [ref,num] of conflicts)base.pinChecks.find(x=>x.ref===ref&&x.num===num).status='REVIEW';
  const parts=new Map(pcb.parts.map(p=>[p.ref,p]));
  const pins=new Map(g.componentPads.map(p=>[p.designator+'.'+p.padNumber,p]));
  const comps=new Map(g.components.map(c=>[c.designator,c]));
  const rows=[];
  const evidence=(ref,pin)=>{
    const q=parts.get(ref)?.pins?.[pin],matching=g.componentPads.filter(p=>p.designator===ref&&String(p.padNumber)===String(pin));
    const symbol=input.sch?.parts.find(p=>p.ref===ref)?.pins?.[pin];
    return text(q?.net)&&!q.hasConflict&&matching.length>0&&matching.every(p=>p.net===q.net)&&(!input.sch||symbol?.net===q.net);
  };
  function add(group,id,status,detail,source='',at=comps.get(id)){
    rows.push({group,id,status,detail,source,x:point(at)?at.x:null,y:point(at)?at.y:null});
  }
  const measurements=physical(g,s,input.stack,input.solver,add);
  for(const [ref,num,old,p] of conflicts)add('手册差异',ref+'.'+num,'REVIEW',
    old+' → '+p.name+'，PDF 第 '+p.page+' 页',checked.devices[ref].source,pins.get(ref+'.'+num));
  inspectConnections(input.sch,pcb,add,g);
  if(mechanical){
    if(!input.runId||mechanical.runId!==input.runId)throw Error("Mechanical report capture mismatch");
    if(!mechanical.boardReports.some(b=>b.boardUuid===uuid))throw Error('Wrong mechanical report');
    for(const f of mechanical.findings.filter(f=>!f.boardUuid||f.boardUuid===uuid))
      add('DRC / DFM',f.code,f.severity,f.title+' '+f.evidence+' '+f.fix,'audit-bundle',f.coord);
  } else add('DRC / DFM','DRC','UNVERIFIED','未附客户端审查结果');
  if(!input.sheets?.length&&!input.evidence?.nets?.length)add('网表','静态网表','UNVERIFIED','未提供独立静态数据，不能完成三方核验');
  for(const x of base.discrepancies)add('网表',x.key,x.status,JSON.stringify(x),'SCH / PCB / static',pins.get(x.key));
  for(const x of base.pinChecks)add('手册',x.ref+'.'+x.num,x.status,JSON.stringify(x),x.source,pins.get(x.ref+'.'+x.num));
  for(const x of [...base.analog,...base.rails,...base.alternatives])
    add('工程估算',x.ref,x.status,JSON.stringify(x),x.source);
  for(const x of base.changes??[])add('变更',x.ref,'REVIEW',x.change);
  for(const rule of s.requirements??[]){
    const {ref,pin,mpn,source,feature}=rule, p=parts.get(ref), q=p?.pins?.[pin];
    const id=ref+'.'+pin, pad=pins.get(id);
    const linked=text(q?.net)&&g.componentPads.some(v=>v.designator===ref&&String(v.padNumber)===String(pin)&&v.net===q.net);
    const known=q && pad && pad.net===q.net && (!linked||evidence(ref,pin)) && text(source)&&text(mpn)&&p.mpn===mpn&&text(feature)&&!q.hasConflict;
    const ok=linked&&(!rule.net||rule.net===q.net);
    add('需求',id,!known||typeof rule.required!=='boolean'?'UNVERIFIED':!rule.required?'OPTIONAL':ok?'CONNECTED':'CONFLICT',
      feature+' · '+(q?.net||'NC')+' · '+(rule.action??''),source,pad);
  }
  for(const r of s.limits??[]){
    const {ref,mpn,source,parameter,unit,min,max,value}=r;
    const known=text(mpn)&&parts.get(ref)?.mpn===mpn&&text(source)&&text(parameter)&&text(unit)&&
      finite(value)&&(finite(min)||finite(max))&&[min,max].every(v=>v===undefined||finite(v))&&!(min>max);
    const margin=known?Math.min(value-(min??-Infinity),(max??Infinity)-value):null;
    add('参数与降额',ref,!known?'UNVERIFIED':margin<0?'OUT_OF_RANGE':'IN_RANGE',
      parameter+' = '+value+' '+unit+' · 余量 '+(round(margin)??'?')+' '+unit+' · '+(r.condition??''),source);
  }
  for(const mode of s.modes??[]){
    for(const m of s.mos??[]){
      const p=parts.get(m.ref), names=['G','S','D'];
      const nets=names.map(k=>p?.pins?.[m[k]]?.net);
      const [gate,src,drain]=nets.map(n=>mode.volts?.[n]);
      const sign=m.kind==='P'?-1:1;
      const valid=text(m.source)&&text(m.mpn)&&m.mpn===p?.mpn&&['P','N'].includes(m.kind)&&
        names.every(k=>evidence(m.ref,m[k]))&&new Set(names.map(k=>String(m[k]))).size===3&&nets.every(text)&&[gate,src,drain,m.driveV,m.vf].every(finite)&&m.driveV>0&&m.vf>0;
      const drive=sign*(gate-src), diode=sign*(src-drain);
      const warnings=[];
      if(drive>=m.driveV)warnings.push('达到给定驱动电压');
      else if(drive>0)warnings.push('导通程度待核');
      else warnings.push('无正向驱动');
      if(diode>=m.vf)warnings.push('体二极管有正向偏置条件');
      if(finite(m.maxVgs)&&Math.abs(gate-src)>m.maxVgs)warnings.push('VGS 超限');
      add('工况 '+mode.name,m.ref,!valid?'UNVERIFIED':warnings.length>1?'REVIEW':'ESTIMATE',
        'G/S/D '+nets.join('/')+' · '+(valid?'VGS '+round(gate-src)+' V · '+warnings.join('，'):'缺少端电压或器件证据'),m.source);
    }
  }
  for(const n of s.signals??[]){
    const result=route(g,n.net,n.ends);
    add('信号路径',n.net,result.status,JSON.stringify(result),'直线段，不含过孔垂直长度');
    for(const v of g.vias.filter(v=>v.net===n.net&&point(v))){
      const nearest=Math.min(...g.vias.filter(w=>w.net===(n.returnNet??'GND')&&point(w)).map(w=>dist(v,w)));
      add('换层回流',n.net,!finite(nearest)?'UNVERIFIED':finite(n.maxMm)&&nearest>n.maxMm?'REVIEW':'MEASURED',
        '最近回流过孔中心距 '+(round(nearest)??'未知')+' mm · 另核参考面连续性','PCB',v);
    }
  }
  for(const pair of s.pairs??[]){
    const id=pair.a+'/'+pair.b;
    const clearance=closestTracks(g,pair.a,pair.b);
    add('线段间距',id,!clearance?'UNVERIFIED':clearance.edgeMm<=0?'REVIEW':'MEASURED',
      clearance?'同层直线铜边最小间距 '+clearance.edgeMm+' mm，层 '+clearance.layer+'，线段坐标 mil '+JSON.stringify(clearance.segments):'缺少可比的同层直线',
      '不含焊盘、过孔、圆弧和铜皮');
    const nets=[pair.a,pair.b];
    const primary=nets.map(net=>s.signals?.find(n=>n.net===net)?.ends);
    const scopes=[{ends:primary},...(pair.alternates??[])];
    for(const [i,scope] of scopes.entries()){
      const label=i?id+' #'+i:id;
      const ends=scope?.ends;
      const defined=pair.a!==pair.b&&Array.isArray(ends)&&ends.length===2&&
        ends.every(list=>Array.isArray(list)&&list.length===2&&list.every(text));
      if(!defined){
        add('差分',label,'UNVERIFIED','须提供不同网络和两组明确端点');
        continue;
      }
      const strict=nets.map((net,j)=>route(g,net,ends[j]));
      const paths=nets.map((net,j)=>branchPath(g,net,ends[j]));
      if(!paths.every(Boolean)){
        add('差分',label,'UNVERIFIED','无法建立唯一端点路径 '+JSON.stringify(ends));
        continue;
      }
      const skew=round(Math.abs(paths[0].planarMm-paths[1].planarMm));
      const qualified=paths.some(p=>p.offsets.length);
      const limit=finite(pair.maxSkewMm)&&pair.maxSkewMm>=0;
      const state=limit&&skew>pair.maxSkewMm?'REVIEW':qualified?'PROJECTED':
        strict.every(p=>finite(p.pathMm))?'PLANAR_ONLY':'BRANCH_ONLY';
      const descriptions=paths.map((p,j)=>{
        const offsets=p.offsets.map(v=>'层 '+v.layer+' ('+v.x+', '+v.y+') mil 偏移 '+v.offsetMm+' mm');
        return nets[j]+' '+p.ends.join(' → ')+' 平面 '+p.planarMm+' mm，路径过孔 '+p.pathVias+' 个'+
          (p.otherPads.length?'，同网其他焊盘 '+p.otherPads.join(', '):'')+
          (offsets.length?'，全网过孔投影 '+offsets.join('，'):'');
      });
      add('差分',label,state,'端点平面长度差 '+skew+' mm，'+
        (limit?'指定上限 '+pair.maxSkewMm+' mm':'未设上限')+'。'+descriptions.join('。'),
        '端点中心线估算，未计垂直长度及偏移，不判阻抗或时延');
    }
  }
  // User-supplied rectangular voids in board mil. Test segment/box intersection in projection.
  for(const box of s.zones??[]){
    const {left,right,bottom,top}=box;
    if(![left,right,bottom,top].every(finite)||left>=right||bottom>=top||!text(box.source))
      throw Error('Invalid zone');
    for(const t of g.tracks.filter(t=>box.nets.includes(t.net)&&box.layers.includes(t.layer))){
      let lo=0,hi=1;
      for(const [a,b,min,max] of [[t.x1,t.x2,left,right],[t.y1,t.y2,bottom,top]]){
        if(a===b){if(a<min||a>max)hi=-1;continue}
        const u=(min-a)/(b-a),v=(max-a)/(b-a);
        lo=Math.max(lo,Math.min(u,v));hi=Math.min(hi,Math.max(u,v));
      }
      if(lo<=hi)add('禁布区',t.net,'REVIEW','走线中心投影进入 '+box.name,box.source,
        {x:t.x1+lo*(t.x2-t.x1),y:t.y1+lo*(t.y2-t.y1)});
    }
  }
  if(!s.zones?.length)add('回流面','参考面','UNVERIFIED','缺少参考面开槽或禁布区边界，请在客户端查看实际铺铜');
  for(const loop of s.loops??[]){
    const ps=loop.pins.map(k=>g.componentPads.filter(p=>p.designator+'.'+p.padNumber===k).length===1?pins.get(k):undefined);
    const valid=ps.length>=3&&ps.every(point)&&new Set(loop.pins).size===ps.length;
    let area=0;
    if(valid)ps.forEach((p,i)=>{const q=ps[(i+1)%ps.length];area+=p.x*q.y-q.x*p.y});
    add('电源环路',loop.name,valid?'ESTIMATE':'UNVERIFIED',loop.pins.join(' → ')+
      (valid?' · 锚点多边形 '+round(Math.abs(area)*mm*mm/2)+' mm²，非实际回路面积':''),loop.source,ps[0]);
  }
  for(const c of s.clearances??[]){
    const a=g.componentPads.filter(p=>p.designator+'.'+p.padNumber===c.pin).length===1?pins.get(c.pin):undefined;
    const lines=g.tracks.filter(t=>t.net===c.net);
    const distance=point(a)&&lines.length?Math.min(...lines.map(t=>segment(a,{x:t.x1,y:t.y1},{x:t.x2,y:t.y2}))):NaN;
    add('敏感节点',c.pin,!finite(distance)?'UNVERIFIED':distance<c.minMm?'REVIEW':'MEASURED',
      '至 '+c.net+' 线段中心投影 '+(round(distance)??'未知')+' mm，不含铺铜','PCB',a);
  }
  const boxes=[];
  for(const b of s.bodies??[]){
    const c=comps.get(b.ref);
    if(!point(c)||![1,2].includes(c.layer)||![b.width,b.depth,b.height].every(v=>finite(v)&&v>0)||!text(b.source)){
      add('机械',b.ref,'UNVERIFIED','缺少尺寸、面别或来源');continue;
    }
    if(finite(b.room)&&b.height>b.room)add('机械',b.ref,'REVIEW','高度超过空间',b.source);
    for(const a of boxes)if(c.layer===a.c.layer&&Math.abs(c.x-a.c.x)*mm<(a.b.width+b.width)/2&&
      Math.abs(c.y-a.c.y)*mm<(a.b.depth+b.depth)/2)add('机械',b.ref,'REVIEW','包围盒与 '+a.b.ref+' 相交',b.source);
    boxes.push({c,b});
  }
  for(const rule of s.pinRules??[]){
    const {ref,pin,source,mpn}=rule,id=ref+'.'+pin;
    const part=parts.get(ref),net=part?.pins?.[pin]?.net;
    const identity=text(source)&&text(mpn)&&mpn===part?.mpn&&pins.has(id);
    const resistor=parts.get(rule.pull);
    const endpoints=Object.values(resistor?.pins??{}).map(v=>v.net);
    const pull=rule.pull?text(net)&&text(rule.rail)&&rule.rail!==net&&endpoints.length===2&&
      endpoints.includes(net)&&endpoints.includes(rule.rail)&&text(rule.value)&&resistor.name===rule.value:true;
    const valid=identity&&pins.get(id)?.net===net&&(!text(net)||evidence(ref,pin))&&(!rule.pull||Object.keys(resistor?.pins??{}).every(k=>evidence(rule.pull,k)))&&(text(rule.pull)||text(rule.net)||rule.nc===true);
    const ok=(!rule.net||net===rule.net)&&(!rule.nc||net==='')&&pull;
    add('外围要求',id,!valid?'UNVERIFIED':ok?'MATCH':'REVIEW',
      JSON.stringify(rule)+' · 实际 '+net+' '+(resistor?.name??'')+' '+endpoints.join('/'),source,pins.get(id));
  }
  for(const l of s.loads??[]){
    const {ref,source,mpn,kind,volts,amps,ohms,duty,watts}=l;
    let loss;
    if(finite(duty)&&duty>=0&&duty<=1){
      if(kind==='resistive'&&finite(volts)&&finite(ohms)&&ohms>0)loss=volts**2/ohms*duty;
      if(kind==='mos'&&finite(amps)&&finite(ohms)&&ohms>0&&text(l.condition))loss=amps**2*ohms*duty;
      if(kind==='diode'&&finite(amps)&&amps>=0&&finite(volts)&&volts>=0)loss=volts*amps*duty;
    }
    const valid=text(source)&&text(mpn)&&parts.get(ref)?.mpn===mpn&&finite(loss);
    add('功耗',ref,!valid?'UNVERIFIED':finite(watts)&&loss>watts?'OVERLOAD':'ESTIMATE',
      kind+' · '+(valid?round(loss)+' W':'参数不足')+' · '+(l.condition??''),source);
  }
  if(previous){
    for(const key of ['tracks','vias','arcs','pours','componentPads'])
      if(JSON.stringify(previous.geometry[key])!==JSON.stringify(g[key]))
        add('变更',key,'REVIEW','数据或顺序已变化，需复查');
    if(JSON.stringify(previous.base.spec)!==JSON.stringify(s))add('变更','spec','REVIEW','工况或核查参数有变');
  }
  const mounts=new Set(s.mounts??[]);
  for(const ref of mounts){
    const pads=g.componentPads.filter(p=>p.designator===ref);
    add('机械',ref,pads.length?'REVIEW':'UNVERIFIED',pads.map(p=>p.padNumber+'='+p.net).join(' ')+' · 核实固定片通断与插拔空间');
  }
  if(!boxes.length)add('机械','尺寸','UNVERIFIED','未提供器件包围盒');
  const counts={parts:parts.size,pins:[...parts.values()].reduce((v,p)=>v+Object.keys(p.pins).length,0),matched:base.pinChecks.filter(p=>p.status==='MATCH'&&parts.get(p.ref)?.pins?.[p.num]).length};
  if(input.evidence){
    const entries=Object.entries(input.evidence.devices);
    counts.external=entries.filter(([,d])=>d.library&&!d.error).length;
    for(const [ref,d] of entries)if(!d.library||d.error)
      add('符号库',ref,'UNVERIFIED',d.error||'缺少独立符号来源',d.source,comps.get(ref));
    for(const [ref,d] of entries)if(d.library&&!d.error){
      const numbers=new Set([...Object.keys(d.local),...Object.keys(d.library)]);
      const diff=[...numbers].filter(k=>!text(d.local[k])||d.local[k]!==d.library[k]);
      if(diff.length)add('符号库',ref,'REVIEW','库与工程引脚定义不符或缺失 '+diff.join(', '),d.source);
    }
    for(const n of input.evidence.nets)if(n.labels.length>1)
      add('网络别名',n.labels.join(' / '),'REVIEW',n.pins.map(p=>p.ref+'.'+p.num).join(', '),'静态连线');
  }
  counts.explicitNC=base.pinChecks.filter(p=>p.status==='EXPLICIT_NC').length;
  add('覆盖率','明确不连接','MANUAL_REVIEW',counts.explicitNC+' 脚有双重 NC 证据，另计，仍须核查手册是否允许悬空');
  add('覆盖率','逐脚','MANUAL_REVIEW',counts.matched+' / '+counts.pins+' 逻辑脚满足四方匹配条件');
  counts.documented=base.pinChecks.filter(x=>text(x.source)&&text(x.names[0])&&parts.get(x.ref)?.pins?.[x.num]).length;
  const priority=['P0','BLOCKER','CONFLICT','P1','OVERLOAD','OVERHEAT','OUT_OF_RANGE','REVIEW','P2'];
  const order=r=>r.group==='网表'&&r.status==='UNVERIFIED'?100:priority.includes(r.status)?priority.indexOf(r.status):20;
  rows.sort((a,b)=>order(a)-order(b));
  return {schema:'design/1',uuid,runId:input.runId,status:'MANUAL_REVIEW',counts,rows,base,measurements,geometry:g};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const {values:v}=parseArgs({options:Object.fromEntries(['board','sch','spec','static','pdf','solver','evidence','previous','mechanical','out'].map(k=>[k,{type:'string'}]))});
 const read=f=>f?JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')):undefined;
 const file=n=>read(path.join(v.board,n+'.json'));
 const runId=v.mechanical?read(path.resolve(v.board,'../../meta.json')).runId:undefined;
 const report=review({pdf:read(v.pdf),solver:read(v.solver),stack:fs.existsSync(path.join(v.board,"stackup.json"))?file("stackup"):undefined,runId,pcb:file('pcb-netlist'),geometry:file('pcb-geometry'),uuid:file('board-meta').uuid,
   sch:read(v.sch),sheets:read(v.static),evidence:read(v.evidence),spec:read(v.spec),previous:read(v.previous),mechanical:read(v.mechanical)});
 fs.mkdirSync(v.out,{recursive:true});
 for(const [name,data] of [['impedance.json',JSON.stringify(report.measurements,null,2)],['review.json',JSON.stringify(report,null,2)],['index.html',render(report)]])
   fs.writeFileSync(path.join(v.out,name),data,{flag:'wx'});
 console.log(report.status,report.counts);
}
