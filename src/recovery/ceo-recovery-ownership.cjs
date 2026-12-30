'use strict';
const c=require('../common.cjs');
const projects=require('../project-identity.cjs');
const {verifyShell}=require('../lifecycle/worker-exit-proof.cjs');
const hasId=value=>typeof value==='string'&&value.trim().length>0;
class AllocationChanged extends Error {}

function closedLayout(session,id,layout) {
 return layout&&hasId(session.id)&&layout.ownerId===session.id&&layout.workspaceId===id&&
  hasId(layout.closedAt)&&Number.isFinite(Date.parse(layout.closedAt));
}

function historicalRole(session,record) {
 const layout=session.ownedLayouts?.[record.workspaceId];
 return record.phase==='exited'&&hasId(record.exitedAt)&&closedLayout(session,record.workspaceId,layout)&&
  layout.panes?.some(pane=>pane.paneId===record.paneId);
}

function layoutClaim(session,record,terminalId,ownCurrent=false) {
 const terminalClaim=r=>terminalId&&(r.allocationTerminalId===terminalId||r.recoveryOwnership?.terminalId===terminalId);
 const layoutTerminalClaim=(layout,skipCurrent=false)=>terminalId&&layout.panes?.some(pane=>
  pane.terminalId===terminalId&&(!skipCurrent||pane.paneId!==record.paneId));
 const roles=[session.ceo,...Object.values(session.workers||{})];
 if((session.closedLayoutHistory||[]).some(entry=>layoutTerminalClaim(entry.layout)||entry.roles.some(terminalClaim)))return true;
 return roles.some(r=>r&&(!ownCurrent||r!==session.ceo)&&(
  terminalClaim(r)||
  (!historicalRole(session,r)&&(!ownCurrent&&r.workspaceId===record.workspaceId||
   r.paneId===record.paneId||r.name&&r.name===record.name))))||
  Object.entries(session.ownedLayouts||{}).some(([id,layout])=>
   layoutTerminalClaim(layout,ownCurrent&&id===record.workspaceId)||
   ((!ownCurrent||id!==record.workspaceId)&&!closedLayout(session,id,layout)&&
   (layout.workspaceId===record.workspaceId||layout.panes?.some(pane=>pane.paneId===record.paneId))));
}

const options={timeoutMs:3000};
async function verifyWorkspace(record) {
 const workspaces=(await c.herdr(['workspace','list'],options)).result?.workspaces;
 if(!Array.isArray(workspaces)||workspaces.some(w=>!hasId(w?.workspace_id))||
  workspaces.filter(w=>w.workspace_id===record.workspaceId).length!==1)
  throw new AllocationChanged('Owned workspace is missing or ambiguous');
}
function verifyPane(record,pane,terminalId) {
 const bindings={pane_id:record.paneId,workspace_id:record.workspaceId,tab_id:record.tabId,terminal_id:terminalId};
 if(Object.entries(bindings).some(([key,id])=>hasId(id)&&hasId(pane?.[key])&&pane[key]!==id))
  throw new AllocationChanged('Owned CEO workspace, pane, terminal or tab changed');
 if(![record.paneId,record.workspaceId,pane?.pane_id,pane?.workspace_id].every(hasId)||
  (hasId(terminalId)&&![record.tabId,pane.tab_id,pane.terminal_id].every(hasId)))
  throw new AllocationChanged('Owned CEO pane identity is incomplete');
 if(!record.projectIdentity||pane.cwd==null)return false;
 try{projects.assertDirectory(record.checkoutIdentity||record.projectIdentity,pane.cwd);return true;}
 catch(error){if(error instanceof projects.IdentityMismatch)throw error;return false;}
}

async function observe(record,terminalId) {
 await verifyWorkspace(record);
 async function getPane(){
  const pane=(await c.herdr(['pane','get',record.paneId],options)).result?.pane;
  const verifiedProject=verifyPane(record,pane,terminalId);
  if(pane.agent||['working','blocked','done'].includes(pane.agent_status))
   throw new AllocationChanged('Owned CEO pane still reports agent activity');
  if(!verifiedProject)throw new Error('Owned CEO pane project identity is unavailable');
  return pane;
 }
 async function shellPid(pane){
  const roster=(await c.herdr(['agent','list'],options)).result?.agents;
  if(!Array.isArray(roster)||roster.some(agent=>!hasId(agent?.pane_id)||!hasId(agent.terminal_id)))
   throw new Error('Agent roster has missing or malformed allocation identities');
  if(roster.some(agent=>agent.terminal_id===terminalId||agent.pane_id===record.paneId||agent.name===record.name))
   throw new AllocationChanged('An agent occupies the recorded CEO identity, pane or terminal');
  const info=(await c.herdr(['pane','process-info','--pane',record.paneId],options)).result?.process_info;
  if(Array.isArray(info?.foreground_processes)&&info.foreground_processes.some(p=>!hasId(p?.name)))
   throw new Error('Foreground process details are malformed');
  verifyShell(record,roster,pane,info);
  return info.shell_pid;
 }
 const originalPid=await shellPid(await getPane());
 // Re-read the terminal binding and leave the foreground process check last.
 const finalPid=await shellPid(await getPane());
 if(finalPid!==originalPid)throw new AllocationChanged('Owned CEO shell changed during inspection');
 return {
  schema:1,workspaceId:record.workspaceId,paneId:record.paneId,tabId:record.tabId,
  terminalId,shellPid:finalPid,projectIdentity:record.projectIdentity,...(record.checkoutIdentity?{checkoutIdentity:record.checkoutIdentity}:{})
 };
}

async function capture(session,record,terminalId,previous) {
 if(!terminalId)return {reason:'CEO allocation has no verified terminal anchor'};
 try{
  projects.assertSession(session);
  projects.assertDirectory(record.checkoutIdentity||session.projectIdentity,record.cwd);
  const evidence=await observe(record,terminalId);
  if(!previous||(previous.schema===evidence.schema&&previous.workspaceId===evidence.workspaceId&&
   previous.paneId===evidence.paneId&&previous.tabId===evidence.tabId&&previous.terminalId===evidence.terminalId&&previous.shellPid===evidence.shellPid&&
   projects.equal(previous.projectIdentity,evidence.projectIdentity)&&
   (!record.checkoutIdentity||projects.equal(previous.checkoutIdentity,evidence.checkoutIdentity))))return {evidence};
 }catch(error){
  if(error instanceof AllocationChanged||error instanceof projects.IdentityMismatch)
   return {reason:error.message,allocationChanged:true};
  // Runtime errors can contain private data. Report a fixed reason.
 }
 return {reason:'CEO runtime ownership evidence is unverified'};
}

module.exports={capture,closedLayout,historicalRole,layoutClaim,observe,verifyPane,verifyWorkspace};
