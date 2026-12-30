'use strict';
// Status only. No approval inference from a stalled model response, no native
// setting changes, and no access to transcripts/account data.
const fs=require('node:fs'),p=require('node:path');
const ids=require('../project-identity.cjs');
const blocked='Coordinator blocked before delegating; OpenCode was not started.';
const blockedReason=blocked+' Open test terminal to check for a native approval prompt. No prompt was verified.';
const waitingReason='The coordinator is waiting for a decision in the isolated Codex terminal. Open test terminal to review it yourself. OpenCode has not started.';
const active=new Set(['running','awaiting_report']);
const ID=/^[a-f0-9]{10}$/;
function pending({session,task,operation,runId,ownerId}={}){
 if(!ID.test(runId||'')||typeof ownerId!=='string'||!ownerId||!['edit','test'].includes(operation))return false;
 const project=operation==='edit'?'folder-'+runId:'qa-fixture-'+runId;
 const c=session?.ceo;
 return session?.ownerId===ownerId&&session.projectKey===project&&session.status==='active'&&!session.endRequestedAt&&
  task?.id===runId&&task.ownerId===ownerId&&task.projectKey===project&&
  (operation==='edit'?task.capabilityEditDiagnostic===true:task.capabilityQa?.contract===require('../evidence/fixed-qa-contract.cjs').CONTRACT&&task.capabilityQa.taskId===runId&&task.capabilityQa.ownerId===ownerId)&&
  active.has(task.state)&&!task.cancelRequestedAt&&task.ceoStatus==='blocked'&&task.ceoDispatched===true&&
  c?.role==='ceo'&&c.harness==='codex'&&c.phase==='ready'&&c.initialized===true&&c.brokerMcp?.taskId===runId&&
  !task.lifecycleRequest&&!task.specialists?.length&&!Object.keys(session.workers||{}).length&&!Object.keys(task.assignmentWorkers||{}).length&&
  !Object.keys(task.assignmentIds||{}).length&&!Object.keys(task.assignmentResults||{}).length&&
  !task.assignmentAttempts?.length&&!task.resourceReleases?.length&&!Object.keys(task.delegations||{}).length&&
  !Object.keys(task.workerReports||{}).length;
}
function snapshot(rec,ownerId){
 try{
  const id=rec?.runId,root=rec?.root;
  if(!ID.test(id||'')||typeof root!=='string'||!p.isAbsolute(root))return null;
  const operation=p.basename(root)==='capability-edit-'+id?'edit':p.basename(root)==='capability-qa-'+id?'test':null;
  if(!operation||!ids.samePath(fs.realpathSync.native(root),root))return null;
  const dataDir=p.join(root,'state'),file=p.join(dataDir,'state.json'),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>1024*1024||!ids.samePath(fs.realpathSync.native(file),file))return null;
  const bytes=fs.readFileSync(file);if(bytes.length>1024*1024)return null;
  const state=JSON.parse(bytes),rows=Object.entries(state.sessions||{});
  if(rows.length!==1||rows[0][0]!==rows[0][1]?.id)return null;
  const session=rows[0][1],task=session.tasks?.length===1?session.tasks[0]:null;
  if(!pending({session,task,operation,runId:id,ownerId}))return null;
  const c=session.ceo,binding={
   ownerId,sessionId:session.id,taskId:id,role:'ceo',workspaceId:c.workspaceId,tabId:c.tabId,paneId:c.paneId,
   terminalId:c.allocationTerminalId||c.recoveryOwnership?.terminalId,workspaceIdentity:task.checkoutIdentity,endpoint:rec.socket
  };
  if(!binding.terminalId||!ids.equal(c.checkoutIdentity,binding.workspaceIdentity))return null;
  return {binding,dataDir,state};
 }catch{return null;}
}
async function progress({rec,ownerId,still,read=snapshot,
 observe=(ctx)=>require('./capability-test-terminal.cjs').status(ctx)}={}){
 try{
  const current=()=>still()?read(rec,ownerId):null;
  const first=current();
  if(!first)return null;
  const context={dataDir:first.dataDir,readBinding:()=>current()?.binding,readState:()=>current()?.state};
  const observation=await observe(context);
  const fresh=current();
  if(!fresh||JSON.stringify(first.binding)!==JSON.stringify(fresh.binding))return null;
  return observation?.state==='waiting_for_owner'?{state:'waiting_for_owner',reason:waitingReason}:
    {state:'coordinator_blocked',reason:blockedReason};
 }catch{return null;}
}
module.exports={blocked,pending,snapshot,progress};