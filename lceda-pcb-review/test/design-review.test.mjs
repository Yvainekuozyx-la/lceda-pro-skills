import {test} from 'node:test';
import assert from 'node:assert/strict';
import {review,route} from '../scripts/design-review.mjs';
import {render} from '../scripts/review-html.mjs';
function sample(){
 const parts=[{ref:'U1',mpn:'DEMO',pins:{1:{net:'G'},2:{net:'S'},3:{net:'D'}}},
  {ref:'R1',name:'10k',pins:{1:{net:'G'},2:{net:'S'}}}];
 const components=[{designator:'U1',x:0,y:0,layer:1},{designator:'R1',x:100,y:0,layer:1}];
 const componentPads=parts.flatMap((p,i)=>Object.entries(p.pins).map(([padNumber,v])=>({padNumber,designator:p.ref,x:i*100,y:Number(padNumber)*10,net:v.net,layer:1})));
 const tracks=[{net:'G',x1:0,y1:10,x2:100,y2:10,width:5,layer:1},{net:'S',x1:0,y1:20,x2:100,y2:20,width:5,layer:1}];
 return {pcb:{parts},uuid:'demo',geometry:{components,componentPads,tracks,vias:[],arcs:[],pours:[]},spec:{}};
}
const device={ref:'U1',pin:1,mpn:'DEMO',source:'synthetic'};
const item=(x,group)=>review(x).rows.find(r=>r.group===group);
test('unbranched trace vs branch, missing evidence and pour',()=>{
 const g=sample().geometry,read=()=>route(g,'G',['U1.1','R1.1']);
 assert.equal(read().pathMm,2.54);
 g.tracks.push({...g.tracks[0],y2:33});
 assert.equal(read().status,'UNVERIFIED');
 g.tracks.pop();g.pours.push({net:'G'});
 assert.equal(read().status,'UNVERIFIED');
});
test('pair measurement and rectangular reference gap',()=>{
 const x=sample();
 x.spec={signals:[{net:'G',ends:['U1.1','R1.1']},{net:'S',ends:['U1.2','R1.2']}],
 pairs:[{a:'G',b:'S'}],zones:[{name:'void',nets:['G'],layers:[1],left:10,right:12,bottom:8,top:12,source:'test'}]};
 assert.equal(item(x,'差分').status,'PLANAR_ONLY');
 assert.equal(item(x,'禁布区').x,10);
});
test('missing return via is unknown',()=>{
 const x=sample();x.spec.signals=[{net:'G',maxMm:1}];x.geometry.vias=[{net:'G',x:0,y:0}];
 assert.equal(item(x,'换层回流').status,'UNVERIFIED');
 x.geometry.vias.push({net:'GND',x:100,y:0});
 assert.equal(item(x,'换层回流').status,'REVIEW');
});
test('pin pull checks topology, value and source',()=>{
 const x=sample();x.spec.pinRules=[{...device,pull:'R1',rail:'S',value:'10k'}];
 assert.equal(item(x,'外围要求').status,'MATCH');
 x.pcb.parts[1].name='100k';assert.equal(item(x,'外围要求').status,'REVIEW');
 x.spec.pinRules[0].source='';assert.equal(item(x,'外围要求').status,'UNVERIFIED');
});
test('feature is conditional, manually specified range must bind to part',()=>{
 const x=sample();x.spec.requirements=[{...device,feature:'test',net:'OTHER'}];
 assert.equal(item(x,'需求').status,'UNVERIFIED');
 x.spec.requirements[0].required=true;assert.equal(item(x,'需求').status,'CONFLICT');
 x.spec.limits=[{...device,parameter:'V',value:4,max:3,unit:'V'}];
 assert.equal(item(x,'参数与降额').status,'OUT_OF_RANGE');
 x.spec.limits[0].mpn='other';assert.equal(item(x,'参数与降额').status,'UNVERIFIED');
});
test('PMOS body diode direction and missing node',()=>{
 const x=sample();x.spec.mos=[{...device,kind:'P',G:1,S:2,D:3,driveV:2.5,vf:0.5}];
 x.spec.modes=[{name:'A',volts:{G:5,S:2,D:3}}];
 assert.match(item(x,'工况 A').detail,/体二极管/);
 delete x.spec.modes[0].volts.G;assert.equal(item(x,'工况 A').status,'UNVERIFIED');
});
test('mechanical projection respects side, power checks duty',()=>{
 const x=sample();x.spec.bodies=['U1','R1'].map(ref=>({ref,width:3,depth:4,height:1,source:'demo'}));
 assert.equal(item(x,'机械').status,'REVIEW');x.geometry.components[1].layer=2;assert.equal(item(x,'机械'),undefined);
 x.spec.loads=[{...device,kind:'resistive',duty:1,volts:3,ohms:10,watts:0.5}];
 assert.equal(item(x,'功耗').status,'OVERLOAD');
});
test('revision checks compare route changes and reject cross-board baselines',()=>{
 const x=sample();x.previous=structuredClone(review(x));x.geometry.tracks[0].width++;
 assert.equal(item(x,'变更').id,'tracks');x.uuid='other';assert.throws(()=>review(x),/baseline/);
 const stale=sample();
 stale.runId='fresh';stale.mechanical={runId:'old'};
 assert.throws(()=>review(stale),/capture mismatch/);
});
test('HTML does not interpolate hostile net names as markup',()=>{
 const x=sample();x.geometry.tracks[0].net='</script><script>alert(1)</script>';
 const html=render(review(x));assert.equal(html.split('<script>').length,2);
 new Function(html.split('<script>')[1].split('</script>')[0]);
});
