'use strict';
// Reconciliation uses mocked state and Herdr; use public example roles, never a user's local setup.
process.env.HSO_CONFIG=require('node:path').resolve(__dirname,'../examples/organization.example.json');
const test=require('node:test');const assert=require('node:assert/strict');
const c=require('../src/common.cjs');const {reconcile}=require('../src/reconcile-initialized-worker.cjs');
test('acknowledgment reconciliation requires owner attestation and a ready matching live identity',async()=>{
 const id='owner_initialization_test',tag=c.sessionTag(id);
 const r={role:'engineer',name:`hso${tag}e`,paneId:'w8:p2',workspaceId:'w8',phase:'initializing',initializationAttemptedAt:'2026-11-12',initialized:false};
 const s={id,tag,status:'active',tasks:[],workers:{engineer:r}};
 let live={name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'codex',agent_status:'done',interactive_ready:true,terminal_id:'term1'};
 const savedState=c.withState,savedHerdr=c.herdr;let calls=0;
 c.withState=async fn=>fn({sessions:{[id]:s}});
 c.herdr=async args=>{assert.deepEqual(args,['agent','list']);calls++;return {result:{agents:[live]}};};
 const confirm='--confirm-role-acknowledgment';
 try{
  await assert.rejects(reconcile(tag,'engineer'),/Owner must inspect/);assert.equal(calls,0);
  for(const patch of [{agent_status:'working'},{interactive_ready:false},{workspace_id:'wrong'},{name:'other'}]){
   const original=live;live={...live,...patch};await assert.rejects(reconcile(tag,'engineer',confirm),/not verifiably ready/);live=original;assert.equal(r.initialized,false);
  }
  s.tasks=[{state:'running'}];await assert.rejects(reconcile(tag,'engineer',confirm),/pending work/);s.tasks=[];
  assert.equal((await reconcile(tag,'engineer',confirm)).prompt_resent,false);
  assert.equal(r.phase,'ready');assert.equal(r.initialized,true);
  assert.equal(r.initializationAttemptedAt,'2026-11-12');
  assert.equal((await reconcile(tag,'engineer',confirm)).already_initialized,true);
 }finally{c.withState=savedState;c.herdr=savedHerdr;}
});
