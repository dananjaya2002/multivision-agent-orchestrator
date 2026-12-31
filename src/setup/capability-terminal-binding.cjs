'use strict';
// Read-only binding of a reviewed synthetic workspace to its freshly allocated native pane.
const path=require('node:path'),win=path.win32;
const ID=/^[a-z0-9][a-z0-9:._-]{0,127}$/i,TASK=/^[a-f0-9]{10}$/;
const hasId=x=>typeof x==='string'&&ID.test(x);
const validSocket=x=>typeof x==='string'&&x.length<=512&&/^[A-Z]:[\\/]/i.test(x)&&/\.sock$/i.test(x)&&!/[\x00-\x1f";]/.test(x);
const sameSocket=(x,y)=>validSocket(x)&&validSocket(y)&&win.normalize(x).toLowerCase()===win.normalize(y).toLowerCase();
function bindingDeps(options={}){
 return {owner:require('../local-owner-id.cjs').localOwnerId,projects:require('../project-directory.cjs'),
  workspace:input=>require('./capability-test-workspace.cjs').status(input),...options};
}
function paneMatches(p,b,d){
 if(!p||p.pane_id!==b.paneId||p.workspace_id!==b.workspaceId||p.tab_id!==b.tabId||p.terminal_id!==b.terminalId)return false;
 try{d.projects.assertDirectory(b.workspaceIdentity,p.cwd);return true;}catch{return false;}
}
// Private owner receipt + canonical directory identity; not a project guess.
function approvedWorkspace({dataDir,ownerId,workspaceIdentity},d){
 if(typeof dataDir!=='string'||!path.isAbsolute(dataDir)||typeof ownerId!=='string'||ownerId!==d.owner()||
  !d.projects.samePath(workspaceIdentity?.path,path.join(dataDir,'capability-test-workspace','workspace')))return false;
 const receipt=d.workspace({data:dataDir,ownerId});
 return receipt?.approved===true&&d.projects.equal(workspaceIdentity,d.projects.directory(receipt.workspacePath));
}
function socketFromStatus(value){
 return value?.status==='running'&&value.running===true&&value.compatible===true&&value.endpoint_compatible===true&&
  value.restart_needed!==true&&validSocket(value.socket)?value.socket:null;
}
// Probe the exact endpoint used by the runner that is about to allocate a new
// role. The caller uses the same native transport for the allocation and post-check.
async function pinWorkspaceEndpoint(input,{herdr,platform=process.platform,...options}={}){
 try{
  const d=bindingDeps(options);
  if(platform!=='win32'||!input?.task||input.task.ownerId!==input.ownerId||!TASK.test(input.task.id)||
     !d.projects.equal(input.workspaceIdentity,input.task.checkoutIdentity)||!approvedWorkspace(input,d))return null;
  const endpoint=socketFromStatus(await herdr(['status','server','--json'],{timeoutMs:2500}));
  return endpoint?Object.freeze({endpoint,taskId:input.task.id,ownership:input}):null;
 }catch{return null;}
}
async function pinWorkspaceAllocation(pin,r,{herdr,...options}={}){
 if(!pin)return null;
 try{
  const d=bindingDeps(options),scope=pin.ownership;
  if(!d.projects.equal(r.checkoutIdentity,scope.workspaceIdentity)||!['codex','opencode'].includes(r.harness)||
     ![r.workspaceId,r.tabId,r.paneId].every(hasId)||!approvedWorkspace(scope,d))return null;
  const pane=(await herdr(['pane','get',r.paneId],{timeoutMs:2500}))?.result?.pane;
  const terminalId=pane?.terminal_id;
  if(!hasId(terminalId)||r.allocationTerminalId&&r.allocationTerminalId!==terminalId||
     !paneMatches(pane,{...r,terminalId,workspaceIdentity:scope.workspaceIdentity},d))return null;
  if(!sameSocket(socketFromStatus(await herdr(['status','server','--json'],{timeoutMs:2500})),pin.endpoint))return null;
  return {schema:1,taskId:pin.taskId,endpoint:pin.endpoint,terminalId};
 }catch{return null;}
}
module.exports={TASK,hasId,validSocket,sameSocket,bindingDeps,approvedWorkspace,paneMatches,pinWorkspaceEndpoint,pinWorkspaceAllocation};
