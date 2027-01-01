'use strict';
// Internal receipt for a future schema-2 Codex read dispatch. It is NOT native
// completion evidence and never sends a prompt or authorizes a native route.
// Caller must authenticate, correlate the exact in-process transport response,
// and commit the receipt and ledger together under the existing state lock.
const {isDeepStrictEqual}=require('node:util');
const ledger=require('./workflow-ledger.cjs'),scope=require('./task-scope.cjs');
const workerProof=require('./workflow-native-worker.cjs'),owned=require('../sessions/owned-agent.cjs');
const {digest}=require('../evidence/execution-receipts.cjs');
const {history,identity,dispatchEvent,verifyHistory,acceptedStatus}=require('./workflow-transport-history.cjs');
const fail=msg=>{throw Error(msg);};
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
function record(task,authority,role,worker,effect,prompt,response,now){
 const {w,plan,view,receipts}=history(task,authority),attempt=view.attempts.find(a=>a.attemptId===effect?.attemptId);
 if(!attempt||attempt.status!=='dispatch_pending')fail('Workflow transport receipt requires an exact pending dispatch');
 const bound=identity(plan,attempt);
 if(!isDeepStrictEqual(effect,{kind:'native_dispatch_pending',...bound}))fail('Workflow transport receipt assignment or intent changed');
 const step=plan.steps.find(s=>s.id===attempt.stepId),roleIdentity=scope.assignmentIdentity(task,role);
 if(role==='ceo'||step?.capability!=='read'||roleIdentity?.purpose!=='read'||roleIdentity.agentId!==attempt.agentId||!scope.assignmentIdentityMatches(task,role,attempt.assignmentId)||!task.specialists.includes(role))fail('Workflow transport receipt requires the exact reviewed read-only specialist');
 const recorded=workerProof.assertBound(task,role,worker,attempt.agentId,attempt.assignmentId,'read');
 const assignments=(task.assignmentAttempts||[]).filter(a=>a.id===attempt.assignmentId);
 if(assignments.length!==1||assignments[0].role!==role||assignments[0].agentId!==attempt.agentId||assignments[0].purpose!=='read'||assignments[0].status!=='dispatched')fail('Workflow transport receipt assignment is not durably dispatched');
 const live=response?.result?.agent;
 if(worker.harness!=='codex'||typeof worker.nativeSessionId!=='string'||!worker.nativeSessionId||recorded.nativeSessionId!==worker.nativeSessionId||typeof worker.allocationTerminalId!=='string'||!worker.allocationTerminalId||recorded.allocationTerminalId!==worker.allocationTerminalId||response?.result?.type!=='agent_prompted'||live?.terminal_id!==worker.allocationTerminalId||live.agent_session?.kind!=='id'||live.agent_session.value!==worker.nativeSessionId||!acceptedStatus(live.agent_status))fail('Workflow transport receipt native worker or response identity is unverified');
 owned.assertIdentity(worker,live);
 if(typeof prompt!=='string'||!prompt||!hex(recorded.promptHash,64)||digest(prompt)!==recorded.promptHash)fail('Workflow transport receipt prompt differs from its committed assignment');
 const body={schema:1,...bound,role,dispatchFingerprint:dispatchEvent(w,attempt).fingerprint,workerSha256:digest({name:recorded.name,paneId:recorded.paneId,workspaceId:recorded.workspaceId,terminalId:recorded.allocationTerminalId,nativeSessionId:recorded.nativeSessionId,initializationToken:recorded.initializationToken,permissionProfileIdentity:worker.permissionProfileIdentity}),promptSha256:recorded.promptHash,transport:'herdr-codex-prompt',observedStatus:live.agent_status};
 const receipt={...body,fingerprint:digest(body)},result=ledger.apply(w.ledger,authority,{kind:'transport_accept',requestId:'transport-'+attempt.assignmentId,expectedRevision:view.revision,proof:{...bound,transportReceiptSha256:receipt.fingerprint}},{now});
 if(result.replayed||result.effect)fail('Workflow transport receipt replay refused');
 task.workflow={...w,ledger:result.ledger,transportReceipts:[...receipts,receipt]};
 return {receipt:result.receipt,effect:null};
}
module.exports={record,verifyHistory};
