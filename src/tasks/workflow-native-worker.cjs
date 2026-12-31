'use strict';
// Current native worker proof for reviewed workflow intents and collection.
// Existing caller authentication and live native validation remain mandatory.
const scope=require('./task-scope.cjs'),binding=require('../lifecycle/worker-record-binding.cjs'),projects=require('../project-identity-comparison.cjs');
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const fail=()=>{throw Error('Workflow native worker identity, checkout or permission changed');};
function assertBound(task,role,worker,agentId,assignmentId,capability){
 const record=task.assignmentWorkers?.[role],pinned=task.directoryAgentPlan?.[role],harness=pinned?.runtime;
 if(!record||record.assignmentId!==assignmentId||task.assignmentIds?.[role]!==assignmentId||record.harness!==harness||record.agentId!==agentId||pinned?.id!==agentId||!worker||worker.agentId!==agentId||worker.harness!==harness||worker.phase!=='ready'||worker.exitRequestedAt||typeof record.name!=='string'||!record.name||typeof record.initializationToken!=='string'||!record.initializationToken||!record.paneId||!record.workspaceId||!binding.assignmentWorkerMatches(task,role,worker)||!projects.equal(record.projectIdentity,task.projectIdentity)||!projects.equal(record.checkoutIdentity,task.checkoutIdentity)||!hex(task.permissionProfilePlan?.[role],64)||worker.permissionProfileIdentity!==task.permissionProfilePlan[role])fail();
 if(harness==='codex'){
  if(worker.sandboxMode!==(capability==='edit'?'workspace-write':'read-only'))fail();
 }else if(harness==='opencode'){
  const edit=scope.nativeDirectoryEdit(task,role);
  if(capability!=='edit'||!edit||worker.sandboxMode!==null||worker.opencodeV2?.directoryEdit!==true||worker.opencodeV2.taskId!==task.id||worker.model!==edit.model||!/^ses_[A-Za-z0-9_-]{6,128}$/.test(record.opencodeSessionId||'')||record.opencodeSessionId!==worker.opencodeSessionId||!hex(record.promptHash,64)||!Number.isSafeInteger(record.dispatchedNotBefore)||record.dispatchedNotBefore<=0)fail();
 }else fail();
 return record;
}
module.exports={assertBound};
