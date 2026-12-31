'use strict';
// Owner-terminal migration for pre-existing HSO layouts lacking shell snapshots.
// Never run from a child agent, and never accept arbitrary workspace identifiers.
const c=require('../common.cjs'),path=require('node:path');
const layouts=require('./workspace-lifecycle.cjs');
const reservation=require('../recovery/runner-reservation.cjs');
function eligible(session) {
 if(!session||session.tag!==c.sessionTag(session.id))return false;
 if((session.tasks||[]).some(t=>['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(t.state)))return false;
 if(!reservation.idle(reservation.inspect(session,c.runnerActive)))return false;
 const records=[session.ceo,...Object.values(session.workers||{})].filter(Boolean);
 return records.length>0&&(!!session.endRequestedAt||records.every(r=>r.phase==='exited'));
}
async function snapshot(workspace,session) {
 if(!eligible(session)||workspace.label!==`HSO ${session.tag}`)throw new Error('Legacy workspace owner is active or unverified');
 const cwd=session.ceo?.cwd;
 if(!cwd)throw new Error('Owner project directory is unverified');
 const normalize=value=>path.resolve(value).toLowerCase();
 const allowed=new Set([cwd,...Object.values(session.workers||{}).map(r=>r.cwd),...(session.tasks||[]).filter(t=>t.approvedAt).map(t=>t.worktreePath)].filter(value=>typeof value==='string'&&value).map(normalize));
 const panes=(await c.herdr(['pane','list','--workspace',workspace.workspace_id],{timeoutMs:5000})).result?.panes;
 const agents=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
 if(!Array.isArray(panes)||!panes.length||!Array.isArray(agents)||new Set(panes.map(p=>p.pane_id)).size!==panes.length)throw new Error('Workspace contents are unverified');
 if(agents.some(a=>a.workspace_id===workspace.workspace_id||panes.some(p=>p.pane_id===a.pane_id)))throw new Error('Workspace contains an agent; inspect and exit it manually');
 const evidence=[];
 for(const p of panes){
  const pane=(await c.herdr(['pane','get',p.pane_id],{timeoutMs:3000})).result?.pane;
  const info=(await c.herdr(['pane','process-info','--pane',p.pane_id],{timeoutMs:3000})).result?.process_info;
  const rec={paneId:p.pane_id,workspaceId:workspace.workspace_id,name:'legacy-inspection'};
  require('./worker-exit-proof.cjs').verifyShell(rec,agents,pane,info);
  if(typeof pane.cwd!=='string'||!pane.cwd)throw new Error(`Pane ${p.pane_id} launch directory is unavailable`);
  if(!allowed.has(normalize(pane.cwd)))throw new Error(`Pane ${p.pane_id} directory does not match its owner's project or approved worktrees`);
  const output=await c.readHerdrPane(p.pane_id,'recent-unwrapped',220,{timeoutMs:5000});
  evidence.push({...rec,cwd:pane.cwd,shellPid:info.shell_pid,shellOutputHash:layouts.outputHash(output)});
 }
 if(!evidence.some(p=>normalize(p.cwd)===normalize(cwd)))throw new Error('No pane matches the owner project directory');
 return {ownerId:session.id,workspaceId:workspace.workspace_id,label:workspace.label,cwd,panes:evidence.sort((a,b)=>a.paneId.localeCompare(b.paneId))};
}
function assertUniqueOwner(state,ownerId,workspaceId){
 if(Object.values(state.sessions).some(s=>s.id!==ownerId&&[s.ceo,...Object.values(s.workers||{}),...Object.values(s.ownedLayouts||{})].some(r=>r?.workspaceId===workspaceId)))throw new Error('Workspace is referenced by another owner; inspect manually');
}
async function plan() {
 const state=c.readState();
 const workspaces=(await c.herdr(['workspace','list'],{timeoutMs:5000})).result?.workspaces;
 if(!Array.isArray(workspaces))throw new Error('Workspace roster unavailable');
 const candidates=[],blocked=[];
 for(const w of workspaces){
  const matches=Object.values(state.sessions).filter(s=>w.label===`HSO ${s.tag}`);
  if(matches.length!==1)continue;
  try{assertUniqueOwner(state,matches[0].id,w.workspace_id);candidates.push(await snapshot(w,matches[0]));}
  catch(e){blocked.push({workspace_id:w.workspace_id,label:w.label,reason:e.message});}
 }
 return {candidates,blocked};
}
async function close(plan,ownerConfirmed) {
 if(ownerConfirmed!==true)throw new Error('Interactive owner confirmation is required');
 const results=[];
 for(const approved of plan.candidates){
  try{
   await c.withState(async state=>{
    const session=state.sessions[approved.ownerId];
    assertUniqueOwner(state,approved.ownerId,approved.workspaceId);
    const roster=(await c.herdr(['workspace','list'],{timeoutMs:5000})).result?.workspaces;
    if(!Array.isArray(roster))throw new Error('Workspace roster unavailable');
    const matches=roster.filter(w=>w.workspace_id===approved.workspaceId);
    if(matches.length!==1)throw new Error('Workspace disappeared or is ambiguous; no close sent');
    const current=await snapshot(matches[0],session);
    if(JSON.stringify(current)!==JSON.stringify(approved))throw new Error('Workspace changed since owner review; no close sent');
    if(!await layouts.inspect(current))throw new Error('Workspace disappeared during inspection');
    await c.herdr(['workspace','close',current.workspaceId],{timeoutMs:5000});
    const after=(await c.herdr(['workspace','list'],{timeoutMs:5000})).result?.workspaces;
    if(!Array.isArray(after)||after.some(w=>w.workspace_id===current.workspaceId))throw new Error('Close outcome is uncertain; inspect before retrying');
    session.ownedLayouts=session.ownedLayouts||{};
    session.ownedLayouts[current.workspaceId]={...current,retiredAt:c.ISO(),closedAt:c.ISO(),cleanupMethod:'interactive_legacy_owner_review'};
   });
   results.push({workspace_id:approved.workspaceId,state:'closed'});
  }catch(e){results.push({workspace_id:approved.workspaceId,state:'retained_or_unverified',reason:e.message});}
 }
 return results;
}
module.exports={eligible,snapshot,plan,close};
