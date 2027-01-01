'use strict';
// Owner-reviewed static directory team selection and capability/model binding.
const runtimePolicy=require('../runtimes/directory-runtime-policy.cjs');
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
 if(!agent||agent.soloEnabled!==true)return 'Choose an agent explicitly enabled for solo use.';
 if(!config.useModelOverrides||!agent.model)return 'Solo work requires a pinned model.';
 if(!runtimePolicy.soloEditor(agent))return 'Solo directory work requires a native Codex editor.';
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
function directoryPlan(config,requiredRoles=[],team=null,{git=false,readOnly=false,verification}={}){
 if(verification!==undefined&&(!['none','required'].includes(verification)||readOnly||team?.soloId))throw Error('Explicit verification policy requires ordinary delegating implementation.');
 config=require('../config/task-coordinator.cjs').project(config,team?.coordinatorRole);
 const profiles=require('../config/capability-policy.cjs');
 const allowed=agent=>team?team.members.some(m=>m.role===agent.role):agent.directoryOnly!==true;
 if(team?.soloId){
  if(readOnly)throw Error('The read-only directory route requires a delegating team.');
  const [agent]=config.agents.filter(allowed);
  if(team.members.length!==1||soloReason(config,agent)||require('../config/agent-binding.cjs').rosterId(agent.role)!==team.soloId||
     requiredRoles.length)throw Error('Solo work accepts only the selected editor.');
  return {implementation:true,testing:false,directory_work:true,required_roles:[agent.role],
   excluded_roles:config.agents.filter(a=>a.role!=='ceo'&&!allowed(a)).map(a=>a.role).sort()};
 }
 requiredRoles=resolveRequestedRoles({...config,agents:config.agents.filter(allowed)},requiredRoles);
 const nativeSupported=agent=>runtimePolicy.supports(config,agent,{git});
 const supported=agent=>allowed(agent)&&nativeSupported(agent)&&(!readOnly||agent.role==='ceo'||(agent.harness||'codex')==='codex'&&profiles.capabilitiesFor(agent).length===1&&profiles.capabilitiesFor(agent)[0]==='read');
 runtimePolicy.assertLimits(config.agents.filter(supported));
 if(!readOnly&&team&&config.agents.some(a=>allowed(a)&&!nativeSupported(a)))throw Error('A selected team member has no supported native directory workflow. Review its capabilities and runtime; no task was submitted.');
 for(const [role,capability] of [['ceo','delegate']]){
  const agent=config.agents.find(a=>a.role===role);
  if(!agent||!supported(agent)||!profiles.capabilitiesFor(agent).includes(capability))
   throw new Error('General directory work for the assigned '+role+' runtime is not verified. Select a supported native Codex assignment or wait for that runtime support; no task was submitted.');
 }
 if(readOnly){
  if(!config.agents.some(a=>a.role!=='ceo'&&supported(a)))throw Error('The assigned team has no supported read-only agent. Nothing was submitted.');
  if(requiredRoles.some(role=>role==='ceo'||!config.agents.some(a=>a.role===role&&supported(a))))throw Error('An explicitly requested specialist is unavailable for this read-only directory workflow.');
  return {implementation:false,testing:false,directory_work:true,required_roles:[...requiredRoles].sort(),excluded_roles:config.agents.filter(a=>a.role!=='ceo'&&!supported(a)).map(a=>a.role).sort()};
 }
 if(!config.agents.some(a=>a.role!=='ceo'&&supported(a)&&profiles.capabilitiesFor(a).includes('edit')))throw new Error('The assigned team has no supported edit-capable agent. Nothing was submitted.');
 const checkers=config.agents.filter(a=>supported(a)&&runtimePolicy.independentChecker(a)).map(a=>a.role).sort();
 const requestedCheckers=checkers.filter(role=>requiredRoles.includes(role));
 if(requestedCheckers.length>1)throw new Error('This workflow supports one independent verification assignment; select one required verifier.');
 if(verification==='none'&&requestedCheckers.length)throw Error('An explicitly requested verifier conflicts with the excluded verification policy.');
 const candidates=verification==='none'?[]:requestedCheckers.length?requestedCheckers:checkers,testing=candidates.length>0;
 if(verification==='required'&&!testing)throw Error('The assigned team has no eligible independent verifier. Nothing was submitted.');
 if(!Array.isArray(requiredRoles)||requiredRoles.length>24||new Set(requiredRoles).size!==requiredRoles.length||
    requiredRoles.some(role=>role==='ceo'||!config.agents.some(a=>a.role===role&&supported(a))))
  throw new Error('An explicitly requested specialist is unavailable for this native directory workflow.');
 return {implementation:true,testing,directory_work:true,...(verification?{verification_policy:verification}:{}),...(testing?{...(verification==='required'?{}:{testing_optional:true}),...(candidates.length>1?{testing_roles:candidates}:{testing_role:candidates[0]})}:{}),required_roles:[...requiredRoles].sort(),
  excluded_roles:config.agents.filter(a=>a.role!=='ceo'&&(!supported(a)||!testing&&profiles.capabilitiesFor(a).every(cap=>cap==='test'))).map(a=>a.role).sort()};
}
function directoryBinding(config,requiredRoles=[],team=null,{git=false,readOnly=false,verification}={}){
 config=require('../config/task-coordinator.cjs').project(config,team?.coordinatorRole);
 const scope=directoryPlan(config,requiredRoles,team,{git,readOnly,verification});
 return JSON.stringify({scope,filePolicy:require('../config/capability-approvals.cjs').DIRECTORY_FILE_POLICY,profiles:require('../config/capability-policy.cjs').plan(config),
  routine:require('../config/capability-approvals.cjs').plan(config),
  models:require('../config/agent-identity.cjs').directoryRoster(config,scope,team),team,git,overrides:config.useModelOverrides});
}
function directoryReadiness(state,owner,config,teamId){
 let directoryReady=false,readOnlyReady=false;
 try{
  const selected=selectDirectoryTeam(state,owner,config,teamId);
  try{directoryPlan(config,[],selected);directoryReady=true;}catch{}
  try{directoryPlan(config,[],selected,{readOnly:true});readOnlyReady=true;}catch{}
 }catch{}
 return {directoryReady,readOnlyReady};
}
module.exports={soloReason,selectDirectoryTeam,directoryPlan,directoryBinding,resolveRequestedRoles,directoryReadiness};
