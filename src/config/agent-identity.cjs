'use strict';
const {availableForTask,rosterId,binding,assertBinding}=require('./agent-binding.cjs');
function directoryRoster(config,scope,team=null){config=require('./task-coordinator.cjs').project(config,team?.coordinatorRole);return Object.fromEntries(config.agents.filter(a=>(a.role==='ceo'||!scope.excluded_roles.includes(a.role))&&(!team||team.members.some(m=>m.role===a.role))).map(a=>{const current=binding(a,config),member=team?.members.find(m=>m.role===a.role);return [a.role,member?{...current,id:member.id,name:member.name,description:member.description}:current];}));}
module.exports={availableForTask,rosterId,binding,directoryRoster,assertBinding};
