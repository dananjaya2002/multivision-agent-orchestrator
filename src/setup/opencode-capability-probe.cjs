'use strict';
// OpenCode direct and owner-reviewed managed fixture lanes are distinct.
// In particular, fixed QA is not general project QA permission.
function select({capability,executionPath,model}){
 const runtime=require('../runtimes/opencode-v2-managed.cjs');
 if(!require('../runtimes/opencode-model.cjs').validManagedModel(model))return null;
 const specs={read:['runDirectReadProbe','native-read-one-file'],edit:['runDirectEditProbe','native-edit-one-file'],test:['runDirectQaProbe','native-fixed-mcp-check']};
 if(executionPath==='direct'&&Object.hasOwn(specs,capability)){
  const [runner,profile]=specs[capability];
  return {fixture:capability,version:runtime.VERSION,run:runtime[runner],profile};
 }
 if(executionPath==='managed-worker'&&process.platform==='win32'&&['read','edit','test'].includes(capability)){
  const work=require('./managed-opencode-rehearsal.cjs'),edit=require('./managed-opencode-edit.cjs'),qa=require('./managed-opencode-qa.cjs');
  if(qa.supports(capability,model))return {version:qa.VERSION,run:qa.runDashboardProbe,profile:'owner-reviewed-opencode-managed-fixed-qa',requiresApprovedWorkspace:true,workspacePurpose:'fixed-qa'};
  if(edit.supports(capability,model))return {version:edit.VERSION,run:edit.runDashboardProbe,profile:'owner-reviewed-opencode-managed-edit',requiresApprovedWorkspace:true};
  if(work.supports(capability,model))return {version:work.VERSION,run:({data})=>work.runDashboardProbe({operation:capability,model,data}),profile:'isolated-opencode-managed-'+capability+'-codex-coordinator',requiresCodexProfile:true};
 }
 if(executionPath==='managed-coordinator'&&capability==='delegate'&&process.platform==='win32'&&model===runtime.MODEL){
  const rehearsal=require('./ceo-rehearsal.cjs');
  if(typeof rehearsal.runDashboardProbe==='function')return {version:rehearsal.VERSION||'ceo-rehearsal-v1',run:rehearsal.runDashboardProbe,profile:'isolated-opencode-routine-codex-notetaker'};
 }
 return null;
}
function unavailableReason({capability,executionPath,model}){
 return executionPath==='managed-worker'?require('./managed-opencode-rehearsal.cjs').unavailableReason?.(capability,model):null;
}
module.exports={select,unavailableReason};
