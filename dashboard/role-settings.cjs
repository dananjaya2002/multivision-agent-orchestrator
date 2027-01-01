'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const {validManagedModel}=require('./connections/connection-models.cjs');
const {isProtectedMcpServer,selectedProtectedMcp}=require('../src/config/owner-mcp.cjs');

const EFFORTS = ['low','medium','high','xhigh'];
const active = new Set(['queued','starting','running','awaiting_report','awaiting_owner_approval']);
const version = bytes => createHash('sha256').update(bytes).digest('hex');
const failure = (status,message) => Object.assign(new Error(message),{status});
function exactFile(file) {
  if (!fs.lstatSync(file).isFile() || path.resolve(fs.realpathSync(file)).toLowerCase() !== path.resolve(file).toLowerCase())
    throw failure(409,'The dashboard requires a regular private organization.json file.');
}
function revision(file) {
  exactFile(file);
  return version(fs.readFileSync(file));
}
function apply(file, body, {models=[], openCodeModels=[], state, inventory}) {
  const keys = ['role','model','effort','revision'];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key=>!keys.includes(key) && !['selectedMcpServers','mcpOverrides','permissionProfile','capabilities'].includes(key)) || !keys.every(key=>typeof body[key]==='string') ||
      !/^[a-z][a-z0-9_-]{0,23}$/.test(body.role) ||
      !(/^[A-Za-z0-9._-]{1,160}$/.test(body.model)||validManagedModel(body.model)) ||
      !EFFORTS.includes(body.effort) || !/^[a-f0-9]{64}$/.test(body.revision))
    throw failure(400,'Provide one role, a valid model ID and effort, and the reviewed version.');
  const selected=body.selectedMcpServers;
  if (Object.hasOwn(body,'selectedMcpServers') && (!Array.isArray(selected) || selected.length>256 ||
      selected.some(name=>typeof name!=='string' || !/^[A-Za-z0-9_-]{1,160}$/.test(name) || isProtectedMcpServer(name)) ||
      new Set(selected).size!==selected.length)) throw failure(400,'Select valid MCP servers from the refreshed list.');
  exactFile(file);
  const before = fs.readFileSync(file);
  if (version(before) !== body.revision) throw failure(409,'The organization file changed. Reload Agent Management and review the change again.');
  const config = JSON.parse(before.toString('utf8'));
  const roles = config.agents.filter(role=>role.role===body.role);
  const role=roles[0],harness=role?.harness||'codex';
  if(selectedProtectedMcp(role?.mcpServers))throw failure(409,'This role has a protected MultiVision assignment. Use the owner configuration to review it.');
  if(roles.length!==1||config.useModelOverrides!==true)
    throw failure(409,'This role must have model overrides enabled.');
  if(harness==='opencode'){
    const pilot=require('../src/runtimes/opencode-v2-managed.cjs');
    if(!(pilot.eligibleReadRoles(config).includes(role.role)||pilot.eligibleDirectoryEditor(config,role.role)||require('../src/runtimes/runtime-policy.cjs').configuredOpenCodeCoordinator(role))||
       role.opencodeReviewed!==true||role.appsEnabled!==false||Object.values(role.mcpServers||{}).some(Boolean))
      throw failure(409,'Only reviewed OpenCode roles support model changes.');
    if(!validManagedModel(body.model)||body.effort!==role.effort||['permissionProfile','selectedMcpServers','mcpOverrides','capabilities'].some(key=>Object.hasOwn(body,key)))
      throw failure(400,'Only the model can be changed for this OpenCode role.');
    if(!openCodeModels.some(entry=>entry.id===body.model))
      throw failure(422,'That OpenCode model is not currently available for managed reads. Refresh AI Connections.');
  }else{
    if(harness!=='codex')throw failure(409,'The role runtime does not support model changes.');
    const entry=models.find(model=>model.id===body.model);
    if (!entry?.efforts?.includes(body.effort))
      throw failure(422,'Codex did not report that model and effort combination. Refresh the model menu and choose a supported pair.');
  }
  const current=state();
  if (!current?.sessions || Object.values(current.sessions).some(session=>session.tasks?.some(task=>active.has(task.state))))
    throw failure(409,'Finish or resolve active Herdr tasks before applying role settings.');
  let profileChanged=false;
  if(Object.hasOwn(body,'permissionProfile')){
    const profiles=require('../src/config/capability-policy.cjs');
    try {
      const profile=profiles.resolve({...role,permissionProfile:body.permissionProfile});
      if(profile!==profiles.resolve(role)){role.permissionProfile=profile;profileChanged=true;}
    }catch(error){throw failure(422,error.message);}
  }
  if(Object.hasOwn(body,'capabilities')){
    const profiles=require('../src/config/capability-policy.cjs');
    try{
      if(!Array.isArray(body.capabilities)||!body.capabilities.length)throw Error('Select at least one supported capability.');
      const next=profiles.capabilitiesFor({...role,capabilities:body.capabilities});
      const prior=profiles.capabilitiesFor(role);
      if(JSON.stringify(next)!==JSON.stringify(prior)){
        if(next.length===1&&next[0]===profiles.capabilitiesFor({...role,capabilities:undefined})[0])delete role.capabilities;
        else role.capabilities=next;
        profileChanged=true;
      }
    }catch(error){throw failure(422,error.message);}
  }
  try{require('../src/config/capability-policy.cjs').capabilitiesFor(role);}catch(error){throw failure(422,error.message);}
  const scopedMcp=require('../src/config/mcp-tool-policy.cjs').validateSelection(role);
  if(scopedMcp&&(Object.hasOwn(body,'mcpOverrides')||selected&&
     JSON.stringify([...selected].sort())!==JSON.stringify(Object.keys(role.mcpServers).filter(name=>role.mcpServers[name]===true).sort())))
    throw failure(409,'Review changes to this agent’s scoped MCP tools separately.');
  let mcpChanged=false;
  if(Object.hasOwn(body,'mcpOverrides')){
    const overrides=body.mcpOverrides;
    if(selected||!overrides||typeof overrides!=='object'||Array.isArray(overrides)||Object.keys(overrides).length>256||
       Object.entries(overrides).some(([name,value])=>!(/^[A-Za-z0-9_-]{1,160}$/.test(name))||isProtectedMcpServer(name)||typeof value!=='boolean'))
      throw failure(400,'Provide a valid set of non-protected MCP overrides.');
    if(role.mcpSelectionOnly===true)throw failure(409,'Legacy MCP selection requires explicit migration in the owner configuration.');
    if(!Array.isArray(inventory))throw failure(503,'Could not verify the Codex MCP inventory. No settings were changed.');
    const names=new Set(inventory.map(server=>server.name));
    if(Object.keys(overrides).some(name=>!names.has(name)))throw failure(409,'An MCP server is no longer registered. Refresh and review the draft.');
    const prior=role.mcpServers||{};
    const next={...Object.fromEntries(Object.entries(prior).filter(([name])=>isProtectedMcpServer(name)||!names.has(name))),...overrides};
    mcpChanged=Object.keys(next).length!==Object.keys(prior).length||Object.entries(next).some(([name,value])=>!Object.hasOwn(prior,name)||prior[name]!==value);
    if(mcpChanged)role.mcpServers=next;
  }
  if (selected && !scopedMcp) {
    if (!Array.isArray(inventory)) throw failure(503,'Could not verify the Codex MCP list. No settings were changed.');
    if (selectedProtectedMcp(role.mcpServers)) throw failure(409,'This role has a protected MultiVision assignment. Use the owner configuration to review it.');
    const names=new Set(inventory.map(server=>server.name));
    if (selected.some(name=>!names.has(name))) throw failure(409,'The Codex MCP list changed. Refresh it, save the draft, and review again.');
    const retained=Object.fromEntries(Object.entries(role.mcpServers||{}).filter(([name,value])=>isProtectedMcpServer(name)&&value===false));
      const prior=role.mcpServers||{},next={...retained,...Object.fromEntries([...selected].sort().map(name=>[name,true]))};
    mcpChanged=role.mcpSelectionOnly!==true||Object.keys(prior).length!==Object.keys(next).length||Object.entries(next).some(([name,value])=>prior[name]!==value);
    role.mcpSelectionOnly=true;
    role.mcpServers=next;
  }
  if (!mcpChanged && !profileChanged && role.model===body.model && role.effort===body.effort) return { changed:false, revision:body.revision };
  role.model=body.model;
  role.effort=body.effort;
  return persist(file,before,body.revision,config);
}
function persist(file,before,reviewedRevision,config){
  const raw=before.toString('utf8'), nl=raw.includes('\r\n')?'\r\n':'\n';
  const indent=/\n( +)"/.exec(raw)?.[1]?.length||2;
  const output=Buffer.from(JSON.stringify(config,null,indent).replaceAll('\n',nl)+nl,'utf8');
  const id=randomUUID(), backup=file+'.backup-'+id, tmp=file+'.backup-'+id+'.tmp';
  try {
    fs.writeFileSync(tmp,output,{flag:'wx',mode:0o600,flush:true});
    if (revision(file)!==reviewedRevision) throw failure(409,'The organization file changed while preparing the update. Reload and review.');
    fs.writeFileSync(backup,before,{flag:'wx',mode:0o600,flush:true});
    if (revision(file)!==reviewedRevision) throw failure(409,'The organization file changed while preparing the update. Reload and review.');
    fs.renameSync(tmp,file);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
  return { changed:true, revision:version(output) };
}
function readMcpToolTarget(file,{role:roleId,revision:expected,server},state){
 const policy=require('../src/config/mcp-tool-policy.cjs'),profiles=require('../src/config/capability-policy.cjs');
 if(typeof roleId!=='string'||!/^[a-z][a-z0-9_-]{0,23}$/.test(roleId)||!/^[a-f0-9]{64}$/.test(expected||'')||!policy.validServer(server))
  throw failure(400,'Choose one configured agent, server and current settings revision.');
 exactFile(file);const before=fs.readFileSync(file);
 if(version(before)!==expected)throw failure(409,'Agent settings changed. Refresh and review again.');
 const cfg=JSON.parse(before.toString('utf8')),matches=(cfg.agents||[]).filter(a=>a.role===roleId),role=matches[0];
 if(matches.length!==1||cfg.useModelOverrides!==true||(role.harness||'codex')!=='codex'||role.appsEnabled!==false||
    !profiles.supportsDirectoryRuntime(role)||profiles.capabilitiesFor(role).includes('delegate')||
    role.ceoBrokerMcp===true||role.ceoBrokerRoutineApprovals===true||role.mcpSelectionOnly!==true)
  throw failure(409,'Choose a supported non-delegating Codex agent with apps disabled and exact MCP server selection.');
 const current=policy.validateSelection(role);
 if(selectedProtectedMcp(role.mcpServers)||Object.entries(role.mcpServers||{}).some(([name,enabled])=>enabled===true&&name!==server&&name!==current?.server))
  throw failure(409,'Disable other ordinary MCP servers before reviewing the first scoped tools.');
 if(!state?.sessions||Object.values(state.sessions).some(s=>s.tasks?.some(t=>active.has(t.state))||
    s.workers?.[roleId]&&s.workers[roleId].phase!=='exited'))
  throw failure(409,'Finish active tasks and release this agent before reviewing its scoped MCP tools.');
 return {before,cfg,role,revision:expected,profileIdentity:profiles.identity(role)};
}
// Only a trusted, freshly verified review may call this path. The ordinary
// role settings writer does not accept arbitrary transport or tool bindings.
function applyMcpToolSelection(file,{role:roleId,revision:expected,selection},state){
 const {before,cfg,role}=readMcpToolTarget(file,{role:roleId,revision:expected,server:selection?.server},state);
 const retained=Object.fromEntries(Object.entries(role.mcpServers||{}).filter(([name,value])=>isProtectedMcpServer(name)&&value===false));
 role.mcpServers={...retained,...(selection.profile?.tools?.length?{[selection.server]:true}:{})};
 role.mcpSelectionOnly=true;
 role.mcpToolSelection=selection;
 role.mcpToolSelection=require('../src/config/mcp-tool-policy.cjs').validateSelection(role);
 return persist(file,before,expected,cfg);
}
function capacityView(cfg,revision,state,canChange){
 const policy=require('../src/config/specialist-capacity.cjs');
 const limit=policy.configuredLimit(cfg);
 if(!state?.sessions)throw failure(409,'Cannot verify the current owner state.');
 const reserved=require('../src/tasks/task-reservations.cjs').occupiedKeys(state).size;
 return {limit,min:policy.MIN_SPECIALISTS,max:policy.MAX_SPECIALISTS,reserved,canChange:canChange===true,revision};
}
function specialistCapacityStatus(file,state,canChange){
 exactFile(file);const before=fs.readFileSync(file),cfg=JSON.parse(before.toString('utf8'));
 return capacityView(cfg,version(before),state,canChange);
}
function applySpecialistCapacity(file,body,state){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='limit,revision'||
    !/^[a-f0-9]{64}$/.test(body.revision||''))throw failure(400,'Review the maximum active specialist limit.');
 exactFile(file);const before=fs.readFileSync(file);
 if(version(before)!==body.revision)throw failure(409,'Specialist capacity changed. Refresh and review again.');
 const cfg=JSON.parse(before.toString('utf8')),policy=require('../src/config/specialist-capacity.cjs');
 let limit;try{limit=policy.validateLimit(body.limit);}catch(error){throw failure(422,error.message);}
 const current=capacityView(cfg,body.revision,state,true);
 if(current.limit===limit)return {...current,changed:false};
 // Called under the same state lock that reserves specialist allocations.
 // Only the owner capacity setting changes; existing tasks keep reservations,
 // models, native approval profiles and pinned agent identities.
 cfg.maxActiveSpecialists=limit;
 const result=persist(file,before,body.revision,cfg);
 return {...capacityView(cfg,result.revision,state,true),changed:true};
}
function idleTimeoutView(cfg,revision,canChange){
 const policy=require('../src/config/idle-worker-timeout.cjs');
 return {idleMinutes:policy.configuredMinutes(cfg),min:policy.MIN_IDLE_MINUTES,max:policy.MAX_IDLE_MINUTES,canChange:canChange===true,revision};
}
function idleTimeoutStatus(file,canChange){
 exactFile(file);const before=fs.readFileSync(file);return idleTimeoutView(JSON.parse(before.toString('utf8')),version(before),canChange);
}
function applyIdleTimeout(file,body,state){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='idleMinutes,revision'||
    !/^[a-f0-9]{64}$/.test(body.revision||''))throw failure(400,'Review the idle cleanup time.');
 exactFile(file);const before=fs.readFileSync(file);
 if(version(before)!==body.revision)throw failure(409,'Settings changed. Refresh and review again.');
 const cfg=JSON.parse(before.toString('utf8')),policy=require('../src/config/idle-worker-timeout.cjs');
 let idleMinutes;try{idleMinutes=policy.validateMinutes(body.idleMinutes);}catch(error){throw failure(422,error.message);}
 if(!state?.sessions)throw failure(409,'Cannot verify the current owner state.');
 const current=idleTimeoutView(cfg,body.revision,true);
 if(current.idleMinutes===idleMinutes)return {...current,changed:false};
 // Save only the setting under the owner state lock; never run a cleanup here.
 cfg.idleWorkerMinutes=idleMinutes;const result=persist(file,before,body.revision,cfg);
 return {...idleTimeoutView(cfg,result.revision,true),changed:true};
}
function capabilityApprovalStatus(file,canChange){
 exactFile(file);const before=fs.readFileSync(file),cfg=JSON.parse(before.toString('utf8'));
 return require('../src/config/capability-approvals.cjs').view(cfg,{revision:version(before),canChange});
}
function applyCapabilityApprovals(file,body,state){
 if(!body||typeof body!=='object'||Array.isArray(body)||!['enabledChecks,profiles,revision','enabledChecks,profiles,reviewScopedWorkflow,revision'].includes(Object.keys(body).sort().join(','))||(Object.hasOwn(body,'reviewScopedWorkflow')&&body.reviewScopedWorkflow!==true)||!(/^[a-f0-9]{64}$/.test(body.revision||'')))throw failure(400,'Review the complete Routine approval preferences.');
 exactFile(file);const before=fs.readFileSync(file);if(version(before)!==body.revision)throw failure(409,'Approval settings changed. Refresh and review again.');
 const cfg=JSON.parse(before.toString('utf8')),policy=require('../src/config/capability-approvals.cjs');let next;
 try{
  const previous=policy.settings(cfg);
  if(body.reviewScopedWorkflow===true&&body.profiles?.delegate!==true)throw Error('Enable routine coordination before granting scoped workflow review.');
  const schema=previous.schema===2||body.reviewScopedWorkflow===true||!previous.profiles.delegate&&body.profiles?.delegate===true?2:1;
  next=policy.validate({schema,profiles:body.profiles,enabledChecks:body.enabledChecks});
 }catch(error){throw failure(422,error.message);}
 if(!state?.sessions)throw failure(409,'Cannot verify the current owner state.');
 if(Object.hasOwn(cfg,'capabilityApprovals')&&JSON.stringify(policy.settings(cfg))===JSON.stringify(next))return {...policy.view(cfg,{revision:body.revision,canChange:true}),changed:false};
 // Save a future-launch policy only. Running and accepted tasks retain their pinned plans.
 cfg.capabilityApprovals=next;const result=persist(file,before,body.revision,cfg);
 return {...policy.view(cfg,{revision:result.revision,canChange:true}),changed:true};
}
function readCeoBrokerSettings(file){
 exactFile(file);
 const before=fs.readFileSync(file),config=JSON.parse(before.toString('utf8'));
 const roles=Array.isArray(config.agents)?config.agents.filter(a=>a.role==='ceo'):[];
 const ceo=roles.length===1&&config.useModelOverrides===true&&(roles[0].harness||'codex')==='codex'?roles[0]:null;
 return {before,config,ceo,revision:version(before)};
}
function ceoBrokerApprovalStatus(file,canChange){
 const reviewed=readCeoBrokerSettings(file);
 if(!reviewed.ceo)return null;
 return {enabled:require('../src/config/capability-approvals.cjs').settings(reviewed.config).profiles.delegate,canChange:canChange===true,
  revision:canChange===true?reviewed.revision:null};
}
function applyCeoBrokerApprovals(file,body,state){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='enabled,revision'||
    typeof body.enabled!=='boolean'||typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision))
  throw failure(400,'Choose whether to skip routine CEO prompts and review the current setting.');
 const reviewed=readCeoBrokerSettings(file);
 if(!reviewed.ceo||reviewed.revision!==body.revision)
  throw failure(409,'CEO settings changed. Refresh Task Workflow and review again.');
 if(Object.hasOwn(reviewed.config,'capabilityApprovals')){
  const policy=require('../src/config/capability-approvals.cjs'),current=policy.settings(reviewed.config),result=applyCapabilityApprovals(file,{revision:body.revision,profiles:{...current.profiles,delegate:body.enabled},enabledChecks:current.enabledChecks},state);
  return {changed:result.changed,enabled:result.profiles.delegate,revision:result.revision};
 }
 if(!state?.sessions||Object.values(state.sessions).some(s=>s.tasks?.some(t=>active.has(t.state))))
  throw failure(409,'Finish active tasks before changing CEO broker approvals.');
 if((reviewed.ceo.ceoBrokerRoutineApprovals===true)===body.enabled)
  return {changed:false,enabled:body.enabled,revision:reviewed.revision};
 if(body.enabled)reviewed.ceo.ceoBrokerRoutineApprovals=true;
 else delete reviewed.ceo.ceoBrokerRoutineApprovals;
 return {...persist(file,reviewed.before,reviewed.revision,reviewed.config),enabled:body.enabled};
}
const canApply=(ownerOptIn,session)=>ownerOptIn===true&&session?.clientProfile?.access==='edit';
const snapshotFields=['harness','appsEnabled','mcpServers','mcpSelectionOnly','permissionProfile','capability','capabilities','effort','ceoBrokerMcp','ceoBrokerRoutineApprovals'];
const profiles=require('../src/config/capability-policy.cjs');
const isCap=(a,cap)=>!!a&&profiles.capabilitiesFor(a).includes(cap)&&profiles.supportsLegacyLane(a);
function codexSettings(role){
 return Object.fromEntries(snapshotFields.filter(k=>Object.hasOwn(role,k)).map(k=>[k,structuredClone(role[k])]));
}
function canUseLocalEngineer(config){
 const eng=config.agents.find(a=>a.role==='engineer'),ceo=config.agents.find(a=>a.role==='ceo');
 return !!eng&&!!ceo&&(ceo.harness||'codex')==='codex'&&(eng.harness||'codex')==='codex'&&
  profiles.resolve(eng)==='engineer'&&JSON.stringify(profiles.capabilitiesFor(eng))==='["edit"]';
}
function canUseLocalEditor(config,role){return !!role&&!Object.hasOwn(role,'mcpToolSelection')&&(role.harness||'codex')==='codex'&&profiles.supportsDirectoryRuntime(role)&&profiles.capabilitiesFor(role).includes('edit')&&profiles.capabilitiesFor(role).every(cap=>['read','edit'].includes(cap))&&config.agents.some(a=>a.role==='ceo'&&(a.harness||'codex')==='codex');}
function canUseLocalReader(config,role){
 return !!role&&!Object.hasOwn(role,'mcpToolSelection')&&isCap(role,'read')&&profiles.resolve(role)==='note-taker'&&profiles.capabilitiesFor(role).length===1&&(role.harness||'codex')==='codex'&&config.agents.some(a=>isCap(a,'delegate')&&(a.harness||'codex')==='codex')&&role.ceoBrokerMcp!==true;
}
function hasCodexReader(config){return config.agents.some(a=>isCap(a,'read')&&(a.harness||'codex')==='codex');}
function canUseLocalCoordinator(config,role){return isCap(role,'delegate')&&(role.harness||'codex')==='codex'&&hasCodexReader(config)&&profiles.supportsRuntimeCapability(role,'opencode');}
function savedCodexCompatible(role,saved){try{const restored={...role};for(const field of snapshotFields)delete restored[field];Object.assign(restored,saved,{harness:'codex'});return profiles.supportsDirectoryRuntime(restored)||profiles.supportsRuntimeCapability(restored,'codex');}catch{return false;}}
function canRestoreCodex(role){
 const a=role?.dashboardCodexSettings;
 return !!role&&(profiles.supportsRuntimeCapability(role,'opencode')||profiles.supportsOpenCodeDirectoryEdit(role))&&role.harness==='opencode'&&a&&typeof a==='object'&&!Array.isArray(a)&&
  Object.keys(a).every(k=>snapshotFields.includes(k))&&EFFORTS.includes(a.effort)&&
  (!Object.hasOwn(a,'harness')||a.harness==='codex')&&
  savedCodexCompatible(role,a)&&
  ['appsEnabled','mcpSelectionOnly','ceoBrokerMcp','ceoBrokerRoutineApprovals'].every(k=>!Object.hasOwn(a,k)||typeof a[k]==='boolean')&&
  (isCap(role,'delegate')||!a.ceoBrokerMcp&&!a.ceoBrokerRoutineApprovals)&&
  (!Object.hasOwn(a,'mcpServers')||!!a.mcpServers&&typeof a.mcpServers==='object'&&!Array.isArray(a.mcpServers)&&
   Object.entries(a.mcpServers).every(([key,value])=>/^[a-zA-Z0-9_-]+$/.test(key)&&typeof value==='boolean'&&!(value===true&&isProtectedMcpServer(key))))&&
  (a.mcpSelectionOnly!==true||a.mcpServers&&Object.entries(a.mcpServers).every(([key,value])=>value===true&&!isProtectedMcpServer(key)||value===false&&isProtectedMcpServer(key)));
}
function validGuidance(value){
 return typeof value==='string'&&value.length<=1600&&!/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/.test(value)&&!/[\r](?!\n)/.test(value);
}
const normalizeGuidance=value=>value.replaceAll('\r\n','\n').trim();
function configureNewAgent(config,agent,options){
 const fail=message=>{throw failure(422,message);};
 if(!options||Object.keys(options).sort().join(',')!=='capabilities,guidance,name,profile,solo'||
    typeof options.name!=='string'||!/^[-a-zA-Z0-9_ ][-a-zA-Z0-9_ ]{0,59}$/.test(options.name)||!options.name.trim()||
    !validGuidance(options.guidance)||
    typeof options.solo!=='boolean'||!Array.isArray(options.capabilities))fail('Review the agent name, instructions and permissions.');
 const {name,guidance,capabilities,profile,solo}=options;
 if(config.agents.some(a=>a!==agent&&[a.role,a.displayName,a.name].some(x=>x&&x.toLowerCase()===name.trim().toLowerCase())))
  fail('Choose a unique agent name.');
 if(!capabilities.length||new Set(capabilities).size!==capabilities.length||capabilities.some(x=>!['read','edit','test'].includes(x)))
  fail('Choose supported specialist capabilities. Delegation is reserved for the coordinator.');
 const local=agent.harness==='opencode';
 if(local&&(capabilities.length!==1||capabilities[0]!=='read'))fail('New OpenCode agents support verified reads only.');
 const expected=capabilities.includes('edit')?'engineer':capabilities.includes('test')?'qa':'note-taker';
 if(profile!==expected)fail('Review the permission profile for these capabilities.');
 Object.assign(agent,{displayName:name.trim(),guidance:normalizeGuidance(guidance),directoryOnly:true,soloEnabled:solo});
 if(!local)Object.assign(agent,{permissionProfile:profile,capability:({engineer:'edit',qa:'test','note-taker':'read'})[profile],
  capabilities,instructions:profile==='note-taker'?'notetaker.md':profile+'.md'});
 profiles.capabilitiesFor(agent);
 if(solo){
  const reason=require('../src/tasks/directory-team-policy.cjs').soloReason(config,agent);
  if(reason)fail(reason);
 }
}
function applyRoster(file,body,{models=[],openCodeModels=[],state}){
 const creating=['add','add-local'].includes(body?.action)&&Object.hasOwn(body,'agentOptions');
 if(!body||typeof body!=='object'||Array.isArray(body)||!['add','add-local','remove','set-solo','set-guidance','use-local','use-codex'].includes(body.action)||
    Object.keys(body).sort().join(',')!==(body.action==='set-guidance'?'action,guidance,revision,role':body.action==='set-solo'?'action,enabled,revision,role':body.action==='remove'?'action,revision,role':creating?'action,agentOptions,model,revision,role':'action,model,revision,role')||
    typeof body.role!=='string'||!/^[a-z][a-z0-9_-]{0,23}$/.test(body.role)||
    Object.hasOwn(Object.prototype,body.role)||body.role==='prototype'||
    typeof body.revision!=='string'||!/^[a-f0-9]{64}$/.test(body.revision))
  throw failure(400,'Choose a valid agent and review the change.');
 if(body.action==='remove'&&body.role==='ceo')throw failure(403,'The CEO is required and cannot be removed.');
 exactFile(file);
 const before=fs.readFileSync(file);
 if(version(before)!==body.revision)throw failure(409,'Agent settings changed. Reload and review again.');
 const config=JSON.parse(before.toString('utf8'));
 if(config.useModelOverrides!==true||!Array.isArray(config.agents)||config.agents.filter(a=>a.role==='ceo').length!==1)
  throw failure(409,'A normal private configuration with exactly one CEO is required.');
 const current=state();
 if(!current?.sessions||Object.values(current.sessions).some(s=>
  s.tasks?.some(t=>active.has(t.state))||(!['add','add-local'].includes(body.action)&&(body.role==='ceo'?s.ceo:s.workers?.[body.role])&&(body.role==='ceo'?s.ceo:s.workers[body.role]).phase!=='exited')))
  throw failure(409,body.action==='set-guidance'?'Finish active tasks and release this agent before saving its custom instructions.':'Finish active tasks or release this agent before changing the team.');
 const role=config.agents.find(a=>a.role===body.role);
 if(role&&Object.hasOwn(role,'mcpToolSelection')&&['use-local','use-codex'].includes(body.action))
  throw failure(409,'This agent has an explicit MCP tool scope. Runtime reassignment is not supported for scoped agents.');
 if(body.action==='set-guidance'){
  if(!role||config.agents.filter(a=>a.role===body.role).length!==1)throw failure(404,'This agent is no longer on the team.');
  if(!validGuidance(body.guidance))throw failure(422,'Custom instructions must be text of at most 1,600 characters.');
  const guidance=normalizeGuidance(body.guidance);
  if((role.guidance||'')===guidance)return {changed:false,revision:body.revision};
  if(guidance)role.guidance=guidance;
  else delete role.guidance;
  return persist(file,before,body.revision,config);
 }
 if(body.action==='set-solo'){
  if(!role||typeof body.enabled!=='boolean'||role.role==='ceo')throw failure(400,'Choose a configured specialist.');
  role.soloEnabled=body.enabled;
  if(body.enabled){
   const reason=require('../src/tasks/directory-team-policy.cjs').soloReason(config,role);
   if(reason)throw failure(400,reason);
  }
 }else if(body.action==='remove'){
  if(!role)throw failure(404,'This agent is no longer on the team.');
  if(role.directoryOnly!==true)throw failure(403,'Default Team agents cannot be removed. Disable the Default Team instead.');
  config.agents=config.agents.filter(a=>a!==role);
 }else if(body.action==='add-local'){
  if(role||config.agents.length>=24||['ceo','engineer','qa'].includes(body.role))throw failure(409,'Choose a distinct read-only agent name.');
  if(!canUseLocalReader(config,{role:body.role,capability:'read',harness:'codex'})||!validManagedModel(body.model)||!openCodeModels.some(m=>m.id===body.model))throw failure(422,'Choose a current verified OpenCode read model.');
  config.agents.push({role:body.role,capability:'read',harness:'opencode',model:body.model,effort:'low',instructions:'notetaker.md',appsEnabled:false,opencodeReviewed:true,mcpServers:{},dashboardCodexSettings:{harness:'codex',effort:'low',appsEnabled:false,mcpServers:{},mcpSelectionOnly:true}});
 }else if(body.action==='use-local'){
  const localEditor=canUseLocalEditor(config,role);
  if(!(localEditor||isCap(role,'delegate')&&canUseLocalCoordinator(config,role)||canUseLocalReader(config,role)))throw failure(409,'This agent does not have a supported OpenCode production workflow.');
  if(typeof body.model!=='string'||!validManagedModel(body.model)||!openCodeModels.some(m=>m.id===body.model))
   throw failure(422,'That local model is not ready. Refresh AI Connections.');
  role.dashboardCodexSettings=codexSettings(role);
  delete role.permissionProfile;delete role.mcpSelectionOnly;
  if(localEditor&&role.role!=='engineer')role.capability='edit';
  Object.assign(role,{harness:'opencode',model:body.model,appsEnabled:false,opencodeReviewed:true,mcpServers:{}});
  if(isCap(role,'delegate')){delete role.ceoBrokerRoutineApprovals;role.ceoBrokerMcp=true;}
 }else{
  const entry=typeof body.model==='string'&&/^[A-Za-z0-9._-]{1,160}$/.test(body.model)&&models.find(m=>m.id===body.model);
  const efforts=EFFORTS.filter(e=>entry?.efforts?.includes(e));
  if(!efforts.length)throw failure(422,'Choose an available model from AI Connections.');
  if(body.action==='add'){
   if(role)throw failure(409,'An agent with that name already exists.');
   if(config.agents.length>=24)throw failure(409,'The team is at its 24-agent limit.');
   const instructions=({engineer:'engineer.md',qa:'qa.md'})[body.role]||
    (['cto','security','devops'].includes(body.role)?body.role+'.md':'notetaker.md');
   config.agents.push({role:body.role,harness:'codex',model:body.model,effort:efforts[0],instructions,
    appsEnabled:false,mcpServers:{},mcpSelectionOnly:true});
  }else{
   if(!canRestoreCodex(role))throw failure(409,'This agent does not have a saved Codex assignment.');
   const previous=codexSettings(role.dashboardCodexSettings);
   for(const key of snapshotFields)delete role[key];
   Object.assign(role,previous,{model:body.model,effort:efforts.includes(previous.effort)?previous.effort:efforts[0]});
   delete role.opencodeReviewed;delete role.dashboardCodexSettings;
  }
 }
 if(creating)configureNewAgent(config,config.agents.at(-1),body.agentOptions);
 return persist(file,before,body.revision,config);
}
function verifiedReadBatch(state,owner,connection,model){
 return require('./connections/compatibility-batch.cjs').passedCapabilities(state,owner,connection)[model]?.includes('read')===true;
}
function verifiedDelegateLane(state,owner,connection,model){
 const checks=require('./connections/capability-compatibility.cjs'),runtimeFingerprint=connection.capabilityBindings?.[model];
 if(!owner||!(/^[a-f0-9]{64}$/.test(runtimeFingerprint||'')))return false;
 const target=checks.targetCapability({runtime:'opencode',model,capability:'delegate',executionPath:'managed-coordinator',runtimeFingerprint});
 if(!target)return false;
 const receipt=checks.lookupCapabilityEvidence(state||{},owner,target),finished=Date.parse(receipt?.latest?.finishedAt);
 return receipt?.latest?.result==='passed'&&receipt.lastPass?.taskId===receipt.latest.taskId&&receipt.lastPass.finishedAt===receipt.latest.finishedAt&&Number.isFinite(finished)&&finished<=Date.now()&&Date.now()-finished<=86400000;
}
function modelAvailability(config,connection,{state,owner}={}){
 let roles=[],models=[],canCreateAgent=false,modelsByRole=Object.create(null),creationModels=[];
 if(connection.id==='codex'&&connection.readiness==='ready'){
  roles=config.agents.filter(a=>(a.harness||'codex')==='codex'&&(profiles.supportsRuntimeCapability(a,'codex')||profiles.supportsDirectoryRuntime(a))||canRestoreCodex(a)).map(a=>a.role);
  models=(connection.models||[]).filter(m=>typeof m.id==='string'&&/^[A-Za-z0-9._-]{1,160}$/.test(m.id)&&
   Array.isArray(m.efforts)&&EFFORTS.some(e=>m.efforts.includes(e)));
  canCreateAgent=models.length>0;
 }else if(connection.id==='opencode'&&['managed_v2_role_needed','managed_v2_read_ready','managed_v2_edit_ready'].includes(connection.readiness)){
  const pilot=require('../src/runtimes/opencode-v2-managed.cjs');
  const offered=(connection.pilotModels||[]).filter(m=>validManagedModel(m.id));
  const established=pilot.eligibleReadRoles(config).filter(id=>{const a=config.agents.find(x=>x.role===id);return a.opencodeReviewed===true&&a.appsEnabled===false&&!Object.values(a.mcpServers||{}).some(Boolean);});
  if(pilot.eligibleEngineer(config)||canUseLocalEngineer(config))established.push('engineer');
  const verified=offered.filter(m=>verifiedReadBatch(state,owner,connection,m.id));
  const verifiedEditors=offered.filter(m=>require('./connections/compatibility-batch.cjs').passedCapabilities(state,owner,connection)[m.id]?.includes('edit')===true);
  const delegates=offered.filter(m=>verifiedDelegateLane(state,owner,connection,m.id));
  if(canUseLocalReader(config,{role:'new-reader',capability:'read',harness:'codex'})){creationModels=verified;canCreateAgent=verified.length>0;}
  for(const a of config.agents){
   if(established.includes(a.role))modelsByRole[a.role]=offered;
   else if((pilot.eligibleDirectoryEditor(config,a.role)||canUseLocalEditor(config,a))&&verifiedEditors.length)modelsByRole[a.role]=verifiedEditors;
   else if(canUseLocalReader(config,a)&&verified.length)modelsByRole[a.role]=verified;
   else if((canUseLocalCoordinator(config,a)||require('../src/runtimes/runtime-policy.cjs').configuredOpenCodeCoordinator(a)&&hasCodexReader(config))&&delegates.length)modelsByRole[a.role]=delegates;
  }
  roles=Object.keys(modelsByRole).filter(id=>modelsByRole[id].length);
  models=offered.filter(m=>roles.some(id=>modelsByRole[id].some(x=>x.id===m.id))||creationModels.some(x=>x.id===m.id));
 }
 return {roles,models,canCreateAgent,...(connection.id==='opencode'?{modelsByRole,creationModels}:{})};
}
module.exports={EFFORTS,revision,apply,readMcpToolTarget,applyMcpToolSelection,canApply,applyRoster,canUseLocalEngineer,canRestoreCodex,modelAvailability,ceoBrokerApprovalStatus,applyCeoBrokerApprovals,capabilityApprovalStatus,applyCapabilityApprovals,specialistCapacityStatus,applySpecialistCapacity,idleTimeoutStatus,applyIdleTimeout};
