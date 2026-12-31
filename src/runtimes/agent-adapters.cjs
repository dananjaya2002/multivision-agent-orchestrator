'use strict';
// Trusted, static harness allowlist. Never load a plugin path, executable or
// arguments from a task or worker report. Owner authentication is separate.
const {harnessId,recordHarnessId,sameRecordedHarness:sameHarness,plan,assertAdapterContract}=require('./runtime-policy.cjs');
const {descriptor,recordVersion,assertTaskVersion}=require('./runtime-contract.cjs');
const loaders=Object.freeze({codex:()=>require('./codex.cjs'),opencode:()=>require('./opencode.cjs')});
function resolve(id){
 id=harnessId(id);
 if(!Object.hasOwn(loaders,id))throw new Error('Unsupported agent harness; use a reviewed built-in adapter');
 return assertAdapterContract(loaders[id](),id);
}
function forRole(role){const a=require('../common.cjs').config().agents.find(x=>x.role===role);if(!a)throw new Error('Missing role config: '+role);return resolve(a.harness);}
function forRecord(record){
 const id=recordHarnessId(record);
 if(recordVersion(record)!==descriptor(id).version)throw Error('Recorded worker runtime contract version differs from the current reviewed adapter. Inspect the original owned resources before reuse.');
 return resolve(id);
}
function assertLive(record,live){
 const adapter=forRecord(record);
 // Legacy records and older response shapes may lack an explicit kind.
 // New records pin the harness and require a matching advertised live kind.
 if(!live||((record.harness!==undefined||live.agent!==undefined)&&live.agent!==adapter.herdrKind))throw new Error('Live Herdr agent harness differs from stored owner record');
 adapter.assertSession(record,live);
 return adapter;
}
function list(){return [...new Set(require('../common.cjs').config().agents.map(a=>a.harness||'codex'))].sort().map(id=>resolve(id).getCapabilities());}
function assertTaskRole(task,role,id){
 if(task?.directoryAgentPlan){const cfg=require('../common.cjs').config();require('../config/agent-binding.cjs').assertBinding(task,cfg.agents.find(a=>a.role===role),cfg);}
 if(task?.permissionProfilePlan){
  const configured=require('../common.cjs').config().agents.find(agent=>agent.role===role);
  if(!configured||task.permissionProfilePlan[role]!==require('../config/capability-policy.cjs').identity(configured))
   throw new Error('Configured permission profile differs from the owner task profile plan');
 }
 if(task?.harnessPlan){if(task.harnessPlan[role]!==id)throw new Error('Configured harness differs from the owner task harness plan');}
 else if(id!=='codex')throw new Error('OpenCode requires a newly registered explicit multi-harness task');
 assertTaskVersion(task,role,id);
}
module.exports={resolve,forRole,forRecord,assertLive,list,sameHarness,plan,assertTaskRole};
