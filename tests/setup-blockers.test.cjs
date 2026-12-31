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