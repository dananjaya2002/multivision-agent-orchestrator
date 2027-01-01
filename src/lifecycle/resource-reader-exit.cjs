'use strict';
// Only used by exact owned resource finalization. No process calls, no new
// permissions, no fabricated native release from a completed graph report.
const {createHash}=require('node:crypto'),{equal}=require('../project-identity-comparison.cjs');
const {sameWorker}=require('./worker-record-binding.cjs');
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const text=v=>typeof v==='string'&&v.length>0;
const date=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=()=>{throw Error('Workflow reader exit identity or release proof is unverified');};
function workerBindingDigest(record,terminalId,nativeSessionId,permissionProfileIdentity){
 return hash({name:record.name,paneId:record.paneId,workspaceId:record.workspaceId,terminalId,nativeSessionId,initializationToken:record.initializationToken,permissionProfileIdentity});
}
function capture(task,worker,receipt,now){
 if(task.workflow?.ledger?.plan?.schema!==2)return null;
 const role=receipt.role,pinned=task.directoryAgentPlan?.[role],record=task.assignmentWorkers?.[role];
 if(!pinned||!Array.isArray(pinned.capabilities))fail();
 if(pinned.capabilities.length!==1||pinned.capabilities[0]!=='read')return null;
 const rows=(task.assignmentAttempts||[]).filter(a=>a.id===receipt.assignmentId);
 const transport=(task.workflow.transportReceipts||[]).filter(a=>a.assignmentId===receipt.assignmentId);
 const lifecycle=task.lifecycleRequest;const exactReceipts=(task.resourceReleases||[]).filter(r=>r.id===receipt.id);
 if(role==='ceo'||worker.role!==role||pinned.runtime!=='codex'||worker.harness!=='codex'||record?.harness!=='codex'||receipt.harness!=='codex'||worker.sandboxMode!=='read-only'||!hex(pinned.id,16)||record.agentId!==pinned.id||worker.agentId!==pinned.id||
  !hex(receipt.id,24)||!hex(receipt.assignmentId,24)||record.assignmentId!==receipt.assignmentId||task.assignmentIds?.[role]!==receipt.assignmentId||!Array.isArray(task.specialists)||!task.specialists.includes(role)||lifecycle?.action!=='release'||lifecycle.role!==role||lifecycle.receiptId!==receipt.id||exactReceipts.length!==1||exactReceipts[0]!==receipt||
  !['prepared','exit_pending'].includes(receipt.status)||rows.length!==1||rows[0].agentId!==pinned.id||rows[0].role!==role||rows[0].purpose!=='read'||rows[0].status!=='completed'||rows[0].reportSha256!==receipt.report?.sha256||
  !sameWorker(worker,record)||!sameWorker(worker,receipt)||!equal(receipt.projectIdentity,task.projectIdentity)||!equal(receipt.checkoutIdentity,task.checkoutIdentity)||!equal(record.projectIdentity,task.projectIdentity)||!equal(record.checkoutIdentity,task.checkoutIdentity)||
  !text(record.name)||!text(record.paneId)||!text(record.workspaceId)||!text(record.initializationToken)||!text(record.allocationTerminalId)||worker.allocationTerminalId!==record.allocationTerminalId||!text(record.nativeSessionId)||worker.nativeSessionId!==record.nativeSessionId||receipt.nativeSessionId!==record.nativeSessionId||
  !hex(task.permissionProfilePlan?.[role],64)||worker.permissionProfileIdentity!==task.permissionProfilePlan[role]||worker.phase!=='exited'||!Number.isSafeInteger(worker.exitShellPid)||worker.exitShellPid<=0||!hex(worker.exitShellOutputHash,64)||
  !date(receipt.requestedAt)||receipt.exitRequestedAt&&receipt.exitRequestedAt!==worker.exitRequestedAt||!date(worker.exitRequestedAt)||!date(worker.exitedAt)||!date(now)||Date.parse(receipt.requestedAt)>Date.parse(worker.exitRequestedAt)||Date.parse(worker.exitRequestedAt)>Date.parse(worker.exitedAt)||Date.parse(worker.exitedAt)>Date.parse(now))fail();
 const workerSha256=workerBindingDigest(record,record.allocationTerminalId,record.nativeSessionId,worker.permissionProfileIdentity);
 if(transport.length!==1||transport[0].role!==role||transport[0].agentId!==pinned.id||transport[0].taskId!==task.id||transport[0].planFingerprint!==task.workflow.ledger.plan.fingerprint||transport[0].workerSha256!==workerSha256)fail();
 const {fingerprint,...body}=transport[0];
 if(!hex(fingerprint,64)||hash(body)!==fingerprint)fail();
 return {schema:1,agentId:pinned.id,terminalId:record.allocationTerminalId,nativeSessionId:record.nativeSessionId,permissionProfileIdentity:worker.permissionProfileIdentity,workerSha256,exitShellPid:worker.exitShellPid,exitShellOutputHash:worker.exitShellOutputHash};
}
module.exports={capture,workerBindingDigest};
