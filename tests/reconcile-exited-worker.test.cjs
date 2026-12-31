'use strict';
// Reconciliation uses mocked state and Herdr; use public example roles, never a user's local setup.
process.env.HSO_CONFIG=require('node:path').resolve(__dirname,'../examples/organization.example.json');
const test=require('node:test');
const assert=require('node:assert/strict');
const {verifyShell}=require('../src/reconcile-exited-worker.cjs');
const {reconcile}=require('../src/reconcile-exited-worker.cjs');
const c=require('../src/common.cjs');
const record={name:'owned',paneId:'w6:p1',workspaceId:'w6'};
const pane={pane_id:'w6:p1',workspace_id:'w6'};
const shell={pane_id:'w6:p1',shell_pid:42,foreground_process_group_id:42,foreground_processes:[{pid:42,name:'powershell.exe'}]};
test('reconciliation accepts only a verified empty shell in the recorded pane',()=>{
 assert.doesNotThrow(()=>verifyShell(record,[],pane,shell));
 for(const [roster,p,processInfo] of [
  [[{pane_id:'w6:p1',agent:'codex'}],pane,shell],
  [[{name:'owned',pane_id:'w9:p1'}],pane,shell],
  [[],{...pane,workspace_id:'w9'},shell],
  [[],{...pane,agent:'codex'},shell],
  [[],pane,{...shell,foreground_process_group_id:99}],
  [[],pane,{...shell,foreground_processes:[{pid:42,name:'node.exe'}]}],
  [[],pane,{...shell,foreground_processes:[]}],
  [[],pane,{...shell,foreground_processes:[...shell.foreground_processes,{pid:99,name:'codex.exe'}]}],
  [null,pane,shell]
 ])assert.throws(()=>verifyShell(record,roster,p,processInfo));
});
test('owner reconciliation changes only the requested ended worker and rejects active work',async()=>{
 const id='test_reconciliation_owner',tag=c.sessionTag(id);
 const worker={...record,role:'qa',name:`hso${tag}q`,phase:'started'};
 const state={sessions:{[id]:{id,tag,endRequestedAt:'2026-11-12',tasks:[],workers:{qa:worker}},other:{id:'unrelated',tag:'other',workers:{}}}};
 const unrelated=JSON.stringify(state.sessions.other);
 const originalState=c.withState,originalHerdr=c.herdr;
 const calls=[];
 c.withState=async fn=>fn(state);
 c.herdr=async args=>{
  calls.push(args);
  return {result:args[0]==='agent'?{agents:[]}:args[1]==='get'?{pane}:{process_info:shell}};
 };
 try{
  state.sessions[id].tasks=[{state:'running'}];
  await assert.rejects(reconcile(tag,'qa'),/pending work/);
  assert.equal(worker.phase,'started');assert.equal(calls.length,0);
  state.sessions[id].tasks=[];
  assert.equal((await reconcile(tag,'qa')).phase,'exited');
  assert.equal(worker.exitVerification,'owner_reconciled_foreground_shell');
  assert.equal(JSON.stringify(state.sessions.other),unrelated);
  assert.ok(calls.every(args=>['list','get','process-info'].includes(args[1])));
  assert.equal((await reconcile(tag,'qa')).already_exited,true);
 }finally{c.withState=originalState;c.herdr=originalHerdr;}
});
