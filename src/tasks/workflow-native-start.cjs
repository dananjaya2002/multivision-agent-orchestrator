'use strict';
// Internal observation adapter for future schema-2 native dispatch. Never
// submits input, runs tools or changes native permission. Requires the
// caller's exact authenticated task and state lock; route remains disabled.
const ledger=require('./workflow-ledger.cjs'),workerProof=require('./workflow-native-worker.cjs'),transport=require('./workflow-transport-history.cjs'),scope=require('./task-scope.cjs');
const {workerBindingDigest}=require('../lifecycle/resource-reader-exit.cjs');
const {samePath}=require('../path-comparison.cjs'),{findTranscript}=require('../sessions/codex-transcript.cjs'),{readVerifiedPrefix}=require('../verified-file.cjs');
const {observeReaderStart}=require('../evidence/managed-codex-work-evidence.cjs');
const {history,digest,model}=require('./workflow-native-start-history.cjs');
const fail=()=>{throw Error('Workflow native start proof or transcript is unverified');};
function observe(worker,context,role,home){
 try{
  const file=findTranscript(worker.codexSessionId,worker.cwd,home);if(!file)return null;
  const bytes=readVerifiedPrefix(file,{maxBytes:16*1024*1024}),last=bytes.lastIndexOf(10);if(last<0)return null;
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,last+1));
  const rows=text.split('\n').filter(Boolean).map(JSON.parse);
  return observeReaderStart(rows,context,role);
 }catch{return null;}
}
function record(task,authority,role,worker,assignmentId,now,home){
 const {w,plan,view,receipts,starts}=history(task,authority),attempt=view.attempts.find(a=>a.assignmentId===assignmentId);
 if(!attempt||attempt.status!=='transport_accepted'||role==='ceo'||scope.assignmentIdentity(task,role)?.purpose!=='read'||scope.assignmentIdentity(task,role)?.agentId!==attempt.agentId||!task.specialists.includes(role))fail();
 const pinned=task.directoryAgentPlan[role],recorded=workerProof.assertBound(task,role,worker,attempt.agentId,assignmentId,'read');
 const rows=receipts.filter(r=>r.assignmentId===assignmentId),sent=rows[0];
 if(rows.length!==1||sent.role!==role||pinned.modelOverride!==true||!model(pinned.model)||worker.model!==pinned.model||recorded.model!==pinned.model||!recorded.codexSessionId||recorded.codexSessionId!==worker.codexSessionId||recorded.nativeSessionId!==worker.nativeSessionId||worker.codexSessionId!==worker.nativeSessionId||
  !recorded.allocationTerminalId||recorded.allocationTerminalId!==worker.allocationTerminalId||!samePath(worker.cwd,task.worktreePath)||recorded.promptHash!==sent.promptSha256||!Number.isSafeInteger(recorded.dispatchedNotBefore)||workerBindingDigest(recorded,recorded.allocationTerminalId,recorded.nativeSessionId,worker.permissionProfileIdentity)!==sent.workerSha256)throw Error('Workflow native start worker identity or receipt is unverified');
 const bound=transport.identity(plan,attempt),dispatchAt=Date.parse(transport.dispatchEvent(w,attempt).context.now),dispatchedNotBefore=Math.max(dispatchAt,recorded.dispatchedNotBefore),prior=starts.find(r=>r.assignmentId===assignmentId);
 if(prior){
  if(prior.role!==role||prior.sessionId!==worker.codexSessionId||prior.terminalId!==worker.allocationTerminalId)fail();
  const replay=ledger.apply(w.ledger,authority,{kind:'native_start',requestId:'native-start-'+assignmentId,expectedRevision:view.revision,proof:{...bound,turnId:prior.turnId,startedAt:prior.startedAt,startReceiptSha256:prior.fingerprint}},{now});
  if(!replay.replayed||replay.effect)fail();return {receipt:replay.receipt,replayed:true,effect:null};
 }
 const observed=observe(worker,{operation:'read',sessionId:worker.codexSessionId,assignmentId,cwd:worker.cwd,taskId:task.id,projectKey:task.projectKey,promptSha256:recorded.promptHash,initializationToken:recorded.initializationToken,model:pinned.model,dispatchedNotBefore},role,home);
 if(!observed)fail();
 const body={schema:1,...bound,role,transportReceiptSha256:sent.fingerprint,workerSha256:sent.workerSha256,sessionId:observed.sessionId,terminalId:recorded.allocationTerminalId,model:pinned.model,promptSha256:observed.promptSha256,dispatchedNotBefore,turnId:observed.turnId,startedAt:observed.startedAt,proofSha256:observed.proofSha256};
 const receipt={...body,fingerprint:digest(body)},result=ledger.apply(w.ledger,authority,{kind:'native_start',requestId:'native-start-'+assignmentId,expectedRevision:view.revision,proof:{...bound,turnId:receipt.turnId,startedAt:receipt.startedAt,startReceiptSha256:receipt.fingerprint}},{now});
 if(result.replayed||result.effect)fail();
 task.workflow={...w,ledger:result.ledger,nativeStartReceipts:[...starts,receipt]};return {receipt:result.receipt,replayed:false,effect:null};
}
module.exports={record};
