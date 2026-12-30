'use strict';
const path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const c=require('../common.cjs'),projects=require('../project-identity.cjs'),folder=require('./folder-checkpoint.cjs');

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

function engineerPlan(config,names,existing=false){
 const engineer=config.agents.find(a=>a.role==='engineer');
 if(!config.agents.some(a=>a.role==='ceo'&&(a.harness||'codex')==='codex')||!engineer)
  throw new Error('This folder mode needs a Codex CEO and a configured Engineer.');
 if((engineer.harness||'codex')==='codex'){
  return null;
 }
 const adapter=require('../runtimes/opencode-v2-managed.cjs');
 if(!adapter.eligibleEngineer(config))
  throw new Error('The assigned OpenCode Engineer must use a reviewed local model with MCP and apps off.');
 return {role:'engineer',version:adapter.VERSION,model:engineer.model,paths:adapter.folderFiles(names,existing)};
}

function review(id,goal,newFiles){
 const session=c.readState().sessions[id],identity=assertFresh(id,session);
 if(typeof goal!=='string'||goal.trim().length<12||goal.length>12000||/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(goal))
  throw new Error('Provide a clear objective for the new files.');
 const filenames=folder.files(newFiles),editScope=engineerPlan(c.config(),filenames),checkpoint=folder.inspect(identity.path);
 if(checkpoint.dirty)throw new Error('The no-registration workflow is limited to empty folders.');
 const taskId=crypto.randomBytes(5).toString('hex'),key='folder-'+taskId;
 if(c.config().projects.some(p=>p.key===key))throw new Error('Could not allocate a unique task folder key.');
 return {id,key,taskId,identity,label:'Current folder: '+path.basename(identity.path),hookAt:session.lastHookAt,
  goal:goal.trim(),filenames,editScope,fingerprint:checkpoint.fingerprint,expires:Date.now()+120000};
}

// Grants are owner- and directory-bound; no MCP argument can invent a path or a grant.
const TRUST_SCOPE='create-in-empty-folder-v1';
function trustKey(owner,identity){
 const real=process.platform==='win32'?identity.path.toLowerCase():identity.path;
 return crypto.createHash('sha256').update(JSON.stringify([owner,real])).digest('hex');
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
async function remember(plan){
 return c.withState(state=>{
  assertFresh(plan.id,state.sessions[plan.id],plan);
  const snapshot=folder.inspect(plan.identity.path);
  if(snapshot.dirty||snapshot.fingerprint!==plan.fingerprint)
   throw new Error('The approved plain folder is no longer empty. Review before submitting.');
  const existing=savedTrust(state,plan.identity);
  if(existing)return existing.id;
  const ownerId=c.localOwnerId(),key=trustKey(ownerId,plan.identity);
  state.folderTrust??={};
  if(!Object.hasOwn(state.folderTrust,key)&&Object.keys(state.folderTrust).length>=64)
   throw new Error('The trusted-folder list is full. Forget an old folder before trusting another.');
  const trust={id:crypto.randomBytes(16).toString('hex'),identity:plan.identity,ownerId,
   scope:TRUST_SCOPE,approvedAt:c.ISO()};
  state.folderTrust[key]=trust;
  return trust.id;
 });
}
async function forget(id){
 return c.withState(state=>{
  if(require('../session-identity.cjs').reservedClientId(id))throw new Error('Use the authenticated local owner chat.');
  const owner=require('./task-history.cjs').assertCaller(id,state);
  const cwd=state.sessions[id].cwd,identity=projects.directory(cwd);
  if(!projects.samePath(identity.path,cwd))throw new Error('Open the exact folder first.');
  const key=trustKey(owner,identity),removed=Object.hasOwn(state.folderTrust||{},key);
  if(removed)delete state.folderTrust[key];
  return {folder:path.basename(identity.path),trust_removed:removed};
 });
}
async function submit(id,goal,newFiles,askOwner){
 const plan=review(id,goal,newFiles);
 plan.trustId=savedTrust(c.readState(),plan.identity)?.id;
 if(!plan.trustId){
  const content='Trust the current empty folder for MultiVision to create new files?';
  if(await askOwner(content)!==true)return {state:'not_submitted',message:'Approval was declined. Nothing was changed.'};
  if(Date.now()>plan.expires)throw new Error('Approval expired. Nothing was submitted.');
  plan.trustId=await remember(plan);
 }
 return require('../manager.cjs').requestTask({session_id:id,project_key:plan.key,goal:plan.goal,
  allow_file_edits:true,task_scope:{implementation:true,testing:false,...(plan.editScope?{opencode_edit:plan.editScope}:{})},
  task_workspace:{path:plan.identity.path,plain_folder:true,folder_fingerprint:plan.fingerprint,new_files:plan.filenames}},
  null,null,plan);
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
async function editHere(id,goal,existingFiles,askOwner,recover,listCodexModels){
 const state=c.readState(),session=state.sessions[id];
 const {identity,anchor}=assertEditable(id,session);
 if(typeof goal!=='string'||goal.trim().length<12||goal.length>12000||/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(goal))
  throw new Error('Provide a clear objective for the edits.');
 const manager=require('../manager.cjs');
 try{manager.assertCheckoutAvailable(state,id,true,identity);}
 catch(error){
  const tag=error.reservationTeam;
  if(!tag)throw error;
  const cancelled={state:'not_submitted',message:'Edit stopped. The reservation was kept.'};
  const verify=current=>{
   const caller=current.sessions[id];
   const checked=assertEditable(id,caller);
   if(caller.lastHookAt!==session.lastHookAt||!projects.equal(checked.identity,identity))
    throw new Error('The requesting session changed. Review again.');
   try{manager.assertCheckoutAvailable(current,id,true,identity);}
   catch(blocked){if(blocked.reservationTeam===tag)return;throw blocked;}
   throw new Error('The reservation changed. Retry the edit.');
  };
  const {proof}=await recover(session.ownerId,tag,undefined,verify);
  if(await askOwner('Release the previous team '+tag+' so you can use this folder? Its workers have exited. No files or panes will be removed. The edit still needs its own approval.')!==true)return cancelled;
  await recover(session.ownerId,tag,proof,verify);
  const latest=c.readState(),caller=latest.sessions[id],checked=assertEditable(id,caller);
  if(caller.lastHookAt!==session.lastHookAt||!projects.equal(checked.identity,identity)||checked.anchor?.id!==anchor?.id)
   throw new Error('The requesting session changed. Review again.');
  manager.assertCheckoutAvailable(latest,id,true,identity);
 }
 const config=c.config();
 const codexEdit=(config.agents.find(a=>a.role==='engineer')?.harness||'codex')==='codex';
 const checkpoint=folder.inspect(identity.path,{existing:true,codexEdit});
 const requested=existingFiles===undefined?null:folder.files(existingFiles,{existing:true});
 if(requested?.some(file=>!Object.hasOwn(checkpoint.manifest,file)))
  throw new Error('All requested edit targets must already exist as regular root files.');
 const filenames=folder.files(codexEdit||!requested?Object.keys(checkpoint.manifest):requested,{existing:true});
 const editScope=engineerPlan(config,filenames,true);
 if(!editScope)folder.assertCodexTargets(identity.path,checkpoint,filenames);
 if(filenames.some(file=>!Object.hasOwn(checkpoint.manifest,file)))
  throw new Error('All approved edit targets must already exist as regular root files.');
 const taskId=crypto.randomBytes(5).toString('hex'),folderProjectId=anchor?.id||taskId;
 const key='folder-'+folderProjectId;
 const plan={id,key,taskId,folderProjectId,identity,label:'Current folder: '+path.basename(identity.path),hookAt:session.lastHookAt,
  goal:goal.trim(),filenames,editScope,existing:true,fingerprint:checkpoint.fingerprint,expires:Date.now()+120000};
 plan.models=editModels(config);
 const content='Allow MultiVision to make the requested edits in this folder?\n'+identity.path+'\nThis approval is for this task only. No new files, shell commands, or tests.';
 if(await askOwner(content)!==true)return {state:'not_submitted',message:'Approval was declined. Nothing was changed.'};
 await checkModels(config,editScope,listCodexModels);
 return require('../manager.cjs').requestTask({session_id:id,project_key:key,goal:plan.goal,
  allow_file_edits:true,task_scope:{implementation:true,testing:false,...(editScope?{opencode_edit:editScope}:{})},
  task_workspace:{path:identity.path,plain_folder:true,folder_fingerprint:plan.fingerprint,existing_files:filenames}},
  null,null,plan);
}
const {soloReason,selectDirectoryTeam,directoryPlan,directoryBinding,resolveRequestedRoles}=require('./directory-team-policy.cjs');
async function workHere(id,goal,askOwner,listCodexModels,requiredRoles=[],teamId,soloId){
 const state=c.readState(),session=state.sessions[id],{identity,anchor}=assertEditable(id,session);
 if(typeof goal!=='string'||goal.trim().length<12||goal.length>12000||/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(goal))
  throw new Error('Provide a clear implementation objective.');
 const manager=require('../manager.cjs');
 let release=null;
 try{manager.assertCheckoutAvailable(state,id,true,identity);}
 catch(error){
  const tag=error.reservationTeam;if(!tag)throw error;
  const verify=current=>{
   const caller=current.sessions[id],checked=assertEditable(id,caller);
   if(caller.lastHookAt!==session.lastHookAt||!projects.equal(checked.identity,identity))
    throw new Error('The requesting directory or session changed. Review again.');
   try{manager.assertCheckoutAvailable(current,id,true,identity);}
   catch(blocked){if(blocked.reservationTeam===tag)return;throw blocked;}
   throw new Error('The previous team reservation changed. Review again.');
  };
  const recovery=require('../team-recovery.cjs'),{proof}=await recovery.recover(session.ownerId,tag,undefined,verify);
  release={tag,proof,verify,recovery};
 }
 const git=!!require('node:fs').lstatSync(path.join(identity.path,'.git'),{throwIfNoEntry:false});
 if(!git)folder.assertPlainRoot(identity.path);
 const capture=async()=>git?(await require('./task-workspace.cjs').reviewGitDirectory({identity,path:identity.path},identity)).checkpoint:require('./directory-checkpoint.cjs').inspect(identity.path);
 const config=c.config(),team=selectDirectoryTeam(state,session.ownerId,config,teamId,soloId);
 if(soloId!==undefined&&goal.trim().length>10000)throw Error('Solo work accepts up to 10,000 characters.');
 if(!Array.isArray(requiredRoles))throw Error('Required specialists must be an array.');
 const members=team?.members||require('../config/team-catalog.cjs').rosterAgents(config)
  .filter(a=>!a.directoryOnly).map(a=>({id:a.id,role:a.legacyRole,name:a.name}));
 requiredRoles=resolveRequestedRoles({...config,agents:config.agents.filter(a=>members.some(m=>m.role===a.role))},requiredRoles.map(value=>{
  if(typeof value!=='string')throw Error('Choose a valid member ID.');
  const exact=members.filter(m=>m.id===value);
  if(exact.length===1)return exact[0].role;
  if(/^[a-f0-9]{16}$/i.test(value))throw Error('This agent is not a member of the selected team.');
  const key=x=>x.toLowerCase().replace(/[-_ ]/g,'');
  const found=members.filter(m=>key(m.name)===key(value)||key(m.role)===key(value));
  if(found.length!==1)throw Error('Requested specialist is unknown or ambiguous for the selected team.');
  return found[0].role;
 }));
 const taskScope=directoryPlan(config,requiredRoles,team,{git}),profile=directoryBinding(config,requiredRoles,team,{git});
 const checkpoint=await capture();
 const taskId=crypto.randomBytes(5).toString('hex'),folderProjectId=anchor?.id||taskId;
 const key='folder-'+folderProjectId;
 const plan={id,key,taskId,folderProjectId,identity,label:'Current folder: '+path.basename(identity.path),
  hookAt:session.lastHookAt,goal:goal.trim(),directoryWork:true,...(git?{gitDirectory:true}:{}),requiredRoles:[...requiredRoles].sort(),...(team?.soloId?{soloId}:team?{teamId:team.id,...(team.coordinatorRole?{coordinatorRole:team.coordinatorRole}:{})}:{}),profile,fingerprint:checkpoint.fingerprint,expires:Date.now()+120000};
 if(await askOwner('Allow MultiVision to work in this directory?\n'+identity.path+(team?.soloId?'\nSolo editor: '+team.name+' ('+config.agents.find(a=>a.role===team.members[0].role).model+')':team?'\nTeam: '+team.name+'\nCoordinator: '+team.members.find(m=>m.id===team.coordinator)?.name+' (delegate only for this team)':'')+
  (release?'\nRelease the previous verified-exited team reservation '+release.tag+' first. No processes or files will be removed.':''))!==true)
  return {state:'not_submitted',message:'Approval was declined. Nothing was changed.'};
 if(Date.now()>plan.expires)throw new Error('Approval expired. Nothing was submitted.');
 assertEditable(id,c.readState().sessions[id],plan);
 if((await capture()).fingerprint!==plan.fingerprint)
  throw new Error('Directory changed after owner review. Nothing was submitted.');
 await checkDirectoryModels(require('../config/task-coordinator.cjs').project(config,team?.coordinatorRole),taskScope,listCodexModels,team?.soloId);
 if(release){
  if(Date.now()>plan.expires||directoryBinding(c.config(),requiredRoles,selectDirectoryTeam(c.readState(),session.ownerId,c.config(),plan.teamId,plan.soloId),{git})!==plan.profile||
     (await capture()).fingerprint!==plan.fingerprint)
   throw new Error('Directory approval changed. Nothing was submitted.');
  await release.recovery.recover(session.ownerId,release.tag,release.proof,release.verify);
 }
 return manager.requestTask({session_id:id,project_key:key,goal:plan.goal,allow_file_edits:true,task_scope:taskScope,
  task_workspace:{path:identity.path,...(git?{edit_in_place:true}:{plain_folder:true}),directory_work:true,folder_fingerprint:plan.fingerprint}},null,null,plan);
}
async function checkDirectoryModels(config,scope,listCodexModels,soloId){
 const eligible=config.agents.filter(a=>a.role==='ceo'?!soloId:!scope.excluded_roles.includes(a.role));
 const catalog=await listCodexModels({includeAccount:true,cwd:os.homedir()}).catch(()=>null);
 if(!catalog||catalog.account!=='connected'||!catalog.models.length||config.useModelOverrides&&eligible.some(a=>(a.harness||'codex')==='codex'&&!catalog.models.some(m=>m.id===a.model)))throw Error('A selected Codex model is unavailable. Refresh AI Connections. Nothing was queued.');
 const native=eligible.filter(a=>a.harness==='opencode');
 if(native.length){const local=await require('../runtimes/opencode-discovery.cjs').listManagedOpenCodeModels().catch(()=>[]);if(native.some(a=>!local.some(m=>m.id===a.model)))throw Error('A selected OpenCode model is unavailable. Nothing was queued.');}
}
function editModels(config){
 return JSON.stringify([config.useModelOverrides,...['ceo','engineer'].map(role=>config.agents.find(a=>a.role===role)?.model)]);
}
async function checkModels(config,editScope,listCodexModels){
 const catalog=await listCodexModels({includeAccount:true,cwd:os.homedir()})
  .catch(()=>null);
 if(!catalog||catalog.account!=='connected'||!catalog.models.length||
    config.useModelOverrides&&config.agents.some(a=>(a.role==='ceo'||a.role==='engineer'&&!editScope)&&!catalog.models.some(m=>m.id===a.model)))
  throw new Error('Codex account or model unavailable. Check AI Connections and the assigned models. Nothing was queued.');
 if(editScope){
  const local=await require('../runtimes/opencode-discovery.cjs').listManagedOpenCodeModels().catch(()=>[]);
  if(!local.some(m=>m.id===editScope.model))
   throw new Error('OpenCode Engineer model unavailable. Check the local provider or assign a Codex Engineer. Nothing was queued.');
 }
}
module.exports={soloReason,submit,editHere,workHere,directoryPlan,directoryBinding,selectDirectoryTeam,resolveRequestedRoles,assertFresh,assertEditable,assertTrust,engineerPlan,editModels,forget};
