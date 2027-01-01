'use strict';
// Owner-selected coordinator uses the internal CEO transport slot. The
// catalog's persisted role and stable agent ID never change.
const crypto=require('node:crypto'),profiles=require('./capability-policy.cjs');
const sourceIdentity=a=>crypto.createHash('sha256').update(JSON.stringify([a.role,a.harness||'codex',a.model,a.effort,a.instructions||'',a.guidance||'',profiles.identity(a)])).digest('hex');
function eligible(agent){return require('../runtimes/directory-runtime-policy.cjs').canCoordinate(agent);}
function project(config,role){
 if(!role||role==='ceo')return config;
 if(config.agents.find(a=>a.role==='ceo')?.coordinatorSourceRole===role)return config;
 const matches=config.agents.filter(a=>a.role===role),base=config.agents.filter(a=>a.role==='ceo');
 if(matches.length!==1||base.length>1||!eligible(matches[0]))throw Error('The selected coordinator no longer has a supported Codex directory assignment.');
 const source=matches[0],legacy=base[0];
 // A coordinator never inherits the selected editor's write or MCP authority.
 // Shared approval policy stays pinned. The owner-selected model and guidance
 // drive the same read-only coordinator transport as the original CEO.
 const alias={role:'ceo',harness:'codex',model:source.model,effort:source.effort,instructions:'ceo.md',
  displayName:source.displayName||source.name||source.role,description:source.description||source.role,
  ...(source.guidance?{guidance:source.guidance}:{}),appsEnabled:false,mcpSelectionOnly:true,mcpServers:{},
  ceoBrokerMcp:true,...(legacy?.ceoBrokerRoutineApprovals===true?{ceoBrokerRoutineApprovals:true}:{}),
  coordinatorSourceRole:role,coordinatorSourceIdentity:sourceIdentity(source)};
 return {...config,agents:base.length?config.agents.map(a=>a.role==='ceo'?alias:a):[...config.agents,alias]};
}
function forTask(config,task){
 const role=task?.directoryCoordinatorRole;
 if(!role)return config;
 if(task.directoryWork!==true||!task.directoryTeamId||role==='ceo'||task.directoryAgentPlan?.ceo?.coordinatorSourceRole!==role)
  throw Error('Selected coordinator binding is invalid; review a new task.');
 const projected=project(config,role);
 const actual=projected.agents.find(a=>a.role==='ceo');
 require('./agent-binding.cjs').assertBinding(task,actual,projected);
 return projected;
}
module.exports={eligible,project,forTask,sourceIdentity};
