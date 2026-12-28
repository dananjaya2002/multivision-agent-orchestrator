'use strict';

const {createHash}=require('node:crypto');
const BROKER_ACTIONS=new Set(['catalog','list','request','delegate','status','read','retry','release','handover']);
const WRITERS=new Set(['engineer','backend-engineer','ui-ux-engineer']);
const STABLE=new Set(['ceo','engineer','qa']);
const KNOWN=new Set([...STABLE,...WRITERS,'note-taker']);
const CAPABILITIES=Object.freeze(['read','edit','test','delegate']);
const CAPABILITY_PROFILE=Object.freeze({read:'note-taker',edit:'engineer',test:'qa',delegate:'ceo'});
const profileCapability=p=>WRITERS.has(p)?'edit':p==='ceo'?'delegate':p==='qa'?'test':'read';
const legacyCompatible=(role,preset)=>role==='engineer'?WRITERS.has(preset):preset===(STABLE.has(role)?role:'note-taker');

function resolve(agent){
 const role=agent.role,explicit=Object.hasOwn(agent,'capability');
 if(explicit&&!CAPABILITIES.includes(agent.capability))throw new Error('Unknown agent capability for role '+role);
 const preset=Object.hasOwn(agent,'permissionProfile')?agent.permissionProfile:explicit?CAPABILITY_PROFILE[agent.capability]:(STABLE.has(role)?role:'note-taker');
 if(!KNOWN.has(preset))throw new Error('Unknown permission profile for role '+role);
 if(explicit?profileCapability(preset)!==agent.capability:!legacyCompatible(role,preset))
  throw new Error('Permission profile incompatible with '+(explicit?'capability of role ':'role ')+role);
 return preset;
}

// Declaring a capability and having a verified executable workflow are separate.
// Existing task and pane identities still carry legacy lane names. A declared
// capability cannot grant that lane until the task dispatcher binds it explicitly.
function capabilitiesFor(agent){
 const preset=resolve(agent),base=profileCapability(preset),requested=agent.capabilities;
 if(requested===undefined)return [base];
 const selectable=selectableCapabilities(agent);
 if(!Array.isArray(requested)||!requested.length||requested.length>CAPABILITIES.length||
    requested.some(x=>!selectable.includes(x))||new Set(requested).size!==requested.length)
  throw new Error('Only native Codex specialists support independent directory capabilities here. Select at least one supported distinct capability. Delegate and collect is reserved for the coordinator.');
 // Preserve existing fingerprints and allow independent capability selection.
 return [...(requested.includes(base)?[base]:[]),...CAPABILITIES.filter(x=>x!==base&&requested.includes(x))];
}
function selectableCapabilities(agent){
 const preset=resolve(agent),base=profileCapability(preset);
 if(agent.harness==='opencode'&&agent.role!=='ceo'&&preset==='engineer')return ['edit','read'];
 return (agent.harness||'codex')==='codex'&&agent.role!=='ceo'&&
   ['engineer','note-taker','qa'].includes(preset)?['read','edit','test']:[base];
}
function supportsLegacyLane(agent){return legacyCompatible(agent.role,resolve(agent));}
function supportsRuntimeCapability(agent,runtime=agent.harness||'codex'){
 const profile=resolve(agent);
 if(!supportsLegacyLane(agent)||WRITERS.has(profile)&&profile!=='engineer')return false;
 if(runtime==='codex')return true;
 if(runtime==='opencode')return capabilitiesFor(agent).length===1&&profile!=='qa'; // project QA commands have no reviewed native path
 return false;
}

// New directory work has a capability-scoped native launch; older Git/diagnostic lanes retain their original rules.
function supportsDirectoryRuntime(agent){
 const preset=resolve(agent),caps=capabilitiesFor(agent);
 if((agent.harness||'codex')!=='codex')return false;
 return agent.role==='ceo'?caps.length===1&&caps[0]==='delegate':!caps.includes('delegate')&&['engineer','note-taker','qa'].includes(preset);
}
function supportsOpenCodeDirectoryEdit(agent){if(!agent||agent.harness!=='opencode'||agent.role==='ceo'||Object.hasOwn(agent,'permissionProfile'))return false;const caps=capabilitiesFor(agent);return resolve(agent)==='engineer'&&caps.includes('edit')&&caps.every(c=>c==='read'||c==='edit')&&agent.opencodeReviewed===true&&agent.appsEnabled===false&&!Object.values(agent.mcpServers||{}).some(Boolean);}
function identity(agent){
 const overrides=Object.entries(agent.mcpServers||{}).sort(([a],[b])=>a.localeCompare(b));
 const settings=[resolve(agent),Object.hasOwn(agent,'permissionProfile'),agent.harness||'codex',
  agent.appsEnabled!==false,agent.ceoBrokerMcp===true,agent.mcpSelectionOnly===true,agent.opencodeReviewed===true,overrides];
 // Preserve the fingerprints of tasks whose role did not opt in.
 if(agent.ceoBrokerRoutineApprovals===true)settings.push('ceo-broker-routine-approvals-v1');
 if(Object.hasOwn(agent,'capability'))settings.push(['capability-v1',agent.capability]);
 if(Object.hasOwn(agent,'capabilities'))settings.push(['directory-capabilities-v1',capabilitiesFor(agent)]);
 return createHash('sha256').update(JSON.stringify(settings)).digest('hex');
}
function plan(config){
 return Object.fromEntries(config.agents.map(agent=>[agent.role,identity(agent)]));
}

function brokerDecision(agent,action){
 return supportsLegacyLane(agent)&&capabilitiesFor(agent).includes('delegate')&&BROKER_ACTIONS.has(action)?'allow':'block';
}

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
 if(WRITERS.has(preset)&&preset!=='engineer')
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
