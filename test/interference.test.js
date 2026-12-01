const test = require('node:test');
const assert = require('node:assert/strict');
const {interference} = require('../engine.js');
const {experiment} = require('../presets.js');

test('leave-one-out replay isolates paired queue and after-admission changes',()=>{
  const input=experiment('pressure'), before=JSON.stringify(input);
  const replay=interference(input,'A','continuous');
  assert.deepEqual(replay.rows.map(r=>r.id),['B','C','D','E']);
  const d=replay.rows.find(r=>r.id==='D');
  assert.deepEqual([d.originalTTFT,d.replayTTFT,d.queueChange,d.afterAdmissionChange],[26,9,-20,3]);
  assert.equal(replay.rows[0].ttftChange,2);
  for(const row of replay.rows) assert.equal(row.queueChange+row.afterAdmissionChange,row.ttftChange);
  assert.equal(JSON.stringify(input),before);
});

test('omitting the last request does not change finished peers; singleton has no peers',()=>{
  const jobs={requests:[{id:'first',arrival:0,prompt:1,output:1},{id:'last',arrival:99,prompt:1,output:1}]};
  assert.equal(interference(jobs,'last','fixed').rows[0].finishChange,0);
  assert.deepEqual(interference({requests:jobs.requests.slice(1)},'last').rows,[]);
  assert.throws(()=>interference(jobs,'ghost'),/Unknown request/);
});
