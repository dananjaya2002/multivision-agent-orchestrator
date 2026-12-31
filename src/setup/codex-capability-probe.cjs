'use strict';
// Reviewed Codex diagnostic lanes only. Selecting a probe is not permission
// to run it, and no direct result can verify a managed handoff.
function select({capability,executionPath,model}){
 const text=require('../runtimes/codex-direct-text.cjs'),work=require('../runtimes/codex-direct-work.cjs');
 if(!text.validModel(model))return null;
 if(executionPath==='direct'){
  if(capability==='read')return {fixture:'codex-read',version:work.VERSION,run:work.runDirectCodexRead,profile:'codex-read-only-fixed-native-mcp'};
  if(capability==='edit')return {fixture:'codex-edit',version:work.VERSION,run:work.runDirectCodexEdit,profile:'codex-workspace-native-patch'};
  if(capability==='test')return {fixture:'codex-test',version:work.VERSION,run:work.runDirectCodexQa,profile:'codex-read-only-fixed-mcp'};
  return null;
 }
 if(process.platform!=='win32')return null;
 if((capability==='read'&&executionPath==='managed-worker')||(capability==='delegate'&&executionPath==='managed-coordinator')){
  const rehearsal=require('./managed-codex-rehearsal.cjs');
  return {version:rehearsal.VERSION,run:({data})=>rehearsal.runDashboardProbe({model,data}),profile:'isolated-codex-routine-fixed-read-delegate',requiresCodexProfile:true};
 }
 if(executionPath==='managed-worker'&&['edit','test'].includes(capability)){
  const managed=require('./managed-codex-work.cjs');
  if(managed.supports(capability,model))return {version:managed.VERSION,run:({data})=>managed.runDashboardProbe({operation:capability,model,data}),profile:'isolated-codex-managed-'+capability,requiresCodexProfile:true};
 }
 return null;
}
function unavailableReason({capability,executionPath,model}){
 return executionPath==='managed-worker'&&['edit','test'].includes(capability)?require('./managed-codex-work.cjs').unavailableReason?.(capability,model):null;
}
module.exports={select,unavailableReason};
