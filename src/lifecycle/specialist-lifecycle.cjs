'use strict';
const c=require('../common.cjs');
const {occupiedKeys,createReservationPolicy}=require('../tasks/task-reservations.cjs');
const {specialistLimit,assertCapacity}=createReservationPolicy(()=>c.config());
const scope=require('../tasks/task-scope.cjs'),assignments=require('../assignments/assignment-evidence.cjs');
const path=require('node:path'),projects=require('../project-identity.cjs');
function workerDirectory(session,task,role){
 return require('../tasks/task-workspace.cjs').resolve(task).path;
}
async function waitForExit(step,options={}){
 const now=options.now||Date.now,sleep=options.sleep||c.sleep;
 const deadline=now()+(options.timeoutMs??30000);
 do{
  const result=await step();
  if(result.exited)return;
  if(!result.exitRequested)throw new Error('Replacement exit not verified: worker is busy, blocked or requires inspection. No new specialist started.');
  if(now()>=deadline)break;
  await sleep(Math.min(options.intervalMs??1000,deadline-now()));
 }while(now()<deadline);
 throw new Error('Replacement exit not verified within the wait limit; inspect owned pane. No new specialist started.');
}
function requireEngineerForReview(task,role) {
 if(scope.dynamic(task)){
  scope.assertAllowed(task,role);
  if(!scope.isCheckRole(task,role)||scope.fixedQa(task,role)||scope.coordinatorReports(task))return;
  if(!scope.implementation(task)){
   if(!task.gitCheckpoint?.fingerprint)throw new Error('Testing-only task requires the recorded existing-checkout baseline');
   return;
  }
  if(!task.approvedAt||!(task.directoryWork&&task.taskScope?.directory_work?scope.requiredRoles(task).some(r=>scope.directoryCanEdit(task,r)&&assignments.completed(task,r)):assignments.completed(task,'engineer'))||!task.engineerHandoff?.fingerprint)
   throw new Error(task.directoryWork?'An edit-capable team member must complete its assignment and have its report and directory checkpoint read before QA':'Engineer must complete its current assignment and have its report and Git checkpoint read before QA');
  return;
 }
 if((!task.allowFileEdits&&task.mode!=='implementation')||role!=='qa')return;
 if(!task.approvedAt||!task.reportsRead?.engineer||!['idle','done'].includes(task.delegations?.engineer)||!task.engineerHandoff)
  throw new Error('Engineer must complete implementation and have its report read before QA starts testing');
}
// Lifecycle requests originate only from the authenticated-by-pane CEO broker.
async function request(session,task,role,args,env){
 if(args.length<1||args.length>2||typeof args[0]!=='string'||args[0].trim().length<8||args[0].length>10000)throw new Error('request requires a bounded reason and optional replacement role');
 const replacement=args[1];
 if(replacement){c.assertRole(replacement);if(replacement==='ceo'||replacement===role)throw new Error('Invalid replacement role');}
 if((task.allowFileEdits||task.mode==='implementation')&&!task.approvedAt)throw new Error('Owner implementation approval required');
 requireEngineerForReview(task,role);
 const adapter=require('../agent-adapters.cjs').forRole(role);require('../agent-adapters.cjs').assertTaskRole(task,role,adapter.id);
 if(task.background&&(task.cancelRequestedAt||Date.now()>=Date.parse(task.deadlineAt)))throw new Error('Task cancelled or deadline expired');
 if(scope.testing(task)&&scope.isCheckRole(task,role)&&!scope.coordinatorReports(task)){
  const git=require('../tasks/git-checkpoint.cjs');
  const current=task.directoryWork?await require('../tasks/task-workspace.cjs').capture(task):await git.inspect(require('../tasks/task-workspace.cjs').resolve(task).path);
  if(!scope.qaCompatible(task,current,git.qaCompatible))
   throw new Error(scope.dynamic(task)?'Git checkout differs from the authorized QA baseline; inspect before starting QA':'Git checkout changed after Engineer handoff; obtain an updated implementation report before starting QA');
 }
 // Scoped replacement uses the same evidence-preserving release operation.
 // The new allocation is separately capacity-checked after verified exit.
 if(scope.dynamic(task)&&replacement){
  const st=c.readState(),s=st.sessions[session.id],t=s?.tasks.find(x=>x.id===task.id);
  if(!s||!t||s.endRequestedAt)throw new Error('Active task changed');
  if(s.workers[role]&&s.workers[role].phase!=='exited'||t.specialists.includes(role))throw new Error('Existing specialist or reservation can be reused; replacement unnecessary');
  const reserved=occupiedKeys(st).size,limit=specialistLimit(); if(reserved<limit)throw new Error('Replacement is allowed only at capacity');if(reserved>limit)throw new Error('Capacity remains full after the limit was lowered; release settled workers before replacing an agent');
  const released=await require('./resource-lifecycle.cjs').release(session,task,replacement,[args[0].slice(0,1000)],env);
  const fresh=c.readState().sessions[session.id],current=fresh?.tasks.find(x=>x.id===task.id);
  if(!fresh||!current||fresh.endRequestedAt||current.cancelRequestedAt)throw new Error('Replacement released; task is no longer authorized to start another agent');
  const next=await request(fresh,current,role,[args[0]],env);
  return {...next,replacement:{role:replacement,exit_requested_at:released.receipt.exit_requested_at,exit_verified_at:released.receipt.exit_verified_at,receipt:released.receipt}};
 }
 const runner=require('../runner.cjs');
 let reuse=false;
 await c.withState(async st=>{
  const {session:s,task:t}=require('../worker-bridge.cjs').assertCeoCaller(st,env);
  if(t.id!==task.id)throw new Error('Active task changed');
  if(scope.dynamic(t)&&(t.cancelRequestedAt||t.background&&Date.now()>=Date.parse(t.deadlineAt)))throw new Error('Task cancelled or deadline expired');
   requireEngineerForReview(t,role);
  require('../agent-adapters.cjs').assertTaskRole(t,role,require('../agent-adapters.cjs').forRole(role).id);
  if(t.lifecycleRequest)throw new Error('Another lifecycle request is active; inspect before retrying');
  reuse=!!s.workers[role]&&s.workers[role].phase!=='exited';
  if(reuse)projects.assertWorker(t,s.workers[role]);
  if(reuse&&replacement)throw new Error('Existing specialist can be reused; replacement unnecessary');
  if(!reuse){
   const occupied=occupiedKeys(st);
   if(replacement){
    const limit=specialistLimit();if(occupied.size<limit)throw new Error('Replacement is allowed only at capacity');
    const r=s.workers[replacement];
    if(!r||r.phase!=='ready'||!r.initialized||!t.reportsRead?.[replacement]||!['idle','done'].includes(t.delegations?.[replacement]))throw new Error('Read the completed assigned worker report before replacement');
    occupied.delete(s.id+':'+replacement);occupied.add(s.id+':'+role);
    if(occupied.size>limit)throw new Error('Capacity remains full');
   }else assertCapacity(st,s.id,[role]);
   // Reserve before any external startup; failed starts retain the reservation.
   t.specialists=[...new Set([...t.specialists,role])];
  }
  scope.selectDirectoryVerifier(t,role);
  t.lifecycleRequest={role,replacement:replacement||null,reason:args[0],at:c.ISO()};
 });
 try{
  if(replacement){
   await waitForExit(async()=>{
    const s=c.readState().sessions[session.id];
    if(s.endRequestedAt)throw new Error('Owner ended session during replacement');
    const all=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
    if(!Array.isArray(all))throw new Error('Invalid live roster');
    await runner.tryRetire(session.id,replacement,s,all,[]);
    const r=c.readState().sessions[session.id].workers[replacement];
    return {exited:r.phase==='exited',exitRequested:!!r.exitRequestedAt};
   });
   await c.withState(async st=>{const t=st.sessions[session.id].tasks.find(t=>t.id===task.id);t.retiredRoles=[...new Set([...(t.retiredRoles||[]),replacement])];t.specialists=t.specialists.filter(r=>r!==replacement);});
  }
  const cwd=workerDirectory(c.readState().sessions[session.id],task,role);
  if(!cwd)throw new Error('Approved checkout missing');
  if(scope.dynamic(task)){
   const fresh=c.readState().sessions[session.id],current=fresh?.tasks.find(x=>x.id===task.id);
   if(!current||fresh.endRequestedAt||current.cancelRequestedAt||current.background&&Date.now()>=Date.parse(current.deadlineAt)||current.lifecycleRequest?.role!==role)throw new Error('Task cancelled or allocation no longer authorized');
  }
  const rec=await runner.ensureAgent(session.id,role,cwd,task.mode);
  await c.withState(async st=>{const s=st.sessions[session.id],t=s.tasks.find(t=>t.id===task.id);t.specialists=[...new Set([...t.specialists,role])];s.workers[role].lastUsedAt=c.ISO();});
  const retired=replacement?c.readState().sessions[session.id].workers[replacement]:null;
  return {role,reused:reuse,phase:rec.phase,
   identity:{workspace_id:rec.workspaceId,tab_id:rec.tabId,pane_id:rec.paneId},
   replacement:retired?{role:replacement,pane_id:retired.paneId,exit_requested_at:retired.exitRequestedAt,exit_verified_at:retired.exitedAt}:null,
   notice:'Ready. Delegate the bounded assignment through the broker.'};
 }finally{
  await c.withState(async st=>{const t=st.sessions[session.id]?.tasks.find(t=>t.id===task.id);if(t)delete t.lifecycleRequest;});
 }
}
module.exports={request,waitForExit,workerDirectory,requireEngineerForReview};
