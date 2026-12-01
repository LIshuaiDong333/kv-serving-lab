#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {compare,validate,sweep,interference} = require('./engine.js');
const {experiment,scenarios} = require('./presets.js');
const help = `node cli.js compare <preset|experiment.json>
node cli.js sweep <preset|experiment.json> --budgets 4,8,12 --pages 4,8,16
node cli.js interference <preset|experiment.json> <request-id> [continuous|fixed]
Presets: burst, pressure, staggered. JSON is written to stdout.`;
function readExperiment(source) {
  if (Object.hasOwn(scenarios,source)) return experiment(source);
  return JSON.parse(fs.readFileSync(source,'utf8').replace(/^\uFEFF/,''));
}
function main(args) {
  if (!args.length || args[0]==='--help') return process.stdout.write(help+'\n');
  const [command,source,...options]=args;
  if (!source) throw new Error(help);
  const input=validate(readExperiment(source));
  let result;
  if (command==='compare' && !options.length) result=compare(input);
  else if (command==='interference' && (options.length===1 || options.length===2))
    result=interference(input,options[0],options[1]);
  else if (command==='sweep') {
    const flags=new Map();
    for (let i=0;i<options.length;i+=2) {
      if (!['--budgets','--pages'].includes(options[i])||flags.has(options[i])||!options[i+1])
        throw new Error(help);
      flags.set(options[i],options[i+1].split(',').map(Number));
    }
    const budgets=flags.get('--budgets')||[4,8,12], pageSizes=flags.get('--pages')||[4,8,16];
    result={schemaVersion:1,experiment:input,budgets,pageSizes,rows:sweep(input,budgets,pageSizes)};
  } else throw new Error(help);
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
try {main(process.argv.slice(2));}
catch(e) {process.stderr.write(e.message+'\n');process.exitCode=1;}
