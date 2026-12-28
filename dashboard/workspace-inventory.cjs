'use strict';
const {ownerWorkspaceRows}=require('../src/lifecycle/workspace-lifecycle.cjs');
// Saved layout ownership is evidence for cleanup review, not current presence.
// Never change those records while answering an inventory GET.
async function managedWorkspaceInventory(state,owner,{roster=()=>require('./herdr-sessions.cjs').createSessionFinder().defaultWorkspaceRoster()}={}){
 const rows=ownerWorkspaceRows(state,owner,{limit:Infinity});
 if(!rows.length)return {workspaces:[]};
 try{
  const observed=await roster();
  if(!Array.isArray(observed)||observed.some(w=>typeof w?.id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(w.id))||new Set(observed.map(w=>w.id)).size!==observed.length)throw Error('Unverified roster');
  const open=new Set(observed.map(w=>w.id)),visible=rows.filter(w=>open.has(w.id));
  return {workspaces:visible.slice(0,30).map(w=>({...w,presence:'open'})),inspection:'verified',hiddenAbsent:rows.length-visible.length};
 }catch{
  return {workspaces:rows.slice(0,30).map(w=>({...w,presence:'unverified',previewAvailable:false,reason:'Current workspace inventory unavailable. Refresh when Herdr is running.'})),inspection:'unavailable',hiddenAbsent:0};
 }
}
module.exports={managedWorkspaceInventory};