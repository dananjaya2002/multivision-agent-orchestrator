'use strict';
// Durable state-only proof for a previously observed exact native reader turn.
// It is neither final assignment evidence nor authorization for new effects.
const {createHash}=require('node:crypto'),transport=require('./workflow-transport-history.cjs');
const {isDeepStrictEqual}=require('node:util');
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const bounded=v=>typeof v==='string'&&v.length>0&&v.length<=128;
const model=v=>bounded(v)&&v!=='choose-with-codex';
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fail=()=>{throw Error('Workflow native start proof or receipt is unverified');};
const identityKeys=['taskId','planFingerprint','stepId','agentId','attemptId','assignmentId'];
const receiptKeys=['schema',...identityKeys,'role','transportReceiptSha256','workerSha256','sessionId','terminalId','model','promptSha256','dispatchedNotBefore','turnId','startedAt','proofSha256','fingerprint'];
const VERSION='codex-native-reader-start-v1';
function proofDigest(r,task){return digest([VERSION,r.sessionId,r.assignmentId,r.turnId,r.promptSha256,r.startedAt,r.model,task.id,task.projectKey,r.role]);}
function history(task,authority){
 const base=transport.history(task,authority),{w,plan,view,receipts}=base;
 const events=w.ledger.events.filter(e=>e.command.kind==='native_start'),starts=w.nativeStartReceipts===undefined?[]:w.nativeStartReceipts;
 if(!Array.isArray(starts)||starts.length!==events.length||starts.length>64)fail();
 for(let i=0;i<events.length;i++){
  const proof=events[i].command.proof,r=starts[i],attempt=view.attempts.find(a=>a.attemptId===proof.attemptId);
  if(!attempt||!exact(r,receiptKeys)||r.schema!==1||identityKeys.some(k=>r[k]!==proof[k])||!bounded(r.role)||r.role==='ceo'||!uuid.test(r.sessionId||'')||!bounded(r.terminalId)||!model(r.model)||!hex(r.promptSha256,64)||!hex(r.workerSha256,64)||!hex(r.proofSha256,64)||!Number.isSafeInteger(r.dispatchedNotBefore)||!date(r.startedAt)||r.startedAt!==proof.startedAt||r.turnId!==proof.turnId)fail();
  const matches=receipts.filter(t=>t.assignmentId===r.assignmentId),sent=matches[0],pinned=task.directoryAgentPlan?.[r.role];
  if(matches.length!==1||identityKeys.some(k=>sent[k]!==r[k])||sent.role!==r.role||sent.fingerprint!==r.transportReceiptSha256||sent.workerSha256!==r.workerSha256||sent.promptSha256!==r.promptSha256||
   pinned?.id!==r.agentId||pinned.runtime!=='codex'||pinned.modelOverride!==true||pinned.model!==r.model||!isDeepStrictEqual(pinned.capabilities,['read'])||
   r.dispatchedNotBefore<Date.parse(transport.dispatchEvent(w,attempt).context.now)||Date.parse(r.startedAt)<r.dispatchedNotBefore||Date.parse(r.startedAt)>Date.parse(events[i].context.now)||r.proofSha256!==proofDigest(r,task))fail();
  const {fingerprint,...body}=r;
  if(digest(body)!==fingerprint||fingerprint!==proof.startReceiptSha256||attempt.startReceiptSha256!==fingerprint||attempt.nativeTurnId!==r.turnId||attempt.nativeStartedAt!==r.startedAt)fail();
 }
 return {...base,starts};
}
module.exports={history,proofDigest,digest,VERSION,model};
