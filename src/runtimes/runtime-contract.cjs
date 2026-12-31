'use strict';
// Static reviewed descriptors are metadata, not permission or native evidence.
// No import of adapters, configuration, processes, or externally supplied code.
const common=Object.freeze(['start','resume','delegate','getStatus','getReport','getCapabilities','getUsage','stop','sandboxForRole','contextKey','candidateContext','rememberContext','archiveContext','discoverContext','waitForAcknowledgment','readOwnedPane','assignmentFinal','legacyQaFinal','observeExecution','interactiveBlocker','inspectFailedStartup','modelArgs','executableNames','assertSession']);
const contract=(id,extra)=>Object.freeze({id,version:1,transport:'herdr',herdrKind:id,requiredMethods:Object.freeze([...common,...extra])});
const builtIns=Object.freeze({
 codex:contract('codex',['needsBroker','teamLaunchArgs']),
 opencode:contract('opencode',['validateRole','validateFixedQaOverlay','assignmentFailure','nativeFinal','nativeCeoFinal','promptDigest','digest'])
});
function isBuiltIn(id){return typeof id==='string'&&Object.hasOwn(builtIns,id);}
function harnessId(id){
 if(id===undefined)return 'codex'; // Historical record compatibility only.
 if(!isBuiltIn(id))throw Error('Unsupported agent harness; use a reviewed built-in adapter');
 return id;
}
function descriptor(id){return builtIns[harnessId(id)];}
function assertAdapterContract(adapter,id){
 if(!isBuiltIn(id))throw Error('Invalid built-in harness adapter contract');
 const d=descriptor(id);
 if(!adapter||typeof adapter!=='object'||Array.isArray(adapter)||!Object.hasOwn(adapter,'id')||adapter.id!==d.id||!Object.hasOwn(adapter,'contractVersion')||adapter.contractVersion!==d.version||!Object.hasOwn(adapter,'herdrKind')||adapter.herdrKind!==d.herdrKind||d.requiredMethods.some(k=>!Object.hasOwn(adapter,k)||typeof adapter[k]!=='function'))throw Error('Invalid built-in harness adapter contract');
 return adapter;
}
function recordVersion(record){
 if(!record||typeof record!=='object'||Array.isArray(record))throw Error('Invalid recorded runtime contract version');
 // All historical records predate the explicit version and belong to v1,
 // even if a future built-in descriptor declares a different version.
 const version=Object.hasOwn(record,'runtimeContractVersion')?record.runtimeContractVersion:1;
 if(!Number.isSafeInteger(version)||version<1)throw Error('Invalid recorded runtime contract version');
 return version;
}
function taskPlan(harnesses){
 if(!harnesses||typeof harnesses!=='object'||Array.isArray(harnesses))throw Error('Invalid task runtime contract plan');
 return Object.fromEntries(Object.entries(harnesses).map(([role,id])=>{
  if(!isBuiltIn(id))throw Error('Unsupported agent harness; use a reviewed built-in adapter');
  const d=descriptor(id);return [role,{runtime:d.id,version:d.version}];
 }));
}
function assertTaskVersion(task,role,id){
 const fail=()=>{throw Error('Owner task runtime contract version differs from the current reviewed adapter. Review a new task before native work.');};
 if(!isBuiltIn(id))fail();
 const {version}=descriptor(id);
 // Legacy task approval predates explicit pins; never infer a future version.
 if(!task||!Object.hasOwn(task,'runtimeContractPlan')){if(version!==1)fail();return;}
 const plan=task.runtimeContractPlan;
 const pin=plan&&typeof plan==='object'&&!Array.isArray(plan)&&Object.hasOwn(plan,role)?plan[role]:null;
 if(!pin||typeof pin!=='object'||Array.isArray(pin)||Object.keys(pin).length!==2||!Object.hasOwn(pin,'runtime')||!Object.hasOwn(pin,'version')||pin.runtime!==id||pin.version!==version)fail();
}
function approvalEpoch(version){
 if(!Number.isSafeInteger(version)||version<1)throw Error('Invalid runtime contract version');
 // The historical model-binding tuple must stay byte-exact for v1, but
 // future incompatible native contracts must not inherit old proof.
 return version===1?[]:[['runtime-contract-version',version]];
}
module.exports={descriptor,isBuiltIn,harnessId,assertAdapterContract,recordVersion,taskPlan,assertTaskVersion,approvalEpoch};
