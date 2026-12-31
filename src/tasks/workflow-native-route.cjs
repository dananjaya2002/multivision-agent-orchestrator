'use strict';
// A private in-process route. The embedding broker supplies its existing
// authenticated CEO check; copied/serialized environments are not grants.
const {isDeepStrictEqual}=require('node:util');
const authority=require('./workflow-authority.cjs'),ledger=require('./workflow-ledger.cjs'),scope=require('./task-scope.cjs');
const pending=new Set(['dispatch_pending','uncertain','running']),settled=new Set(['succeeded','failed','blocked']);
const fail=message=>{throw Error(message);};
function createWorkflowRoute({authenticate,readConfig,owner}){
 if(typeof authenticate!=='function'||typeof readConfig!=='function'||typeof owner!=='function')fail('Trusted workflow route authentication is required');
 const granted=new WeakMap();
 function session(state,env){
  const {session,task}=authenticate(state,env),workflow=task?.workflow;
  if(!workflow||workflow.schema!==1||!env.ceoMcpBinding||env.ceoMcpBinding.runtime||env.ceoMcpBinding.workflowFingerprint!==workflow.ledger?.plan?.fingerprint)fail('Reviewed workflow requires the current authentic workflow broker');
  const ctx={state,sessionId:session.id,taskId:task.id,config:readConfig(),owner:owner()},pinned=authority.derive(state,session.id,task.id,ctx.config,ctx.owner,{mixed:workflow.nativePolicy==='mixed-v1'});
  if(!isDeepStrictEqual(pinned,workflow.authority))fail('Workflow current authority changed; review again');
  authority.assertNativePlan(workflow.ledger.plan,task.directoryAgentPlan);
  return {session,task,workflow,view:ledger.view(workflow.ledger,pinned),pinned,ctx};
 }
 function selection(current,attemptId){
  const attempt=current.view.attempts.find(a=>a.attemptId===attemptId),step=current.workflow.ledger.plan.steps.find(s=>s.id===attempt?.stepId),latest=current.view.steps.find(s=>s.id===attempt?.stepId);
  const matches=Object.entries(current.task.directoryAgentPlan||{}).filter(([,a])=>a.id===attempt?.agentId);
  if(!attempt||!step||latest?.attemptId!==attemptId||!step.candidateAgentIds.includes(attempt.agentId)||matches.length!==1||matches[0][0]==='ceo')fail('No current exact reviewed workflow attempt');
  const role=matches[0][0];
  if(scope.assignmentIdentity(current.task,role)?.purpose!==({read:'read',edit:'edit',test:'verify'}[step.capability]))fail('Workflow native specialist purpose changed');
  if(attempt.assignmentId&&current.task.assignmentIds?.[role]!==attempt.assignmentId)fail('Workflow native assignment is no longer current');
  return {attempt,step,role};
 }
 function allowed(operation,status,initial){
  if(operation==='request')return status==='reserved';
  if(operation==='dispatch')return status==='reserved'||!initial&&pending.has(status);
  if(operation==='status')return pending.has(status)||settled.has(status);
  if(operation==='read')return pending.has(status)||!initial&&settled.has(status);
  if(operation==='release')return status==='succeeded';
  return false;
 }
 function execution(current){
  const t=current.task,s=current.session;
  if(t.cancelRequestedAt||t.scopeViolation||t.ceoStatus==='blocked'||s.endRequestedAt||s.parentEndedAt&&!t.background||!Number.isFinite(Date.parse(t.deadlineAt))||Date.now()>=Date.parse(t.deadlineAt))fail('Workflow native execution is cancelled, blocked or past its deadline');
 }
 function argv(operation,selected){
  const {role,step,attempt}=selected;
  if(operation==='request')return ['request',role,step.goal];
  if(operation==='dispatch')return [attempt.previousAttemptId?'retry':'delegate',role,step.goal];
  if(operation==='release')return ['release',role,'Release collected reviewed workflow specialist'];
  return [operation,role];
 }
 function bind(state,env,operation,attemptId){
  const current=session(state,env),selected=selection(current,attemptId);
  if(!allowed(operation,selected.attempt.status,true))fail('This native operation is not available for the current workflow attempt');
  if(['request','dispatch'].includes(operation))execution(current);
  const scoped=Object.freeze({...env}),command=argv(operation,selected);
  granted.set(scoped,{sessionId:current.session.id,taskId:current.task.id,planFingerprint:current.workflow.ledger.plan.fingerprint,attemptId,operation,command:Object.freeze(command)});
  return {env:scoped,argv:[...command]};
 }
 function assert(state,env){
  const grant=granted.get(env);if(!grant)fail('Reviewed workflow requires its exact private workflow route; legacy delegation is unavailable');
  const current=session(state,env),selected=selection(current,grant.attemptId);
  if(current.session.id!==grant.sessionId||current.task.id!==grant.taskId||current.workflow.ledger.plan.fingerprint!==grant.planFingerprint||!allowed(grant.operation,selected.attempt.status,false)||!isDeepStrictEqual(argv(grant.operation,selected),grant.command))fail('Current exact workflow route changed; inspect the existing native assignment');
  if(grant.operation==='request'||grant.operation==='dispatch'&&selected.attempt.status==='reserved')execution(current);
  return {...current,...selected,operation:grant.operation};
 }
 function assertAction(state,env,command){const current=assert(state,env);if(!isDeepStrictEqual(command,granted.get(env).command))fail('The exact workflow command differs from the approved route');return current;}
 return {session,bind,assert,assertAction,execution};
}
module.exports={createWorkflowRoute};
