'use strict';

// This is a view of current prerequisites, not a record of an executed check.
// Only task-bound native evidence could upgrade a capability to Verified.
const capabilities={ceo:'delegate',engineer:'edit',qa:'test'};
const capabilityFor=role=>Object.hasOwn(capabilities,role)?capabilities[role]:'read';
const row=(role,status,reason,workflow=null,direct=false)=>({role,capability:capabilityFor(role),status,reason,workflow,...(direct?{direct:true}:{})});
const has=(list,value)=>Array.isArray(list)&&list.includes(value);

function isDirectReader(agent){
 const role=agent?.role;
 if(!role||Object.hasOwn(capabilities,role))return false;
 try{return require('../../src/config/permission-profiles.cjs').resolve(agent)==='note-taker';}catch{return false;}
}

function openCodeRole(agent,model,provider){
 const {role}=agent;
 const directModel=[...(provider.directModels||[]),...(provider.pilotModels||[])].some(m=>m.id===model.id);
 if(role==='ceo')return directModel&&provider.canRunDirectCeo===true&&model.id===provider.ceoModel
  ?row(role,'not-run','Run an isolated OpenCode CEO delegation and verify the actual specialist report.','delegate',true)
  :row(role,'unsupported','This model or dashboard does not offer the isolated CEO rehearsal.');
 if(role==='qa')return directModel&&provider.canRunDirectTest===true
  ?row(role,'not-run','Run one isolated OpenCode QA diagnostic. This does not verify a managed Herdr handoff.','test',true)
  :row(role,'unsupported','This OpenCode workflow does not corroborate QA command execution.');
 if(role==='engineer'&&directModel&&provider.canRunDirectEdit===true)
  return {...row(role,'not-run','Run one isolated OpenCode edit diagnostic. This does not verify a managed Herdr handoff.','edit',true),
   manualEdit:provider.canRunEdit===true&&agent.harness==='opencode'&&agent.model===model.id&&has(provider.assignment?.roles,role)};
 if(directModel&&provider.canRunDirectRead===true&&isDirectReader(agent))return row(role,'not-run','Run one isolated OpenCode read diagnostic. This does not verify a managed Herdr handoff.','read',true);
 if(!has(provider.assignment?.roles,role))
  return row(role,'setup-needed','This role has no reviewed OpenCode workflow available in the current setup.');
 const sameModel=agent.harness==='opencode'&&agent.model===model.id;
 if(role==='engineer'){
  if(!sameModel)return row(role,'setup-needed','Configure this exact model for the reviewed OpenCode Engineer before trying an edit.');
  return provider.canRunEdit===true
   ?row(role,'not-run','A reviewed edit is available. No end-to-end edit pass is recorded here.','edit')
   :row(role,'setup-needed','Open the normal dashboard for a project to review an OpenCode Engineer edit.');
 }
 if(!has(provider.pilotRoles,role))
  return row(role,'setup-needed','One-file inspection requires an eligible OpenCode inspection role.');
 if(!sameModel)return row(role,'setup-needed','Assign this exact model to the reviewed OpenCode inspection role first.');
 return provider.canRunRead===true
  ?row(role,'not-run','A read-only check is available. No end-to-end read pass is recorded here.','read')
  :row(role,'setup-needed','Open the normal dashboard for a project to run the OpenCode read-only check.');
}

function describeRoleCompatibility(agents,provider){
 if(!provider||!['opencode','codex','copilot'].includes(provider.id))return {models:[]};
 const roles=Array.isArray(agents)?agents.filter(a=>typeof a?.role==='string'):[];
 // General discovery can report an OpenCode model without reviewing it for the managed pilot.
 const catalog=provider.id==='opencode'?[...(provider.pilotModels||[]),...(provider.directModels||[])]:provider.models;
 const entries=Array.isArray(catalog)?catalog:[];
 const seen=new Set(),models=[];
 for(const model of entries){
  if(typeof model?.id!=='string'||!model.id||seen.has(model.id))continue;
  seen.add(model.id);
  models.push({id:model.id,name:typeof model.name==='string'&&model.name?model.name:model.id,
   roles:roles.map(agent=>{
    if(provider.id==='opencode')return openCodeRole(agent,model,provider);
    if(provider.id==='copilot')return row(agent.role,'unsupported','This connection does not support managed role checks.');
    if(agent.role==='ceo')return row(agent.role,'unsupported','Codex CEO verification requires a real isolated Herdr delegation and verified worker report. This diagnostic is not available.');
    if(provider.canRunCodexWork===true&&['engineer','qa'].includes(agent.role)){
     const permission=require('../../src/config/permission-profiles.cjs').resolve(agent);
     if(permission===agent.role)return agent.role==='engineer'
      ?row(agent.role,'not-run','Verify a native Codex patch on one synthetic file. This does not test a managed handoff.','edit',true)
      :row(agent.role,'not-run','Verify a fixed synthetic check through one native Codex tool call. This does not test a managed handoff.','test',true);
    }
    if(provider.canRunCodexText===true&&isDirectReader(agent))return {...row(agent.role,'not-run','Read a synthetic text sample and return the expected answer without tools.','read'),direct:true};
    return provider.readiness==='ready'&&has(provider.assignment?.roles,agent.role)&&
     Array.isArray(provider.assignment?.models)&&provider.assignment.models.some(entry=>entry?.id===model.id)
     ?row(agent.role,'not-run','This Codex model can be assigned to this role. Codex role diagnostics are not available here.')
     :row(agent.role,'setup-needed','Codex role diagnostics are not available here. Check model and role availability in Agent Management.');
   })});
 }
 return {models};
}

module.exports={describeRoleCompatibility,isDirectReader};
