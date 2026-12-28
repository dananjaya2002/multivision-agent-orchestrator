'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {verifyExitTarget}=require('../src/runtimes/failed-startup-exit.cjs');
const rec={name:'owned',paneId:'w9:p3',workspaceId:'w9'},evidence={terminalId:'term1',shellPid:1,pid:2};
const agent={agent:'codex',agent_status:'idle',pane_id:rec.paneId,workspace_id:rec.workspaceId,terminal_id:'term1'};
const pane={pane_id:rec.paneId,workspace_id:rec.workspaceId,terminal_id:'term1'};
const processInfo={pane_id:rec.paneId,shell_pid:1,foreground_process_group_id:2,foreground_processes:[{pid:2,name:'node.exe',argv:['node.exe','C:\\codex\\bin\\codex.js']}]};
const explain={state:'idle',visible_blocker:false,visible_working:false},screen='› Ask Codex to do anything';
test('failed-startup exit requires matching launch terminal/process and visible idle prompt',()=>{
 assert.equal(verifyExitTarget(rec,evidence,[agent],pane,processInfo,explain,screen),true);
 for(const patch of [{agent_status:'working'},{name:'other'},{terminal_id:'new'},{workspace_id:'other'}])
  assert.equal(verifyExitTarget(rec,evidence,[{...agent,...patch}],pane,processInfo,explain,screen),false);
 assert.equal(verifyExitTarget(rec,evidence,[agent],pane,{...processInfo,foreground_process_group_id:3},explain,screen),false);
 assert.equal(verifyExitTarget(rec,evidence,[agent],pane,processInfo,{...explain,visible_blocker:true},screen),false);
 assert.equal(verifyExitTarget(rec,evidence,[agent],pane,processInfo,explain,screen+'\nWaiting for startup'),false);
 assert.equal(verifyExitTarget(rec,null,[agent],pane,processInfo,explain,screen),false);
});
test('recovery requires explicit release, submits exit once and waits for verified shell',async()=>{
 const c=require('../src/common.cjs'),runner=require('../src/runner.cjs'),recovery=require('../src/runtimes/failed-startup-exit.cjs');
 const id='explicit_failed_startup_owner',tag=c.sessionTag(id);
 const record={...rec,name:`hso${tag}q`,role:'qa',phase:'workspace_created'};
 const owner={id,tag,status:'active',workers:{qa:record},ceo:null,tasks:[]};
 const originalState=c.withState,originalHerdr=c.herdr,originalInspect=recovery.inspect,originalRead=c.readHerdrPane;
 let inspections=0,exits=0,atShell=false;
 c.withState=async fn=>fn({sessions:{[id]:owner}});
 c.readHerdrPane=async()=> 'verified idle shell';
 recovery.inspect=async()=>{inspections++;return true;};
 c.herdr=async args=>{
  if(args[0]==='agent'){assert.deepEqual(args,['agent','prompt',record.paneId,'/exit']);exits++;return {result:{}};}
  if(args[1]==='get')return {result:{pane:{pane_id:record.paneId,workspace_id:record.workspaceId,...atShell?{}:{agent:'codex'}}}};
  return {result:{process_info:{pane_id:record.paneId,shell_pid:1,foreground_process_group_id:atShell?1:2,
   foreground_processes:[{pid:atShell?1:2,name:atShell?'powershell.exe':'node.exe'}]}}};
 };
 try{
  assert.equal(await runner.tryRetire(id,'qa',owner,[],[]),false);assert.equal(inspections,0);
  record.releaseRequestedAt=new Date().toISOString();
  assert.equal(await runner.tryRetire(id,'qa',owner,[],[]),false);
  assert.equal(inspections,2);assert.equal(exits,1);assert.equal(record.phase,'exiting');
  assert.equal(await runner.tryRetire(id,'qa',owner,[],[]),false);assert.equal(exits,1);
  c.readHerdrPane=async()=>{throw new Error('Terminal output unavailable');};
  atShell=true;assert.equal(await runner.tryRetire(id,'qa',owner,[],[]),true);assert.equal(record.phase,'exited');
  assert.equal(record.exitShellOutputHash,null);
 }finally{c.withState=originalState;c.herdr=originalHerdr;recovery.inspect=originalInspect;c.readHerdrPane=originalRead;}
});
