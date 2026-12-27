// Cross-check placement only. Never attach a DRC result to another bundle.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

function load(dir,source) {
  const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name+'.json'),'utf8'));
  const root=read('../../meta'), meta=read('board-meta');
  if (root.source!==source || !root.boards.some(b=>b.uuid===meta.uuid && b.boardKey===meta.boardKey))
    throw Error('Unexpected bundle source or board');
  return {meta,geometry:read('pcb-geometry')};
}

export function compareBoards(off,live) {
  const issues=[];
  if (!off.meta.uuid || off.meta.uuid!==live.meta.uuid) throw Error('Board UUID mismatch');
  function index(bundle,field,key) {
    const map=new Map();
    for (const item of bundle.geometry[field]) {
      const id=item[key];
      if (!id || map.has(id)) throw Error('Missing or duplicate '+key);
      map.set(id,item);
    }
    if (!map.size) issues.push({field,reason:'EMPTY'});
    return map;
  }
  let maxAxisMil=0;
  for (const [field,key,labels] of [
    ['components','id',['designator','rotation','layer']],
    ['componentPads','padId',['componentId','designator','padNumber','layer','net']]
  ]) {
    const a=index(off,field,key), b=index(live,field,key);
    for (const id of new Set([...a.keys(),...b.keys()])) {
      const x=a.get(id),y=b.get(id);
      if (!x || !y) { issues.push({field,id,reason:'MISSING'}); continue; }
      const diff=Math.max(Math.abs(x.x-y.x),Math.abs(x.y-y.y));
      if (![x.x,x.y,y.x,y.y].every(Number.isFinite)) issues.push({field,id,reason:'INVALID_XY'});
      else {
        maxAxisMil=Math.max(maxAxisMil,diff);
        if (diff>0.050000001) issues.push({field,id,reason:'POSITION',diff});
      }
      for (const k of labels) {
        if (k==='rotation' && [x[k],y[k]].every(Number.isFinite) &&
            Math.abs(((x[k]-y[k])%360+540)%360-180)<1e-7) continue;
        if (k==='rotation' || x[k]==null || x[k]!==y[k]) issues.push({field,id,reason:k});
      }
    }
  }
  for (const bundle of [off,live]) {
    const e=bundle.meta.evidence;
    if (e?.componentPads?.status!=='COMPLETE' || e.componentPads.count!==bundle.geometry.componentPads.length ||
        e.boardReady?.status!=='COMPLETE' || e.pcbNetlist?.status!=='COMPLETE')
      issues.push({reason:'INCOMPLETE'});
  }
  return {status:issues.length?'REVIEW':'PLACEMENT_MATCH',boardUuid:live.meta.uuid,
    components:live.geometry.components.length,pads:live.geometry.componentPads.length,maxAxisMil,
    canvasOrigin:off.geometry.canvasOrigin,issues};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const {values:v}=parseArgs({options:{offline:{type:'string'},client:{type:'string'}}});
    const result=compareBoards(load(v.offline,'eprj3-offline'),load(v.client,'online-cli'));
    console.log(JSON.stringify(result,null,2));
    if (result.issues.length) process.exitCode=1;
  } catch(e) { console.error(e.message); process.exitCode=2; }
}
