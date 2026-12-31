'use strict';
// Internal observation adapter. Invoke only after the existing authenticated
// broker has verified the exact current native worker and native final, and
// recorded that assignment's report under the state lock. No public inputs.
const path=require('node:path'),{isDeepStrictEqual}=require('node:util');
const ledger=require('./workflow-ledger.cjs'),scope=require('./task-scope.cjs'),checkpoint=require('./workflow-checkpoint.cjs'),reports=require('./report-files.cjs');
const A=require('../assignments/assignment-evidence.cjs'),V=require('../evidence/execution-receipts.cjs'),binding=require('../lifecycle/worker-record-binding.cjs'),projects=require('../project-identity-comparison.cjs');
const hex=(value,n)=>typeof value==='string'&&value.length===n&&/^[a-f0-9]+$/.test(value);
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const fail=message=>{throw Error(message);};
function derive(task,role,worker,nativeFinal,after){
 const workflow=task?.workflow,plan=workflow?.ledger?.plan;
 if(!workflow||workflow.schema!==1||plan?.taskId!==task.id||!scope.coordinatorReports(task)||!V.required(task))fail('Missing approved workflow native report scope');
 const view=ledger.view(workflow.ledger,workflow.authority),agent=task.directoryAgentPlan?.[role],assignmentId=task.assignmentIds?.[role];
 const rows=view.attempts.filter(a=>a.agentId===agent?.id&&a.assignmentId===assignmentId&&['dispatch_pending','uncertain','running'].includes(a.status));
 if(rows.length!==1)fail('No current exact workflow assignment attempt');
 const attempt=rows[0],step=plan.steps.find(s=>s.id===attempt.stepId),current=view.steps.find(s=>s.id===attempt.stepId),purpose={read:'read',edit:'edit',test:'verify'}[step?.capability],roleIdentity=scope.assignmentIdentity(task,role);
 if(current?.attemptId!==attempt.attemptId||!purpose||roleIdentity?.purpose!==purpose||roleIdentity.agentId!==attempt.agentId||!scope.assignmentIdentityMatches(task,role,assignmentId))fail('Workflow assignment purpose or specialist identity changed');
 const record=task.assignmentWorkers?.[role];
 if(!record||record.harness!=='codex'||record.agentId!==attempt.agentId||!worker||worker.agentId!==attempt.agentId||worker.harness!=='codex'||worker.phase!=='ready'||worker.exitRequestedAt||typeof record.initializationToken!=='string'||!record.initializationToken||!record.paneId||!record.workspaceId||!binding.assignmentWorkerMatches(task,role,worker)||!projects.equal(record.projectIdentity,task.projectIdentity)||!projects.equal(record.checkoutIdentity,task.checkoutIdentity)||!hex(task.permissionProfilePlan?.[role],64)||worker.permissionProfileIdentity!==task.permissionProfilePlan[role]||worker.sandboxMode!==(purpose==='edit'?'workspace-write':'read-only'))fail('Workflow native worker identity, checkout or permission changed');
 const history=(task.assignmentAttempts||[]).filter(item=>item.id===assignmentId),saved=history[0],result=task.assignmentResults?.[role];
 if(history.length!==1||saved.role!==role||saved.agentId!==attempt.agentId||saved.purpose!==purpose||saved.invalidatedAt||!timestamp(saved.startedAt)||!timestamp(saved.recordedAt)||Date.parse(saved.recordedAt)<Date.parse(saved.startedAt)||!['idle','done'].includes(task.delegations?.[role])||!timestamp(task.reportsRead?.[role])||!result||result.assignmentId!==assignmentId||saved.status!==result.outcome||!hex(saved.reportSha256,64)||typeof saved.reportFile!=='string'||saved.reportFile!==path.basename(saved.reportFile))fail('Workflow assignment report is not a current collected native result');
 const file=task.workerReports?.[role];
 if(typeof file!=='string'||path.basename(file)!==saved.reportFile||typeof nativeFinal!=='string')fail('Workflow native report reference changed');
 const text=reports.readWorker(task,role,file),report=A.parseCapturedReport(task,role,text,after,text);
 if(text!==nativeFinal||V.digest(text)!==saved.reportSha256||!report||!isDeepStrictEqual(report,result.report)||result.outcome!==report.outcome)fail('Workflow native report bytes or structured result changed');
 const observation=checkpoint.observe(task,step.capability,task.assignmentCheckpoints?.[role],after);
 if(step.capability==='edit'&&!scope.sameCheckout(result.finalCheckpoint,after))fail('Workflow edit report checkpoint changed');
 let outcome='blocked',evidenceKind='verified_blocked_report',reason='native_report_blocked',executionSha256=null;
 if(report.requests.length)reason='reported_assistance_requires_review';
 else if(step.capability==='test'){
  const qa=task.qaExecutionEvidence,claim=report.qa;
  if(claim&&V.verified(task)&&qa.source==='codex_native_events'&&scope.sameCheckout(task.qaFinalCheckpoint,after)&&qa.checkoutFingerprint===observation.afterFingerprint&&qa.indexFingerprint===observation.indexFingerprint&&isDeepStrictEqual(saved.executionReceipt,qa)&&saved.verification==='verified'&&saved.executionSourceSha256===qa.sourceSha256&&qa.claimSha256===V.claimDigest(claim)){
   executionSha256=V.digest(qa);
   if(report.outcome==='completed'&&V.passed(task)){outcome='succeeded';evidenceKind='verified_test_pass';reason='verified_native_command_pass';}
   else if(report.outcome==='failed'&&claim.passed===false&&qa.checks.some(check=>check.exit_code!==0)){outcome='failed';evidenceKind='verified_test_failure';reason='verified_native_command_failure';}
   else reason='contradictory_or_blocked_check_report';
  }else reason='native_command_or_checkout_evidence_unverified';
 }else if(report.outcome==='completed'&&(step.capability==='read'||observation.changedCount>0)){
  outcome='succeeded';evidenceKind=step.capability==='read'?'verified_read_report':'verified_edit_checkpoint';reason=step.capability==='read'?'exact_native_read_report':'observed_edit_delta';
 }else if(report.outcome==='failed'&&observation.changedCount===0){outcome='failed';evidenceKind='verified_failed_report';reason='verified_failed_report_without_delta';}
 else if(step.capability==='edit')reason=observation.changedCount?'partial_edit_requires_review':'no_observed_edit_delta';
 const identity={stepId:step.id,agentId:attempt.agentId,attemptId:attempt.attemptId,assignmentId,taskId:task.id,planFingerprint:plan.fingerprint};
 const receiptSha256=V.digest({...identity,worker:{name:record.name,paneId:record.paneId,workspaceId:record.workspaceId,initializationToken:record.initializationToken,nativeSessionId:worker.nativeSessionId||worker.codexSessionId||worker.initializationTranscriptId||null},reportSha256:saved.reportSha256});
 if(attempt.status==='running'&&attempt.acknowledgementSha256!==receiptSha256)fail('Workflow native acknowledgement no longer matches the exact collected assignment');
 const acknowledgement={...identity,receiptSha256},settlement={...identity,outcome,evidenceKind,reportSha256:saved.reportSha256};
 const evidenceSha256=evidenceFingerprint({acknowledgement,settlement,observation,reason,executionSha256});
 return {acknowledgement,settlement:{...settlement,evidenceSha256},observation,reason,executionSha256};
}
function evidenceFingerprint({acknowledgement,settlement,observation,reason,executionSha256}){
 const {stepId,agentId,attemptId,assignmentId,taskId,planFingerprint,outcome,evidenceKind,reportSha256}=settlement;
 return V.digest({stepId,agentId,attemptId,assignmentId,taskId,planFingerprint,receiptSha256:acknowledgement.receiptSha256,reportSha256,observation,outcome,evidenceKind,reason,executionSha256});
}
module.exports={derive,evidenceFingerprint};
