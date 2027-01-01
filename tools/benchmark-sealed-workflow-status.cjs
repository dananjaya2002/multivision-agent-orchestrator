'use strict';
// Invoked only by the existing synthetic native-broker end-to-end fixture.
const {performance}=require('node:perf_hooks'),crypto=require('node:crypto'),ledger=require('../src/tasks/workflow-ledger.cjs'),status=require('../src/tasks/workflow-status.cjs'),completion=require('../src/tasks/workflow-completion.cjs');
function measure(task){
 if(!completion.valid(task))throw Error('Benchmark requires a verified synthetic workflow seal');
 const original=ledger.view;let calls=0;ledger.view=(...args)=>{calls++;return original(...args);};
 const latencies=[],counts=[];let signature;
 try{
  for(let i=0;i<110;i++){calls=0;const start=performance.now(),result=status.view(task,{summary:true}),elapsed=performance.now()-start;if(!result.completion_verified||result.status!=='completed')throw Error('Wrong synthetic sealed projection');const d=crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex');if(signature&&signature!==d)throw Error('Nonrepeatable sealed projection');signature=d;if(i>=10){latencies.push(elapsed);counts.push(calls);}}
  const sorted=latencies.slice().sort((a,b)=>a-b);
  console.log(JSON.stringify({benchmark:'sealed-workflow-status',events:task.workflow.ledger.events.length,ledgerViewsPerProjection:counts[0],p50Ms:+sorted[49].toFixed(3),p95Ms:+sorted[94].toFixed(3),consistent:counts.every(x=>x===counts[0])}));
 }finally{ledger.view=original;}
}
function measureMilestones(task,revision){
 if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Exact local benchmark baseline commit required');
 const Module=require('node:module'),path=require('node:path'),{execFileSync}=require('node:child_process'),root=path.resolve(__dirname,'..'),filename=path.join(root,'src/tasks/task-milestones.cjs');
 const source=execFileSync('git',['show',revision+':src/tasks/task-milestones.cjs'],{cwd:root,encoding:'utf8',windowsHide:true});
 const baseline=new Module(filename,module);baseline.filename=filename;baseline.paths=Module._nodeModulePaths(path.dirname(filename));baseline._compile(source,filename);
 const candidate=require('../src/tasks/task-milestones.cjs'),hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'),original=ledger.view;
 const before=hash(task),kinds={summary:(m,t)=>()=>m.summary(t),detail:(m,t)=>()=>m.view(t),sync:(m,t)=>{const state={sessions:{synthetic:{tasks:[structuredClone(t)]}}};return ()=>{m.syncTrackedTasks(state,t.settledAt);return state.sessions.synthetic.tasks[0].milestoneLedger;};}};
 let views=0;ledger.view=(...args)=>{views++;return original(...args);};
 try{for(const [kind,prepare] of Object.entries(kinds)){
  const times=[[],[]],counts=[[],[]];let signature;
  for(let i=0;i<110;i++){const results=[];for(const j of (i%2?[1,0]:[0,1])){
   const fn=prepare(j?candidate:baseline.exports,task);views=0;const start=performance.now(),result=fn(),elapsed=performance.now()-start,observed=views;
   results[j]=hash(result);if(i>=10){times[j].push(elapsed);counts[j].push(observed);}
  }if(results[0]!==results[1]||signature&&signature!==results[0])throw Error('Sealed milestone output differs: '+kind);signature=results[0];}
  const summarize=(samples,observations)=>{const sorted=samples.slice().sort((a,b)=>a-b);return {ledgerViews:observations[0],consistent:observations.every(x=>x===observations[0]),p50Ms:+sorted[49].toFixed(3),p95Ms:+sorted[94].toFixed(3)};};
  console.log(JSON.stringify({benchmark:'sealed-workflow-milestones',kind,events:task.workflow.ledger.events.length,baseline:summarize(times[0],counts[0]),candidate:summarize(times[1],counts[1]),equal:true}));
 }}finally{ledger.view=original;if(hash(task)!==before)throw Error('Synthetic task mutated during projection benchmark');}
}
module.exports={measure,measureMilestones};
