'use strict';
// Synthetic bounded ledger replay benchmark, no state/artifacts/native actions.
const {performance}=require('node:perf_hooks'),crypto=require('node:crypto'),plans=require('../src/tasks/workflow-plan.cjs'),ledger=require('../src/tasks/workflow-ledger.cjs');
const agent='1111111111111111',authority={taskId:'aa12345678',scopeFingerprint:'a'.repeat(64),coordinatorId:'5555555555555555',allowedCapabilities:['read'],requiredCapabilities:['read'],requiredAgentIds:[],members:[{id:agent,capabilities:['read']}]};
const plan=plans.create({schema:1,steps:Array.from({length:24},(_,i)=>({id:'read'+i,goal:'Read synthetic input '+i,capability:'read',dependsOn:[],agentId:agent}))},authority),now='2026-12-31T06:20:00.000Z';
const exec={now,executionAllowed:true,capacity:{limit:1,externalActive:0,busyAgentIds:[],writerBusy:false}},observe={now},hex=n=>n.toString(16).padStart(24,'0');
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const metric=arr=>{const s=arr.slice().sort((a,b)=>a-b);return {medianMs:+s[Math.ceil(s.length/2)-1].toFixed(3),p95Ms:+s[Math.ceil(s.length*.95)-1].toFixed(3)};};
function fixture(attempts){
 let state=ledger.create(plan,authority),seq=0,firstDispatch;
 const command=(kind,fields,ctx)=>{const input={kind,requestId:'request_'+String(++seq).padStart(4,'0'),expectedRevision:state.events.length,...fields};const result=ledger.apply(state,authority,input,ctx);state=result.ledger;return {input,result};};
 for(let n=0;n<attempts;n++){
  const stepId='read'+Math.floor(n/3),attemptId=hex(n+1),assignmentId=hex(n+1001),identity={stepId,agentId:agent,attemptId,assignmentId};
  command(n%3?'retry':'reserve',{stepId,agentId:agent,attemptId},exec);
  const dispatch=command('dispatch',identity,exec);firstDispatch??=dispatch;
  const bound={...identity,taskId:plan.taskId,planFingerprint:plan.fingerprint};
  command('acknowledge',{proof:{...bound,receiptSha256:'b'.repeat(64)}},observe);
  command('settle',{proof:{...bound,outcome:'failed',evidenceKind:'verified_failed_report',reportSha256:'c'.repeat(64),evidenceSha256:'d'.repeat(64)}},observe);
 }
 return {state,firstDispatch};
}
for(const attempts of [1,16,64]){
 const {state,firstDispatch}=fixture(attempts),input={...firstDispatch.input,expectedRevision:state.events.length};let sameView,sameReplay;
 const measure=fn=>{const values=[],cpu0=process.cpuUsage();for(let i=0;i<100;i++){const t=performance.now();fn();if(i>=10)values.push(performance.now()-t);}const c=process.cpuUsage(cpu0);return {...metric(values),cpuMs:Math.round((c.user+c.system)/1000)};};
 const view=measure(()=>{const result=ledger.view(state,authority);if(result.attempts.length!==attempts||result.activeCount!==0)throw Error('Wrong projection');const d=digest(result);if(sameView&&sameView!==d)throw Error('Nonrepeatable view');sameView=d;});
 const replay=measure(()=>{const result=ledger.apply(state,authority,input,exec);if(!result.replayed||result.effect!==null||JSON.stringify(result.receipt)!==JSON.stringify(firstDispatch.result.receipt))throw Error('Replay changed effect/receipt');const d=digest(result.receipt);if(sameReplay&&sameReplay!==d)throw Error('Nonrepeatable receipt');sameReplay=d;});
 console.log(JSON.stringify({attempts,events:state.events.length,view,replay,viewDigest:sameView,receiptDigest:sameReplay}));
}
