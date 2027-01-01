'use strict';
// Owner-visible read model and cancellation of the logical workflow only.
// No native commands, automatic worker release, or new permission.
const admission=require('./task-admission.cjs'),ledger=require('./workflow-ledger.cjs'),completion=require('./workflow-completion.cjs'),cleanupEvidence=require('./workflow-cleanup.cjs');
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const terminalAttention=new Set(['failed','incomplete','needs_attention','needs_review']);
const reasonText={native_editor_no_observed_edit:'No actual file change was observed from the OpenCode assignment. Inspect the saved assignment; do not resend.',native_editor_write_receipt_missing:'A file changed, but the native OpenCode write receipt was not verified. Inspect the saved assignment; do not resend.',native_editor_requires_owner_review:'OpenCode edit evidence or one-assignment scope requires owner review.',native_report_blocked:'Native specialist reported a blocker.',reported_assistance_requires_review:'The specialist requested assistance; owner review is needed.',native_command_or_checkout_evidence_unverified:'Native check evidence or its checkout could not be verified.',no_observed_edit_delta:'No actual file change was observed.',partial_edit_requires_review:'Partial edits require owner review.',contradictory_or_blocked_check_report:'Native check result is contradictory or blocked.',verified_failed_report_without_delta:'The exact native specialist reported failure without an observed edit. Review the saved result before any permitted retry.',verified_native_command_failure:'The QA report was collected, but the native check failed with a verified nonzero exit code. Review the failing output. Obtain fresh owner review for any correction outside the approved plan.'};
function reconcileCancellation(task,now){
 const w=task?.workflow;
 if(!w||typeof w!=='object'||Array.isArray(w)||!task.cancelRequestedAt&&task.state!=='cancelled'||w.cancellationUnverified)return;
 try{
  if(Array.isArray(w.ledger?.events)&&w.ledger.events.some(e=>e?.command?.kind==='cancel'))return;
  const v=ledger.view(w.ledger,w.authority);if(v.status==='completed')return; // preserve the completed graph; owner cancellation still wins task state
  const at=timestamp(task.cancelRequestedAt)?new Date(task.cancelRequestedAt).toISOString():now;
  const result=ledger.apply(w.ledger,w.authority,{kind:'cancel',requestId:'owner-cancel-'+task.id,expectedRevision:v.revision},{now:at});
  task.workflow={...w,ledger:result.ledger};
 }catch{w.cancellationUnverified=true;} // Never block the existing owner cancellation on malformed graph history.
}
function view(task,{summary=false}={}){
 const w=task?.workflow;if(!w)return null;
 try{
  const {graph,completionVerified:verified}=completion.inspect(task),plan=w.ledger.plan,proofs=w.proofs===undefined?[]:w.proofs,completed=graph.steps.filter(s=>s.status==='succeeded').length,cancelled=!!task.cancelRequestedAt||task.state==='cancelled',cleanupVerified=cancelled&&cleanupEvidence.valid(task),cleanup=!cleanupVerified&&(graph.activeCount>0||(task.specialists||[]).length>0||!!task.lifecycleRequest)&&(cancelled||graph.status==='completed'||terminalAttention.has(task.state));
  if(!Array.isArray(proofs)||proofs.some(p=>!p?.settlement||typeof p.settlement.attemptId!=='string'))throw Error('Workflow saved proof metadata is malformed');
  const launchBlocked=admission.blocked(task),budgetBlocked=graph.attemptBudget.remaining===0&&graph.activeCount===0&&!['completed','cancelled','cancelling'].includes(graph.status);
  const status=cancelled?cleanup?'cancelling':'cancelled':terminalAttention.has(task.state)||launchBlocked||w.cancellationUnverified?'needs_attention':graph.status==='completed'&&!verified?'awaiting_final_verification':graph.status;
  const exhausted=graph.steps.some(s=>s.status==='failed'&&graph.attempts.filter(a=>a.stepId===s.id).length>=ledger.MAX_STEP_ATTEMPTS);
  const requiresReview=cancelled?cleanup:!!(terminalAttention.has(task.state)||launchBlocked||task.scopeViolation||w.completionFailure||w.cancellationUnverified||budgetBlocked||exhausted||graph.steps.some(s=>s.status==='blocked'));
  const recoveryStatus=!cancelled&&(terminalAttention.has(task.state)||launchBlocked)?cleanup?'inspect_existing_assignment':'inspect_saved_plan':null;
  const base={schema:1,plan_fingerprint:plan.fingerprint,revision:graph.revision,status,graph_status:graph.status,total_steps:graph.steps.length,completed_steps:completed,active_attempts:graph.activeCount,attempt_budget:{...graph.attemptBudget},completion_verified:verified,cleanup_pending:cleanup,...(cleanupVerified?{cleanup_verified:true}:{}),requires_owner_review:requiresReview,...(recoveryStatus?{recovery_status:recoveryStatus}:{})};
  if(summary)return base;
  const names=new Map(Object.values(task.directoryAgentPlan||{}).map(a=>[a.id,a.name||a.id]));
  const steps=graph.steps.map(s=>{const step=plan.steps.find(p=>p.id===s.id),a=graph.attempts.find(p=>p.attemptId===s.attemptId),p=proofs.find(p=>p.settlement.attemptId===s.attemptId);return {id:s.id,goal:step.goal,capability:s.capability,depends_on:[...s.dependsOn],eligible_agents:s.candidateAgentIds.map(id=>({id,name:names.get(id)||id})),status:s.status,agent_id:s.agentId,agent_name:names.get(s.agentId)||null,attempt_id:s.attemptId,assignment_id:a?.assignmentId||null,reason:reasonText[p?.reason]||(s.status==='uncertain'?'Delivery is uncertain. Inspect the existing assignment; never resend.':null)};});
  return {...base,steps,notice:cleanupVerified?'Native resources were verified stopped by owner review. The original assignment remains unverified; do not resend.':recoveryStatus==='inspect_existing_assignment'?'Interrupted workflow: inspect the exact saved assignment and native resources; do not resend or release unverified work.':launchBlocked&&!cancelled?'Task startup is blocked. Review the saved workflow and cancel this exact task before submitting a freshly reviewed replacement.':budgetBlocked&&!cancelled?'Workflow attempt budget is exhausted. Review the saved results and obtain fresh owner review for remaining work; do not reset or replay attempts.':recoveryStatus==='inspect_saved_plan'?'Interrupted workflow: review the saved plan, evidence and current checkout before any new work.':w.completionFailure|| (cleanup?'Logical workflow state does not prove worker exit. Verify the exact owned resources before freeing capacity.':null)};
 }catch{return {schema:1,status:'needs_attention',graph_status:'unverified',total_steps:null,completed_steps:null,active_attempts:null,completion_verified:false,cleanup_pending:true,requires_owner_review:true,...(!summary?{steps:[],notice:'Saved workflow evidence cannot be verified. Preserve existing native workers for owner inspection.'}:{})};}
}
module.exports={view,reconcileCancellation};
