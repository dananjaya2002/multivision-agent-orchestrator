'use strict';
// Static runtime metadata only; native adapters and scoped launch remain authoritative.
const profiles=require('../config/capability-policy.cjs');
const {validManagedModel}=require('./opencode-model.cjs');
function harnessId(id){
 if(id===undefined)return 'codex'; // Compatibility with historical role/session records.
 if(id!=='codex'&&id!=='opencode')throw new Error('Unsupported agent harness; use a reviewed built-in adapter');
 return id;
}
function recordHarnessId(record){if(!record||typeof record!=='object')throw new Error('Missing owned agent record');return harnessId(record.harness);}
function sameRecordedHarness(a,b){if(!a||!b||recordHarnessId(a)!==recordHarnessId(b))return false;return recordHarnessId(a)!=='opencode'||typeof a.opencodeSessionId==='string'&&a.opencodeSessionId===b.opencodeSessionId;}
function plan(cfg,taskScope){
 const roles=Object.fromEntries(cfg.agents.map(a=>[a.role,harnessId(a.harness)]));
 if(!Object.values(roles).includes('opencode'))return null;
 if(!taskScope)throw new Error('Multi-harness tasks require explicit owner task_scope');
 const checkRoles=taskScope.testing_roles||[taskScope.testing_role||'qa'];
 if(taskScope.testing&&checkRoles.some(role=>roles[role]!=='codex'||!require('../config/capability-policy.cjs').capabilitiesFor(cfg.agents.find(a=>a.role===role)).includes('test')))throw new Error('Verified testing requires a configured Codex check-capable specialist');
 return roles;
}

function configuredOpenCodeCoordinator(agent){
 return agent?.role==='ceo'&&profiles.supportsLegacyLane(agent)&&profiles.capabilitiesFor(agent).includes('delegate')&&agent.harness==='opencode'&&agent.ceoBrokerMcp===true&&
  agent.opencodeReviewed===true&&agent.appsEnabled===false&&agent.ceoBrokerRoutineApprovals!==true&&
  !Object.hasOwn(agent,'permissionProfile')&&!agent.mcpSelectionOnly&&
  !Object.values(agent.mcpServers||{}).some(Boolean)&&validManagedModel(agent.model);
}

const REQUIRED=['start','resume','delegate','getStatus','getReport','getCapabilities','getUsage','stop','sandboxForRole','contextKey','candidateContext','rememberContext','archiveContext','discoverContext','waitForAcknowledgment','readOwnedPane','assignmentFinal','legacyQaFinal','observeExecution','interactiveBlocker','inspectFailedStartup','modelArgs','executableNames'];
function assertAdapterContract(adapter,id){
 if(!adapter||adapter.id!==id||REQUIRED.some(k=>typeof adapter[k]!=='function'))throw new Error('Invalid built-in harness adapter contract');
 return adapter;
}
module.exports={harnessId,recordHarnessId,sameRecordedHarness,plan,configuredOpenCodeCoordinator,assertAdapterContract};
