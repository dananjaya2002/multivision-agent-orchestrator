'use strict';
const {isDeepStrictEqual}=require('node:util');
const c=require('../common.cjs');
const {ACTIVE_TASKS}=require('../tasks/task-reservations.cjs');
const {agentName}=require('../session-identity.cjs');
const projects=require('../project-identity.cjs');
const {layoutClaim,observe}=require('./ceo-recovery-ownership.cjs');

const hasId=value=>typeof value==='string'&&value.trim().length>0;
const verifiedExit=record=>record?.phase==='exited'&&hasId(record.exitedAt);

function ownerSession(state,tag) {
 if(typeof tag!=='string'||tag.length!==10||!/^[a-f0-9]+$/.test(tag))
  throw new Error('Expected exact owner session tag');
 const matches=Object.entries(state.sessions).filter(([,session])=>session?.tag===tag);
 if(matches.length!==1)throw new Error('Owner session tag is missing or ambiguous');
 const [id,session]=matches[0];
 assertLocalOwner(session);
 const ceo=session.ceo;
 if(session.id!==id||c.sessionTag(id)!==tag||ceo?.role!=='ceo'||ceo.name!==agentName(session,'ceo'))
  throw new Error('Recorded CEO ownership mismatch');
 if(!session.endRequestedAt||
  (session.status!=='ending'&&!(session.status==='closed'&&verifiedExit(ceo))))
  throw new Error('Owner session must already be ending');
 if(!Array.isArray(session.tasks)||!session.workers||typeof session.workers!=='object'||Array.isArray(session.workers)||
  session.tasks.some(task=>!hasId(task?.state)||ACTIVE_TASKS.has(task.state)||task.state==='awaiting_owner_approval')||
  (session.runnerPid!=null&&(!Number.isInteger(session.runnerPid)||session.runnerPid===0||session.runnerPid< -1))||
  session.runnerPid===-1||c.runnerActive(session.runnerPid))
  throw new Error('Owner session still has pending work or an active runner');
 if(session.tasks.some(task=>task.lifecycleRequest!=null))
  throw new Error('Owner session has a pending specialist lifecycle request');
 return session;
}

function ownership(state,session) {
 const r=session.ceo,e=r.recoveryOwnership;
 if(e?.schema!==1||![r.workspaceId,r.paneId,r.tabId,e.terminalId].every(hasId)||
  e.workspaceId!==r.workspaceId||e.paneId!==r.paneId||e.tabId!==r.tabId||
  (r.allocationTerminalId!=null&&e.terminalId!==r.allocationTerminalId)||
  !Number.isInteger(e.shellPid)||e.shellPid<=0||
  !projects.equal(session.projectIdentity,r.projectIdentity)||!projects.equal(r.projectIdentity,e.projectIdentity)||
  (r.checkoutIdentity&&!projects.equal(r.checkoutIdentity,e.checkoutIdentity)))
  throw new Error('Persisted CEO recovery ownership is missing or inconsistent');
 const layout=session.ownedLayouts?.[r.workspaceId];
 if(layout&&(layout.ownerId!==session.id||layout.workspaceId!==r.workspaceId||layout.closedAt))
  throw new Error('Recorded workspace ownership is inconsistent');
 if(Object.entries(state.sessions).some(([id,other])=>other&&layoutClaim(other,r,e.terminalId,id===session.id)))
  throw new Error('Recorded CEO ownership is ambiguous');
 const project=projects.assertSession(session);
 projects.assertDirectory(r.checkoutIdentity||project.identity,r.cwd);
 return e;
}

async function inspect(record,evidence) {
 if((await observe(record,evidence.terminalId)).shellPid!==evidence.shellPid)
  throw new Error('CEO terminal or shell ownership is unverified');
}

function closeIfSettled(session) {
 if(session.status==='ending'&&[session.ceo,...Object.values(session.workers)].every(verifiedExit)){
  session.status='closed';
  session.closedAt=c.ISO();
 }
}

function assertLocalOwner(session) {
 if(!hasId(session.ownerId)||session.ownerId!==c.localOwnerId())
  throw new Error('Recorded session does not belong to the current local owner');
}

function reviewIdentity(session) {
 const {id,tag,ownerId,registeredAt,status,endRequestedAt,projectKey,projectIdentity,ceo}=session;
 return {id,tag,ownerId,registeredAt,status,endRequestedAt,projectKey,projectIdentity,ceo};
}

const ownerExitProofs=new Set(['owner_reconciled_foreground_shell','owner_verified_vanished_codex_process',
 'owner_verified_retired_server','owner_verified_failed_prelaunch','owner_reconciled_windows_process_exit']);
function canFinalize(session) {
 if(session.status!=='ending'||Object.hasOwn(session.workers,'ceo'))return false;
 const records=[['ceo',session.ceo],...Object.entries(session.workers)];
 const panes=new Set();
 return records.every(([role,r])=>{
  if(!verifiedExit(r)||!Number.isFinite(Date.parse(r.exitedAt))||r.role!==role||r.name!==agentName(session,role)||
   !hasId(r.paneId)||!hasId(r.workspaceId)||panes.has(r.paneId)||
   !(Number.isInteger(r.exitShellPid)&&r.exitShellPid>0||ownerExitProofs.has(r.exitVerification)))return false;
  panes.add(r.paneId);return true;
 });
}
function finalizationIdentity(session) {
 return {...reviewIdentity(session),workers:session.workers,tasks:session.tasks,runnerPid:session.runnerPid};
}
async function preview(tag) {
 const state=c.readState();
 const session=ownerSession(state,tag);
 if(verifiedExit(session.ceo)){
  if(canFinalize(session))return {action:'finalize_verified_closure',identity:structuredClone(finalizationIdentity(session)),workspace_id:session.ceo.workspaceId,pane_id:session.ceo.paneId};
  return {already_exited:true};
 }
 if(session.ceo.phase==='exited')throw new Error('Recorded CEO exit is unverified');
 const evidence=ownership(state,session);
 const identity=structuredClone(reviewIdentity(session));
 await inspect(identity.ceo,evidence);
 return {identity,workspace_id:identity.ceo.workspaceId,pane_id:identity.ceo.paneId};
}

function assertReview(session,review) {
 if(!isDeepStrictEqual(review.action==='finalize_verified_closure'?finalizationIdentity(session):reviewIdentity(session),review.identity))
  throw new Error('CEO session ownership or lifecycle changed after preview');
}

// Internal operation. The caller must establish owner authorization before invoking it.
async function reconcile(tag,ownerConfirmed,review) {
 if(ownerConfirmed!==true)throw new Error('Interactive owner confirmation is required');
 return c.withState(async state=>{
  const session=ownerSession(state,tag);
  if(review)assertReview(session,review);
  if(session.ceo.phase==='exited'){
   if(!verifiedExit(session.ceo))throw new Error('Recorded CEO exit is unverified');
   if(review?.action==='finalize_verified_closure'){
    if(!canFinalize(session))throw new Error('Recorded team exit is unverified');
    closeIfSettled(session);
    return {session_tag:tag,role:'ceo',already_exited:true,session_closed:true,layout_retained:true};
   }
   return {role:'ceo',already_exited:true};
  }
  const record=structuredClone(session.ceo);
  const {endRequestedAt,projectKey}=session;
  const evidence=structuredClone(ownership(state,session));
  await inspect(record,evidence);
  await inspect(record,evidence);

  const current=ownerSession(state,tag);
  if(review)assertReview(current,review);
  if(current!==session||current.endRequestedAt!==endRequestedAt||current.projectKey!==projectKey||
   !isDeepStrictEqual(current.ceo,record))
   throw new Error('CEO identity or lifecycle changed during inspection');
  ownership(state,current);
  Object.assign(current.ceo,{
   phase:'exited',exitedAt:c.ISO(),exitShellPid:evidence.shellPid,
   exitVerification:'owner_reconciled_foreground_shell'
  });
  closeIfSettled(current);
  return {session_tag:tag,role:'ceo',phase:'exited',pane_id:record.paneId,layout_retained:true};
 });
}

module.exports={preview,reconcile};
