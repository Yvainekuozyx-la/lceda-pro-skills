import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {normalizeJlcedaNetlist} from './extract-bundle.mjs';
import {inspectConnections} from './board-checks.mjs';

export function screen(raw){
  const units=Object.values(raw?.components??{});
  if(!units.length||units.some(c=>!String(c?.props?.Designator??c?.props?.designator??'').trim()||
     !c.pinInfoMap||typeof c.pinInfoMap!=='object'||Array.isArray(c.pinInfoMap)))
    throw Error('Expected JLCEDA components with Designator and pinInfoMap');
  const sch=normalizeJlcedaNetlist(raw);
  const rows=[];
  const add=(group,id,status,detail,source='SCH')=>rows.push({group,id,status,detail,source});
  for(const d of sch.anomalies.duplicateRefdes)add('重复位号',d.ref,'CONFLICT',JSON.stringify(d));
  for(const d of sch.anomalies.pinNetConflicts)add('引脚网络冲突',d.ref+'.'+d.pin,'CONFLICT',JSON.stringify(d));
  const blocked=rows.length>0;
  for(const [name,pins] of Object.entries(sch.nets)){
    if(pins.length===1)add('单端网络',name,'REVIEW',pins[0]);
  }
  for(const p of sch.parts){
    if(!Object.keys(p.pins).length)add('缺少引脚',p.ref,'UNVERIFIED','无引脚记录');
    for(const [num,pin] of Object.entries(p.pins)){
      if(!pin.net&&!pin.noConnected)add('未标记悬空',p.ref+'.'+num,'REVIEW',pin.name);
    }
  }
  inspectConnections(sch,null,(group,id,status,...rest)=>{
    add(group,id,blocked&&status==='SCHEMATIC_ONLY'?'UNVERIFIED':status,...rest);
  });
  return {schema:'enet-screen/1',scope:'SCH_ONLY',status:blocked?'CONFLICT':'MANUAL_REVIEW',
    units:units.length,refs:sch.parts.length,nets:Object.keys(sch.nets).length,rows};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,file,out]=process.argv;
  if(!file||!out)throw Error('Usage: node enet-review.mjs input.enet fresh-report.json');
  const report=screen(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')));
  fs.writeFileSync(out,JSON.stringify(report,null,2),{flag:'wx'});
  console.log(report.status,report.refs,'refs',report.rows.length,'observations');
  if(report.status==='CONFLICT')process.exitCode=1;
}
