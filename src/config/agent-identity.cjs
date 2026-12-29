'use strict';
const {createHash}=require('node:crypto');
// Stable compatibility IDs for existing configured agents; display names are not identity.
const rosterId=role=>createHash('sha256').update(JSON.stringify('multivision:roster-agent:v1:'+role)).digest('hex').slice(0,16);
function binding(agent,config){
 const profiles=require('./permission-profiles.cjs');
 return {id:rosterId(agent.coordinatorSourceRole||agent.role),role:agent.role,...(agent.coordinatorSourceRole?{coordinatorSourceRole:agent.coordinatorSourceRole,coordinatorSourceIdentity:agent.coordinatorSourceIdentity}:{}),name:agent.displayName||agent.name||agent.role,description:agent.description||agent.role,runtime:agent.harness||'codex',model:agent.model,effort:agent.effort,modelOverride:config.useModelOverrides===true,instructions:agent.instructions||agent.role+'.md',...(agent.guidance?{guidance:agent.guidance}:{}),capabilities:profiles.capabilitiesFor(agent),profileIdentity:profiles.identity(agent)};
}
function directoryRoster(config,scope,team=null){config=require('./task-coordinator.cjs').project(config,team?.coordinatorRole);return Object.fromEntries(config.agents.filter(a=>(a.role==='ceo'||!scope.excluded_roles.includes(a.role))&&(!team||team.members.some(m=>m.role===a.role))).map(a=>{const current=binding(a,config),member=team?.members.find(m=>m.role===a.role);return [a.role,member?{...current,id:member.id,name:member.name,description:member.description}:current];}));}
const authority=({id,name,description,...fields})=>fields;
function assertBinding(task,agent,config){if(!task?.directoryAgentPlan)return;const pinned=task.directoryAgentPlan[agent?.role];if(!pinned||JSON.stringify(authority(pinned))!==JSON.stringify(authority(binding(agent,config))))throw Error('Agent membership, model or capability changed since directory approval; review again');}
function availableForTask(agent,task){
 if(!agent.directoryOnly)return true;
 if(task?.directoryWork&&task.directoryAgentPlan?.[agent.role])
  return !!task.directoryTeamId||task.soloAgentId===rosterId(agent.role)&&task.soloRole===agent.role;
 return !!task?.approvedTeam?.members?.some(member=>member.role===agent.role);
}
module.exports={availableForTask,rosterId,binding,directoryRoster,assertBinding};
