'use strict';
// Internal owner-review seam only. Do not expose this attachment until the
// broker gates legacy delegation on workflow opt-in. A private grant is not a
// serializable caller token or a substitute for a trusted owner approval.
const c=require('../common.cjs'),admission=require('./task-admission.cjs');
const authority=require('./workflow-authority.cjs'),plans=require('./workflow-plan.cjs'),ledger=require('./workflow-ledger.cjs');
const {isDeepStrictEqual}=require('node:util');
const grants=new WeakMap(),REVIEW_MS=120000;
const fail=message=>{throw Error(message);};
function attachable(state,sessionId,id,owner,now){
 c.assertSessionId(sessionId);
 const pinned=authority.derive(state,sessionId,id,c.config(),owner),session=state.sessions[sessionId],task=session.tasks.find(t=>t.id===id);
 if(Object.hasOwn(task,'workflow'))fail('This task already has an existing reviewed workflow');
 if(session.status!=='active'||session.endRequestedAt||session.parentEndedAt||task.cancelRequestedAt)fail('Workflow review requires an active, non-cancelled owner task');
 // The scoped broker claims its exact workflow fingerprint at launch. Never
 // attach to an already-starting/active task whose ordinary grant may exist.
 if(task.state!=='queued'||task.ceoBrokerClaim||session.ceo?.brokerMcp?.taskId===task.id)fail('Workflow must be reviewed while the task is queued, before coordinator startup');
 if(!Number.isFinite(Date.parse(task.deadlineAt))||now>=Date.parse(task.deadlineAt))fail('Workflow task deadline expired');
 if(task.state==='queued'&&!admission.runnable(task)||task.ceoDispatchAttempt?.state==='pending'||task.ceoStatus==='blocked'||task.scopeViolation||task.lifecycleRequest)fail('Workflow review requires verified startup and no unresolved owner or lifecycle blocker');
 const fields=['assignmentIds','assignmentAttempts','assignmentResults','delegations','workerReports','reportsRead','handoverRequests','retiredRoles'];
 if(fields.some(key=>Object.keys(task[key]||{}).length)||(task.specialists||[]).length||task.directoryCheckRole||task.reportPath||Object.values(session.workers||{}).some(record=>record&&record.phase!=='exited'))fail('Workflow plan must be reviewed before specialist assignment or unresolved worker allocation');
 return {task,pinned};
}
function reviewInternal(sessionId,id,proposal,owner,offline=false){
 const now=Date.now(),{task,pinned}=attachable(c.readState(),sessionId,id,owner,now),plan=plans.create(proposal,pinned);
 // The first admitted directory lane has one independent verification
 // assignment; do not quietly reinterpret multiple checks as equivalent.
 if(offline){if(process.env.HSO_TEST_MODE!=='1'||task.checkoutMode!=='plain_folder')fail('Offline parallel workflow review requires explicit test-only plain folder context');authority.assertOfflineParallelPlan(plan,task.directoryAgentPlan);}else authority.assertNativePlan(plan,task.directoryAgentPlan);
 const grant=Object.freeze({}),expires=Math.min(now+REVIEW_MS,Date.parse(task.deadlineAt));
 grants.set(grant,{owner,sessionId,id,plan,pinned,expires,offline});
 return {grant,preview:{taskId:id,fingerprint:plan.fingerprint,steps:structuredClone(plan.steps),autoReview:offline?'unavailable':require('../config/capability-approvals.cjs').workflowRoutineFor(task)?'routine-limited':'manual',...(offline?{executionPolicy:structuredClone(plan.executionPolicy),nativeExecutionEnabled:false}:{}),expiresAt:new Date(expires).toISOString()}};
}
function review(sessionId,id,proposal,owner){return reviewInternal(sessionId,id,proposal,owner);}
function reviewOfflineParallel(sessionId,id,proposal,owner){return reviewInternal(sessionId,id,proposal,owner,true);}
async function apply(grant,owner){
 const saved=grants.get(grant);if(!saved)fail('Workflow review is missing or consumed');
 grants.delete(grant);
 if(saved.owner!==owner||owner!==c.localOwnerId())fail('Workflow review belongs to another owner');
 return c.withState(state=>{
  const now=Date.now();if(now>=saved.expires)fail('Workflow review expired');
  const {task,pinned}=attachable(state,saved.sessionId,saved.id,owner,now),plan=plans.assertCurrent(saved.plan,pinned);
  if(saved.offline){if(process.env.HSO_TEST_MODE!=='1'||task.checkoutMode!=='plain_folder')fail('Offline parallel workflow review is not native execution authority');authority.assertOfflineParallelPlan(plan,task.directoryAgentPlan);}else authority.assertNativePlan(plan,task.directoryAgentPlan);
  if(!isDeepStrictEqual(pinned,saved.pinned))fail('Workflow approved scope changed; review again');
  task.workflow={schema:1,approvedAt:new Date(now).toISOString(),authority:structuredClone(pinned),ledger:ledger.create(plan,pinned),...(saved.offline?{offlineParallel:true}:{})};
  return {taskId:task.id,fingerprint:plan.fingerprint,steps:plan.steps.length};
 });
}
module.exports={review,reviewOfflineParallel,apply};
