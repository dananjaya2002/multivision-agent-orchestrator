'use strict';
// Internal serial native intent transitions. The existing authenticated broker
// must rederive context inside its state lock. No function launches a worker,
// calls Herdr, or accepts a coordinator-supplied checkpoint/capacity object.
const {isDeepStrictEqual}=require('node:util');
const authority=require('./workflow-authority.cjs'),ledger=require('./workflow-ledger.cjs'),receipts=require('./workflow-receipts.cjs'),checkpoint=require('./workflow-checkpoint.cjs'),scope=require('./task-scope.cjs');
const {occupiedKeys}=require('./task-reservations.cjs'),{configuredLimit}=require('../config/specialist-capacity.cjs'),{equal}=require('../project-identity-comparison.cjs'),workers=require('../lifecycle/worker-record-binding.cjs'),V=require('../evidence/execution-receipts.cjs');
const ACTIVE=new Set(['queued','starting','running','awaiting_report','awaiting_owner_approval']);
const fail=message=>{throw Error(message);};
function current(ctx,now,{execution=true}={}){
 const {state,sessionId,taskId,owner,config}=ctx,session=state.sessions?.[sessionId],task=session?.tasks?.find(t=>t.id===taskId),workflow=task?.workflow;
 if(!workflow||session.status!=='active'||session.endRequestedAt||session.parentEndedAt&&!task.background||!['running','awaiting_report'].includes(task.state)||execution&&(task.cancelRequestedAt||task.scopeViolation||task.lifecycleRequest||task.ceoStatus==='blocked'||!Number.isFinite(Date.parse(task.deadlineAt))||Date.parse(now)>=Date.parse(task.deadlineAt)))fail('Current workflow task cannot start native work');
 const pinned=authority.derive(state,sessionId,taskId,config,owner);
 if(!isDeepStrictEqual(pinned,workflow.authority))fail('Workflow current authority changed; review again');
 const view=ledger.view(workflow.ledger,pinned);
 if(execution)for(const s of Object.values(state.sessions))for(const other of s.tasks||[])if(other!==task&&ACTIVE.has(other.state)&&equal(other.checkoutIdentity,task.checkoutIdentity))fail('Another active task shares the approved checkout; owner inspection required');
 return {session,task,workflow,pinned,view};
}
function member(task,workflow,stepId,agentId){
 const step=workflow.ledger.plan.steps.find(row=>row.id===stepId);
 if(!step||!step.candidateAgentIds.includes(agentId)||step.goal.length<8)fail('No eligible native specialist or bounded reviewed workflow goal');
 const roles=Object.entries(task.directoryAgentPlan||{}).filter(([,agent])=>agent.id===agentId);
 if(roles.length!==1||roles[0][0]==='ceo')fail('Workflow native specialist identity is ambiguous');
 const role=roles[0][0],purpose={read:'read',edit:'edit',test:'verify'}[step.capability];
 if(scope.assignmentIdentity(task,role)?.purpose!==purpose)fail('Workflow native specialist purpose changed');
 return {step,role};
}
function capacity(ctx,role,now){
 const occupied=occupiedKeys(ctx.state);occupied.delete(ctx.sessionId+':'+role);
 return {now,executionAllowed:true,capacity:{limit:configuredLimit(ctx.config),externalActive:occupied.size,busyAgentIds:[],writerBusy:false}};
}
function reserve(ctx,request,before,now){
 const {task,workflow,pinned,view}=current(ctx,now),{kind,requestId,stepId,agentId}=request;
 if(!['reserve','retry'].includes(kind))fail('Workflow intent requires an explicit reserve or retry');
 const {step,role}=member(task,workflow,stepId,agentId),attemptId=V.digest({taskId:task.id,planFingerprint:workflow.ledger.plan.fingerprint,kind,requestId,stepId,agentId}).slice(0,24),command={kind,requestId,stepId,agentId,attemptId,expectedRevision:view.revision};
 if(workflow.ledger.events.some(e=>e.command.requestId===requestId)){
  const replay=ledger.apply(workflow.ledger,pinned,command,capacity(ctx,role,now));return {receipt:replay.receipt,replayed:true,effect:null,role,goal:step.goal};
 }
 if(view.activeCount)fail('Serial native workflow already has an unresolved attempt; do not resend');
 if(Object.keys(task.assignmentIds||{}).some(r=>!['idle','done'].includes(task.delegations?.[r])||!task.reportsRead?.[r]||task.assignmentIds[r]!==task.assignmentResults?.[r]?.assignmentId))fail('Existing native assignment is unresolved; collect it before another workflow step');
 const prior=view.steps.find(s=>s.id===stepId);
 if(kind==='retry'&&prior?.agentId!==agentId)fail('Initial native workflow retry requires the same specialist');
 receipts.verify(task,pinned,before);
 const result=ledger.apply(workflow.ledger,pinned,command,capacity(ctx,role,now));task.workflow={...workflow,ledger:result.ledger};
 return {receipt:result.receipt,replayed:result.replayed,effect:null,role,goal:step.goal};
}
function dispatch(ctx,selected,goal,before,now){
 const {task,session,workflow,pinned,view}=current(ctx,now),{stepId,agentId,attemptId,assignmentId}=selected,{step,role}=member(task,workflow,stepId,agentId);
 const attempt=view.attempts.find(a=>a.attemptId===attemptId);
 if(!attempt||attempt.stepId!==stepId||attempt.agentId!==agentId||attempt.status!=='reserved'||view.activeCount!==1)fail('Workflow native dispatch requires a new exact active reservation; never replay');
 if(goal!==step.goal)fail('Workflow native dispatch goal differs from owner review');
 const worker=session.workers?.[role],binding=task.assignmentWorkers?.[role],attempts=(task.assignmentAttempts||[]).filter(a=>a.id===assignmentId);
 if(task.assignmentIds?.[role]!==assignmentId||attempts.length!==1||attempts[0].status!=='dispatched'||!scope.assignmentIdentityMatches(task,role,assignmentId)||!task.specialists.includes(role)||!binding||binding.agentId!==agentId||binding.harness!=='codex'||!worker||worker.phase!=='ready'||worker.exitRequestedAt||worker.agentId!==agentId||worker.harness!=='codex'||!workers.assignmentWorkerMatches(task,role,worker)||worker.permissionProfileIdentity!==task.permissionProfilePlan?.[role]||worker.sandboxMode!==(step.capability==='edit'?'workspace-write':'read-only')||!equal(worker.projectIdentity,task.projectIdentity)||!equal(worker.checkoutIdentity,task.checkoutIdentity))fail('Workflow native assignment or owned worker is not durably bound');
 receipts.verify(task,pinned,before);checkpoint.observe(task,'read',task.assignmentCheckpoints?.[role],before);
 const result=ledger.apply(workflow.ledger,pinned,{kind:'dispatch',requestId:'dispatch-'+assignmentId,stepId,agentId,attemptId,assignmentId,expectedRevision:view.revision},capacity(ctx,role,now));
 if(result.replayed||!result.effect)fail('Workflow native assignment dispatch replay refused');
 // Caller must persist task, assignment, and this pending intent atomically
 // before invoking the existing native delegate, and only once per effect.
 task.workflow={...workflow,ledger:result.ledger};return {receipt:result.receipt,effect:result.effect};
}
function verifyBeforeEffect(ctx,selected,now){
 const {task,workflow,view}=current(ctx,now),{stepId,agentId,attemptId,assignmentId}=selected,{role}=member(task,workflow,stepId,agentId),attempt=view.attempts.find(a=>a.attemptId===attemptId);
 if(!attempt||attempt.status!=='dispatch_pending'||attempt.stepId!==stepId||attempt.agentId!==agentId||attempt.assignmentId!==assignmentId||view.activeCount!==1||task.assignmentIds?.[role]!==assignmentId)fail('Committed workflow assignment intent changed; do not send');
 if(capacity(ctx,role,now).capacity.externalActive>=configuredLimit(ctx.config))fail('Native workflow capacity changed before effect; no assignment sent');
 return true;
}
function uncertain(ctx,selected,now){
 const {task,workflow,pinned,view}=current(ctx,now,{execution:false}),{stepId,agentId,attemptId,assignmentId}=selected;
 const attempt=view.attempts.find(a=>a.attemptId===attemptId);
 if(attempt?.status==='uncertain'&&attempt.assignmentId===assignmentId&&attempt.stepId===stepId&&attempt.agentId===agentId)return {status:'uncertain',replayed:true};
 const result=ledger.apply(workflow.ledger,pinned,{kind:'uncertain',requestId:'uncertain-'+assignmentId,stepId,agentId,attemptId,assignmentId,expectedRevision:view.revision},{now});task.workflow={...workflow,ledger:result.ledger};return {status:result.receipt.status,replayed:result.replayed};
}
module.exports={reserve,dispatch,verifyBeforeEffect,uncertain};
