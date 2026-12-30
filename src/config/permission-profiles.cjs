'use strict';

// Static capability decisions are independent of the task-native authority checks.
const {CAPABILITIES,resolve,capabilitiesFor,selectableCapabilities,supportsLegacyLane,supportsRuntimeCapability,supportsDirectoryRuntime,supportsOpenCodeDirectoryEdit,identity,plan,brokerDecision,profileCapability,unsupportedWriter}=require('./capability-policy.cjs');

function launchSandbox(agent,harness,mode,task){
 const preset=resolve(agent);
 if(task?.directoryWork===true&&harness==='codex'&&task.directoryCapabilityPlan){
  const pinned=task.directoryCapabilityPlan[agent.role],current=capabilitiesFor(agent);
  if(!Array.isArray(pinned)||JSON.stringify(pinned)!==JSON.stringify(current))throw new Error('The directory capability selection changed; review a new task.');
  if(!supportsDirectoryRuntime(agent))
   throw new Error('The selected capability has no reviewed native directory launch for '+agent.role);
  if(agent.role==='ceo'||require('../tasks/task-scope.cjs').isCheckRole(task,agent.role))return 'read-only';
  return mode==='implementation'&&current.includes('edit')?'workspace-write':'read-only';
 }
 if(task?.directoryWork===true&&harness==='opencode'&&require('../tasks/task-scope.cjs').nativeDirectoryEdit(task,agent.role)){
  if(!supportsOpenCodeDirectoryEdit(agent)||JSON.stringify(task.directoryCapabilityPlan?.[agent.role])!==JSON.stringify(capabilitiesFor(agent)))throw Error('Selected OpenCode edit capability or profile changed');return null;
 }
 if(!supportsLegacyLane(agent))throw new Error('The declared capability has no reviewed task dispatch lane for '+agent.role);
 if(!capabilitiesFor(agent).includes(profileCapability(preset)))throw new Error('This legacy task requires its reviewed default capability. Use owner-approved directory work instead.');
 if(unsupportedWriter(preset))
  throw new Error('Native write-path enforcement is unsupported for '+preset);
 if(harness==='opencode'){
  // Keep previously reviewed native configuration usable during migration.
  if(Object.hasOwn(agent,'permissionProfile'))
   throw new Error('Native permission profile enforcement is unsupported for OpenCode');
  return null;
 }
 if(harness!=='codex')throw new Error('Unsupported permission profile runtime');
 if(preset==='qa'&&task&&require('../tasks/task-scope.cjs').allowedPaths(task).length)
  throw new Error('Native enforcement for approved QA test-write paths is unsupported');
 return mode==='implementation'&&preset==='engineer'?'workspace-write':'read-only';
}
function assertRecordedSandbox(task,role,record){
 if(!task?.permissionProfilePlan)return;
 const agent=require('../common.cjs').roleForName(role);
 if(record.permissionProfileIdentity!==task.permissionProfilePlan[role]||
    record.sandboxMode!==launchSandbox(agent,record.harness||'codex',task.mode,task))
  throw new Error('Owned worker permission profile differs from the required native sandbox; retire it before reuse');
}

module.exports={CAPABILITIES,resolve,capabilitiesFor,selectableCapabilities,supportsLegacyLane,supportsRuntimeCapability,supportsDirectoryRuntime,supportsOpenCodeDirectoryEdit,identity,plan,brokerDecision,launchSandbox,assertRecordedSandbox};
