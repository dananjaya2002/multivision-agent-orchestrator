'use strict';
// Explicit bounded retries use the same owned specialist and new assignment ID.
const fs=require('node:fs'),path=require('node:path');
const A=require('./assignment-evidence.cjs'),V=require('../evidence/execution-receipts.cjs');
const scope=require('../tasks/task-scope.cjs');const MAX_RETRIES=2,MAX_ROUTINE_RETRIES=2,MAX_ATTEMPTS=64;
// The task record and owned coordinator launch pin this decision. Rejected calls do not consume attempts; persisted dispatch history never resets on worker replacement.
function routineRetryEnabled(t,ceo){return !!(t&&t.routineApprovalPlan?.schema!==2&&ceo?.brokerMcp?.routineApprovals===true&&!ceo.teamDispatchTaskId&&V.required(t)&&!Object.hasOwn(t,'approvedTeam')&&!require('../tasks/task-scope.cjs').fixedQa(t));}
function needsRetry(t,role){
 const r=t.assignmentResults?.[role];
 if(!r||r.assignmentId!==t.assignmentIds?.[role]||scope.coordinatorReports(t)&&scope.isCheckRole(t,role)&&t.qaSupersededAt)return false;
 return r.outcome!=='completed'||scope.isCheckRole(t,role)&&(!A.qaValid(t)||!scope.coordinatorReports(t)&&!V.passed(t));
}
// Old native pane status can remain done after a writer invalidates its checkout evidence.
function freshAssignmentRequired(t,role){
 if(!V.required(t)||!scope.isCheckRole(t,role))return false;
 if(scope.coordinatorReports(t)){
  const report=t.assignmentResults?.[role];
  return !!t.qaSupersededAt&&report?.assignmentId===t.assignmentIds?.[role]&&
   (report?.outcome==='failed'||report?.outcome==='completed'&&!A.qaValid(t));
 }
 if(t.assignmentIds?.[role])return false;
 const prior=(t.assignmentAttempts||[]).findLast(a=>a.role===role);
 return !!prior?.invalidatedAt;
}
// Distinguish a corroborated product/check failure from an actual checkout mismatch.
// The normal broker still revalidates the directory and native worker before dispatch.
function verifiedCheckFailure(t){
 if(!V.required(t)||!t.directoryWork||!scope.implementation(t)||t.cancelRequestedAt||t.lifecycleRequest||t.scopeViolation||t.qaSupersededAt)return false;
 const role=scope.checkRole(t),id=t.assignmentIds?.[role],r=t.assignmentResults?.[role];
 return !!id&&r?.assignmentId===id&&['failed','completed'].includes(r.outcome)&&!!t.reportsRead?.[role]&&['idle','done'].includes(t.delegations?.[role])&&V.verified(t)&&!V.passed(t)&&t.qaExecutionEvidence.checks.some(x=>x.exit_code!==0)&&(scope.coordinatorReports(t)||scope.sameCheckout(scope.baseline(t),t.qaFinalCheckpoint)&&scope.sameCheckout(t.lastScopedCheckpoint,t.qaFinalCheckpoint));
}
function completedRepairRounds(t){return (t.assignmentAttempts||[]).filter(a=>a.role===scope.checkRole(t)&&['failed','completed'].includes(a.status)&&a.verification==='verified'&&a.invalidatedAt&&a.executionReceipt?.checks?.some(x=>x.exit_code!==0)).length;}
function repairAdvice(t){
 if(!verifiedCheckFailure(t))return null;
 const role=scope.checkRole(t),remaining=Math.max(0,2-completedRepairRounds(t));
 const eligible=Object.keys(t.directoryCapabilityPlan||{}).filter(r=>scope.directoryCanEdit(t,r)&&!(scope.nativeV2(t,r)&&t.assignmentIds?.[r])&&(!t.assignmentIds?.[r]||A.completed(t,r)));
 const canRepair=remaining>0&&eligible.length>0;
 return {role,assignment_state:'failed',next_action:canRepair?'delegate_corrective_edit':'owner_review',eligible_editors:eligible,corrective_rounds_remaining:remaining,reason:canRepair?'The native check genuinely failed on the current assignment. A missing or incorrect deliverable is not a broker checkpoint mismatch. If the report identifies an in-scope repair, delegate a fresh bounded correction to an eligible editor, preserving exact requested paths and unrelated files. Do not resend a completed one-assignment OpenCode worker. Collect the correction report, then delegate a NEW independent check on the updated work (not retry_worker). Finish required verified releases. Stop for an actual owner approval, stale checkout, unverified evidence, or exhausted corrective budget.':'Verified check failed; no eligible corrective editor or remaining corrective rounds. Request owner review. Do not bypass the checkpoint or native approvals.'};
}
// A blocked/missing/contradictory test is not an observed product failure.
function checkFollowUp(t){
 if(!V.required(t)||!t.directoryWork||!scope.implementation(t)||!scope.testingRequired(t)||Object.hasOwn(t,'workflow')||
    t.cancelRequestedAt||t.lifecycleRequest||t.scopeViolation||t.qaSupersededAt)return null;
 const repair=repairAdvice(t);if(repair)return repair;
 const role=scope.checkRole(t),id=t.assignmentIds?.[role],report=t.assignmentResults?.[role];
 if(!id||report?.assignmentId!==id||!t.reportsRead?.[role]||!['idle','done'].includes(t.delegations?.[role]))return null;
 if(A.qaValid(t)&&(scope.coordinatorReports(t)||V.passed(t)))return null;
 const observed=V.publicView(t),q=t.qaEvidence;
 let reason;
 if(!q||report.outcome==='blocked')reason='The specialist report did not establish a completed check. Inspect the actual blocker; do not claim a pass or assume an edit would fix it.';
 else if(!V.verified(t))reason='The reported check is not corroborated by matching native execution evidence. Preserve the report and inspect the evidence or native prerequisite; do not infer a product failure or replay uncertain work.';
 else reason='The current check did not establish a passing result. Review the reported finding and exact observed exit evidence before approving any correction.';
 return {role,assignment_state:'needs_review',next_action:'owner_review',verification_status:observed?.status||'unverified',reason};
}
// Report path evidence from the actual recorded checkpoint, not the writer's prose.
function completedEditSummary(t,role){
 if(!V.required(t)||scope.coordinatorReports(t)||!scope.directoryCanEdit(t,role)||!A.completed(t,role))return null;
 const id=t.assignmentIds[role],before=t.assignmentCheckpoints?.[role],after=t.assignmentResults[role]?.finalCheckpoint;
 if(!scope.sameGitIdentity(before,after)||!before.manifest||!after.manifest)return null;
 const changed=[...new Set([...Object.keys(before.manifest),...Object.keys(after.manifest)])].filter(p=>before.manifest[p]!==after.manifest[p]).sort();
 return {assignment_id:id,changed_count:changed.length,changed_paths:changed.slice(0,40).map(p=>({path:p.slice(0,300),present: Object.hasOwn(after.manifest,p)})),truncated:changed.length>40||changed.some(p=>p.length>300),note:'These are observed checkpoint changes, not proof of correctness. Compare exact requested paths with observed paths before proceeding. If a deliverable is missing, arrange an eligible bounded correction, respecting one-assignment native lanes and all approvals. Do not invent a checkout mismatch.'};
}
function continuation(t){
 if(t.cancelRequestedAt||t.lifecycleRequest||t.scopeViolation||Object.hasOwn(t,'workflow'))return [];
 const role=scope.checkRole(t);
 if(freshAssignmentRequired(t,role))return [{role,assignment_state:'invalidated',next_action:'delegate_worker',reason:'Earlier check failed before a later correction. Request the approved role if needed and delegate a fresh check on the current work. Do not retry the historical assignment.'}];
 const follow=checkFollowUp(t);return follow?[follow]:[];
}
function begin(t,role,id,action,now,{nativeRetry=false,routineRetry=false}={}){
 if(!V.required(t)){if(action==='retry')throw new Error('Explicit retries require a new evidence-tracked scoped task');return;}
 if(!['delegate','retry'].includes(action))throw new Error('Invalid assignment action');
 if(scope.directoryCanEdit(t,role)&&verifiedCheckFailure(t)&&completedRepairRounds(t)>=2)throw new Error('Two corrective rounds after verified failed checks are exhausted; request owner review.');
 const previous=t.assignmentIds?.[role]||(t.assignmentAttempts||[]).findLast(a=>a.role===role)?.id||null,failed=needsRetry(t,role);
 if(action==='retry'){
  if(freshAssignmentRequired(t,role))throw new Error('Previous check was invalidated by a later edit; delegate a fresh assignment, not retry.');
  const verifiedEcho=nativeRetry===true&&require('../runtimes/opencode-v2-failures.cjs').retryCandidate(t,role)&&require('../runtimes/opencode-v2-failures.cjs').current(t,role)?.code==='readiness-echo';
  if(!verifiedEcho&&(!failed||!['idle','done'].includes(t.delegations?.[role])||!t.reportsRead?.[role]))throw new Error('Retry requires a settled current failed or unverified assignment report');
  if((t.handoverRequests||[]).some(r=>r.sourceRole===role&&(r.blocking||r.status==='accepted')&&['pending','deferred','accepted'].includes(r.status)&&!A.resolved(t,r)))throw new Error('Resolve required assistance before retrying the source specialist');
  if(routineRetry&&(t.assignmentAttempts||[]).filter(a=>a.kind==='retry').length>=MAX_ROUTINE_RETRIES)throw new Error('Routine retry budget exhausted (two per task); stop and request owner review.');
  if((t.assignmentAttempts||[]).filter(a=>a.role===role&&a.kind==='retry').length>=MAX_RETRIES)throw new Error('Specialist retry limit reached; request owner review');
 }else if(failed)throw new Error('Previous assignment failed or remains unverified; use the explicit retry command');
 t.assignmentAttempts??=[];
 if(t.assignmentAttempts.length>=MAX_ATTEMPTS)throw new Error('Task assignment history limit reached; owner review required');
 if(!t.directoryWork&&role==='engineer'||scope.directoryCanEdit(t,role)){
  const checkRole=scope.checkRole(t),previousQa=t.assignmentIds?.[checkRole],prior=t.assignmentAttempts.find(a=>a.id===previousQa&&a.role===checkRole);
  if(prior)prior.invalidatedAt=now;
 }
 t.assignmentAttempts.push({id,role,...scope.assignmentIdentity(t,role),kind:action==='retry'?'retry':previous?'followup':'initial',previous,startedAt:now,status:'dispatched'});
}
function record(t,role,report,transcript,file,receipt,now){
 if(!V.required(t))return;
 const a=t.assignmentAttempts?.find(x=>x.id===report.assignmentId&&x.role===role);
 if(!a||!scope.assignmentIdentityMatches(t,role,report.assignmentId))throw new Error('Current assignment attempt or pinned purpose missing');
 const hash=V.digest(transcript);
 if(a.reportSha256&&a.reportSha256!==hash)throw new Error('Current attempt report bytes changed; preserve prior evidence');
 a.status=t.assignmentResults?.[role]?.outcome??report.outcome;a.recordedAt=a.recordedAt||now;
 a.reportFile=a.reportFile||path.basename(file);a.reportSha256=hash;
 const edit=t.workflow&&scope.nativeDirectoryEdit(t,role)?t.assignmentResults?.[role]?.nativeEditEvidence:null;
 if(edit){if(a.workflowNativeEditEvidence&&!require('node:util').isDeepStrictEqual(a.workflowNativeEditEvidence,edit))throw Error('Current workflow OpenCode native edit receipt changed');a.workflowNativeEditEvidence=structuredClone(edit);}
 const read=t.assignmentResults?.[role]?.nativeReadEvidence;
 if(read){
  if(a.nativeReadEvidence&&a.nativeReadEvidence.receiptHash!==read.receiptHash)throw new Error('Current OpenCode read receipt changed; preserve prior evidence');
  a.nativeReadEvidence=read;
 }
 if(scope.isCheckRole(t,role)&&receipt){
  // A later contradictory or ambiguous observation must not preserve a pass.
  // Retain the normalized evidence with the attempt even after a new assignment.
  t.qaExecutionEvidence=receipt;a.verification=receipt.status;a.executionSourceSha256=receipt.sourceSha256;a.executionReceipt=receipt;
 }
}
function view(t){return {retry_limit_per_role:MAX_RETRIES,attempts:(t.assignmentAttempts||[]).map(a=>({assignment_id:a.id,role:a.role,...(a.agentId?{agent_id:a.agentId,purpose:a.purpose}:{}),kind:a.kind,previous_assignment_id:a.previous,started_at:a.startedAt,status:a.status,recorded_at:a.recordedAt||null,invalidated_at:a.invalidatedAt||null,report_file:a.reportFile||null,report_sha256:a.reportSha256||null,verification:a.verification||null,...(a.nativeReadEvidence?{native_read_evidence:a.nativeReadEvidence}:{}),execution_source_sha256:a.executionSourceSha256||null}))};}
function assertReports(t){
 if(!V.required(t))return;
 const root=require('../tasks/report-files.cjs').directory(t);
 for(const a of t.assignmentAttempts||[]){
  if(!a.reportSha256)continue;
  if(typeof a.reportFile!=='string'||!a.reportFile.startsWith(a.role+'-read-')||!/^\d+\.txt$/.test(a.reportFile.slice(a.role.length+6))||path.basename(a.reportFile)!==a.reportFile)throw new Error('Invalid assignment history report reference');
  const file=path.join(root,a.reportFile);
  let valid=false;
  try{const stat=fs.lstatSync(file);valid=stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=2*1024*1024&&fs.realpathSync(path.dirname(file))===path.dirname(fs.realpathSync(file))&&V.digest(fs.readFileSync(file,'utf8'))===a.reportSha256;}catch{}
  if(!valid)throw new Error('Assignment history report missing or integrity mismatch; owner inspection required');
 }
}
module.exports={MAX_RETRIES,MAX_ROUTINE_RETRIES,MAX_ATTEMPTS,routineRetryEnabled,needsRetry,freshAssignmentRequired,repairAdvice,checkFollowUp,completedEditSummary,continuation,begin,record,view,assertReports};
