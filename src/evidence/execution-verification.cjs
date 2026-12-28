'use strict';
// Provider-neutral verification of normalized execution receipts. No commands
// are run here. Only broker-owned capture code may supply observed receipts.
const crypto=require('node:crypto'),scope=require('../tasks/task-scope.cjs');
const ID=/^[a-f0-9]{24}$/;
const digest=x=>crypto.createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const required=t=>scope.dynamic(t)&&t.evidenceSchema===1;
function claimDigest(q){return digest({passed:q.passed,commands:q.commands,exitCodes:q.exitCodes});}
function compare(claim,observed){
 if(!claim||!Array.isArray(claim.commands)||!claim.commands.length||claim.commands.length>32||!Array.isArray(claim.exitCodes)||claim.commands.length!==claim.exitCodes.length||!claim.commands.every(x=>typeof x==='string'&&x.trim())||!claim.exitCodes.every(Number.isInteger)||typeof claim.passed!=='boolean')return {status:'invalid_claim',checks:[]};
 if(!Array.isArray(observed)||observed.length>1024||observed.some(x=>!x||typeof x.command!=='string'||typeof x.id!=='string'||!x.id||!Number.isInteger(x.exitCode)))return {status:'unavailable',checks:[]};
 const selected=observed.filter(x=>claim.commands.includes(x.command));
 if(selected.length!==claim.commands.length||new Set(selected.map(x=>x.id)).size!==selected.length)return {status:'missing_or_ambiguous',checks:[]};
 const checks=[];
 for(let i=0;i<selected.length;i++){
  const x=selected[i];
  if(typeof x.id!=='string'||!x.id||!Number.isInteger(x.exitCode)||x.command!==claim.commands[i]||x.exitCode!==claim.exitCodes[i])return {status:'mismatch',checks:[]};
  checks.push({command_sha256:digest(x.command),execution_sha256:digest(x.id),exit_code:x.exitCode});
 }
 if(claim.passed&&checks.some(x=>x.exit_code!==0))return {status:'mismatch',checks:[]};
 return {status:'verified',checks};
}
function capture(record,task,report,checkpoint,now){
 const base=scope.baseline(task),q=report?.qa;
 if(!required(task)||!q||!ID.test(report.assignmentId||'')||report.assignmentId!==task.assignmentIds?.[scope.checkRole(task)]||!scope.assignmentIdentityMatches(task,scope.checkRole(task),report.assignmentId))return null;
 const result=require('../agent-adapters.cjs').forRecord(record).observeExecution(record,task,report);
 const match=result.status==='observed'?compare(q,result.commands):{status:result.status,checks:[]};
 return {schema:1,assignmentId:report.assignmentId,source:result.source,status:match.status,claimSha256:claimDigest(q),handoffFingerprint:base?.fingerprint||null,checkoutFingerprint:checkpoint?.fingerprint||null,indexFingerprint:checkpoint?.indexFingerprint||null,observedAt:now,checks:match.checks,sourceSha256:result.sourceSha256||null};
}
function current(t){
 const v=t.qaExecutionEvidence,q=t.qaEvidence,base=scope.baseline(t),cp=t.qaFinalCheckpoint;
 return !!v&&!!q&&v.schema===1&&ID.test(v.assignmentId||'')&&v.assignmentId===t.assignmentIds?.[scope.checkRole(t)]&&scope.assignmentIdentityMatches(t,scope.checkRole(t),v.assignmentId)&&q.assignmentId===v.assignmentId&&v.claimSha256===claimDigest(q)&&(scope.coordinatorReports(t)||!!base?.fingerprint&&v.handoffFingerprint===base.fingerprint&&!!cp?.fingerprint&&v.checkoutFingerprint===cp.fingerprint&&!!cp.indexFingerprint&&v.indexFingerprint===cp.indexFingerprint);
}
function verified(t){
 if(!current(t))return false;
 const v=t.qaExecutionEvidence,q=t.qaEvidence;
 return v.status==='verified'&&/^[a-f0-9]{64}$/.test(v.sourceSha256||'')&&Array.isArray(v.checks)&&Array.isArray(q.commands)&&Array.isArray(q.exitCodes)&&v.checks.length===q.commands.length&&q.commands.length===q.exitCodes.length&&q.commands.length>0&&v.checks.every(x=>x&&typeof x==='object')&&new Set(v.checks.map(x=>x.execution_sha256)).size===v.checks.length&&v.checks.every((x,i)=>typeof q.commands[i]==='string'&&x.command_sha256===digest(q.commands[i])&&Number.isInteger(x.exit_code)&&x.exit_code===q.exitCodes[i]&&/^[a-f0-9]{64}$/.test(x.execution_sha256||''));
}
function passed(t){return !(scope.coordinatorReports(t)&&t.qaSupersededAt)&&verified(t)&&t.qaEvidence.passed===true&&t.qaExecutionEvidence.checks.every(x=>x.exit_code===0);}
function publicView(t){
 if(!required(t)||!scope.testingRequired(t))return null;
 const v=t.qaExecutionEvidence;
 return {required:!scope.coordinatorReports(t),status:scope.coordinatorReports(t)&&t.qaSupersededAt?'superseded':verified(t)?passed(t)?'passed':'failed':v&&current(t)?v.status:'unverified',assignment_id:t.assignmentIds?.[scope.checkRole(t)]||null,source:v?.source||null,observed_at:v?.observedAt||null,verified_command_count:verified(t)?v.checks.length:0,checks:verified(t)?v.checks:[],note:'Corroborates reported commands and exit codes from harness events; not an independent rerun, proof of test coverage, or guarantee that files are unchanged since the check.'};
}
module.exports={required,digest,claimDigest,compare,capture,current,verified,passed,publicView};
