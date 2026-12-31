'use strict';
// Synthetic-only workflow history projection benchmark; no live data, model, or persistent cache.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{performance}=require('node:perf_hooks');
const temp=fs.realpathSync(os.tmpdir()),root=fs.realpathSync(fs.mkdtempSync(path.join(temp,'mv-workflow-bench-')));
if(path.dirname(root)!==temp||!path.basename(root).startsWith('mv-workflow-bench-'))throw Error('Unexpected synthetic root');
process.env.HSO_DATA_DIR=root;process.env.HSO_TEST_MODE='1';
const c=require('../src/common.cjs'),history=require('../src/tasks/task-history.cjs'),status=require('../src/tasks/workflow-status.cjs'),plans=require('../src/tasks/workflow-plan.cjs'),ledger=require('../src/tasks/workflow-ledger.cjs');
const project=path.join(temp,'mv-workflow-synthetic-project'),owner=c.localOwnerId(),projects=[{key:'bench',label:'Synthetic workflow benchmark',path:project}];
const agent={reader:'1111111111111111',writer:'3333333333333333',qa:'4444444444444444',coordinator:'5555555555555555'};
const now='2026-12-31T06:20:00.000Z',hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex'),hex=n=>n.toString(16).padStart(24,'0');
const exec={now,executionAllowed:true,capacity:{limit:2,externalActive:0,busyAgentIds:[],writerBusy:false}};
function makeWorkflow(id,kind){
 const authority={taskId:id,scopeFingerprint:'a'.repeat(64),coordinatorId:agent.coordinator,allowedCapabilities:['read','edit','test'],requiredCapabilities:['edit','test'],requiredAgentIds:[],members:[{id:agent.reader,capabilities:['read']},{id:agent.writer,capabilities:['edit']},{id:agent.qa,capabilities:['test']}]};
 const plan=plans.create({schema:1,steps:[{id:'read',goal:'Inspect approved requirements',capability:'read',dependsOn:[],agentId:agent.reader},{id:'edit',goal:'Implement approved change',capability:'edit',dependsOn:['read'],agentId:agent.writer},{id:'check',goal:'Run independent check',capability:'test',dependsOn:['edit'],agentId:agent.qa}]},authority);
 let l=ledger.create(plan,authority),seq=0;
 const apply=(kind,fields,ctx={now})=>{l=ledger.apply(l,authority,{kind,requestId:'request_'+String(++seq).padStart(4,'0'),expectedRevision:l.events.length,...fields},ctx).ledger;};
 const dispatch=(stepId,agentId,n)=>{
  const id={stepId,agentId,attemptId:hex(n),assignmentId:hex(n+1000)};
  apply('reserve',{stepId,agentId,attemptId:id.attemptId},exec);apply('dispatch',id,exec);return id;
 };
 const settle=(i,evidenceKind)=>{const proof={...i,taskId:id,planFingerprint:plan.fingerprint};apply('acknowledge',{proof:{...proof,receiptSha256:'b'.repeat(64)}});apply('settle',{proof:{...proof,outcome:'succeeded',evidenceKind,reportSha256:'c'.repeat(64),evidenceSha256:'d'.repeat(64)}});};
 if(kind!==0){settle(dispatch('read',agent.reader,1),'verified_read_report');const edit=dispatch('edit',agent.writer,2);if(kind===2||kind===3)apply('uncertain',edit);else if(kind===4){settle(edit,'verified_edit_checkpoint');settle(dispatch('check',agent.qa,3),'verified_test_pass');}}
 if(kind===3)apply('cancel',{});
 if(kind===5)l.events[0].fingerprint='invalid';
 return {schema:1,approvedAt:now,authority,ledger:l,proofs:[]};
}
function snapshot(n){
 const sessions={},taskIndex={};let workflows=0;
 for(let i=0;i<n;i++){
  const sid='benchmark_session_'+Math.floor(i/20),id=(i+1).toString(16).padStart(10,'0'),createdAt=new Date(1700000000000+i*1000).toISOString(),kind=i%8;
  const s=sessions[sid]??={id:sid,tag:c.sessionTag(sid),status:'closed',ownerId:owner,workers:{},ceo:null,runnerPid:null,tasks:[]};
  const state=kind===3?'cancelled':kind===4?'completed':kind===5?'incomplete':kind>=6?'completed':'running';
  const t={id,ownerId:owner,projectKey:'bench',projectIdentity:{path:project},goal:'Synthetic task for workflow history timing',state,mode:'implementation',allowFileEdits:true,background:true,createdAt,startedAt:createdAt,settledAt:state==='running'?null:createdAt,milestoneSchema:1,specialists:[],reportPath:null};
  if(kind<=5){t.workflow=makeWorkflow(id,kind);workflows++;if(kind===3)t.cancelRequestedAt=now;}
  s.tasks.push(t);taskIndex[id]={sessionId:sid,ownerId:owner};
 }
 return {state:{sessions,taskIndex},workflows};
}
const metric=s=>{const sorted=s.slice().sort((a,b)=>a-b);return {p50:+sorted[Math.ceil(sorted.length/2)-1].toFixed(2),p95:+sorted[Math.ceil(sorted.length*.95)-1].toFixed(2)}};
function measure(n){
 const start=performance.now(),{state,workflows}=snapshot(n),setupMs=+(performance.now()-start).toFixed(2);
 const orig=status.view;let calls=0;status.view=(...args)=>{calls++;return orig(...args);};
 const times=[],projections=[],cpu0=process.cpuUsage();let signature;
 try{
  for(let i=0;i<7;i++){calls=0;const begin=performance.now(),result=history.dashboardLocalList(state,projects,{archived:false});times.push(performance.now()-begin);projections.push(calls);if(result.total!==n||result.tasks.length!==Math.min(n,100))throw Error('Wrong history result');const digest=hash(result);if(signature&&digest!==signature)throw Error('Projection changed across reads');signature=digest;}
  const cpu=process.cpuUsage(cpu0);
  return {tasks:n,workflows,setupMs,projectionMs:metric(times),workflowViewsPerRequest:projections[0],outputDigest:signature,cpuMs:Math.round((cpu.user+cpu.system)/1000),rssMiB:Math.round(process.memoryUsage().rss/1048576)};
 }finally{status.view=orig;}
}
function measureDetail(){
 const {state}=snapshot(48),ids=Object.keys(state.taskIndex),orig=status.view,clock=c.ISO;let calls=0;
 c.ISO=()=>now;
 status.view=(...args)=>{calls++;return orig(...args);};
 const times=[],projections=[],cpu0=process.cpuUsage();let signature;
 try{
  for(let i=0;i<9;i++){calls=0;const begin=performance.now(),results=ids.map(id=>history.dashboardLocalRead(id,state,projects));times.push(performance.now()-begin);projections.push(calls);
   const digest=hash(results);if(signature&&digest!==signature)throw Error('Detail projection changed across reads');signature=digest;}
  const cpu=process.cpuUsage(cpu0);
  return {details:ids.length,projectionMs:metric(times),workflowViewsPerBatch:projections[0],outputDigest:signature,cpuMs:Math.round((cpu.user+cpu.system)/1000)};
 }finally{status.view=orig;c.ISO=clock;}
}
try{if(process.argv.includes('--detail'))console.log(JSON.stringify(measureDetail()));else for(const n of [50,500,2000])console.log(JSON.stringify(measure(n)));}
finally{if(path.dirname(root)===temp&&path.basename(root).startsWith('mv-workflow-bench-'))fs.rmSync(root,{recursive:true,force:true});}
