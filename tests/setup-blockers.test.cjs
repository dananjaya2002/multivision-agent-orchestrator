'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {sessionTag}=require('../src/session-identity.cjs');
const {summarize}=require('../src/setup/integration-blockers.cjs');
const owner='local-owner',id='owned-session',tag=sessionTag(id);
const session=(extra={})=>({id,tag,ownerId:owner,status:'ending',runnerPid:null,tasks:[],workers:{},ceo:{phase:'exited'},...extra});
const inspect=(sessions,processCount=()=>0)=>summarize({sessions},{ownerId:owner,runnerActive:pid=>pid===42,processCount});
test('ending and retained records are distinguished from active tasks and processes without revealing private fields',async()=>{
 const state={[id]:session({tasks:[{state:'needs_review',goal:'PRIVATE GOAL',reportPath:'PRIVATE PATH'}],secret:'PRIVATE SECRET'}),
  foreign:session({id:'foreign',tag:sessionTag('foreign'),ownerId:'other-owner',status:'idle',runnerPid:42,ceo:{phase:'ready'},tasks:[{state:'running',lifecycleRequest:{}}]})};
 const before=structuredClone(state),result=await inspect(state,()=>2);
 assert.equal(result.integration,'blocked');assert.equal(result.package_removal,'blocked');
 assert.deepEqual(result.sessions[0],{session_tag:tag,reasons:['ending_session']});
 assert.deepEqual(result.sessions[1],{reasons:['active_runner','active_task','pending_lifecycle','retained_agent']});
 assert.equal(result.other_or_unverified_package_processes,2);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE|other-owner|foreign/);assert.deepEqual(state,before);
});
test('no recorded blockers is not an assertion of safe removal, and unavailable process inventory is explicit',async()=>{
 const result=await inspect({},()=>{throw Error('not available');});
 assert.equal(result.integration,'no_recorded_blockers');assert.equal(result.package_removal,'unverified');
 assert.equal(result.other_or_unverified_package_processes,null);
});
test('malformed state and duplicate tags are not reported as clear or current-owner identifiers',async()=>{
 assert.equal((await inspect(null)).integration,'unverified');
 const state={[id]:session(),duplicate:session()};const result=await inspect(state);
 assert.ok(result.sessions.every(s=>!s.session_tag));
 assert.equal((await inspect({[id]:session({tasks:[null]})})).integration,'unverified');
});
test('CLI blocker diagnostics work without Codex or Herdr or creating a data directory',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mv-setup-blockers-'));
 try{
  const data=path.join(temp,'unused-data');
  const env={...process.env,HSO_DATA_DIR:data,CODEX_HOME:path.join(temp,'unused-codex'),PATH:'',Path:'',HERDR_ENV:'',HERDR_PANE_ID:''};
  const result=spawnSync(process.execPath,[path.join(__dirname,'../src/cli.cjs'),'setup','blockers'],{env,encoding:'utf8',timeout:20000});
  assert.equal(result.status,0,result.stderr);const parsed=JSON.parse(result.stdout);
  assert.equal(parsed.integration,'no_recorded_blockers');assert.equal(fs.existsSync(data),false);
  assert.equal(fs.existsSync(env.CODEX_HOME),false);
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
});
test('setup diagnostic and integration guard fail closed on malformed records and uncertain runner proof',async()=>{
 const {ensureIdle}=require('../src/setup/setup-lifecycle.cjs');
 const {summarize}=require('../src/setup/integration-blockers.cjs');
 for(const [state,runnerActive] of [
  [{sessions:{a:{tasks:[null]}}},()=>false],
  [{sessions:{a:{runnerPid:0}}},()=>false],
  [{sessions:{a:{ceo:{paneId:'p1'}}}},()=>false],
  [{sessions:{a:{runnerPid:42}}},()=>{throw Error('probe unavailable');}]
 ]){
  const result=await summarize(state,{ownerId:'owner',runnerActive,processCount:async()=>0});
  assert.equal(result.integration,'unverified');
  await assert.rejects(ensureIdle(false,{readState:()=>state,runnerActive}),/verify/i);
 }
});

test('blocker diagnostic distinguishes exact package path matches and unreadable Node command lines without exposing them',async()=>{
 const processInventory=async()=>[{pid:101,reason:'package_path_match',commandLine:'PRIVATE TOKEN'},{pid:202,reason:'command_line_unavailable'}];
 const result=await summarize({sessions:{}},{ownerId:owner,runnerActive:()=>false,processInventory});
 assert.equal(result.package_removal,'blocked');
 assert.equal(result.other_or_unverified_package_processes,2);
 assert.deepEqual(result.process_blockers,[{pid:101,reason:'package_path_match'},{pid:202,reason:'command_line_unavailable'}]);
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE TOKEN/);
 const unknown=await summarize({sessions:{}},{ownerId:owner,runnerActive:()=>false,
  processInventory:async()=>[{pid:101,reason:'package_path_match'},{pid:101,reason:'command_line_unavailable'}]});
 assert.equal(unknown.package_removal,'unverified');
 assert.equal(unknown.process_blockers,null);
});


test('native package inventory identifies a disposable matching Node process without exposing its command line', {skip:process.platform!=='win32'}, async()=>{
 const {spawn}=require('node:child_process'),{once}=require('node:events'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
 const {packageProcessInventory}=require('../src/setup/package-process-inventory.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-process-probe-'));
 const child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)',root,'PRIVATE FIXTURE MARKER'],{stdio:'ignore',windowsHide:true});
 try{
  await once(child,'spawn');
  const rows=await packageProcessInventory(root);
  assert.ok(rows.some(row=>row.pid===child.pid&&row.reason==='package_path_match'));
  assert.ok(!rows.some(row=>row.pid===process.pid));
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE FIXTURE MARKER|mv-process-probe-/);
 }finally{if(child.exitCode===null){child.kill();await once(child,'exit');}fs.rmdirSync(root);}
});
test('package inventory parser rejects malformed, duplicated and self process records',async()=>{
 const {packageProcessInventory}=require('../src/setup/package-process-inventory.cjs');
 for(const bad of ['not json','{}','[{"pid":0,"reason":"package_path_match"}]',JSON.stringify([{pid:process.pid,reason:'package_path_match'}]),JSON.stringify([{pid:102,reason:'unexpected'}])]){
  await assert.rejects(packageProcessInventory('fixture',{run:async()=>bad}),/verify/i);
 }
 assert.deepEqual(await packageProcessInventory('fixture',{run:async()=>'[]'}),[]);
});

test('diagnostic lists only uniquely indexed active owner task IDs and never raw lifecycle data',async()=>{
 const tid='deadbeef00',other='deadbeef01',state={sessions:{[id]:session({tasks:[
  {id:tid,ownerId:owner,state:'queued',goal:'PRIVATE GOAL'},
  {id:other,ownerId:owner,state:'PRIVATE STATE',lifecycleRequest:{secret:'PRIVATE DETAIL'}}]}),
  another:{id:'another',ownerId:'foreign',tag:sessionTag('another'),status:'active',workers:{},tasks:[{id:tid,ownerId:'foreign',state:'queued'}]}},
  taskIndex:{[tid]:{sessionId:id,ownerId:owner},[other]:{sessionId:id,ownerId:owner}}};
 const result=await summarize(state,{ownerId:owner,runnerActive:()=>false,processCount:async()=>0});
 assert.deepEqual(result.sessions[0].tasks,[{task_id:other,state:'recorded_lifecycle'}]);
 assert.ok(!result.sessions[1].tasks);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});

test('unresolved runner launch fences block integration changes even when no task or process is active',async()=>{
 const {ensureIdle}=require('../src/setup/setup-lifecycle.cjs');
 const launch={id:'ab'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 const state={sessions:{[id]:session({status:'active',runnerPid:72,runnerLaunch:launch})}};
 const before=structuredClone(state),result=await inspect(state.sessions);
 assert.equal(result.integration,'blocked');assert.equal(result.package_removal,'blocked');
 assert.deepEqual(result.sessions[0].reasons,['runner_launch_pending']);
 await assert.rejects(ensureIdle(false,{readState:()=>state,runnerActive:()=>false}),/active MultiVision work/i);
 assert.deepEqual(state,before);
 for(const bad of [{runnerPid:null,runnerLaunch:launch},{runnerPid:72,runnerLaunch:{...launch,id:'PRIVATE INVALID FENCE'}},{runnerPid:-1,runnerLaunch:{...launch,ownerPid:0}}]){
  const invalid={sessions:{[id]:session({status:'active',...bad})}},view=await inspect(invalid.sessions);
  assert.equal(view.integration,'unverified');assert.equal(view.package_removal,'unverified');
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE INVALID/);
  await assert.rejects(ensureIdle(false,{readState:()=>invalid,runnerActive:()=>false}),/verify/i);
 }
});
