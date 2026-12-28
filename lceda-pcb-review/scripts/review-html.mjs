export function render(report){
const data=JSON.stringify(report).replaceAll('<','\\u003c');
return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>PCB · 工程复核</title><style>
*{box-sizing:border-box}body{background:#eef2f6;color:#172f43;margin:0;font:15px/1.55 system-ui}header{background:#102d3a;color:white;padding:22px 4%}h1{font-size:23px;margin:0 0 6px}main{display:grid;grid-template-columns:42% 1fr;gap:20px;margin:20px 3%}aside{position:sticky;top:15px;align-self:start}svg{width:100%;height:44vh;background:#0e2932;border-radius:12px}article,section{border:1px solid #d7dfe7;border-radius:10px;padding:14px;background:white;margin:8px 0;overflow-wrap:anywhere}article{cursor:pointer}article:hover,article.selected{border-color:#008474}b{color:#006b64}strong{color:#b63d13}small{color:#53697c}button,input,select{border:1px solid #c6d4df;background:white;padding:8px;border-radius:6px;margin:3px;max-width:100%}button{cursor:pointer}button:hover{background:#cef5eb}summary{cursor:pointer}a{color:#086e8c}nav{position:sticky;top:0;background:#eef2f6;padding:6px}#power{max-height:23vh;overflow:auto} @media(max-width:850px){main{display:block}aside{position:static}}@media print{main{display:block}nav,button{display:none}aside{position:static}article{break-inside:avoid}#power{max-height:none}}
</style><header><h1>PCB 工程复核　·　待人工签核</h1><div id="summary"></div></header>
<main><aside><svg id="map"></svg><section><b id="location">点击有坐标的项目定位</b><br>青色为顶层，橙色为底层。仅绘制线段与焊盘中心。<button id="reset">全板</button></section>
<section id="power"><b>供电网络与路径</b></section>
<small>勾选只记录人工复核进度。导出 JSON 保留勾选及证据，刷新前请保存。报告含工程数据，仅供本地使用。</small></aside>
<div><nav><select id="group"><option value="">全部检查</option></select><select id="status"><option value="">全部状态</option></select><input id="query" placeholder="搜索位号、网络、证据"><button id="save">导出复核记录</button><button id="print">打印当前列表</button><div id="progress"></div></nav><div id="list"></div></div></main>
<script>
const data=${data},$=id=>document.getElementById(id),g=data.geometry,rows=data.rows;
function el(parent,tag,value){const e=document.createElement(tag);e.textContent=value;parent.append(e);return e}
$('summary').textContent=data.uuid+'　|　'+data.counts.parts+' 个器件　'+data.counts.pins+' 个引脚　'+g.componentPads.length+' 个焊盘　手册录入 '+data.counts.documented+'　四方匹配 '+data.counts.matched+'　明确 NC '+data.counts.explicitNC+(data.counts.external==null?'':'　外部库覆盖 '+data.counts.external+' 个位号');
for(const r of data.base.rails)el($('power'),'div',r.chain.join(' → ')+' · '+r.ref+' '+r.status);
for(const r of data.base.powerNets)el($('power'),'div',r.net+' → '+r.members.join(' '));
const svg=$('map'),points=g.componentPads.concat(g.components).filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y));
function shape(tag,props){const e=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const k in props)e.setAttribute(k,props[k]);svg.append(e);return e}
const color=p=>p.layer===2?'#ffc577':'#61d9c7';
for(const l of g.tracks)shape('line',{x1:l.x1,x2:l.x2,y1:-l.y1,y2:-l.y2,stroke:color(l),'stroke-width':3,opacity:.5});
for(const p of points)shape('circle',{cx:p.x,cy:-p.y,r:6,fill:color(p)});
const marker=shape('circle',{r:23,fill:'none',stroke:'#ff526c','stroke-width':6});
function reset(){let xs=points.map(p=>p.x),ys=points.map(p=>-p.y);if(!xs.length)return;
const a=Math.min(...xs)-70,b=Math.min(...ys)-70;svg.setAttribute('viewBox',[a,b,Math.max(...xs)-a+70,Math.max(...ys)-b+70].join(' '));marker.style.display='none';$('location').textContent='全板 · 点选检查项定位'}
reset();$('reset').onclick=reset;
for(const k of ['group','status']){for(const v of new Set(rows.map(r=>r[k])))el($(k),'option',v);$(k).onchange=draw}
function draw(){
 $('list').replaceChildren();let n=0;
 for(const r of rows){
 if(['group','status'].some(k=>$(k).value&&$(k).value!==r[k])||!JSON.stringify(r).toLowerCase().includes($('query').value.toLowerCase()))continue;
 n++;const a=el($('list'),'article',''),c=el(a,'input','');c.type='checkbox';c.checked=!!r.checked;c.onchange=()=>{r.checked=c.checked;progress()};
 el(a,'b',r.group+' · '+r.id+'　');el(a,/REVIEW|CONFLICT|P[01]|OVER|OUT_OF|BLOCK/.test(r.status)?'strong':'small',r.status);
 el(a,'div',r.detail);const link=/^https?:\\/\\//i.test(r.source);const src=el(a,link?'a':'small',r.source||'');if(link){src.href=r.source;src.target='_blank';src.rel='noreferrer'}
 if(r.x!==null)el(a,'small','　⌖ '+r.x+', '+r.y+' mil');
 a.onclick=e=>{if(e.target===c||e.target===src)return;document.querySelector('.selected')?.classList.remove('selected');a.classList.add('selected');reset();
 if(r.x===null){$('location').textContent='此项没有可核实的坐标';return}
 marker.style.display='';marker.setAttribute('cx',r.x);marker.setAttribute('cy',-r.y);svg.setAttribute('viewBox',[r.x-260,-r.y-260,520,520].join(' '));$('location').textContent=r.id+' · '+r.x+', '+r.y+' mil'};
 }
 function progress(){$('progress').textContent='显示 '+n+' / '+rows.length+'　已复核 '+rows.filter(r=>r.checked).length}
 progress();
}
$('query').oninput=draw;$('print').onclick=()=>window.print();$('save').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));a.download='reviewed.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)};
draw();
</script></html>`
}
