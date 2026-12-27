import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

test('JLCEDA tab-separated grouped BOM and UTF-16LE pick and place', t => {
  const dir=mkdtempSync(join(tmpdir(),'smt-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const refs=['C2','C3'];
  const save=(file,data)=>writeFileSync(join(dir,file),JSON.stringify(data));
  for (const file of ['sch-netlist.json','pcb-netlist.json'])
    save(file,{parts:refs.map(ref=>({ref,lcsc:'C123'}))});
  save('pcb-geometry.json',{canvasOrigin:{xMil:100,yMil:0,source:'V3 CANVAS'},components:refs.map((designator,i)=>({designator,x:100*i,y:0,layer:1,rotation:-90}))});
  save('rules.json',{mmTol:0,degTol:0,calibration:Object.fromEntries(refs.map(r=>[r,{dxMm:0,dyMm:0,zeroDeg:0,sign:1,source:'fixture'}]))});
  writeFileSync(join(dir,'bom.csv'),'Quantity\tDesignator\tSupplier Part\n2\tC2,C3\tC123\n');
  for(const angle of [270,180]){
    writeFileSync(join(dir,'cpl.csv'),'\uFEFFDesignator\tMid X\tMid Y\tRef X\tRef Y\tLayer\tRotation\r\n"C2"\t"0mm"\t0mm\t-2.54mm\t0mm\tT\t270\r\nC3\t2.54mm\t0mm\t0mm\t0mm\tT\t'+angle,'utf16le');
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/audit-smt.mjs',import.meta.url)),'--board','.', '--rules','rules.json','--bom','bom.csv','--cpl','cpl.csv'],{cwd:dir,encoding:'utf8'});
    assert.deepEqual(JSON.parse(result.stdout).details[0].canvasCheck,{midMm:[2.54,0],referenceMm:[0,0]});
    assert.equal(result.status,angle===270?0:1,result.stdout+result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).issues.map(x=>x.code),angle===270?[]:['CHECK_PLACEMENT']);
  }
});

const bom = 'Designator,Quantity,LCSC Part #\nU1,1,C123\n';
const cpl = 'Designator,Mid X,Mid Y,Layer,Rotation\nU1,10,0,Top,90\n';
const cases = [
  ['duplicate', bom, cpl+'U1,10,0,Top,90\n', 'DUPLICATE_CPL'],
  ['missing', bom, cpl.replace('U1','R1'), 'MISSING_EXPORT'],
  ['part', bom.replace('C123','C124'), cpl, 'LCSC_MISMATCH'],
  ['side', bom, cpl.replace('Top','Bottom'), 'SIDE_MISMATCH'],
  ['angle', bom, cpl.replace('90','180'), 'CHECK_PLACEMENT'],
  ['shift', bom, cpl.replace('10,','11,'), 'CHECK_PLACEMENT'],
  ['DNP', bom, cpl+'JP1,0,0,Top,0\n', 'EXCLUDED_IN_EXPORT'],
  ['quantity', bom.replace(',1,',',2,'), cpl, 'BOM_QUANTITY'],
  ['invalid coordinate', bom, cpl.replace('10,','bad,'), 'INVALID_POSITION_OR_ANGLE'],
];
for (const [label,parts,positions,expected] of cases) {
  test('SMT rejects '+label, t => {
    const dir=mkdtempSync(join(tmpdir(),'smt-case-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const save=(file,data)=>writeFileSync(join(dir,file),JSON.stringify(data));
    for (const file of ['sch-netlist.json','pcb-netlist.json'])
      save(file,{parts:[{ref:'U1',lcsc:'C123'},{ref:'JP1'}]});
    save('pcb-geometry.json',{components:[
      {designator:'U1',x:0,y:0,layer:1,rotation:0},{designator:'JP1'}
    ]});
    save('rules.json',{exclude:{JP1:'DNP'},mmTol:0.01,degTol:0.1,
      calibration:{U1:{dxMm:10,dyMm:0,sign:1,zeroDeg:90,source:'fixture'}}});
    writeFileSync(join(dir,'bom.csv'),parts);
    writeFileSync(join(dir,'cpl.csv'),positions);
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/audit-smt.mjs',import.meta.url)),
      '--board','.', '--rules','rules.json','--bom','bom.csv','--cpl','cpl.csv'],{cwd:dir,encoding:'utf8'});
    assert.equal(result.status,1,result.stdout+result.stderr);
    const report=JSON.parse(result.stdout);
    assert.equal(report.status,'BLOCKED');
    assert.ok(report.issues.some(i=>i.code===expected && i.ref===(label==='DNP'?'JP1':'U1')),result.stdout);
  });
}
test('range BOM, exact library scope and visual review queue', t=>{
  const dir=mkdtempSync(join(tmpdir(),'smt-library-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const save=(file,data)=>writeFileSync(join(dir,file),JSON.stringify(data));
  const refs=['R01','R02'];
  for(const name of ['sch','pcb']) save(name+'-netlist.json',{parts:refs.map(ref=>({ref,lcsc:'C123',footprint:'0603'}))});
  save('pcb-geometry.json',{canvasOrigin:{xMil:100,yMil:0,source:'V3 CANVAS'},components:refs.map((designator,i)=>({designator,x:100*i,y:0,rotation:0,layer:1}))});
  save('rules.json',{profile:'fixture',offsets:Object.fromEntries(refs.map(r=>[r,{dxMm:0,dyMm:0}])),mmTol:0.001,degTol:0});
  const entry={lcsc:'C123',footprint:'0603',side:'T',profile:'fixture',verified:true,source:'test',zeroDeg:90,sign:1};
  writeFileSync(join(dir,'cpl.csv'),'Ref,Mid X,Mid Y,Layer,Rotation\nR01,0,0,T,90\nR02,2.54,0,T,90');
  function run(entries,range='R01 – R02'){
    save('library.json',entries);
    writeFileSync(join(dir,'bom.csv'),'位号;用量;LCSC料号\n'+range+';2;C123');
    const result=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/audit-smt.mjs',import.meta.url)),
      '--board','.', '--rules','rules.json','--bom','bom.csv','--cpl','cpl.csv','--library','library.json'],{cwd:dir,encoding:'utf8'});
    return JSON.parse(result.stdout);
  }
  const ok=run([entry]);
  assert.equal(ok.status,'FILES_ALIGNED');
  assert.deepEqual(ok.checklist.map(i=>i.ref),refs);
  assert.ok(ok.checklist.every(i=>i.evidence.status==='UNVERIFIED'));
  for(const entries of [[entry,entry],[{...entry,side:'B'}],[{...entry,verified:false}],[{...entry,profile:'other'}]])
    assert.equal(run(entries).status,'BLOCKED');
  for(const range of ['R02-R01','R01-C02','R01-R99999'])
    assert.match(run([entry],range).error,/Invalid range/);
});
import {review,packaging,compare} from '../scripts/review-placement.mjs';

const tape='NE555DR SOIC D 8 2500 330.0 12.4 6.4 5.2 2.1 8.0 12.0 Q1';
test('TI packaging rows require exact ordering code, package, pins and unique quadrant',()=>{
  assert.equal(packaging(tape,'NE555DR','SOIC',8),'Q1');
  assert.equal(packaging(tape,'NE555','SOIC',8),null);
  assert.equal(packaging(tape,'NE555DR','SOIC',14),null);
  assert.equal(packaging(tape+'\n'+tape.replace('Q1','Q2'),'NE555DR','SOIC',8),null);
});
test('JLCPCB official preview landmark replay before and after correction',()=>{
  const ic={registered:true,polarized:true,tolerancePx:6,pad:[295,313],pad1:[265,354],part:[295,314]};
  assert.deepEqual(compare({...ic,pin1:[316,343]}).checks,['PIN_QUADRANT_MISMATCH']);
  assert.deepEqual(compare({...ic,pad:[293,313],part:[293,313],pin1:[264,334]}).checks,[]);
  const r={registered:true,polarized:false,reason:'resistor',tolerancePx:6,pad:[407,289]};
  assert.deepEqual(compare({...r,part:[453,289]}).checks,['CENTER_MISMATCH']);
  assert.deepEqual(compare({...r,part:[405,289]}).checks,[]);
  assert.deepEqual(compare({...r,registered:false}).checks,['VIEW_UNVERIFIED']);
});
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const sample=fileURLToPath(import.meta.url);
const board=mkdtempSync(join(tmpdir(),'review-'));
test.after(()=>rmSync(board,{recursive:true,force:true}));
const inputs={board,bom:join(board,'bom'),cpl:join(board,'cpl'),rules:join(board,'rules')};
const hashes={[sample]:createHash('sha256').update(readFileSync(sample)).digest('hex')};
for (const f of [inputs.bom,inputs.cpl,inputs.rules,...['sch-netlist','pcb-netlist','pcb-geometry'].map(x=>join(board,x+'.json'))]) {
  writeFileSync(f,f);
  hashes[f]=createHash('sha256').update(f).digest('hex');
}
function fixture(){
  const audit={design:{board:'fixture',revision:'A',profile:'test'},status:'FILES_ALIGNED',issues:[],checklist:[{ref:'U1'}],details:[{ref:'U1',lcsc:[null,null,null,'C123'],
    footprint:'demo',cpl:{layer:'Top'},calibration:{source:'fixture',sign:1,zeroDeg:90}}]};
  const data={stage:'ENGINEERING',confirmation:{mode:'MANUAL',status:'APPROVED',source:'fixture receipt',revision:'A',board:'fixture',image:'fixture.png'},board:'fixture',revision:'A',profile:'test',image:'fixture.png',parts:{U1:{
    pad:[20,20],part:[20,20],pin1:[10,30],pad1:[10,30],registered:true,tolerancePx:2,polarized:true,
    datasheet:'fixture p1',feed:'right',mark:'dot',table:tape,mpn:'NE555DR',package:'SOIC',pins:8,
    reviewer:'tester',confirmed:true,reviewedRevision:'A',pcbView:'fixture',orientationEvidence:'fixture',
    lcsc:'C123',footprint:'demo',side:'T'}}};
  audit.inputs=inputs;
  audit.hashes=data.hashes=hashes;
  audit.details[0].mpn='NE555DR';
  data.image=data.confirmation.source=data.confirmation.image=data.parts.U1.pcbView=data.parts.U1.datasheet=sample;
  return {audit,data};
}
test('preview never promotes a record, even when confirmed',()=>{
  const {audit,data}=fixture();
  assert.deepEqual(review(audit,{...data,stage:'PREVIEW'}).additions,[]);
  assert.throws(()=>review(audit,{...data,stage:'UNKNOWN'}));
});
test('confirmed engineering record is idempotent and conflicting offsets block writes',()=>{
  const {audit,data}=fixture();
  const out=review(audit,data);
  assert.equal(out.additions.length,1);
  assert.equal(review(audit,data,out.additions).additions.length,0);
  assert.equal(review(audit,data,[{...out.additions[0],zeroDeg:0}]).status,'BLOCKED');
});
test('missing evidence, changed revision, part mismatch or failed audit cannot teach the library',()=>{
  const {audit,data}=fixture();
  for(const change of [{confirmed:false},{reviewedRevision:'B'},{side:'B'},{lcsc:'C111'},{datasheet:''},{pin1:[30,30]},{quadrant:'Q2'}]){
    assert.equal(review(audit,{...data,parts:{U1:{...data.parts.U1,...change}}}).status,'BLOCKED');
  }
  assert.equal(review(audit,{...data,board:'other'}).status,'BLOCKED');
  assert.equal(review({...audit,status:'BLOCKED'},data).status,'BLOCKED');
});

test('engineering view alone, timeout or mismatched receipt cannot approve a library update',()=>{
  const {audit,data}=fixture();
  for(const change of [{mode:'AUTO'},{mode:'UNKNOWN'},{status:'PENDING'},{status:'CHANGES_REQUESTED'},
    {source:''},{board:'other'},{revision:'B'},{image:'old.png'}]){
    const result=review(audit,{...data,confirmation:{...data.confirmation,...change}});
    assert.equal(result.status,'BLOCKED');
    assert.equal(result.additions.length,0);
  }
  assert.equal(review(audit,{...data,confirmation:null}).status,'BLOCKED');
});
test('incomplete or duplicated checklist blocks partial export',()=>{
  const {audit,data}=fixture();
  const missing={...audit,details:[...audit.details,{...audit.details[0],ref:'U2'}]};
  assert.equal(review(missing,data).status,'BLOCKED');
  assert.equal(review({...audit,checklist:[...audit.checklist,...audit.checklist]},data).status,'BLOCKED');
});

test('reject stale evidence, wrong MPN, wrong angle and extra parts',()=>{
  for(const patch of [{datasheet:'missing.pdf'},{mpn:'OTHER'},{pin1:[17,50]}]){
    const {audit,data}=fixture();
    Object.assign(data.parts.U1,patch);
    assert.equal(review(audit,data).status,'BLOCKED');
  }
  const {audit,data}=fixture();
  assert.equal(review({...audit,hashes:{...hashes,[inputs.cpl]:'stale'}},data).status,'BLOCKED');
  assert.equal(review({...audit,hashes:{[sample]:hashes[sample]}},data).status,'BLOCKED');
  data.parts.U2={};assert.equal(review(audit,data).status,'BLOCKED');
  delete data.parts.U2;
  audit.details.push({ref:'J1',exclude:'HAND'});audit.checklist.push({ref:'J1'});
  assert.equal(review(audit,data).results[1].manualTask,'HAND_ORIENTATION');
  assert.equal(review(audit,data).additions.length,1);
});

test('hand placement remains a separate manual task',()=>{
  const {audit,data}=fixture();
  audit.details.push({ref:'H1',exclude:'HAND'});
  audit.checklist.push({ref:'H1'});
  const result=review(audit,data);
  assert.equal(result.results[1].manualTask,'HAND_ORIENTATION');
  assert.equal(result.additions.length,1);
});

test('non-SMD row is not silently approved or classified as DNP',t=>{
  const dir=mkdtempSync(join(tmpdir(),'assembly-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const name of ['sch','pcb'])
    writeFileSync(join(dir,name+'-netlist.json'),JSON.stringify({parts:[{ref:'U1',lcsc:'C123'}]}));
  writeFileSync(join(dir,'pcb-geometry.json'),JSON.stringify({components:[{designator:'U1',x:0,y:0,layer:1,rotation:0}]}));
  writeFileSync(join(dir,'bom.csv'),bom);
  writeFileSync(join(dir,'cpl.csv'),'Designator,Mid X,Mid Y,Layer,Rotation,SMD\nU1,0,0,T,0,No\n');
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/audit-smt.mjs',import.meta.url)),
    '--board','.', '--bom','bom.csv','--cpl','cpl.csv'],{cwd:dir,encoding:'utf8'});
  assert.equal(result.status,1);
  assert.ok(JSON.parse(result.stdout).issues.some(i=>i.code==='CHECK_ASSEMBLY_METHOD'));
});
