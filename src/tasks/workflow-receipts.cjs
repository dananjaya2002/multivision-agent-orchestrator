'use strict';
// Store proof history with the step ledger in the existing task transaction.
// All callers must already hold the state lock and rederive current authority.
const path=require('node:path'),{isDeepStrictEqual}=require('node:util');
const ledger=require('./workflow-ledger.cjs'),checkpoint=require('./workflow-checkpoint.cjs'),native=require('./workflow-native-report.cjs'),reports=require('./report-files.cjs');
const V=require('../evidence/execution-receipts.cjs'),A=require('../assignments/assignment-evidence.cjs');
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const fail=message=>{throw Error(message);};
function prior(observation){return {fingerprint:observation.afterFingerprint,manifest:observation.afterManifestSha256,index:observation.indexFingerprint,kind:observation.kind};}
function continuous(expected,observation){return expected.fingerprint===observation.beforeFingerprint&&expected.manifest===observation.beforeManifestSha256&&expected.index===observation.indexFingerprint&&expected.kind===observation.kind;}
function history(task,authority){
 const workflow=task?.workflow;
 if(!workflow||workflow.schema!==1||!isDeepStrictEqual(workflow.authority,authority)||workflow.ledger?.plan?.taskId!==task.id)fail('Workflow current authority differs from owner review');
 if(workflow.ledger.plan.schema===2){
  require('./workflow-transport-history.cjs').verifyHistory(task,authority);
  if(workflow.ledger.events.some(e=>e.command.kind==='reader_release'))require('./workflow-reader-release.cjs').verifyHistory(task,authority);
  if(Object.hasOwn(workflow,'nativeStartReceipts')||workflow.ledger.events.some(e=>e.command.kind==='native_start'))require('./workflow-native-start-history.cjs').history(task,authority);
 }
 const view=ledger.view(workflow.ledger,authority),settled=workflow.ledger.events.filter(e=>e.command.kind==='settle'),proofs=workflow.proofs===undefined?[]:workflow.proofs;
 if(!Array.isArray(proofs)||proofs.length!==settled.length||proofs.length>ledger.MAX_ATTEMPTS)fail('Workflow durable receipt history is missing or incomplete');
 let expected=prior(checkpoint.observe(task,'read',task.gitCheckpoint,task.gitCheckpoint));
 for(let i=0;i<proofs.length;i++){
  const p=proofs[i],event=settled[i],s=p?.settlement,a=p?.acknowledgement,o=p?.observation;
  const attempt=view.attempts.find(row=>row.attemptId===s?.attemptId),ack=workflow.ledger.events.find(e=>e.revision<event.revision&&e.command.kind==='acknowledge'&&e.command.proof.attemptId===s?.attemptId);
  if(!attempt||!ack||!isDeepStrictEqual(event.command.proof,s)||!isDeepStrictEqual(ack.command.proof,a)||!o||!hash(o.deltaSha256)||!hash(o.beforeManifestSha256)||!hash(o.afterManifestSha256)||!hash(o.beforeFingerprint)||!hash(o.afterFingerprint)||!Number.isInteger(o.changedCount)||o.changedCount<0||o.changedCount>16000||typeof p.reason!=='string'||!(p.executionSha256===null||hash(p.executionSha256))||native.evidenceFingerprint(p)!==s.evidenceSha256)fail('Workflow receipt or evidence fingerprint changed');
  if(!continuous(expected,o))fail('Workflow checkout continuity changed; owner inspection required');
  const rows=(task.assignmentAttempts||[]).filter(row=>row.id===s.assignmentId),record=rows[0],step=workflow.ledger.plan.steps.find(row=>row.id===s.stepId),purpose={read:'read',edit:'edit',test:'verify'}[step?.capability];
  if(rows.length!==1||record.role!==p.role||task.directoryAgentPlan?.[p.role]?.id!==s.agentId||record.agentId!==s.agentId||record.purpose!==purpose||record.invalidatedAt||record.reportSha256!==s.reportSha256||typeof record.reportFile!=='string'||path.basename(record.reportFile)!==record.reportFile||p.executionSha256!==null&&(!record.executionReceipt||V.digest(record.executionReceipt)!==p.executionSha256))fail('Workflow historical assignment receipt changed or was invalidated');
  const text=reports.readWorker(task,p.role,path.join(reports.directory(task),record.reportFile)),openCode=task.directoryAgentPlan[p.role].runtime==='opencode';
  if(openCode&&(p.nativeHarness!=='opencode'||!record.workflowNativeEditEvidence||V.digest(record.workflowNativeEditEvidence)!==p.nativeReceiptSha256||task.assignmentIds?.[p.role]!==s.assignmentId)||!openCode&&p.nativeHarness!==undefined)fail('Workflow historical native runtime receipt changed');
  const nativeReport=openCode?A.parseCapturedReport(task,p.role,text,null,{text,evidence:record.workflowNativeEditEvidence}):A.parseReport(text,s.assignmentId,p.role,purpose==='verify',true);
  if(V.digest(text)!==s.reportSha256||!nativeReport||nativeReport.outcome!==record.status)fail('Workflow historical report bytes or recorded status changed');
  expected=prior(o);
 }
 return {workflow,view,proofs,expected};
}
function verify(task,authority,current){
 const {view,proofs,expected}=history(task,authority),actual=checkpoint.observe(task,'read',current,current);
 if(!continuous(expected,actual))fail('Workflow checkout continuity changed; owner inspection required');
 return {complete:view.status==='completed',status:view.status,verifiedReceipts:proofs.length};
}
function record(task,authority,role,worker,final,after,now){
 const {workflow,view,proofs,expected}=history(task,authority),proof=native.derive(task,role,worker,final,after);
 if(!continuous(expected,proof.observation))fail('Workflow checkout continuity changed before the native assignment; owner inspection required');
 const attempt=view.attempts.find(a=>a.attemptId===proof.settlement.attemptId);
 let next=workflow.ledger;
 if(attempt.status!=='running')next=ledger.apply(next,authority,{kind:'acknowledge',requestId:'report-ack-'+attempt.assignmentId,expectedRevision:next.events.length,proof:proof.acknowledgement},{now}).ledger;
 next=ledger.apply(next,authority,{kind:'settle',requestId:'report-settle-'+attempt.assignmentId,expectedRevision:next.events.length,proof:proof.settlement},{now}).ledger;
 // Do not publish either change unless both transitions and evidence passed.
 task.workflow={...workflow,ledger:next,proofs:[...proofs,{role,...proof}]};
 return proof;
}
module.exports={record,verify};
