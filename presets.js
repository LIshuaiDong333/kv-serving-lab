(function (root) {
  const scenarios = {
    burst: {
      title:'Chat burst',
      note:'A long generation keeps the first cohort open while short chats arrive.',
      config:{tokenBudget:12,pageSize:8,capacityTokens:192,chunkSize:8,maxActive:5},
      rows:[['A',0,14,14],['B',0,8,3],['C',1,6,4],['D',2,8,5],['E',4,11,4],['F',6,4,3],['G',7,6,5]]
    },
    pressure:{
      title:'Memory pressure',
      note:'The first two requests reserve most pages. Watch the waiting head and the physical pool diverge.',
      config:{tokenBudget:12,pageSize:8,capacityTokens:64,chunkSize:6,maxActive:6},
      rows:[['A',0,19,12],['B',0,17,5],['C',1,9,7],['D',2,14,4],['E',3,8,3]]
    },
    staggered:{
      title:'Long prefills',
      note:'Long prompts compete with short chats for residual token budget. Try a smaller prefill chunk.',
      config:{tokenBudget:10,pageSize:4,capacityTokens:192,chunkSize:7,maxActive:5},
      rows:[['A',0,26,5],['B',1,5,10],['C',1,29,7],['D',4,6,11],['E',6,34,3]]
    }
  };
  function experiment(key) {
    if (!Object.hasOwn(scenarios,key)) throw new Error('Unknown preset: '+key);
    const s=scenarios[key];
    return {config:{...s.config},requests:s.rows.map(([id,arrival,prompt,output])=>({id,arrival,prompt,output}))};
  }
  const api={scenarios,experiment};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.ServingPresets=api;
})(globalThis);
