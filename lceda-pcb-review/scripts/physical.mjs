// Client coordinates in mil. Flatten circular arcs in board XY.
export function ring(a){
  let [x,y]=a,i=2;
  const out=[[x,y]];
  while(i<a.length){
    const op=Number.isFinite(a[i])?'L':a[i++];
    if(!['ARC','L'].includes(op))throw Error('Unknown fill primitive');
    const angle=op==='ARC'?a[i++]*Math.PI/180:0;
    const u=a[i++],v=a[i++];
    if(![x,y,u,v,angle].every(Number.isFinite)||Math.abs(angle)>=2*Math.PI)throw Error('Invalid contour');
    if(angle){
      const k=.5/Math.tan(angle/2),cx=(x+u)/2-(v-y)*k,cy=(y+v)/2+(u-x)*k;
      const n=Math.ceil(Math.abs(angle)*Math.sqrt(Math.hypot(x-cx,y-cy)/.016));
      if(n>10000)throw Error('Arc too large');
      for(let j=1;j<n;j++){
        const c=Math.cos(angle*j/n),s=Math.sin(angle*j/n);
        out.push([cx+(x-cx)*c-(y-cy)*s,cy+(x-cx)*s+(y-cy)*c]);
      }
    }
    out.push([u,v]);x=u;y=v;
  }
  if(out.length<4||Math.hypot(x-a[0],y-a[1])>.001)throw Error('Open contour');
  return out;
}
export function inside(r,x,y){
  let hit=false;
  for(let i=1;i<r.length;i++){
    const [a,b]=r[i-1],[c,d]=r[i];
    if((b>y)!==(d>y)&&x<a+(y-b)*(c-a)/(d-b))hit=!hit;
  }
  return hit;
}
export function coverage(pours,tracks,scale=1){
  if(!pours.length||!tracks.length)return null;
  const shapes=[];
  for(const p of pours){
    if(!p.fills?.length||p.fillMethod!=='solid')return null;
    for(const f of p.fills)if(f.solid===true&&f.path?.length)shapes.push(f.path.map(a=>ring(a).map(([x,y])=>[x*scale,y*scale])));
  }
  if(!shapes.length)return null;
  let total=0,gap=0,first=null;
  for(const t of tracks){
    const dx=t.x2-t.x1,dy=t.y2-t.y1,len=Math.hypot(dx,dy),n=Math.ceil(len/2);
    if(!Number.isFinite(len)||n>100000)return null;
    total+=len;
    for(let i=0;i<n;i++){
      const x=t.x1+dx*(i+.5)/n,y=t.y1+dy*(i+.5)/n;
      if(!shapes.some(rs=>rs.reduce((odd,r)=>odd!==inside(r,x,y),false))){
        gap+=len/n;first??={x,y};
      }
    }
  }
  return total?{mm:+(total*.0254).toFixed(3),gapMm:+(gap*.0254).toFixed(3),first}:null;
}

export function replay(record){
  const {request:q,response:r}=record?.forward??{};
  const a=q?.impedance_calc_arg,z=r?.impedance_calc_result;
  if(record?.source!=='https://tools.jlc.com/jlcTools/index.html#/impedanceCalculateNew'||
     !q?.uuid||q.uuid!==r?.uuid||!q.paramMd5||q.paramMd5!==r.paramMd5||
     !q.impedance_calc_mark||q.impedance_calc_mark!==r.impedance_calc_mark||
     r.impedance_calc_status!==0||z?.dResultValid!==1||
     ![a?.W1,a?.H1,a?.Er1,a?.T1,z?.dImpedance].every(x=>Number.isFinite(x)&&x>0))return null;
  return {model:r.impedance_calc_mark,ohm:z.dImpedance,args:a};
}
export function physical(g,s,stack,record,add){
  const layers=stack?.stackup?.layers??[],copper=layers.filter(l=>l.kind==='copper');
  const jobs=[],result=replay(record);
  if(record)add('阻抗回放','JLC',result?'REFERENCE_ONLY':'UNVERIFIED',result?result.model+' '+result.ohm+' Ω，外部算例，不能替代本板求解':'请求与响应缺失或不一致');
  for(const signal of s.signals??[]){
    const lines=g.tracks.filter(t=>t.net===signal.net);
    for(const layer of new Set(lines.map(t=>t.layer))){
      const selected=lines.filter(t=>t.layer===layer),id=signal.net+' L'+layer;
      const ref=signal.referenceLayers?.[layer]??(copper.length===2?copper.find(l=>l.layerId!==layer)?.layerId:null);
      const a=copper.find(l=>l.layerId===layer),b=copper.find(l=>l.layerId===ref);
      if(!a||!b||a===b||Math.abs(copper.indexOf(a)-copper.indexOf(b))!==1){
        add('铺铜投影',id,'UNVERIFIED','缺少相邻参考层');continue;
      }
      const between=layers.slice(Math.min(layers.indexOf(a),layers.indexOf(b))+1,Math.max(layers.indexOf(a),layers.indexOf(b)));
      const widths=[...new Set(selected.map(t=>t.width))];
      const job={net:signal.net,layer,ref,widths,copperMil:a.thickness,between,unit:'mil',status:'PENDING_SOLVER'};
      const pair=s.pairs?.find(p=>p.a===signal.net||p.b===signal.net);
      if(pair)job.parallel=parallel(g.tracks,pair,layer);
      job.status=compareSolver(job,result);
      jobs.push(job);
      add('阻抗输入',id,'UNVERIFIED',JSON.stringify(job),'https://jlcpcb.com/pcb-impedance-calculator/');
      let stat;
      try{if([1,10].includes(s.fillScale))stat=coverage(g.pours.filter(p=>p.net===(signal.returnNet??'GND')&&p.layer===ref),selected,s.fillScale)}catch{stat=null}
      add('铺铜投影',id,!stat?'UNVERIFIED':stat.first?'REVIEW':'SAMPLED',stat?
        '参考层 '+ref+'，直线 '+stat.mm+' mm，未覆盖约 '+stat.gapMm+' mm，首处 '+JSON.stringify(stat.first):'无可解析的实心填充',
        '填充倍率 '+s.fillScale+'，仅直线中心投影，不证明回流连通',stat?.first);
    }
  }
  return {layers,jobs,pairs:s.pairs,reference:result};
}


// Longest parallel overlap per layer, not the closest gap between unrelated fanouts.
export function parallel(tracks,pair,layer){
  const lines=n=>tracks.filter(t=>t.net===n&&t.layer===layer&&Number.isFinite(t.width)&&t.width>0);
  let best=null;
  for(const a of lines(pair.a))for(const b of lines(pair.b)){
    const dx=a.x2-a.x1,dy=a.y2-a.y1,len=Math.hypot(dx,dy);
    if(!len||Math.abs(dx*(b.y2-b.y1)-dy*(b.x2-b.x1))>1e-6)continue;
    const along=(x,y)=>((x-a.x1)*dx+(y-a.y1)*dy)/len;
    const u=along(b.x1,b.y1),v=along(b.x2,b.y2);
    const overlap=Math.min(len,Math.max(u,v))-Math.max(0,Math.min(u,v));
    const gap=Math.abs((b.x1-a.x1)*dy-(b.y1-a.y1)*dx)/len-(a.width+b.width)/2;
    if(overlap>0&&gap>0&&(!best||overlap>best.overlapMil))
      best={nets:[pair.a,pair.b],overlapMil:overlap,gapMil:gap,widthMil:[a.width,b.width]};
  }
  return best;
}

export function compareSolver(job,result){
  if(!result||!job.parallel||job.between.length!==1)return 'PENDING_SOLVER';
  const a=result.args,d=job.between[0],p=job.parallel;
  const close=(u,v)=>Number.isFinite(u)&&Number.isFinite(v)&&Math.abs(u-v)<.001;
  return /diff/i.test(result.model)&&close(a.T1,job.copperMil)&&close(a.H1,d.thickness)&&
    close(a.Er1,d.permittivity)&&close(a.S1,p.gapMil)&&p.widthMil.every(w=>close(a.W1,w))
    ?'PARTIAL_GEOMETRY_ONLY':'MODEL_OR_GEOMETRY_MISMATCH';
}
