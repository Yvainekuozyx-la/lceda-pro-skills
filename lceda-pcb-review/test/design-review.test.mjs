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
import {branchPath,closestTracks} from '../scripts/board-checks.mjs';
import {screen} from '../scripts/enet-review.mjs';
import {normalizeJlcedaNetlist} from '../scripts/extract-bundle.mjs';

function fork(){
 const x=sample(),g=x.geometry;
 g.tracks.push({...g.tracks[0],x1:50,x2:50,y2:60});
 g.componentPads.push({designator:'J1',padNumber:'2',x:50,y:60,net:'G',layer:1});
 return g;
}
test('branch endpoints follow the tree and exclude off-path copper',()=>{
 const g=fork(),v=branchPath(g,'G',['J1.2','R1.1']);
 assert.equal(v.planarMm,2.54);
 assert.deepEqual(v.otherPads,['U1.1']);
 assert.equal(route(g,'G',['J1.2','R1.1']).status,'UNVERIFIED');
});
test('branch estimates reject cycles, missing anchors and disconnected copper',()=>{
 for(const setup of [g=>g.tracks.push({...g.tracks[0]}),g=>g.componentPads.pop(),
  g=>g.tracks.push({...g.tracks[0],y1:35,y2:35,x2:12}),g=>g.arcs.push({net:'G'}),g=>g.pours.push({net:'G'})]){
   const g=fork();setup(g);
   assert.equal(branchPath(g,'G',['U1.1','R1.1']),null);
 }
});
test('a projected via must meet a unique trace and be disclosed',()=>{
 const g=fork(),v={x:50,y:11,viaType:0,net:'G',diameter:18};
 g.tracks[2].layer=2;g.tracks[2].y1=11;g.componentPads.at(-1).layer=2;g.vias.push(v);
 const read=()=>branchPath(g,'G',['J1.2','R1.1']);
 assert.equal(read().offsets[0].offsetMm,.0254);
 assert.equal(read().pathVias,1);
 v.viaType=1;assert.equal(read(),null);
 v.viaType=0;v.y=13;g.tracks[2].y1=13;assert.equal(read(),null);
});
test('edge gap covers end spans and crossings but not different layers',()=>{
 const g=sample().geometry,t=g.tracks[1];
 t.x1=99;t.x2=99;t.y2=40;
 assert.equal(closestTracks(g,'G','S').edgeMm,.127);
 t.y1=0;
 assert.ok(closestTracks(g,'G','S').edgeMm<0);
 t.layer=2;assert.equal(closestTracks(g,'G','S'),null);
 t.layer=1;t.width=0;assert.equal(closestTracks(g,'G','S'),null);
});
test('alternate pair paths have explicit pins and independent results',()=>{
 const x=sample();x.geometry=fork();
 x.spec={signals:[{net:'G',ends:['U1.1','R1.1']},{net:'S',ends:['U1.2','R1.2']}],
  pairs:[{a:'G',b:'S',alternates:[{ends:[['J1.2','U1.1'],['U1.2','R1.2']]},{ends:[]}]}]};
 assert.deepEqual(review(x).rows.filter(r=>r.group==='差分').map(r=>r.status),['BRANCH_ONLY','BRANCH_ONLY','UNVERIFIED']);
});
const unit=(ref,nets)=>({props:{Designator:ref},pinInfoMap:Object.fromEntries(nets.map((net,i)=>[i+1,{net}]))});
test('string false values do not opt into assembly or NC',()=>{
 const c=unit('D1',['','GND']);
 Object.assign(c.props,{'Add into BOM':'no','Convert to PCB':'0'});
 c.pinInfoMap[1].noConnected='false';
 const read=()=>normalizeJlcedaNetlist({components:{c}}).parts[0];
 assert.equal(read().addIntoBom,false);
 assert.equal(read().addIntoPcb,false);
 assert.equal(read().pins[1].noConnected,false);
 c.props.AddIntoBom='maybe';assert.throws(read);
});
test('offline screen surfaces duplicate pins and similar isolated supplies',()=>{
 const r=screen({components:{a:unit('R1',['+5V','GND']),b:unit('R1',['+5V','']),c:unit('C1',['VCC +5V','GND'])}});
 assert.equal(r.status,'CONFLICT');
 for(const group of ['相似电源名','引脚网络冲突','重复位号'])assert.ok(r.rows.some(x=>x.group===group));
 assert.throws(()=>screen({components:{}}));
});
test('NC names use boundaries and are never proof of a fault',()=>{
 const c=unit('U1',['A','B','C']);
 ['SYNC','NC2','DNC'].forEach((name,i)=>c.pinInfoMap[i+1].name=name);
 const r=screen({components:{c}}).rows.filter(x=>x.group==='禁接脚复核');
 assert.deepEqual(r.map(x=>x.id),['U1.2','U1.3']);
 assert.ok(r.every(x=>x.status==='REVIEW'));
});
test('LED candidates exclude parallel resistors and shared control nodes',()=>{
 const components={led:unit('LED1',['VCC','A']),r:unit('R1',['A','GND']),j:unit('J1',['VCC','GND'])};
 const read=()=>screen({components}).rows.find(x=>x.group==='LED 串联支路').status;
 assert.equal(read(),'SCHEMATIC_ONLY');
 components.r=unit('R1',['A','VCC']);assert.equal(read(),'REVIEW');
 components.r=unit('R1',['A','GND']);components.q=unit('Q1',['A']);assert.equal(read(),'REVIEW');
});
test('LED board check needs every physical pad to agree',()=>{
 const x=sample();
 x.pcb.parts=[{ref:'LED1',pins:{1:{net:'G'},2:{net:'V'}}},x.pcb.parts[1],{ref:'J',pins:{1:{net:'S'}}}];
 x.sch=structuredClone(x.pcb);
 x.geometry.componentPads=x.geometry.componentPads.filter(p=>p.designator!=='U1');
 x.geometry.componentPads.push({designator:'LED1',padNumber:'1',net:'G'},{designator:'LED1',padNumber:'2',net:'V'});
 assert.equal(item(x,'LED 串联支路').status,'TOPOLOGY_ONLY');
 x.geometry.componentPads.push({designator:'J2',padNumber:'1',net:'G'});
 assert.equal(item(x,'LED 串联支路').status,'REVIEW');
 x.geometry.componentPads.pop();
 x.geometry.componentPads.at(-1).net='Z';
 assert.equal(item(x,'LED 串联支路').status,'REVIEW');
});
