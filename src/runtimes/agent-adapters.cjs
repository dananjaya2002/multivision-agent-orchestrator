'use strict';
// Trusted, static harness allowlist. Never load a plugin path, executable or
// arguments from a task or worker report. Owner authentication is separate.
const REQUIRED=['start','resume','delegate','getStatus','getReport','getCapabilities','getUsage','stop','sandboxForRole','contextKey','candidateContext','rememberContext','archiveContext','discoverContext','waitForAcknowledgment','readOwnedPane','assignmentFinal','legacyQaFinal','observeExecution','interactiveBlocker','inspectFailedStartup','modelArgs','executableNames'];
function resolve(id){
 if(id===undefined)id='codex'; // Compatibility with historical role/session records.
 const adapter=id==='codex'?require('./codex.cjs'):id==='opencode'?require('./opencode.cjs'):null;
 if(!adapter)throw new Error('Unsupported agent harness; use a reviewed built-in adapter');
 if(adapter.id!==id||REQUIRED.some(k=>typeof adapter[k]!=='function'))throw new Error('Invalid built-in harness adapter contract');
 return adapter;
}
function forRole(role){const a=require('../common.cjs').config().agents.find(x=>x.role===role);if(!a)throw new Error('Missing role config: '+role);return resolve(a.harness);}
function forRecord(record){if(!record||typeof record!=='object')throw new Error('Missing owned agent record');return resolve(record.harness);}
function assertLive(record,live){
 const adapter=forRecord(record);
 // Legacy records and older response shapes may lack an explicit kind.
 // New records pin the harness and require a matching advertised live kind.
 if(!live||((record.harness!==undefined||live.agent!==undefined)&&live.agent!==adapter.herdrKind))throw new Error('Live Herdr agent harness differs from stored owner record');
 if(adapter.assertSession)adapter.assertSession(record,live);
 return adapter;
}
function list(){return [...new Set(require('../common.cjs').config().agents.map(a=>a.harness||'codex'))].sort().map(id=>resolve(id).getCapabilities());}
function plan(cfg,taskScope){
 const roles=Object.fromEntries(cfg.agents.map(a=>[a.role,resolve(a.harness).id]));
 if(!Object.values(roles).includes('opencode'))return null;
 if(!taskScope)throw new Error('Multi-harness tasks require explicit owner task_scope');
 const checkRoles=taskScope.testing_roles||[taskScope.testing_role||'qa'];
 if(taskScope.testing&&checkRoles.some(role=>roles[role]!=='codex'||!require('../config/permission-profiles.cjs').capabilitiesFor(cfg.agents.find(a=>a.role===role)).includes('test')))throw new Error('Verified testing requires a configured Codex check-capable specialist');
 return roles;
}
function assertTaskRole(task,role,id){
 if(task?.directoryAgentPlan){const cfg=require('../common.cjs').config();require('../config/agent-identity.cjs').assertBinding(task,cfg.agents.find(a=>a.role===role),cfg);}
 if(task?.permissionProfilePlan){
  const configured=require('../common.cjs').config().agents.find(agent=>agent.role===role);
  if(!configured||task.permissionProfilePlan[role]!==require('../config/permission-profiles.cjs').identity(configured))
   throw new Error('Configured permission profile differs from the owner task profile plan');
 }
 if(task?.harnessPlan){if(task.harnessPlan[role]!==id)throw new Error('Configured harness differs from the owner task harness plan');}
 else if(id!=='codex')throw new Error('OpenCode requires a newly registered explicit multi-harness task');
}
function sameHarness(a,b){if(!a||!b||forRecord(a).id!==forRecord(b).id)return false;return forRecord(a).id!=='opencode'||typeof a.opencodeSessionId==='string'&&a.opencodeSessionId===b.opencodeSessionId;}
module.exports={resolve,forRole,forRecord,assertLive,list,sameHarness,plan,assertTaskRole};
