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
function resolveRequestedRoles(config,requested=[]){
 if(!Array.isArray(requested)||requested.length>24||requested.some(x=>typeof x!=='string'||x.length<1||x.length>64||!/^[-_a-zA-Z0-9 ]+$/.test(x)))
  throw new Error('Required specialists must be configured role names.');
 const names=config.agents.map(a=>a.role),key=x=>x.toLowerCase().replace(/[-_ ]/g,'');
 const resolved=requested.map(value=>{
  if(names.includes(value))return value;
  const matches=names.filter(name=>key(name)===key(value));
  if(matches.length!==1)throw new Error('Requested specialist is unknown or ambiguous. Configured identifiers: '+names.filter(x=>x!=='ceo').join(', '));
  return matches[0];
 });
 if(new Set(resolved).size!==resolved.length)throw new Error('Duplicate requested specialist.');
 return resolved.sort();
}
function soloReason(config,agent){
 const profiles=require('../config/capability-policy.cjs');
 if(!agent||agent.soloEnabled!==true)return 'Choose an agent explicitly enabled for solo use.';
 if(!config.useModelOverrides||!agent.model)return 'Solo work requires a pinned model.';
 if((agent.harness||'codex')!=='codex'||agent.role==='ceo'||!profiles.supportsDirectoryRuntime(agent)||
    !profiles.capabilitiesFor(agent).includes('edit'))return 'Solo directory work requires a native Codex editor.';
 return null;
}
function selectDirectoryTeam(state,owner,config,teamId,soloId){
 if(soloId!==undefined){
  if(teamId!==undefined||typeof soloId!=='string'||!/^[a-f0-9]{16}$/.test(soloId))throw Error('Choose one solo agent or one team.');
  const {rosterId}=require('../config/agent-binding.cjs');
  const matches=config.agents.filter(a=>rosterId(a.role)===soloId);
  if(matches.length!==1)throw Error('Unknown or ambiguous solo agent.');
  const agent=matches[0],reason=soloReason(config,agent);
  if(reason)throw Error(reason);
  const name=agent.displayName||agent.role;
  return {soloId,name,members:[{id:soloId,name,role:agent.role,description:agent.guidance||agent.description||agent.role}]};
 }
 const catalog=require('../config/team-catalog.cjs');
 if(teamId===undefined||teamId===null||teamId===catalog.DEFAULT_TEAM_ID){
  if(!catalog.snapshot(state,owner).defaultTeamEnabled)throw Error('Default Team is disabled. Choose an enabled saved team or solo agent.');
  return null;
 }
 if(typeof teamId!=='string'||!/^[a-f0-9]{16}$/.test(teamId))throw Error('Choose a saved team ID.');
 const snapshot=catalog.snapshot(state,owner),matches=snapshot.teams.filter(t=>t.id===teamId);
 if(matches.length!==1||matches[0].mode!=='delegating')throw Error('Choose a saved delegating team from your own team catalog.');
 const team=matches[0],agents=catalog.combined(snapshot,config),profiles=require('../config/capability-policy.cjs');
 const members=team.agents.map(id=>{
  const found=agents.filter(a=>a.id===id),plan=found[0],configured=config.agents.filter(a=>a.role===plan?.legacyRole);
  if(found.length!==1||configured.length!==1)throw Error('Every selected team member must link to an existing reviewed runtime agent.');
  const a=configured[0],caps=profiles.capabilitiesFor(a);
  if(plan.runtime!==(a.harness||'codex')||plan.model!==a.model||JSON.stringify([...plan.requiredCapabilities].sort())!==JSON.stringify([...caps].sort()))throw Error('Team member model or capabilities differ from its configured runtime agent. Review Agent Management.');
  const chosen=id===team.coordinator;
  if(chosen&&!require('../config/task-coordinator.cjs').eligible(a))throw Error('Select a supported Codex agent as coordinator.');
  if(!chosen&&caps.includes('delegate'))throw Error('The coordinating agent has no specialist assignment in this team.');
  return {id,role:chosen?'ceo':a.role,...(chosen&&a.role!=='ceo'?{sourceRole:a.role}:{}),name:plan.name,description:plan.builtIn?(a.description||a.role):plan.instructions};
 });
 if(new Set(members.map(m=>m.role)).size!==members.length)throw Error('Each configured agent may appear only once in a selected team.');
 const coordinatorRole=members.find(m=>m.id===team.coordinator)?.sourceRole;
 return {id:team.id,name:team.name,coordinator:team.coordinator,members,...(coordinatorRole?{coordinatorRole}:{})};
}
function directoryPlan(config,requiredRoles=[],team=null,{git=false}={}){
 config=require('../config/task-coordinator.cjs').project(config,team?.coordinatorRole);
 const profiles=require('../config/capability-policy.cjs');
 const allowed=agent=>team?team.members.some(m=>m.role===agent.role):agent.directoryOnly!==true;
 if(team?.soloId){
  const [agent]=config.agents.filter(allowed);
  if(team.members.length!==1||soloReason(config,agent)||require('../config/agent-binding.cjs').rosterId(agent.role)!==team.soloId||
     requiredRoles.length)throw Error('Solo work accepts only the selected editor.');
  return {implementation:true,testing:false,directory_work:true,required_roles:[agent.role],
   excluded_roles:config.agents.filter(a=>a.role!=='ceo'&&!allowed(a)).map(a=>a.role).sort()};
 }
 requiredRoles=resolveRequestedRoles({...config,agents:config.agents.filter(allowed)},requiredRoles);
 const nativeSupported=agent=>profiles.supportsDirectoryRuntime(agent)||
  !git&&require('../runtimes/opencode-v2-eligibility.cjs').eligibleDirectoryEditor(config,agent.role);
 const supported=agent=>allowed(agent)&&nativeSupported(agent);
 if(config.agents.filter(a=>supported(a)&&a.harness==='opencode').length>1)throw Error('Choose a team with at most one reviewed OpenCode directory editor for this workflow.');
 if(team&&config.agents.some(a=>allowed(a)&&!nativeSupported(a)))throw Error('A selected team member has no supported native directory workflow. Review its capabilities and runtime; no task was submitted.');
 for(const [role,capability] of [['ceo','delegate']]){
  const agent=config.agents.find(a=>a.role===role);
  if(!agent||!supported(agent)||!profiles.capabilitiesFor(agent).includes(capability))
   throw new Error('General directory work for the assigned '+role+' runtime is not verified. Select a supported native Codex assignment or wait for that runtime support; no task was submitted.');
 }
 if(!config.agents.some(a=>a.role!=='ceo'&&supported(a)&&profiles.capabilitiesFor(a).includes('edit')))throw new Error('The assigned team has no supported edit-capable agent. Nothing was submitted.');
 const checkers=config.agents.filter(a=>a.role!=='ceo'&&supported(a)&&(a.harness||'codex')==='codex'&&profiles.capabilitiesFor(a).includes('test')&&!profiles.capabilitiesFor(a).includes('edit')).map(a=>a.role).sort();
 const requestedCheckers=checkers.filter(role=>requiredRoles.includes(role));
 if(requestedCheckers.length>1)throw new Error('This workflow supports one independent verification assignment; select one required verifier.');
 const candidates=requestedCheckers.length?requestedCheckers:checkers,testing=candidates.length>0;
 if(!Array.isArray(requiredRoles)||requiredRoles.length>24||new Set(requiredRoles).size!==requiredRoles.length||
    requiredRoles.some(role=>role==='ceo'||!config.agents.some(a=>a.role===role&&supported(a))))
  throw new Error('An explicitly requested specialist is unavailable for this native directory workflow.');
 return {implementation:true,testing,directory_work:true,...(testing?{testing_optional:true,...(candidates.length>1?{testing_roles:candidates}:{testing_role:candidates[0]})}:{}),required_roles:[...requiredRoles].sort(),
  excluded_roles:config.agents.filter(a=>a.role!=='ceo'&&(!supported(a)||!testing&&profiles.capabilitiesFor(a).every(cap=>cap==='test'))).map(a=>a.role).sort()};
}
function directoryBinding(config,requiredRoles=[],team=null,{git=false}={}){
 config=require('../config/task-coordinator.cjs').project(config,team?.coordinatorRole);
 const scope=directoryPlan(config,requiredRoles,team,{git});
 return JSON.stringify({scope,filePolicy:require('../config/capability-approvals.cjs').DIRECTORY_FILE_POLICY,profiles:require('../config/capability-policy.cjs').plan(config),
  routine:require('../config/capability-approvals.cjs').plan(config),
  models:require('../config/agent-identity.cjs').directoryRoster(config,scope,team),team,git,overrides:config.useModelOverrides});
}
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
