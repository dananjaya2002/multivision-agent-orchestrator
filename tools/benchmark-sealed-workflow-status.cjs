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
module.exports={measure};
