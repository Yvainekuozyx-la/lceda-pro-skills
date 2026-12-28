import {test} from 'node:test';
import assert from 'node:assert/strict';
import {analyze} from '../scripts/engineering.mjs';

function example() {
  const pins={1:'VIN',2:'VOUT'};
  const parts=[{ref:'U1',mpn:'X',footprint:'SOT',pins:{1:{net:'VIN',name:'VIN'},2:{net:'VOUT',name:'VOUT'}}},
    {ref:'U2',pins:{1:{net:'VOUT'}}}];
  const geometry={components:[{designator:'U1',x:10}],componentPads:[
    {designator:'U1',padNumber:1,net:'VIN'},{designator:'U1',padNumber:2,net:'VOUT'}]};
  return {pcb:{parts},sch:{parts:structuredClone(parts)},geometry,
    sheets:[{nets:[{name:'VIN',pins:[{ref:'U1',num:1}]},{name:'VOUT',pins:[{ref:'U1',num:2},{ref:'U2',num:1}]}]}],
    spec:{devices:{U1:{mpn:'X',datasheet:pins,library:pins,source:'spec',librarySource:'symbol'}},
      rails:[{input:'VIN',output:'VOUT',ref:'U1',kind:'LDO',vin:5,vout:3,limitA:0.3,loads:[{ref:'U2',amps:0.5}],
        thetaJA:50,ambientC:25,maxC:90,source:'test'}],
      alternatives:[{ref:'U1',mpn:'Y',pins,footprint:'SOT',requiredV:5,requiredA:1,maxV:4,maxA:1,source:'test'}]}};
}
test('three net sources and four pin records require actual pad and device identity',()=>{
  const x=example();
  assert.deepEqual(analyze(x).pinChecks.map(p=>p.status),['MATCH','MATCH']);
  x.geometry.componentPads.pop();
  x.sheets[0].nets[0].name='GND';
  assert.deepEqual(analyze(x).pinChecks.map(p=>p.status),['REVIEW','UNVERIFIED']);
  x.spec.devices.U1.mpn='Z';
  assert.equal(analyze(x).pinChecks[0].status,'UNVERIFIED');
});
test('load membership, regulator loss and temperature',()=>{
  const x=example(), r=analyze(x).rails[0];
  assert.equal(r.status,'OVERLOAD');
  assert.equal(r.lossW,1);
  assert.equal(r.junctionC,75);
  x.spec.rails.push({...x.spec.rails[0],input:'VOUT',output:'VIN'});
  assert.equal(analyze(x).rails[0].topology,'REVIEW');
  x.spec.rails.pop();
  x.spec.rails[0].maxC=60;
  assert.equal(analyze(x).rails[0].status,'OVERHEAT');
  x.spec.rails[0].loads[0].ref='U3';
  assert.equal(analyze(x).rails[0].status,'UNVERIFIED');
});
test('RC, noninverting amplifier, unipolar ADC, invalid values',()=>{
  const x=example();
  x.spec.analog=[{kind:'RC',ohms:1000,farads:1e-6},{kind:'noninverting',rf:9000,rg:1000,gbwHz:1e6},
    {kind:'ADC',bits:12,vref:4.096,inputV:5},{kind:'RC',ohms:-1,farads:1}].map(a=>({...a,ref:'U2',source:'model'}));
  const [rc,amp,adc,bad]=analyze(x).analog;
  assert.equal(Math.round(rc.cutoffHz),159);
  assert.equal(amp.bandwidthHz,100000);
  assert.equal(adc.lsbV,0.001);
  assert.equal(adc.status,'OUT_OF_RANGE');
  assert.equal(bad.status,'UNVERIFIED');
});
test('replacement cannot be approved automatically',()=>{
  const x=example();
  assert.equal(analyze(x).alternatives[0].status,'INCOMPATIBLE');
  x.spec.alternatives[0].maxV=6;
  assert.equal(analyze(x).alternatives[0].status,'MANUAL_REVIEW');
  delete x.spec.devices;
  assert.equal(analyze(x).alternatives[0].status,'UNVERIFIED');
});
test('incremental review detects component movement, changes and duplicate references',()=>{
  const x=example();
  x.previous=analyze(x);
  assert.deepEqual(analyze(x).changes,[]);
  x.geometry.components[0].x++;
  x.pcb.parts[0].pins[1].net='GND';
  x.pcb.parts.push({ref:'R1',pins:{}});
  assert.deepEqual(analyze(x).changes.map(x=>x.change),['placement','pins','added']);
  x.pcb.parts.push({ref:'R1',pins:{}});
  assert.throws(()=>analyze(x),/duplicate/);
});

test('crystal model needs two distinct grounded loads on opposite legs',()=>{
  const x=example();
  x.spec.analog=[{ref:'U1',kind:'crystal',caps:['C1','C2'],strayPf:2,source:'test'}];
  for (const [n,net] of ['VIN','VOUT'].entries())
    x.pcb.parts.push({ref:'C'+(n+1),name:'20pF',pins:{1:{net},2:{net:'GND'}}});
  assert.equal(analyze(x).analog[0].loadPf,12);
  x.pcb.parts.at(-1).pins[1].net='VIN';
  assert.equal(analyze(x).analog[0].status,'UNVERIFIED');
});

import {resolvePads} from '../scripts/extract-bundle.mjs';
import {compareBoards} from '../scripts/check-client.mjs';
import {needsIcDecoupling} from '../scripts/audit-bundle.mjs';

function sampleBoard() {
  const components=[{id:'a',designator:'R1',x:10,y:20,rotation:270,layer:2}];
  const records=[{head:{type:'ATTR'},body:{parentId:'a',key:'Device',value:'dev'}}];
  const devices=new Map([['dev',{records:[{head:{type:'META'},body:{attributes:{Footprint:'fp'}}}]}]]);
  const footprints=new Map([['fp',{records:[
    {head:{id:'p',type:'PAD'},body:{num:'1',layerId:1,centerX:2,centerY:3}},
    {head:{id:'v',type:'VIA'},body:{}}
  ]}]]);
  const mapping=new Map([['a',new Map([['1',[{padId:'p',net:'GND'}]],['v',[{padId:'v',net:'GND'}]]])]]);
  const resolved=resolvePads(components,records,footprints,mapping,devices);
  const complete={status:'COMPLETE',count:1};
  return {board:{meta:{uuid:'board',evidence:{boardReady:complete,pcbNetlist:complete,componentPads:complete}},
    geometry:{components,componentPads:resolved.pads}},args:[components,records,footprints,mapping,devices]};
}
test('device fallback, footprint via exclusion and bottom local mirror before rotation',()=>{
  const {board}=sampleBoard();
  assert.equal(board.geometry.componentPads.length,1);
  const [p]=board.geometry.componentPads;
  assert.equal(p.layer,2);
  assert.ok(Math.abs(p.x-7)<1e-9 && Math.abs(p.y-18)<1e-9);
});
test('ambiguous, missing and unsupported pad evidence stays unresolved',()=>{
  const {args}=sampleBoard();
  const pad=args[2].get('fp').records[0].body;
  pad.padOffsetY=1;
  assert.equal(resolvePads(...args).pads.length,0);
  pad.padOffsetY=0;
  args[3].get('a').get('1').push({padId:'p',net:'OTHER'});
  assert.equal(resolvePads(...args).pads.length,0);
  args[4].clear();
  assert.equal(resolvePads(...args).unresolved[0].reason,'FOOTPRINT');
});
test('rounding and rotation wrap match, real position changes do not',()=>{
  const {board}=sampleBoard(), live=structuredClone(board);
  live.geometry.components[0].rotation=-90.00000000001;
  live.geometry.componentPads[0].x+=0.05;
  assert.equal(compareBoards(board,live).status,'PLACEMENT_MATCH');
  live.geometry.componentPads[0].x+=0.001;
  assert.equal(compareBoards(board,live).status,'REVIEW');
});
test('mismatched board, missing pad, changed net and incomplete collection cannot match',()=>{
  const {board}=sampleBoard();
  for (const change of [b=>b.geometry.componentPads.pop(),b=>b.geometry.componentPads[0].net='X',
    b=>b.meta.evidence.componentPads.status='PARTIAL']) {
    const live=structuredClone(board);
    change(live);
    assert.equal(compareBoards(board,live).status,'REVIEW');
  }
  assert.throws(()=>compareBoards(board,{meta:{uuid:'other'}}),/UUID/);
});
test('U prefix alone cannot turn a connector or discrete MOSFET into an IC',()=>{
  assert.equal(needsIcDecoupling({ref:'U1',footprint:'CONN-TH_2P'}),false);
  assert.equal(needsIcDecoupling({ref:'U2',pins:[{name:'D'},{name:'G'},{name:'S'}]}),false);
  assert.equal(needsIcDecoupling({ref:'U3',footprint:'QFN-32'}),true);
});
import {createHash} from 'node:crypto';
import {tip,topology,libraryPins} from '../scripts/pin-evidence.mjs';

test('client Y direction controls quarter turns, unsupported transforms stop',()=>{
  const c={x:10,y:10,rotation:90},p={x:5,y:0};
  assert.deepEqual(tip(c,p),[10,5]);
  assert.deepEqual(tip({...c,yAxisDirection:'up'},p),[10,15]);
  assert.deepEqual(tip({...c,rotation:0,isMirror:true},p),[5,10]);
  assert.throws(()=>tip({...c,rotation:45},p));
});
test('bare crossing is separate, T junction joins and exposes two labels',()=>{
  const wire=(startX,startY,endX,endY)=>({startX,startY,endX,endY});
  const points=[{x:0,y:0,label:'V',pin:{}},{x:2,y:2,label:'P',pin:{}}];
  assert.equal(topology([wire(0,0,4,0),wire(2,-2,2,2)],points).nets.length,2);
  const n=topology([wire(0,0,4,0),wire(2,0,2,2)],points).nets;
  assert.equal(n.length,1);
  assert.equal(n[0].conflict,true);
});
function libFixture(){
  const row=(type,id,b)=>JSON.stringify({type,id,ticket:1})+'||'+JSON.stringify(b)+'|';
  const head=row('DOCHEAD','doc',{uuid:'id',docType:'SYMBOL'});
  const raw=[head,row('META','META',{}),head,row('PIN','p',{}),
    row('ATTR','n',{parentId:'p',key:'Pin Number',value:'1'}),
    row('ATTR','a',{parentId:'p',key:'Pin Name',value:'IN'})].join('\n');
  return {raw,read:s=>libraryPins({id:{path:'lib',uuid:'id'}},s,'id','lib')};
}
test('client split symbol documents require matching UUID and one pin block',()=>{
  const {read,raw}=libFixture();
  assert.deepEqual(read(raw),{1:'IN'});
  assert.throws(()=>read(raw.replace('"uuid":"id"','"uuid":"other"')));
  assert.throws(()=>read(raw+'\n'+raw));
});
test('truncated library tail cannot count even when pins were readable',()=>{
  const {read,raw}=libFixture();
  assert.throws(()=>read(raw+'\n{"type":"ATTR","id":"t"}||'),/Incomplete/);
});
function captured(nc=false){
  const x=example();
  x.uuid='board';
  x.pcb.projectId=x.sch.projectId='project';
  const [a,b]=x.sheets[0].nets;
  for(const n of [a,b]){
    n.labels=[n.name];
    for(const p of n.pins)p.name=n.name;
  }
  x.sheets=[];
  if(nc){
    x.pcb.parts[0].pins[1].net=x.sch.parts[0].pins[1].net=x.geometry.componentPads[0].net='';
    x.sch.parts[0].pins[1].noConnected=true;
    a.pins[0].nc=true;
  }
  x.evidence={schema:'pin-evidence/1',board:x.uuid,nets:nc?[b]:[a,b],unconnected:nc?a.pins:[],
    capture:createHash('sha256').update(JSON.stringify([x.sch,x.pcb,x.geometry])).digest('hex'),
    devices:{U1:{source:'a'.repeat(32)+'|'+'b'.repeat(32),mpn:'X',librarySha256:'0'.repeat(64),
      library:{1:'VIN',2:'VOUT'},local:{1:'VIN',2:'VOUT'}}}};
  return x;
}
test('evidence binds capture and board, never falls back to inline library',()=>{
  const x=captured();
  assert.equal(analyze(x).pinChecks[0].status,'MATCH');
  delete x.evidence.devices.U1.library;
  assert.equal(analyze(x).pinChecks[0].status,'UNVERIFIED');
  assert.throws(()=>analyze({...x,uuid:'other'}));
  x.geometry.componentPads[0].net='GND';
  assert.throws(()=>analyze(x));
});
test('NC requires explicit agreement and never counts as connected',()=>{
  const x=captured(true);
  assert.equal(analyze(x).pinChecks[0].status,'EXPLICIT_NC');
  x.evidence.unconnected[0].nc=false;
  assert.equal(analyze(x).pinChecks[0].status,'UNVERIFIED');
});
test('aliases or missing endpoints block otherwise matching named nets',()=>{
  const x=captured();
  x.evidence.nets[0].labels.push('alias');
  x.evidence.nets[1].pins.pop();
  assert.deepEqual(analyze(x).pinChecks.map(p=>p.status),['REVIEW','REVIEW']);
});
test('anonymous equivalence requires all endpoints and client-generated name',()=>{
  const x=captured(),n=x.evidence.nets[1];
  n.name=null;n.labels=[];
  assert.equal(analyze(x).pinChecks[1].status,'REVIEW');
  for(const a of [x.sch,x.pcb]){
    a.parts[0].pins[2].net=a.parts[1].pins[1].net='$1N5';
  }
  x.geometry.componentPads[1].net='$1N5';
  x.evidence.capture=createHash('sha256').update(JSON.stringify([x.sch,x.pcb,x.geometry])).digest('hex');
  assert.equal(analyze(x).pinChecks[1].status,'MATCH');
  n.pins.pop();
  assert.equal(analyze(x).pinChecks[1].status,'REVIEW');
});
import {mergeUnit} from '../scripts/pin-evidence.mjs';
import {coverage,ring,replay,parallel,compareSolver} from '../scripts/physical.mjs';

test('separate pages do not join coincident coordinates',()=>{
 const pts=[1,2].map(page=>({page,x:1,y:1,pin:{num:page}}));
 assert.equal(topology([],pts).unconnected.length,2);
 assert.equal(topology([],pts.map(p=>({...p,label:'BUS'}))).nets[0].pins.length,2);
});
test('different units require identical device and disjoint pins',()=>{
 const d={},unit=(k,num)=>({device:'d',symbol:'s',units:[k],local:{[num]:'X'}});
 mergeUnit(d,'U1',unit('a',1));mergeUnit(d,'U1',unit('b',2));
 assert.equal(Object.keys(d.U1.local).length,2);
 assert.throws(()=>mergeUnit(d,'U1',unit('a',3)));
 assert.throws(()=>mergeUnit(d,'U1',unit('c',2)));
 assert.throws(()=>mergeUnit(d,'U1',{...unit('c',3),device:'z'}));
});
test('mirroring acts after rotation',()=>{
 assert.deepEqual(tip({x:0,y:0,isMirror:true,rotation:90},{x:3,y:5}),[-5,-3]);
});
test('filled contours respect voids and explicit scale',()=>{
 const box=(a,b)=>[a,0,'L',b,0,b,2,a,2,a,0];
 const p={fillMethod:'solid',fills:[{solid:true,path:[box(0,10),box(3,7)]}]};
 const t=[{x1:0,x2:100,y1:10,y2:10}];
 assert.equal(coverage([p],t,10).gapMm,1.016);
 assert.equal(coverage([],t),null);
});
test('arcs close, invalid paths rejected',()=>{
 assert.ok(ring([0,0,'ARC',180,10,0,'ARC',180,0,0]).length>8);
 assert.throws(()=>ring([0,0,'L',1,2]));
 assert.throws(()=>ring([0,0,'B',1,2]));
});
test('solver replay checks identifiers and result validity',()=>{
 const q={uuid:'u',paramMd5:'p',impedance_calc_mark:'Diff',impedance_calc_arg:{W1:10,H1:6,Er1:4,T1:1}};
 const r={...q,impedance_calc_status:0,impedance_calc_result:{dResultValid:1,dImpedance:90}};
 const read=()=>replay({source:'https://tools.jlc.com/jlcTools/index.html#/impedanceCalculateNew',forward:{request:q,response:r}});
 assert.equal(read().ohm,90);
 r.paramMd5='z';assert.equal(read(),null);
 r.paramMd5='p';r.impedance_calc_result.dResultValid=0;assert.equal(read(),null);
});
test('parallel span uses only overlap and matched layer',()=>{
 const a={net:'A',width:10,layer:1,x1:0,x2:100,y1:0,y2:0};
 const b={...a,net:'B',x1:120,x2:20,y1:20,y2:20};
 const read=()=>parallel([a,b],{a:'A',b:'B'},1);
 assert.equal(read().gapMil,10);assert.equal(read().overlapMil,80);
 b.layer=2;assert.equal(read(),null);
});
test('solver geometry cannot grant approval',()=>{
 const job={copperMil:1,between:[{thickness:4,permittivity:4}],parallel:{widthMil:[5,5],gapMil:6}};
 const result={model:'Diff',args:{W1:5,S1:6,T1:1,H1:4,Er1:4}};
 assert.equal(compareSolver(job,result),'PARTIAL_GEOMETRY_ONLY');
 result.args.H1=5;assert.equal(compareSolver(job,result),'MODEL_OR_GEOMETRY_MISMATCH');
});
