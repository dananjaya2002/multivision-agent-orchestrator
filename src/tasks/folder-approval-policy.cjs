'use strict';
// Review-time and submission-time folder policy share exact owner and directory checks.
// The caller supplies the existing live configuration and project identity verification.
const path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
// Grants are owner- and directory-bound; no MCP argument can invent a path or a grant.
const TRUST_SCOPE='create-in-empty-folder-v1';
const readOnlyFingerprint=identity=>crypto.createHash('sha256').update(JSON.stringify(['directory-read-only-v1',identity.schema,identity.path,identity.device,identity.inode])).digest('hex');
function trustKey(owner,identity){
 const real=process.platform==='win32'?identity.path.toLowerCase():identity.path;
 return crypto.createHash('sha256').update(JSON.stringify([owner,real])).digest('hex');
}
function engineerPlan(config,names,existing=false){
 const engineer=config.agents.find(a=>a.role==='engineer');
 if(!config.agents.some(a=>a.role==='ceo'&&(a.harness||'codex')==='codex')||!engineer)
  throw new Error('This folder mode needs a Codex CEO and a configured Engineer.');
 if((engineer.harness||'codex')==='codex'){
  return null;
 }
 const {VERSION,eligibleEngineer}=require('../runtimes/opencode-v2-eligibility.cjs');
 const {opencodeFolderFiles:folderFiles}=require('./task-scope-syntax.cjs');
 if(!eligibleEngineer(config))
  throw new Error('The assigned OpenCode Engineer must use a reviewed local model with MCP and apps off.');
 return {role:'engineer',version:VERSION,model:engineer.model,paths:folderFiles(names,existing)};
}

function editModels(config){
 return JSON.stringify([config.useModelOverrides,...['ceo','engineer'].map(role=>config.agents.find(a=>a.role===role)?.model)]);
}
function createFolderApprovalGuards(c,projects){
function assertFresh(id,session,plan) {
 if(!session||require('../session-identity.cjs').reservedClientId(id)||session.ownerId!==c.localOwnerId()||
    session.status!=='dormant'||session.endRequestedAt||session.parentEndedAt||session.projectKey||
    session.ceo||Object.keys(session.workers||{}).length||session.tasks?.length)
  throw new Error('Open a fresh local Codex chat in the empty folder for a one-time task.');
 const identity=projects.directory(session.cwd);
 if(projects.samePath(identity.path,os.homedir())||projects.samePath(identity.path,path.parse(identity.path).root)||
    !projects.samePath(identity.path,session.cwd))
  throw new Error('Choose a dedicated, ordinary workspace folder.');
 if(plan&&(!projects.equal(identity,plan.identity)||session.lastHookAt!==plan.hookAt||
    c.config().projects.some(p=>p.key===plan.key)))
  throw new Error('The workspace changed during review. Nothing was submitted.');
 return identity;
}

function assertEditable(id,session,plan) {
 if(!session||require('../session-identity.cjs').reservedClientId(id)||session.ownerId!==c.localOwnerId()||
    !['dormant','active'].includes(session.status)||session.endRequestedAt||session.parentEndedAt)
  throw new Error('Use the active local Codex chat for this folder.');
 const identity=projects.directory(session.cwd);
 if(projects.samePath(identity.path,os.homedir())||projects.samePath(identity.path,path.parse(identity.path).root)||
    !projects.samePath(identity.path,session.cwd))
  throw new Error('Choose a dedicated, ordinary workspace folder.');
 let anchor=null;
 if(session.projectKey){
  anchor=session.tasks?.find(task=>task.oneTimeFolder===true&&task.projectKey===session.projectKey&&
   'folder-'+task.id===session.projectKey&&task.ownerId===session.ownerId);
  if(!anchor||!projects.equal(identity,projects.assertTask(anchor).identity)||!projects.equal(identity,session.projectIdentity))
   throw new Error('This conversation is bound to a different workspace.');
 }else if(session.tasks?.length||session.ceo||Object.keys(session.workers||{}).length)
  throw new Error('This folder has no verified local conversation binding.');
 if(session.tasks?.some(t=>['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(t.state))||
    Object.values(session.workers||{}).some(r=>r&&r.phase!=='exited'))
  throw new Error('Finish the current task and verify its worker exit before requesting another edit.');
 if(plan&&(!projects.equal(identity,plan.identity)||session.lastHookAt!==plan.hookAt||
    (anchor?.id||plan.taskId)!==plan.folderProjectId||c.config().projects.some(p=>p.key===plan.key)))
  throw new Error('The workspace changed during review. Nothing was submitted.');
 return {identity,anchor};
}
function savedTrust(state,identity){
 const owner=c.localOwnerId(),trust=state.folderTrust?.[trustKey(owner,identity)];
 return trust?.scope===TRUST_SCOPE&&trust.ownerId===owner&&projects.equal(trust.identity,identity)&&
  /^[a-f0-9]{32}$/.test(trust.id||'')?trust:null;
}
function assertTrust(state,plan){
 if(savedTrust(state,plan.identity)?.id!==plan.trustId||!plan.trustId)
  throw new Error('Folder trust changed during submission. Nothing was submitted.');
}
return {assertFresh,assertEditable,savedTrust,assertTrust};
}
module.exports={TRUST_SCOPE,trustKey,readOnlyFingerprint,engineerPlan,editModels,createFolderApprovalGuards};
