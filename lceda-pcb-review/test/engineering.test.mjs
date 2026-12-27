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
