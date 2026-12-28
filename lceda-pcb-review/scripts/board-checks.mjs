// Supplementary observations only. Coordinates and widths are in mil.
const finite=Number.isFinite;
const mm=v=>+(v*.0254).toFixed(5);
const start=t=>({x:t.x1,y:t.y1}),end=t=>({x:t.x2,y:t.y2});
const length=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const valid=t=>[t.x1,t.x2,t.y1,t.y2,t.width,t.layer].every(finite)&&t.width>0&&length(start(t),end(t))>0;
function project(p,t){
  const dx=t.x2-t.x1,dy=t.y2-t.y1;
  const u=Math.max(0,Math.min(1,((p.x-t.x1)*dx+(p.y-t.y1)*dy)/(dx*dx+dy*dy)));
  const q={x:t.x1+dx*u,y:t.y1+dy*u,u};
  return {...q,d:length(q,p)};
}
function intersects(a,b){
  const cross=(t,x,y)=>(t.x2-t.x1)*(y-t.y1)-(t.y2-t.y1)*(x-t.x1);
  const cuts=(t,u)=>cross(t,u.x1,u.y1)*cross(t,u.x2,u.y2)<0;
  return cuts(a,b)&&cuts(b,a);
}
function gap(a,b){
  if(intersects(a,b))return 0;
  return Math.min(project(start(a),b).d,project(end(a),b).d,project(start(b),a).d,project(end(b),a).d);
}
export function closestTracks(g,a,b){
  const lines=n=>g.tracks.filter(t=>t.net===n);
  const left=lines(a),right=lines(b);
  if(!a||!b||a===b||![...left,...right].every(valid))return null;
  let best;
  for(const t of left)for(const u of right){
    if(t.layer!==u.layer)continue;
    const clearance=gap(t,u)-(t.width+u.width)/2;
    if(!best||clearance<best.clearance)best={clearance,t,u};
  }
  if(!best)return null;
  const {clearance,t,u}=best;
  return {edgeMm:mm(clearance),layer:t.layer,segments:[t,u].map(s=>[s.x1,s.y1,s.x2,s.y2])};
}

// A branch can have a unique path even when the net has more than two pads.
// Do not choose the shortest path through cycles or infer links through copper fills.
export function branchPath(g,net,ends){
  const tracks=g.tracks.filter(t=>t.net===net),vias=g.vias.filter(v=>v.net===net);
  if(!net||!Array.isArray(ends)||ends.length!==2||ends[0]===ends[1]||!tracks.length||
     !tracks.every(t=>valid(t)&&[1,2].includes(t.layer))||!Array.isArray(g.arcs)||!Array.isArray(g.pours)||
     [...g.arcs,...g.pours].some(p=>p.net===net))return null;
  const key=(p,l)=>[p.x.toFixed(4),p.y.toFixed(4),l].join(',');
  const graph=new Map(),cuts=tracks.map(t=>[{...start(t),u:0},{...end(t),u:1}]);
  let edges=0;
  function link(a,b,len,via=false){
    for(const [u,v] of [[a,b],[b,a]]){
      if(!graph.has(u))graph.set(u,[]);
      graph.get(u).push({to:v,len,via});
    }
    edges++;
  }
  for(const [i,t] of tracks.entries())for(const [j,u] of tracks.entries()){
    if(i===j||t.layer!==u.layer)continue;
    if(intersects(t,u))return null;
    for(const p of [start(u),end(u)]){
      const q=project(p,t);
      if(q.d<1e-6&&q.u>0&&q.u<1)cuts[i].push(q);
    }
  }
  const offsets=[];
  for(const v of vias){
    if(v.viaType!==0||![v.x,v.y].every(finite))return null;
    const sides=[];
    for(const layer of [1,2]){
      const hits=new Map();
      tracks.forEach((t,i)=>{
        if(t.layer!==layer)return;
        const q=project(v,t);
        if(q.d<1e-6||(finite(v.diameter)&&q.d<Math.min(t.width,v.diameter)/2&&q.u>0&&q.u<1))
          hits.set(key(q,layer),{q,i});
      });
      if(hits.size!==1)return null;
      const [[id,{q,i}]]=hits;
      if(q.d>=1e-6)offsets.push({x:v.x,y:v.y,layer,offsetMm:mm(q.d)});
      cuts[i].push(q);
      sides.push(id);
    }
    link(...sides,0,true);
  }
  cuts.forEach((list,i)=>{
    const layer=tracks[i].layer;
    list.sort((a,b)=>a.u-b.u);
    for(let j=1;j<list.length;j++){
      const a=list[j-1],b=list[j];
      if(key(a,layer)!==key(b,layer))link(key(a,layer),key(b,layer),length(a,b));
    }
  });
  if(edges!==graph.size-1)return null;
  const pads=new Map();
  for(const p of g.componentPads.filter(p=>p.net===net)){
    const label=p.designator+'.'+p.padNumber;
    const matches=[...graph.keys()].filter(k=>{
      const [x,y,l]=k.split(',').map(Number);
      return l===p.layer&&[p.x,p.y].every(finite)&&length(p,{x,y})<.072;
    });
    if(matches.length!==1||pads.has(label))return null;
    pads.set(label,matches[0]);
  }
  const [a,b]=ends.map(e=>pads.get(e)),anchors=new Set(pads.values());
  if(!a||!b||a===b||anchors.size!==pads.size)return null;
  for(const [k,neighbors] of graph)if(neighbors.length===1&&!anchors.has(k))return null;
  const seen=new Map([[a,{distance:0,vias:0}]]);
  for(const [node,state] of seen)for(const edge of graph.get(node)){
    if(!seen.has(edge.to))seen.set(edge.to,{distance:state.distance+edge.len,vias:state.vias+Number(edge.via)});
  }
  if(seen.size!==graph.size)return null;
  const target=seen.get(b);
  return {ends,planarMm:mm(target.distance),pathVias:target.vias,offsets,
    otherPads:[...pads.keys()].filter(p=>!ends.includes(p))};
}

export function inspectConnections(sch,pcb,add,geometry){
  if(!sch)return;
  const nets=new Map(),board=new Map((pcb?.parts??[]).map(p=>[p.ref,p]));
  for(const part of sch.parts)for(const [num,p] of Object.entries(part.pins)){
    if(!p.net)continue;
    const id=part.ref+'.'+num;
    if(p.noConnected||/^(?:N\.?C\.?|DNC|NO_CONNECT|RESERVED)(?:[_ -]?\d+)?$/i.test(p.name?.trim()??''))
      add('禁接脚复核',id,'REVIEW','标记或名称与接线并存 '+p.name+' → '+p.net+'，按手册确认','SCH');
    if(!nets.has(p.net))nets.set(p.net,[]);
    nets.get(p.net).push({part,num});
  }
  const physicalCounts=new Map();
  for(const p of geometry?.componentPads??[]){
    if(!physicalCounts.has(p.net))physicalCounts.set(p.net,new Set());
    physicalCounts.get(p.net).add(p.designator+'.'+p.padNumber);
  }
  const aliases=new Map();
  for(const [name,members] of nets){
    const canonical=name.toUpperCase().replace(/^(VCC|VDD|POWER)[ _]+/,'').replace(/^\+/,'');
    if(!/^\d+(?:[.]\d+)?V\d*$/.test(canonical))continue;
    if(!aliases.has(canonical))aliases.set(canonical,[]);
    aliases.get(canonical).push({name,pins:members.map(p=>p.part.ref+'.'+p.num)});
  }
  for(const [rail,group] of aliases)if(group.length>1)
    add('相似电源名',rail,'REVIEW',JSON.stringify(group)+'，确认是否有意隔离，禁止自动合并','SCH');
  const agrees=part=>Object.entries(part.pins).every(([num,p])=>{
    if(!pcb)return p.net&&!p.hasConflict&&!p.noConnected;
    const pad=board.get(part.ref)?.pins[num];
    const pads=geometry.componentPads.filter(q=>q.designator===part.ref&&String(q.padNumber)===num);
    return pads.length>0&&pads.every(q=>q.net===p.net)&&p.net&&pad?.net===p.net&&!pad.hasConflict&&!p.hasConflict&&!p.noConnected;
  });
  for(const part of sch.parts){
    if(!/^LED\d+$/i.test(part.ref)&&!/^LED(?:[-_]|\d)/i.test(part.footprint??''))continue;
    const pins=Object.entries(part.pins),found=[],missing=[];
    for(const [num,p] of pins){
      const neighbors=nets.get(p.net)??[];
      const r=neighbors.length===2&&neighbors.find(n=>n.part.ref!==part.ref)?.part;
      const other=r&&Object.values(r.pins).find(q=>q.net!==p.net);
      if(r&&(!pcb||physicalCounts.get(p.net)?.size===2)&&/^R\d+$/i.test(r.ref)&&Object.keys(r.pins).length===2&&agrees(r)&&agrees(part)&&
         other?.net&&!pins.some(([,q])=>q.net===other.net)&&(nets.get(other.net)?.length??0)>1)
        found.push(num+' → '+r.ref+' → '+other.net);
      else missing.push(num);
    }
    const candidate=pins.length>=2&&found.length>=pins.length-1;
    add('LED 串联支路',part.ref,candidate?(pcb?'TOPOLOGY_ONLY':'SCHEMATIC_ONLY'):'REVIEW',
      '独立串联候选 '+(found.join('，')||'无')+'。其余脚 '+(missing.join(', ')||'无')+'。核对公共端、装配、阻值和驱动方式',pcb?'SCH + PCB + pads':'SCH');
  }
}
