'use strict';
// Validate saved transport receipts without loading native runtime or process adapters.
const {isDeepStrictEqual}=require('node:util'),ledger=require('./workflow-ledger.cjs');
const {createHash}=require('node:crypto');const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const fail=msg=>{throw Error(msg);};
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const identityKeys=['taskId','planFingerprint','stepId','agentId','attemptId','assignmentId'];
const receiptKeys=['schema',...identityKeys,'role','dispatchFingerprint','workerSha256','promptSha256','transport','observedStatus','fingerprint'];
const statuses=new Set(['working','idle','done']);
function identity(plan,attempt){return {taskId:plan.taskId,planFingerprint:plan.fingerprint,stepId:attempt.stepId,agentId:attempt.agentId,attemptId:attempt.attemptId,assignmentId:attempt.assignmentId};}
function dispatchEvent(workflow,attempt){
 const rows=workflow.ledger.events.filter(e=>e.command.kind==='dispatch'&&e.command.attemptId===attempt.attemptId);
 if(rows.length!==1||rows[0].command.assignmentId!==attempt.assignmentId||rows[0].command.agentId!==attempt.agentId||rows[0].command.stepId!==attempt.stepId)fail('Workflow transport receipt has no exact committed dispatch');
 return rows[0];
}
function history(task,authority){
 const w=task?.workflow,plan=w?.ledger?.plan;
 if(w?.schema!==1||plan?.schema!==2||plan.taskId!==task.id||!isDeepStrictEqual(w.authority,authority))fail('Workflow transport receipt requires exact reviewed schema-2 authority');
 const view=ledger.view(w.ledger,authority),events=w.ledger.events.filter(e=>e.command.kind==='transport_accept'),receipts=w.transportReceipts===undefined?[]:w.transportReceipts;
 if(!Array.isArray(receipts)||receipts.length!==events.length||receipts.length>ledger.MAX_ATTEMPTS)fail('Workflow transport receipt history is missing or incomplete');
 for(let i=0;i<events.length;i++){
  const proof=events[i].command.proof,r=receipts[i],attempt=view.attempts.find(a=>a.attemptId===proof.attemptId);
  if(!attempt||!exact(r,receiptKeys)||r.schema!==1||r.transport!=='herdr-codex-prompt'||!statuses.has(r.observedStatus)||!hex(r.workerSha256,64)||!hex(r.promptSha256,64)||identityKeys.some(k=>r[k]!==proof[k])||r.dispatchFingerprint!==dispatchEvent(w,attempt).fingerprint)fail('Workflow transport receipt identity changed');
  const {fingerprint,...body}=r;
  const assignments=(task.assignmentAttempts||[]).filter(a=>a.id===r.assignmentId);
  if(fingerprint!==proof.transportReceiptSha256||digest(body)!==fingerprint||assignments.length!==1||assignments[0].agentId!==r.agentId||assignments[0].role!==r.role||assignments[0].purpose!=='read')fail('Workflow transport receipt history changed');
 }
 return {w,plan,view,receipts};
}
function verifyHistory(task,authority){history(task,authority);return true;}
function acceptedStatus(value){return statuses.has(value);}
module.exports={history,identity,dispatchEvent,verifyHistory,acceptedStatus};
