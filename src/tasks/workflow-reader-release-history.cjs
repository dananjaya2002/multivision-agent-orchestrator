'use strict';
// State-only validation of one exact resource receipt per settled reader.
// Archived file bytes are separately verified by the report adapter before any
// future native checkout mutation; no graph assertion alone frees capacity.
const {createHash}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const {equal}=require('../project-identity-comparison.cjs'),ledger=require('./workflow-ledger.cjs');
const {workerBindingDigest}=require('../lifecycle/resource-reader-exit.cjs');
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const text=v=>typeof v==='string'&&v.length>0;
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=()=>{throw Error('Workflow reader release proof or receipt is unverified');};
const identityKeys=['taskId','planFingerprint','stepId','agentId','attemptId','assignmentId'];
function derive(task,plan,attempt){
 if(!attempt||!['succeeded','failed'].includes(attempt.status)||!hex(attempt.assignmentId,24)||!hex(attempt.reportSha256,64)||!hex(attempt.transportReceiptSha256,64)||plan.steps.find(s=>s.id===attempt.stepId)?.capability!=='read')fail();
 const bound={taskId:task.id,planFingerprint:plan.fingerprint,stepId:attempt.stepId,agentId:attempt.agentId,attemptId:attempt.attemptId,assignmentId:attempt.assignmentId};
 const rows=(task.assignmentAttempts||[]).filter(a=>a.id===attempt.assignmentId),assignment=rows[0],role=assignment?.role,pinned=task.directoryAgentPlan?.[role];
 if(rows.length!==1||!text(role)||role==='ceo'||pinned?.id!==attempt.agentId||pinned.runtime!=='codex'||!isDeepStrictEqual(pinned.capabilities,['read'])||assignment.agentId!==attempt.agentId||assignment.purpose!=='read'||assignment.status!=='completed'||assignment.reportSha256!==attempt.reportSha256||assignment.invalidatedAt)fail();
 const transports=(task.workflow.transportReceipts||[]).filter(a=>a.assignmentId===attempt.assignmentId),transport=transports[0];
 if(transports.length!==1||transport.role!==role||identityKeys.some(k=>transport[k]!==bound[k])||transport.transport!=='herdr-codex-prompt'||!['working','idle','done'].includes(transport.observedStatus)||!hex(transport.workerSha256,64)||!hex(transport.promptSha256,64))fail();
 const {fingerprint,...transportBody}=transport;
 const dispatches=task.workflow.ledger.events.filter(e=>e.command.kind==='dispatch'&&e.command.attemptId===attempt.attemptId);
 if(hash(transportBody)!==fingerprint||fingerprint!==attempt.transportReceiptSha256||dispatches.length!==1||transport.dispatchFingerprint!==dispatches[0].fingerprint)fail();
 const releases=task.resourceReleases;
 if(!Array.isArray(releases)||releases.length>64)fail();
 const matches=releases.filter(r=>r.assignmentId===attempt.assignmentId),verified=matches.filter(r=>r.status==='verified'),receipt=verified[0];
 if(verified.length!==1||matches.some(r=>r!==receipt&&r.status!=='refused')||releases.filter(r=>r.id===receipt.id).length!==1||!hex(receipt.id,24)||receipt.role!==role||receipt.harness!=='codex'||!text(receipt.name)||!text(receipt.paneId)||!text(receipt.workspaceId)||!text(receipt.initializationToken)||!equal(receipt.projectIdentity,task.projectIdentity)||!equal(receipt.checkoutIdentity,task.checkoutIdentity))fail();
 const exit=receipt.readerExit,report=receipt.report;
 if(!exact(exit,['schema','agentId','terminalId','nativeSessionId','permissionProfileIdentity','workerSha256','exitShellPid','exitShellOutputHash'])||exit.schema!==1||exit.agentId!==attempt.agentId||!text(exit.terminalId)||!text(exit.nativeSessionId)||exit.nativeSessionId!==receipt.nativeSessionId||!hex(exit.permissionProfileIdentity,64)||exit.permissionProfileIdentity!==task.permissionProfilePlan?.[role]||!Number.isSafeInteger(exit.exitShellPid)||exit.exitShellPid<=0||!hex(exit.exitShellOutputHash,64)||workerBindingDigest(receipt,exit.terminalId,exit.nativeSessionId,exit.permissionProfileIdentity)!==exit.workerSha256||exit.workerSha256!==transport.workerSha256||
  !date(receipt.requestedAt)||!date(receipt.exitRequestedAt)||!date(receipt.exitVerifiedAt)||!date(receipt.finishedAt)||Date.parse(receipt.requestedAt)>Date.parse(receipt.exitRequestedAt)||Date.parse(receipt.exitRequestedAt)>Date.parse(receipt.exitVerifiedAt)||Date.parse(receipt.exitVerifiedAt)>Date.parse(receipt.finishedAt)||
  !exact(report,['file','sha256','bytes'])||report.file!==role+'-release-'+receipt.id+'.txt'||report.sha256!==attempt.reportSha256||!Number.isInteger(report.bytes)||report.bytes<1||report.bytes>2*1024*1024)fail();
 const releaseReceiptSha256=hash({schema:1,...bound,role,releaseId:receipt.id,workerSha256:exit.workerSha256,exitShellPid:exit.exitShellPid,exitShellOutputHash:exit.exitShellOutputHash,requestedAt:receipt.requestedAt,exitRequestedAt:receipt.exitRequestedAt,exitVerifiedAt:receipt.exitVerifiedAt,finishedAt:receipt.finishedAt,report:{file:report.file,sha256:report.sha256,bytes:report.bytes}});
 return {role,receipt,proof:{...bound,reportSha256:report.sha256,releaseReceiptSha256}};
}
function history(task,authority){
 const w=task?.workflow,plan=w?.ledger?.plan;
 if(w?.schema!==1||plan?.schema!==2||plan.taskId!==task.id||!isDeepStrictEqual(w.authority,authority))fail();
 const view=ledger.view(w.ledger,authority),events=w.ledger.events.filter(e=>e.command.kind==='reader_release'),releases=[];
 for(const event of events){
  const p=event.command.proof,attempt=view.attempts.find(a=>a.attemptId===p.attemptId),found=derive(task,plan,attempt);
  if(!isDeepStrictEqual(p,found.proof))fail();
  releases.push(found);
 }
 return {w,plan,view,releases};
}
module.exports={derive,history};
