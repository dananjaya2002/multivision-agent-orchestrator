'use strict';
const {createHash}=require('node:crypto');
// Stable compatibility IDs for existing configured agents; display names are not identity.
const rosterId=role=>createHash('sha256').update(JSON.stringify('multivision:roster-agent:v1:'+role)).digest('hex').slice(0,16);
function binding(agent,config){
 const profiles=require('./capability-policy.cjs');
 return {id:rosterId(agent.coordinatorSourceRole||agent.role),role:agent.role,...(agent.coordinatorSourceRole?{coordinatorSourceRole:agent.coordinatorSourceRole,coordinatorSourceIdentity:agent.coordinatorSourceIdentity}:{}),name:agent.displayName||agent.name||agent.role,description:agent.description||agent.role,runtime:agent.harness||'codex',model:agent.model,effort:agent.effort,modelOverride:config.useModelOverrides===true,instructions:agent.instructions||agent.role+'.md',...(agent.guidance?{guidance:agent.guidance}:{}),capabilities:profiles.capabilitiesFor(agent),profileIdentity:profiles.identity(agent)};
}
const authority=({id,name,description,...fields})=>fields;
function assertBinding(task,agent,config){if(!task?.directoryAgentPlan)return;const pinned=task.directoryAgentPlan[agent?.role];if(!pinned||JSON.stringify(authority(pinned))!==JSON.stringify(authority(binding(agent,config))))throw Error('Agent membership, model or capability changed since directory approval; review again');}
function availableForTask(agent,task){
 if(!agent.directoryOnly)return true;
 if(task?.directoryWork&&task.directoryAgentPlan?.[agent.role])
  return !!task.directoryTeamId||task.soloAgentId===rosterId(agent.role)&&task.soloRole===agent.role;
 return !!task?.approvedTeam?.members?.some(member=>member.role===agent.role);
}
module.exports={availableForTask,rosterId,binding,assertBinding};
