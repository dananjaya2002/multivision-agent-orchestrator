'use strict';

const {createHash}=require('node:crypto');
const CAPABILITIES=Object.freeze(['read','edit','test','delegate']);
const PATHS=Object.freeze(['direct','managed-worker','managed-coordinator']);
const CONTRACT='capability-check-v2';
const {validFingerprint}=require('./runtime-binding.cjs');
const labels={read:'Read and report',edit:'Edit',test:'Run checks',delegate:'Delegate and collect'};
const pathLabels={direct:'Direct runtime','managed-worker':'Managed worker','managed-coordinator':'Managed coordinator'};
function pathsFor(capability){return capability==='delegate'?['direct','managed-coordinator']:['direct','managed-worker'];}
function targetCapability({runtime,capability,executionPath,model,runtimeFingerprint}={}){
 if(!CAPABILITIES.includes(capability)||!pathsFor(capability).includes(executionPath)||!['codex','opencode'].includes(runtime))return null;
 let selected=null;
 if(runtime==='codex'){
  const text=require('../../src/runtimes/codex-direct-text.cjs'),work=require('../../src/runtimes/codex-direct-work.cjs');
  if(!text.validModel(model))return null;
  if(executionPath!=='direct'){
   if(process.platform==='win32'&&((capability==='read'&&executionPath==='managed-worker')||(capability==='delegate'&&executionPath==='managed-coordinator'))){
    const rehearsal=require('../../src/setup/managed-codex-rehearsal.cjs');
    selected={version:rehearsal.VERSION,run:({data})=>rehearsal.runDashboardProbe({model,data}),profile:'isolated-codex-routine-fixed-read-delegate',requiresCodexProfile:true};
   }else if(process.platform==='win32'&&executionPath==='managed-worker'&&['edit','test'].includes(capability)){
    const work=require('../../src/setup/managed-codex-work.cjs');
    if(work.supports(capability,model))
     selected={version:work.VERSION,run:({data})=>work.runDashboardProbe({operation:capability,model,data}),profile:'isolated-codex-managed-'+capability,requiresCodexProfile:true};
   }
  }else{
  if(capability==='read')selected={fixture:'codex-read',version:work.VERSION,run:work.runDirectCodexRead,profile:'codex-read-only-fixed-native-mcp'};
  if(capability==='edit')selected={fixture:'codex-edit',version:work.VERSION,run:work.runDirectCodexEdit,profile:'codex-workspace-native-patch'};
  if(capability==='test')selected={fixture:'codex-test',version:work.VERSION,run:work.runDirectCodexQa,profile:'codex-read-only-fixed-mcp'};
  }
 }else{
  const runtimeModule=require('../../src/runtimes/opencode-v2-managed.cjs');
  if(!require('../../src/runtimes/opencode-model.cjs').validManagedModel(model))return null;
  const specs={read:['runDirectReadProbe','native-read-one-file'],edit:['runDirectEditProbe','native-edit-one-file'],
   test:['runDirectQaProbe','native-fixed-mcp-check']};
  if(executionPath==='direct'&&specs[capability]){
   const [runner,profile]=specs[capability];
   selected={fixture:capability,version:runtimeModule.VERSION,run:runtimeModule[runner],profile};
  }
  if(executionPath==='managed-worker'&&process.platform==='win32'&&['read','edit','test'].includes(capability)){
   const work=require('../../src/setup/managed-opencode-rehearsal.cjs');
   const edit=require('../../src/setup/managed-opencode-edit.cjs'),qa=require('../../src/setup/managed-opencode-qa.cjs');
   if(qa.supports(capability,model))
    selected={version:qa.VERSION,run:qa.runDashboardProbe,profile:'owner-reviewed-opencode-managed-fixed-qa',requiresApprovedWorkspace:true,workspacePurpose:'fixed-qa'};
   else if(edit.supports(capability,model))
    selected={version:edit.VERSION,run:edit.runDashboardProbe,profile:'owner-reviewed-opencode-managed-edit',requiresApprovedWorkspace:true};
   else if(work.supports(capability,model))
    selected={version:work.VERSION,run:({data})=>work.runDashboardProbe({operation:capability,model,data}),profile:'isolated-opencode-managed-'+capability+'-codex-coordinator',requiresCodexProfile:true};
  }
  if(executionPath==='managed-coordinator'&&capability==='delegate'&&process.platform==='win32'&&model===runtimeModule.MODEL){
   const rehearsal=require('../../src/setup/ceo-rehearsal.cjs');
   if(typeof rehearsal.runDashboardProbe==='function')
    selected={version:rehearsal.VERSION||'ceo-rehearsal-v1',run:rehearsal.runDashboardProbe,profile:'isolated-opencode-routine-codex-notetaker'};
  }
 }
 if(typeof selected?.run!=='function')return null;
 const bound={runtime,model,capability,executionPath,runtimeFingerprint,version:CONTRACT+':'+selected.version,
  profileIdentity:createHash('sha256').update(JSON.stringify([runtime,executionPath,selected.profile])).digest('hex')};
 return {...selected,...bound};
}
function describeCapabilityCompatibility(provider,allow=false){
 if(!provider||!['codex','opencode','copilot'].includes(provider.id))return {models:[]};
 const list=provider.id==='opencode'?[...(provider.pilotModels||[]),...(provider.directModels||[])]:provider.models||[];
 const ready=allow&&(provider.id!=='codex'||provider.codexAccount==='connected');
 const seen=new Set(),models=[];
 for(const m of list){
  if(typeof m?.id!=='string'||!m.id||seen.has(m.id))continue;
  seen.add(m.id);
  const checks=CAPABILITIES.flatMap(capability=>pathsFor(capability).map(executionPath=>{
   const candidate=provider.capabilityBindings?.[m.id];
   const runtimeFingerprint=validFingerprint(candidate)?candidate:null;
   const bound=targetCapability({runtime:provider.id,model:m.id,capability,executionPath,runtimeFingerprint});
   const needsProfile=bound?.requiresCodexProfile===true&&!provider.managedCodexProfileReady;
   const unavailableReason=!bound&&executionPath==='managed-worker'?
    provider.id==='codex'&&['edit','test'].includes(capability)?require('../../src/setup/managed-codex-work.cjs').unavailableReason?.(capability,m.id):
    provider.id==='opencode'?require('../../src/setup/managed-opencode-rehearsal.cjs').unavailableReason?.(capability,m.id):null:null;
   const runnable=!!bound&&ready&&!!runtimeFingerprint&&!needsProfile;
   const reason=runnable?bound.workspacePurpose==='fixed-qa'?'Run one fixed check in the approved synthetic workspace. No shell command or file edit is authorized.':bound.requiresApprovedWorkspace===true?'Review and run one managed edit in the approved synthetic workspace. The current agent assignments are not changed.':'Run this isolated check to verify the selected capability.':
    needsProfile?'Prepare the separate Codex compatibility profile and sign in using multivision compatibility codex prepare.':
    bound&&!runtimeFingerprint?'Refresh connections. The current runtime and model identity are not verified.':
    bound?'Open the normal owner dashboard with a connected runtime to run this diagnostic.':
    unavailableReason?unavailableReason:
    executionPath==='managed-worker'?'No independent managed worker diagnostic is available for this capability. A direct pass does not verify a Herdr handoff.':
    executionPath==='managed-coordinator'?'No verified isolated coordinator test is available for this runtime and model.':
    capability==='delegate'?'Delegation needs an actual worker handoff; a direct text response cannot verify it.':
    'No direct diagnostic is available for this runtime and model.';
   return {capability,executionPath,label:bound?.workspacePurpose==='fixed-qa'?'Run fixed check':labels[capability],pathLabel:pathLabels[executionPath],runnable,reason,
    ...(bound?{version:bound.version,profileIdentity:bound.profileIdentity,runtimeFingerprint,...(bound.requiresApprovedWorkspace?{requiresApprovedWorkspace:true}:{}),...(bound.workspacePurpose?{workspacePurpose:bound.workspacePurpose}:{})}:{})};
  }));
  models.push({id:m.id,name:m.name||m.id,checks});
 }
 return {models};
}
const records=state=>Array.isArray(state.dashboardCapabilityChecks)?state.dashboardCapabilityChecks:[];
const keyOf=o=>JSON.stringify([o.runtime,o.model,o.capability,o.executionPath,o.version,o.profileIdentity,o.runtimeFingerprint]);
const running=(attempt,now=Date.now())=>!!attempt&&!attempt.finishedAt&&attempt.deadline>now;
function begin(state,ownerId,target,taskId,now=Date.now()){
 if(!validFingerprint(target.runtimeFingerprint))return false;
 const list=records(state),key=keyOf(target),old=list.find(r=>r.ownerId===ownerId&&keyOf(r)===key);
 if(list.some(r=>r.ownerId===ownerId&&running(r.latest,now)))return false;
 const {runtime,model,capability,executionPath,version,profileIdentity,runtimeFingerprint}=target;
 const latest={taskId,startedAt:new Date(now).toISOString(),deadline:now+(executionPath!=='direct'?300000:240000)};
 state.dashboardCapabilityChecks=[...list.filter(r=>r.ownerId!==ownerId||keyOf(r)!==key),
  {ownerId,runtime,model,capability,executionPath,version,profileIdentity,runtimeFingerprint,latest,...(old?.lastPass?{lastPass:old.lastPass}:{})}].slice(-256);
 return true;
}
function finish(state,ownerId,target,taskId,outcome,now=Date.now()){
 const record=records(state).find(r=>r.ownerId===ownerId&&keyOf(r)===keyOf(target));
 if(!record||record.latest?.taskId!==taskId||record.latest.finishedAt)return false;
 const onTime=running(record.latest,now);
 const result=onTime&&outcome?.result==='passed'?'passed':'failed';
 Object.assign(record.latest,{result,finishedAt:new Date(now).toISOString(),
  reason:onTime&&typeof outcome?.reason==='string'?outcome.reason:'The diagnostic ended without a verified result.'});
 if(result==='passed')record.lastPass={...record.latest};
 return true;
}
function lookupCapabilityEvidence(state,ownerId,target){
 const record=records(state).find(r=>r.ownerId===ownerId&&keyOf(r)===keyOf(target));
 return record?{latest:record.latest,lastPass:record.lastPass??null}:null;
}
function publicResults(state,ownerId,now=Date.now(),isCurrent=()=>true){
 return records(state).flatMap(record=>{
  if(record.ownerId!==ownerId||!validFingerprint(record.runtimeFingerprint)||!isCurrent(record))return [];
  const current=targetCapability(record);
  if(!current||keyOf(record)!==keyOf(current))return [];
  const {runtime,model,capability,executionPath,version,profileIdentity,runtimeFingerprint,latest,lastPass}=record;
  const active=running(latest,now);
  const result=latest.result??(active?null:'failed');
  return [{runtime,model,capability,executionPath,version,profileIdentity,runtimeFingerprint,
   latest:{taskId:latest.taskId,startedAt:latest.startedAt,finishedAt:latest.finishedAt??null,running:active,result,
    reason:latest.reason||(!active?'The diagnostic ended without a verified result.':undefined)},
   lastPass:lastPass?{taskId:lastPass.taskId,finishedAt:lastPass.finishedAt}:null}];
 });
}
module.exports={targetCapability,describeCapabilityCompatibility,lookupCapabilityEvidence,publicResults,records,running,begin,finish};
