(function (root, factory) {
  const engine = factory();
  if (typeof module === 'object' && module.exports) module.exports = engine;
  else root.ServingLab = engine;
})(globalThis, function () {
  'use strict';

  const defaults = { tokenBudget: 12, pageSize: 8, capacityTokens: 128, chunkSize: 8, maxActive: 6, tokenLanes: 4 };
  const policies = ['continuous', 'fixed'];
  const limits = { tokenBudget: 512, pageSize: 128, capacityTokens: 4096, chunkSize: 512, maxActive: 64, tokenLanes: 512 };

  function integer(value, label, min, max) {
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw new Error(label + ' must be an integer from ' + min + ' to ' + max + '.');
    return value;
  }

  function validate(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an experiment object.');
    if (input.config !== undefined && (!input.config || typeof input.config !== 'object' || Array.isArray(input.config)))
      throw new Error('config must be an object.');
    const config = { ...defaults, ...input.config };
    for (const key of Object.keys(config)) {
      if (!Object.hasOwn(limits, key)) throw new Error('Unknown config field: ' + key);
      integer(config[key], key, 1, limits[key]);
    }
    if (!Array.isArray(input.requests) || input.requests.length < 1 || input.requests.length > 64)
      throw new Error('Supply 1 to 64 requests.');
    const ids = new Set();
    const requests = input.requests.map((r, i) => {
      if (!r || typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(r.id) || ids.has(r.id))
        throw new Error('Request ' + (i+1) + ' needs a unique 1–24 character ID (letters, digits, dash or underscore).');
      ids.add(r.id);
      return { id: r.id, arrival: integer(r.arrival,'arrival',0,1000000),
        prompt: integer(r.prompt,'prompt',1,2048), output: integer(r.output,'output',1,2048) };
    }).sort((a,b) => a.arrival-b.arrival);
    if (requests.reduce((n,r) => n+r.prompt+r.output-1,0)>16384)
      throw new Error('Total token work exceeds 16,384.');
    return { config, requests };
  }

  class PagePool {
    constructor(count, pageSize) {
      this.free = Array.from({length:count}, (_,i) => count-i-1);
      this.pageSize = pageSize;
    }
    grow(request, count) {
      request.cached += count;
      const allocated = [];
      while (request.blocks.length < Math.ceil(request.cached / this.pageSize)) {
        const page = this.free.pop();
        if (page === undefined) throw new Error('Page reservation invariant violated.');
        request.blocks.push(page);
        allocated.push(page);
      }
      return allocated;
    }
    release(request) {
      const blocks = request.blocks.splice(0);
      this.free.push(...blocks);
      return blocks;
    }
  }

  function percentile(values, q) {
    if (!values.length) return null;
    const sorted = [...values].sort((a,b)=>a-b);
    return sorted[Math.ceil(q*sorted.length)-1];
  }

  // Rotate service order independently for each phase. Completing a prompt never
  // causes a second forward pass on that request in the same iteration.
  function rotation(active, cursor, phase) {
    return active.filter(r => (r.prefilled < r.prompt) === (phase === 'prefill'))
      .sort((a,b) => ((a.order-cursor+64)%64)-((b.order-cursor+64)%64));
  }

  function simulate(input, policy = 'continuous', detailed = true) {
    if (!policies.includes(policy)) throw new Error('Unknown admission policy.');
    const {config,requests} = validate(input);
    const {capacityTokens, pageSize, tokenBudget, chunkSize, maxActive} = config;
    const totalPages = Math.floor(capacityTokens/pageSize);
    const jobs = requests.map((r,order)=>({...r,order,
      peak: Math.ceil((r.prompt+r.output-1)/pageSize), prefilled:0, cached:0,
      blocks:[], emitted:[], admitted:null, completed:null
    }));
    const tooLarge=jobs.find(r=>r.peak>totalPages);
    if (tooLarge) throw new RangeError('Request '+tooLarge.id+' needs '+tooLarge.peak+' pages; pool holds '+totalPages+'.');
    const pool=new PagePool(totalPages,pageSize);
    const events=[], active=[];
    let next=0, tick=0, reserved=0, prefillCursor=0, decodeCursor=0;
    let maxPages=0,maxPadding=0,work=0, memoryWaitTicks=0;
    while (next<jobs.length || active.length) {
      if (!active.length && jobs[next].arrival>tick) {
        if (detailed) events.push({kind:'idle',start:tick,end:jobs[next].arrival});
        tick=jobs[next].arrival;
      }
      const admitted=[];
      let blocked=null;
      if (policy==='continuous' || !active.length) {
        while (next<jobs.length && jobs[next].arrival<=tick) {
          const r=jobs[next];
          if (active.length===maxActive) { blocked='width'; break; }
          if (reserved+r.peak>totalPages) { blocked='reservation'; break; }
          active.push(r); admitted.push(r.id); reserved+=r.peak; r.admitted=tick; next++;
        }
      } else if (next<jobs.length && jobs[next].arrival<=tick) blocked='cohort';
      const producing=[];
      let budget=tokenBudget;
      const ops=[];
      for (const phase of ['decode','prefill']) {
        const order=rotation(active,phase==='decode'?decodeCursor:prefillCursor,phase);
        for (const r of order) {
          if (!budget) break;
          const count=phase==='decode'?1:Math.min(chunkSize,budget,r.prompt-r.prefilled);
          if (phase==='prefill') { r.prefilled+=count; prefillCursor=(r.order+1)%64; }
          else decodeCursor=(r.order+1)%64;
          const allocated=pool.grow(r,count);
          // The last prefill forward pass yields the first output token.
          const emitted=phase==='decode'||r.prefilled===r.prompt;
          if (emitted) producing.push(r);
          if (detailed) ops.push({id:r.id,phase,count,allocated,emitted});
          budget-=count;
        }
      }
      const iterationWork=tokenBudget-budget;
      if (!iterationWork) throw new Error('Scheduler made no progress.');
      const duration=Math.ceil(iterationWork/config.tokenLanes);
      const end=tick+duration;
      producing.forEach(r=>r.emitted.push(end));
      if (blocked==='reservation') memoryWaitTicks+=duration;
      const used=totalPages-pool.free.length;
      const padding=used*pageSize-active.reduce((sum,r)=>sum+r.cached,0);
      maxPages=Math.max(maxPages,used); maxPadding=Math.max(maxPadding,padding);
      const reservationBeforeRelease=reserved, released=[];
      for (let i=active.length-1;i>=0;i--) {
        const r=active[i];
        if (r.emitted.length===r.output) {
          r.completed=end; reserved-=r.peak;
          const pages=pool.release(r);
          if (detailed) released.push({id:r.id,pages});
          active.splice(i,1);
        }
      }
      work+=iterationWork;
      if (detailed) events.push({kind:'work',start:tick,end,admitted,blocked,
        waitingHead: blocked? jobs[next].id:null, ops, usedPages:used,reservedPages:reservationBeforeRelease,
        paddingTokens:padding,released,freeAfter:pool.free.length});
      tick=end;
    }
    const results=jobs.map(r=>({id:r.id,arrival:r.arrival,admitted:r.admitted,completed:r.completed,
      ttft:r.emitted[0]-r.arrival,queueTicks:r.admitted-r.arrival,
      interToken:r.emitted.slice(1).map((v,i)=>v-r.emitted[i]), emitted:r.emitted}));
    const intervals=results.flatMap(r=>r.interToken);
    const elapsed=tick-jobs[0].arrival;
    return {policy,config,totalPages,metrics:{elapsedTicks:elapsed,totalWork:work,
      throughput:jobs.reduce((n,r)=>n+r.output,0)/elapsed,
      p95TTFT:percentile(results.map(r=>r.ttft),0.95),p95ITL:percentile(intervals,0.95),
      peakPages:maxPages,peakPaddingTokens:maxPadding,memoryWaitTicks},requests:results,...(detailed?{events}:{})};
  }

  function pareto(rows) {
    const valid=rows.filter(r=>r.metrics);
    return valid.filter(r=>!valid.some(other=>{
      const a=other.metrics,b=r.metrics;
      return a.throughput>=b.throughput && a.p95TTFT<=b.p95TTFT &&
        (a.throughput>b.throughput || a.p95TTFT<b.p95TTFT);
    }));
  }

  function sweep(input, budgets, pageSizes) {
    const workload=validate(input);
    function axis(values,key) {
      if (!Array.isArray(values)||values.length<1||values.length>8) throw new Error('Choose 1–8 '+key+' values.');
      return [...new Set(values.map(v=>integer(v,key,1,limits[key])))].sort((a,b)=>a-b);
    }
    const rows=[];
    for (const tokenBudget of axis(budgets,'tokenBudget')) {
      for (const pageSize of axis(pageSizes,'pageSize')) {
        const config={...workload.config,tokenBudget,pageSize};
        for (const policy of policies) {
          const row={tokenBudget,pageSize,policy};
          try { row.metrics=simulate({...workload,config},policy,false).metrics; }
          catch(e) { if (!(e instanceof RangeError)) throw e; row.infeasible=e.message; }
          rows.push(row);
        }
      }
    }
    const frontier=new Set(pareto(rows));
    return rows.map(r=>({...r,pareto:frontier.has(r)}));
  }

  function compare(input) {
    const experiment=validate(input);
    return {schemaVersion:1,experiment,runs:policies.map(p=>simulate(experiment,p))};
  }

  // Replay the exact arrival stream minus one request. Compare only survivors.
  function interference(input, omittedId, policy = 'continuous') {
    const experiment = validate(input);
    const kept = experiment.requests.filter(r => r.id !== omittedId);
    if (kept.length === experiment.requests.length) throw new Error('Unknown request: ' + omittedId);
    const baseline = simulate(experiment, policy, false);
    const reduced = kept.length ? simulate({...experiment, requests: kept}, policy, false).requests : [];
    const peers = new Map(reduced.map(r => [r.id, r]));
    const rows = baseline.requests.filter(r => r.id !== omittedId).map(r => {
      const other = peers.get(r.id);
      const queueChange = other.queueTicks - r.queueTicks;
      const ttftChange = other.ttft - r.ttft;
      return {id:r.id, originalTTFT:r.ttft, replayTTFT:other.ttft, ttftChange, queueChange,
        afterAdmissionChange:ttftChange-queueChange, finishChange:other.completed-r.completed};
    });
    return {policy, omittedId, rows};
  }
  return { defaults, validate, simulate, compare, sweep, pareto, interference };
});
