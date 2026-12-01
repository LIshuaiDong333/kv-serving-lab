'use strict';
const byId = id => document.getElementById(id);
const {scenarios,experiment} = ServingPresets;
const {compare,sweep} = ServingLab;
const names = {continuous:'Continuous',fixed:'Fixed cohort'};
const keys = Object.keys(ServingLab.defaults);
let report, grid, run;
let replay;
let selectionVersion=0, displayedWorkload='burst';
function element(tag,value,cls) {
  const el=document.createElement(tag);
  if(value!==undefined) el.textContent=value;
  if(cls) el.className=cls;
  return el;
}
function fillRow(body,values,header=false) {
  const row=element('tr');
  for(const value of values) row.append(element(header?'th':'td',value));
  body.append(row);
  return row;
}
function message(id,text,error=false) {
  const node=byId(id);node.textContent=text;node.classList.toggle('error',error);
}
function showExperiment(input,name,description) {
  const next=compare(input);
  const {config,requests}=next.experiment;
  keys.forEach(key=>{byId(key).value=config[key];});
  byId('trace').value=JSON.stringify(requests,null,2);
  displayedWorkload=name;
  byId('preset').value=name;
  byId('description').textContent=description;
  apply(next);
}
async function loadScenario(name) {
  const version=++selectionVersion;
  if(name!=='azure') {
    showExperiment(experiment(name),name,scenarios[name].note);
    return;
  }
  byId('preset').value=name;
  try {
    if(location.protocol==='file:') {
      byId('custom').open=true;
      throw new Error('Open examples/azure/input.json using Import experiment JSON below.');
    }
    message('status','Loading the bundled Azure request trace…');
    const response=await fetch('./examples/azure/input.json');
    if(!response.ok) throw new Error('HTTP '+response.status);
    const data=await response.json();
    if(version===selectionVersion) showExperiment(data,name,'Eight public Azure requests with mapped arrival times and original token lengths.');
  } catch(e) {
    if(version!==selectionVersion)return;
    byId('preset').value=displayedWorkload;
    message('status','Azure trace was not loaded. '+e.message,true);
  }
}
function readInput() {
  let requests;
  try { requests=JSON.parse(byId('trace').value); } catch { throw new Error('Request trace contains invalid JSON.'); }
  return {requests,config:Object.fromEntries(keys.map(key=>[key,Number(byId(key).value)]))};
}
function renderMetrics() {
  const body=byId('metrics');body.replaceChildren();
  for(const entry of report.runs) {
    const m=entry.metrics;
    const row=fillRow(body,[names[entry.policy],m.p95TTFT,m.p95ITL??'—',m.throughput.toFixed(2),m.peakPages+' / '+entry.totalPages]);
    row.cells[0].className='policy-name '+entry.policy;
  }
}
function apply(precomputed) {
  try {
    report=precomputed??compare(readInput());
    grid=null;byId('sweep-body').replaceChildren();message('sweep-status','');
    renderMetrics();selectPolicy();
    message('status','Applied · '+report.experiment.requests.length+' requests');
  } catch(e) {message('status',e.message+' Results show the last applied workload.',true);}
}
function selectPolicy() {
  run=report.runs.find(r=>r.policy===byId('policy').value);
  byId('step').max=run.events.length-1;
  byId('step').value=Math.min(Math.floor(run.events.length/3),run.events.length-1);
  const ledger=byId('ledger');ledger.replaceChildren();
  run.requests.forEach(r=>fillRow(ledger,[r.id,r.arrival,r.admitted,r.emitted[0],r.completed,r.queueTicks]));
  const omitted=byId('omit-request'), previous=omitted.value;
  omitted.replaceChildren(...run.requests.map(r=>new Option(r.id,r.id)));
  if (run.requests.some(r=>r.id===previous)) omitted.value=previous;
  renderInterference();
  inspect();
}
function renderInterference() {
  const policySelect=byId('interference-policy');
  policySelect.value=run.policy;
  replay=ServingLab.interference(report.experiment,byId('omit-request').value,run.policy);
  const tbody=byId('peer-effects');
  tbody.replaceChildren();
  const signed=value=>value>0?'+'+value:String(value);
  let earlier=0,later=0;
  for(const row of replay.rows) {
    earlier+=Number(row.ttftChange<0);later+=Number(row.ttftChange>0);
    fillRow(tbody,[row.id,row.originalTTFT+' → '+row.replayTTFT,signed(row.queueChange),
      signed(row.afterAdmissionChange),signed(row.ttftChange),signed(row.finishChange)]);
  }
  byId('peer-summary').textContent=replay.rows.length
    ? earlier+' peers receive their first token earlier · '+later+' later · '+(replay.rows.length-earlier-later)+' unchanged.'
    : 'The selected request is alone. There are no peers to compare.';
}
function drawChart() {
  if(!run) return;
  const canvas=byId('chart'),ctx=canvas.getContext('2d');
  const w=canvas.clientWidth,h=canvas.clientHeight,scale=window.devicePixelRatio||1;
  canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
  ctx.scale(scale,scale);
  const stop=run.events.at(-1).end;
  const x=t=>8+(w-16)*t/stop, y=pages=>h-10-(h-24)*pages/run.totalPages;
  ctx.strokeStyle='#3b535f';ctx.lineWidth=1;
  for(const f of [0,.5,1]) {ctx.beginPath();ctx.moveTo(x(0),y(f*run.totalPages));ctx.lineTo(x(stop),y(f*run.totalPages));ctx.stroke();}
  const active=run.policy==='continuous'?'#88e5c3':'#c8bbff';
  ctx.beginPath();ctx.moveTo(x(0),y(0));
  for(const e of run.events) {
    const height=y(e.usedPages||0);ctx.lineTo(x(e.start),height);ctx.lineTo(x(e.end),height);
  }
  ctx.lineTo(x(stop),y(0));ctx.closePath();
  ctx.fillStyle=run.policy==='continuous'?'#2c6259':'#494568';ctx.fill();ctx.strokeStyle=active;ctx.lineWidth=2;ctx.stroke();
  const chosen=run.events[Number(byId('step').value)];
  const cx=x((chosen.start+chosen.end)/2);
  ctx.setLineDash([3,3]);ctx.beginPath();ctx.moveTo(cx,2);ctx.lineTo(cx,h-4);ctx.strokeStyle='#f6df9b';ctx.stroke();ctx.setLineDash([]);
  byId('start-tick').textContent='0';byId('end-tick').textContent=stop+' ticks';
}
function inspect() {
  const e=run.events[Number(byId('step').value)],panel=byId('event');
  panel.replaceChildren();byId('tick').textContent='tick '+e.start+' → '+e.end;
  if(e.kind==='idle') panel.append(element('small','Device idle until the next request arrives.'));
  else {
    const ops=element('div',undefined,'evt');
    for(const op of e.ops) ops.append(element('span',op.id+' '+op.phase+' ×'+op.count,'chip '+op.phase));
    panel.append(ops,element('small',e.usedPages+'/'+run.totalPages+' resident pages · '+e.reservedPages+' committed · '+e.paddingTokens+' padding slots · '+e.freeAfter+' free pages after release'));
    const waiting=e.blocked? 'Waiting '+e.waitingHead+' ('+({reservation:'page reservation',width:'active limit',cohort:'cohort barrier'})[e.blocked]+')':'';
    const changes=[e.admitted.length?'Admitted '+e.admitted.join(', '):'',e.released.length?'Released '+e.released.map(r=>r.id).join(', '):'',waiting].filter(Boolean);
    if(changes.length) panel.append(element('small',changes.join(' · ')));
  }
  drawChart();
}
function simulateSweep(event) {
  event.preventDefault();
  const axis=id=>byId(id).value.split(',').map(Number);
  try {
    const budgets=axis('budgets'),pageSizes=axis('sizes');
    const rows=sweep(report.experiment,budgets,pageSizes);
    grid={budgets,pageSizes,rows};
    const table=element('table'),head=element('thead'),body=element('tbody');
    fillRow(head,['Budget','Page size','Policy','P95 TTFT','Output / tick','Tradeoff'],true);
    for(const r of rows) {
      const row=fillRow(body,[r.tokenBudget,r.pageSize,names[r.policy],r.metrics?.p95TTFT??'—',r.metrics?.throughput.toFixed(3)??'—',r.pareto?'Frontier':r.infeasible||'Dominated']);
      if(r.pareto) row.cells[5].className='frontier';
    }
    table.append(head,body);byId('sweep-body').replaceChildren(table);
    message('sweep-status',rows.length+' configurations · '+rows.filter(r=>r.pareto).length+' on the frontier');
  } catch(e){message('sweep-status',e.message,true);}
}
byId('preset').addEventListener('change',event=>loadScenario(event.target.value));
byId('import').addEventListener('change',async event=>{
  const file=event.target.files[0];if(!file)return;
  const version=++selectionVersion;
  try {
    if(file.size>1024*1024)throw new Error('Choose a file under 1 MiB.');
    const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
    if(version===selectionVersion)showExperiment(data,'custom','Imported experiment · '+file.name);
  } catch(e){if(version===selectionVersion)message('status',e.message,true);}
  if(version===selectionVersion)event.target.value='';
});
byId('configure').addEventListener('submit',e=>{
  e.preventDefault();selectionVersion++;byId('preset').value=displayedWorkload;apply();
});
byId('configure').addEventListener('input',e=>{
  if(['preset','import'].includes(e.target.id))return;
  selectionVersion++;
  if(e.target.id==='trace'){
    displayedWorkload='custom';
    byId('description').textContent='Custom request arrivals and token lengths.';
  }
  byId('preset').value=displayedWorkload;
  message('status','Pending changes · apply to update results.');
});
byId('policy').addEventListener('change',selectPolicy);
byId('omit-request').addEventListener('change',renderInterference);
byId('interference-policy').addEventListener('change',event=>{
  byId('policy').value=event.target.value;
  selectPolicy();
});
byId('step').addEventListener('input',inspect);
byId('sweep-form').addEventListener('submit',simulateSweep);
byId('download').addEventListener('click',()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify({...report,sweep:grid,interference:replay},null,2)],{type:'application/json'}));
  const link=element('a');link.href=url;link.download='kv-serving-report.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
new ResizeObserver(drawChart).observe(byId('chart'));
loadScenario('burst');
if(new URLSearchParams(location.search).get('example')==='azure') loadScenario('azure');
