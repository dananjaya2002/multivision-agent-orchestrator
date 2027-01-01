'use strict';

// Current prerequisites, not a record of an executed check. Direct probes
// exercise isolated fixtures; they never certify the configured role's native
// permissions, connectors, or a managed Herdr handoff.
const profiles=require('../../src/config/capability-policy.cjs');
const row=(role,capability,status,reason,workflow=null,direct=false)=>({role,capability,status,reason,workflow,...(direct?{direct:true}:{})});
const has=(list,value)=>Array.isArray(list)&&list.includes(value);
function assignedCapabilities(agent){
 if(typeof agent?.role!=='string'||!/^[a-z][a-z0-9_-]{0,23}$/.test(agent.role)||!['codex','opencode'].includes(agent.harness||'codex'))return [];
 try{return profiles.capabilitiesFor(agent);}catch{return [];}
}
function directRoleCapability(agent,runtime,requested){
 if(!['codex','opencode'].includes(runtime))return null;
 const caps=assignedCapabilities(agent),cap=requested===undefined&&caps.length===1?caps[0]:requested;
 if(!caps.includes(cap))return null;
 // The legacy OpenCode CEO rehearsal is fixed; selecting a new custom
 // coordinator or a different runtime must not inherit its authority.
 if(cap==='delegate')return runtime==='opencode'&&agent.role==='ceo'&&profiles.resolve(agent)==='ceo'?cap:null;
 if(cap==='edit'&&profiles.unsupportedWriter(profiles.resolve(agent)))return null;
 return cap;
}
function isDirectReader(agent){return directRoleCapability(agent,'codex','read')==='read';}

function openCodeRole(agent,capability,model,provider){
 const {role}=agent,make=(...args)=>row(role,capability,...args);
 const directModel=[...(provider.directModels||[]),...(provider.pilotModels||[])].some(m=>m.id===model.id);
 const direct=directModel&&directRoleCapability(agent,'opencode',capability)===capability;
 if(capability==='delegate')return direct&&provider.canRunDirectCeo===true&&model.id===provider.ceoModel
  ?make('not-run','Run an isolated OpenCode CEO delegation and verify the actual specialist report.','delegate',true)
  :make('unsupported','This model or dashboard does not offer the isolated CEO rehearsal.');
 if(capability==='test')return direct&&provider.canRunDirectTest===true
  ?make('not-run','Run one isolated OpenCode QA diagnostic. This does not verify a managed Herdr handoff.','test',true)
  :make('unsupported','This OpenCode workflow does not corroborate QA command execution.');
 if(capability==='edit'&&direct&&provider.canRunDirectEdit===true)
  return {...make('not-run','Run one isolated OpenCode edit diagnostic. This does not verify a managed Herdr handoff.','edit',true),
   manualEdit:role==='engineer'&&provider.canRunEdit===true&&agent.harness==='opencode'&&agent.model===model.id&&has(provider.assignment?.roles,role)};
 if(capability==='read'&&direct&&provider.canRunDirectRead===true)return make('not-run','Run one isolated OpenCode read diagnostic. This does not verify a managed Herdr handoff.','read',true);
 if(!has(provider.assignment?.roles,role))return make('setup-needed','This role has no reviewed OpenCode workflow available in the current setup.');
 const sameModel=agent.harness==='opencode'&&agent.model===model.id;
 if(capability==='edit'){
  if(role!=='engineer'||!sameModel)return make('setup-needed','Configure this exact model for the reviewed OpenCode Engineer before trying an edit.');
  return provider.canRunEdit===true
   ?make('not-run','A reviewed edit is available. No end-to-end edit pass is recorded here.','edit')
   :make('setup-needed','Open the normal dashboard for a project to review an OpenCode Engineer edit.');
 }
 if(!has(provider.pilotRoles,role))return make('setup-needed','One-file inspection requires an eligible OpenCode inspection role.');
 if(!sameModel)return make('setup-needed','Assign this exact model to the reviewed OpenCode inspection role first.');
 return provider.canRunRead===true
  ?make('not-run','A read-only check is available. No end-to-end read pass is recorded here.','read')
  :make('setup-needed','Open the normal dashboard for a project to run the OpenCode read-only check.');
}

function describeRoleCompatibility(agents,provider){
 if(!provider||!['opencode','codex','copilot'].includes(provider.id))return {models:[]};
 const roles=Array.isArray(agents)?agents:[];
 const catalog=provider.id==='opencode'?[...(provider.pilotModels||[]),...(provider.directModels||[])]:provider.models;
 const entries=Array.isArray(catalog)?catalog:[];
 const seen=new Set(),models=[];
 for(const model of entries){
  if(typeof model?.id!=='string'||!model.id||seen.has(model.id))continue;
  seen.add(model.id);
  models.push({id:model.id,name:typeof model.name==='string'&&model.name?model.name:model.id,
   roles:roles.flatMap(agent=>assignedCapabilities(agent).map(capability=>{
    const make=(...args)=>row(agent.role,capability,...args);
    if(provider.id==='opencode')return openCodeRole(agent,capability,model,provider);
    if(provider.id==='copilot')return make('unsupported','This connection does not support managed role checks.');
    if(capability==='delegate')return make('unsupported','Codex CEO verification requires a real isolated Herdr delegation and verified worker report. This diagnostic is not available.');
    const direct=directRoleCapability(agent,'codex',capability);
    if(provider.canRunCodexWork===true&&direct==='edit')return make('not-run','Verify a native Codex patch on one synthetic file. This does not test a managed handoff.','edit',true);
    if(provider.canRunCodexWork===true&&direct==='test')return make('not-run','Verify a fixed synthetic check through one native Codex tool call. This does not test a managed handoff.','test',true);
    if(provider.canRunCodexText===true&&direct==='read')return make('not-run','Read a synthetic text sample and return the expected answer without tools.','read',true);
    return provider.readiness==='ready'&&has(provider.assignment?.roles,agent.role)&&
     Array.isArray(provider.assignment?.models)&&provider.assignment.models.some(entry=>entry?.id===model.id)
     ?make('not-run','This Codex model can be assigned to this role. Codex role diagnostics are not available here.')
     :make('setup-needed','Codex role diagnostics are not available here. Check model and role availability in Agent Management.');
   }))});
 }
 return {models};
}
module.exports={describeRoleCompatibility,isDirectReader,directRoleCapability};
