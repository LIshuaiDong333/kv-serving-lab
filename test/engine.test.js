'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {simulate,compare,sweep,pareto,validate}=require('../engine');
const {experiment}=require('../presets');
const tiny=require('../examples/minimal.json');
function inputs(rows,config={}) {
  return {config,requests:rows.map(([id,arrival,prompt,output])=>({id,arrival,prompt,output}))};
}
test('chunked prefill emits first output exactly at the end of its last forward pass',()=>{
  const r=simulate(inputs([['A',3,5,3]],{chunkSize:2,tokenBudget:3}));
  assert.deepEqual(r.events[0],{start:0,end:3,kind:'idle'});
  assert.deepEqual(r.requests[0].emitted,[6,7,8]);
  assert.equal(r.metrics.elapsedTicks,5);
  assert.equal(r.metrics.totalWork,7);
  assert.equal(r.metrics.throughput,3/5);
});
test('single-output requests require zero decode work and have undefined ITL',()=>{
  const r=simulate(inputs([['solo',0,4,1]],{pageSize:4,capacityTokens:4}));
  assert.equal(r.metrics.p95ITL,null);
  assert.equal(r.metrics.peakPages,1);
  assert.equal(r.metrics.p95TTFT,1);
});
test('fixed cohort holds the next arrival until all members drain',()=>{
  const a=simulate(tiny,'continuous'),b=simulate(tiny,'fixed');
  assert.deepEqual(a.requests.map(r=>r.emitted),[[2,3],[2]]);
  assert.deepEqual(b.requests.map(r=>r.emitted),[[2,3],[4]]);
  assert.ok(b.events.some(e=>e.waitingHead==='B'&&e.blocked==='cohort'));
});
test('work conserving mixed iteration shares one budget',()=>{
  const r=simulate(inputs([['a',0,1,4],['b',1,12,1]],{tokenBudget:4,chunkSize:4}));
  assert.deepEqual(r.events[1].ops.map(op=>[op.phase,op.count]),[['decode',1],['prefill',3]]);
});
test('limited token lanes lengthen mixed iterations and delay mid-step arrivals',()=>{
  const r=simulate(inputs([['a',0,1,3],['b',1,5,1],['c',2,1,1]],{tokenBudget:5,chunkSize:5,tokenLanes:2}));
  assert.deepEqual(r.requests[0].emitted,[1,4,6]);
  assert.equal(r.requests[2].admitted,4);
  assert.equal(r.metrics.p95ITL,3);
});
test('capacity reservation can block arrivals before physical memory fills',()=>{
  const r=simulate(experiment('pressure'));
  assert.ok(r.events.some(e=>e.blocked==='reservation'&&e.usedPages<r.totalPages));
  assert.ok(r.metrics.memoryWaitTicks>0);
});
test('finite decode priority eventually clears room for waiting prefill chunks',()=>{
  const r=simulate(inputs([['a',0,1,8],['b',0,1,8],['c',0,1,8]],{tokenBudget:2}));
  const [a,b]=r.requests;
  // The initial pair decodes together until one slot opens. All requests eventually finish.
  assert.deepEqual(a.emitted,b.emitted);
  assert.equal(r.requests[2].emitted.length,8);
  const rr=simulate(inputs([['a',0,1,5],['b',0,2,5],['c',0,3,5]],{tokenBudget:3}));
  assert.ok(rr.requests.every(r=>r.interToken.every(gap=>gap>=1)));
});
test('replays physical page ownership, budget, tail waste and token conservation on 64 seeded workloads',()=>{
  let seed=71;
  function rand(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;}
  for(let trial=0;trial<64;trial++){
    const rows=Array.from({length:1+rand(12)},(_,i)=>['q'+i,rand(9),1+rand(15),1+rand(9)]);
    const data=inputs(rows,{tokenBudget:1+rand(8),chunkSize:1+rand(6),capacityTokens:32+rand(64),pageSize:1+rand(8),maxActive:1+rand(6)});
    for(const r of compare(data).runs) {
      const owned=new Map(), cached=new Map(), seenOutputs=new Map();
      for(const e of r.events.filter(e=>e.kind==='work')) {
        assert.ok(e.ops.reduce((n,op)=>n+op.count,0)<=r.config.tokenBudget);
        for(const op of e.ops){
          assert.ok(op.phase==='decode'?op.count===1:op.count<=r.config.chunkSize);
          cached.set(op.id,(cached.get(op.id)||0)+op.count);
          if(op.emitted) seenOutputs.set(op.id,(seenOutputs.get(op.id)||0)+1);
          for(const page of op.allocated){
            assert.ok(page>=0&&page<r.totalPages);assert.ok(!owned.has(page));owned.set(page,op.id);
          }
        }
        assert.equal(owned.size,e.usedPages);
        assert.ok(e.usedPages<=e.reservedPages&&e.reservedPages<=r.totalPages);
        assert.equal(e.paddingTokens,e.usedPages*r.config.pageSize-[...cached.values()].reduce((a,b)=>a+b,0));
        for(const release of e.released){
          for(const page of release.pages){assert.equal(owned.get(page),release.id);owned.delete(page);}
          cached.delete(release.id);
        }
        assert.equal(owned.size+e.freeAfter,r.totalPages);
      }
      assert.equal(owned.size,0);
      for(const [id,arrival,prompt,output] of rows){
        assert.equal(seenOutputs.get(id),output);
        const result=r.requests.find(r=>r.id===id);assert.ok(result.admitted>=arrival);assert.ok(result.ttft>=1);
      }
      assert.equal(r.metrics.totalWork,rows.reduce((sum,[,,p,o])=>sum+p+o-1,0));
    }
  }
});
test('infeasible sizes and malformed inputs fail before simulation',()=>{
  assert.throws(()=>simulate(inputs([['a',0,7,6]],{capacityTokens:8,pageSize:4})),/needs 3 pages/);
  assert.throws(()=>validate(inputs([['a',0,1,1],['a',2,3,4]])),/unique/);
  assert.throws(()=>simulate(tiny,'other'),/policy/);
  assert.throws(()=>validate(inputs([['x',1,.5,4]])),/prompt/);
  assert.throws(()=>validate({...tiny,config:{quantum:2}}),/Unknown/);
});
test('Pareto requires one strict improvement and preserves equivalent configurations',()=>{
  const points=[[1,5],[1,5],[2,6],[1,6],[.5,9]].map(([throughput,p95TTFT])=>({metrics:{throughput,p95TTFT}}));
  assert.deepEqual(pareto([...points,{infeasible:'out of memory'}]),points.slice(0,3));
});
test('sweep holds slot capacity fixed, reports infeasible cells and matches single runs',()=>{
  const rows=sweep(tiny,[2,2],[2,16]);
  assert.equal(rows.length,4);
  assert.deepEqual(rows[0].metrics,simulate(tiny).metrics);
  assert.ok(rows[2].infeasible&&!rows[2].pareto);
  assert.throws(()=>sweep(tiny,[],[1]),/Choose/);
});
test('results repeat exactly and retain inputs',()=>{
  const exp=experiment('staggered'), original=JSON.stringify(exp);
  assert.deepEqual(compare(exp),compare(exp));
  assert.equal(JSON.stringify(exp),original);
});
test('CLI and library return identical metrics and grid results',()=>{
  const cwd=path.resolve(__dirname,'..');
  function cli(...args){return JSON.parse(execFileSync(process.execPath,['cli.js',...args],{cwd}));}
  assert.deepEqual(cli('compare','examples/minimal.json'),compare(tiny));
  assert.deepEqual(cli('sweep','pressure','--budgets','3,5','--pages','4').rows,sweep(experiment('pressure'),[3,5],[4]));
});
