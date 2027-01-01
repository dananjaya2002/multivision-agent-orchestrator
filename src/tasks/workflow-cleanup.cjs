'use strict';
// This historical receipt proves only owner-reviewed native resource closure.
// It never settles an assignment, verifies output, changes the graph, or
// creates permission to retry. Unsupported or ambiguous cases stay pending.
const {isDeepStrictEqual}=require('node:util');
const ledger=require('./workflow-ledger.cjs'),{sameWorker}=require('../lifecycle/worker-record-binding.cjs');
const projects=require('../project-identity-comparison.cjs'),{digest}=require('../evidence/execution-receipts.cjs');
const active=new Set(['dispatch_pending','running','uncertain','blocked']);
const nonempty=v=>typeof v==='string'&&v.length>0,hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const timestamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const requireFact=value=>{if(!value)throw Error('Exact cancelled workflow cleanup is unverified');};
function facts(task){
 const w=task?.workflow;
 requireFact(w?.schema===1&&w.ledger?.plan?.schema===1&&task.state==='cancelled'&&timestamp(task.cancelRequestedAt)&&!task.lifecycleRequest&&!w.cancellationUnverified&&w.ledger?.plan?.taskId===task.id);
 const graph=ledger.view(w.ledger,w.authority),attempts=graph.attempts.filter(a=>active.has(a.status)),event=w.ledger.events.at(-1);
 requireFact(graph.status==='cancelling'&&graph.activeCount===1&&attempts.length===1&&event?.command.kind==='cancel');
 const a=attempts[0],roles=Object.keys(task.directoryAgentPlan||{}).filter(role=>task.directoryAgentPlan[role].id===a.agentId),role=roles[0],bound=task.assignmentWorkers?.[role];
 requireFact(roles.length===1&&bound&&task.assignmentIds?.[role]===a.assignmentId&&bound.assignmentId===a.assignmentId&&bound.agentId===a.agentId&&bound.harness===task.directoryAgentPlan[role].runtime&&['codex','opencode'].includes(bound.harness)&&nonempty(bound.name)&&nonempty(bound.paneId)&&nonempty(bound.workspaceId)&&nonempty(bound.initializationToken)&&nonempty(bound.harness==='codex'?bound.nativeSessionId:bound.opencodeSessionId)&&bound.checkoutIdentity&&bound.projectIdentity&&projects.equal(bound.checkoutIdentity,task.checkoutIdentity)&&projects.equal(bound.projectIdentity,task.projectIdentity)&&timestamp(a.dispatchedAt));
 const assignments=(task.assignmentAttempts||[]).filter(x=>x.id===a.assignmentId),assignment=assignments[0];
 requireFact(assignments.length===1&&assignment.role===role&&assignment.agentId===a.agentId&&!assignment.invalidatedAt&&timestamp(assignment.startedAt)&&Date.parse(assignment.startedAt)<=Date.parse(a.dispatchedAt));
 const specialists=task.specialists||[];
 requireFact(Array.isArray(specialists)&&specialists.length<=1&&specialists.every(r=>r===role));
 return {a,role,bound,data:{schema:1,taskId:task.id,ownerId:task.ownerId,planFingerprint:w.ledger.plan.fingerprint,ledgerFingerprint:event.fingerprint,role,agentId:a.agentId,attemptId:a.attemptId,assignmentId:a.assignmentId,workerFingerprint:digest(bound),assignmentFingerprint:digest(assignment),cancelRequestedAt:task.cancelRequestedAt,specialists:[...specialists]}};
}
function seal(data,receipt){
 requireFact(nonempty(receipt.sessionId)&&hex(receipt.reviewFingerprint)&&receipt.exitVerification==='owner_reconciled_foreground_shell'&&timestamp(receipt.exitVerifiedAt)&&Date.parse(receipt.exitVerifiedAt)>=Date.parse(data.cancelRequestedAt));
 const body={...data,sessionId:receipt.sessionId,reviewFingerprint:receipt.reviewFingerprint,exitVerification:receipt.exitVerification,exitVerifiedAt:receipt.exitVerifiedAt};
 return {...body,fingerprint:digest(body)};
}
function valid(task){
 const receipt=task?.workflow?.cleanup;if(!receipt)return false;
 try{const {data,a}=facts(task);requireFact(Date.parse(receipt.exitVerifiedAt)>=Date.parse(a.dispatchedAt));return isDeepStrictEqual(receipt,seal(data,receipt));}catch{return false;}
}
// Bind the relevant workflow history and worker pins to the owner preview.
function reviewFingerprint(session){
 const tasks=(session.tasks||[]).filter(t=>t?.workflow);
 return tasks.length?digest([tasks.map(t=>[t.id,t.ownerId,t.state,t.cancelRequestedAt,t.lifecycleRequest,t.specialists,t.assignmentIds,t.assignmentWorkers,t.assignmentAttempts,t.workflow]),Object.values(session.workers||{}).filter(Boolean).map(r=>[r.role,r.name,r.workspaceId,r.paneId,r.initializationToken,r.runtimeContractVersion,r.nativeSessionId,r.opencodeSessionId,r.allocationTerminalId,r.opencodeV2?.terminalId,r.tabId])]):null;
}
// Only called inside the existing repeated native verification transaction.
function recordReviewedClosure(session,owner,checks,proof){
 if(session.ownerId!==owner||session.status!=='closed'||!timestamp(session.closedAt)||session.tasks?.length!==1||[session.ceo,...Object.values(session.workers||{})].some(r=>r&&r.phase!=='exited'))return false;
 const task=session.tasks[0];if(!task?.workflow||task.ownerId!==owner||task.workflow.cleanup)return false;
 try{
  const {role,bound,data,a}=facts(task),worker=session.workers?.[role],verified=checks.filter(x=>x.r===worker),check=verified[0];
  requireFact(worker&&worker.role===role&&verified.length===1&&sameWorker(worker,bound)&&worker.exitVerification==='owner_reconciled_foreground_shell'&&worker.exitedAt===session.closedAt&&Date.parse(worker.exitedAt)>=Date.parse(a.dispatchedAt)&&worker.exitShellPid===check.pid&&nonempty(check.terminal)&&check.terminal===(worker.opencodeV2?.terminalId||worker.allocationTerminalId)&&(!worker.tabId||check.pane?.tab_id===worker.tabId));
  task.workflow={...task.workflow,cleanup:seal(data,{sessionId:session.id,reviewFingerprint:digest(proof),exitVerification:worker.exitVerification,exitVerifiedAt:worker.exitedAt})};
  return true;
 }catch{return false;}
}
module.exports={valid,reviewFingerprint,recordReviewedClosure};
