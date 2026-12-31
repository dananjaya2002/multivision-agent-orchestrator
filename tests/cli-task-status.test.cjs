'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {localOwnerId}=require('../src/local-owner-id.cjs');
const {sessionTag}=require('../src/session-identity.cjs');
const cli=require.resolve('../src/cli.cjs');
const owner=localOwnerId(),sid='synthetic-owner-session',id='123456789a';
function fixture(t,state,overrides={}){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'mv-cli-status-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const data=path.join(home,'data'),file=path.join(data,'state.json');
 fs.mkdirSync(data);fs.writeFileSync(file,JSON.stringify(state));
 const before=fs.readFileSync(file);
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(HSO_|HERDR_|NODE_OPTIONS$)/i.test(key)));
 Object.assign(env,{HSO_DATA_DIR:data},overrides);
 return {run:(...args)=>{
  const r=spawnSync(process.execPath,[cli,...args],{cwd:home,env,encoding:'utf8',timeout:10000});
  assert.ifError(r.error);
  assert.deepEqual(fs.readFileSync(file),before,'read-only command changed state');
  assert.deepEqual(fs.readdirSync(data),['state.json'],'read-only command created application data');
  return r;
 }};
}
function registry(){
 return {version:4,sessions:{[sid]:{id:sid,tag:sessionTag(sid),ownerId:owner,status:'closed',tasks:[{id,ownerId:owner,state:'needs_review',projectKey:'demo',reportPath:'PRIVATE REPORT LOCATION',goal:'PRIVATE GOAL'}]}},taskIndex:{[id]:{sessionId:sid,ownerId:owner}}};
}
test('new exact task status is a read-only owner snapshot and old task-report JSON remains unchanged',t=>{
 const f=fixture(t,registry());
 const old=f.run('task-report',id);
 assert.equal(old.status,0,old.stderr);
 assert.deepEqual(JSON.parse(old.stdout),{task_id:id,status:'needs_review',report_path:'PRIVATE REPORT LOCATION'});
 const r=f.run('task','status',id,'--json');
 assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');
 assert.deepEqual(JSON.parse(r.stdout),{schema:1,status:'ok',task:{task_id:id,session_tag:sessionTag(sid),state:'needs_review',report_recorded:true,workflow:null,observation:'owner_review_required'}});
 assert.doesNotMatch(r.stdout,/PRIVATE/);
 const help=f.run('--help');assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/task status TASK_ID/);
});


test('exact lookup refuses malformed, unknown, foreign, duplicate and mismatched task records without revealing raw details',t=>{
 let f=fixture(t,registry()),r;
 for(const args of [['task','status','123','--json'],['task','status',id,'--json','x']]){
  r=f.run(...args);assert.equal(r.status,2);assert.equal(r.stderr,'');assert.equal(JSON.parse(r.stdout).reason,'invalid_usage');
 }
 r=f.run('task','status','abcdef0123','--json');assert.equal(r.status,1);assert.equal(JSON.parse(r.stdout).reason,'task_not_found');
 for(const [change,reason] of [
  [s=>{s.sessions[sid].ownerId='foreign';s.sessions[sid].tasks[0].ownerId='foreign';},'task_not_found'],
  [s=>{s.sessions.other={id:'other',tasks:[{id,ownerId:'foreign'}]};},'task_identity_unverified'],
  [s=>{s.taskIndex[id].sessionId='foreign';},'task_identity_unverified'],
  [s=>{s.sessions[sid].tasks[0].state='PRIVATE STATE';},'task_identity_unverified'],
  [s=>{s.sessions.other={tasks:[null]};},'state_unverified']
 ]){
  const state=registry();change(state);f=fixture(t,state);r=f.run('task','status',id,'--json');
  assert.equal(r.status,1);assert.equal(r.stderr,'');assert.equal(JSON.parse(r.stdout).reason,reason);assert.doesNotMatch(r.stdout,/PRIVATE|foreign/);
 }
});
test('saved completion and uncertain delivery are distinct from verified success',t=>{
 for(const [patch,expected] of [
  [{state:'completed',reportPath:'PRIVATE PATH'},'completion_unverified'],
  [{state:'reported'},'completion_unverified'],
  [{state:'awaiting_report',ceoDispatchAttempt:{state:'pending',prompt:'PRIVATE PROMPT'}},'delivery_uncertain'],
  [{state:'awaiting_report',ceoStatus:'blocked'},'owner_review_required'],
  [{state:'running'},'pending'],
  [{state:'cancelled',lifecycleRequest:{action:'parallel_read_allocate'}},'owner_review_required'],
  [{state:'failed'},'failed'],
  [{state:'completed',workflow:{ledger:'corrupt'}},'owner_review_required']
 ]){
  const s=registry();Object.assign(s.sessions[sid].tasks[0],patch);
  const r=fixture(t,s).run('task','status',id,'--json');
  assert.equal(r.status,0,r.stderr);const value=JSON.parse(r.stdout);
  assert.equal(value.task.observation,expected);assert.doesNotMatch(r.stdout,/PRIVATE/);
 }
});

test('human diagnostics provide bounded guidance and command-scoped help without native effects',t=>{
 const state=registry();state.sessions[sid].tasks[0].ceoDispatchAttempt={state:'pending'};
 const f=fixture(t,state),r=f.run('task','status',id);
 assert.equal(r.status,0,r.stderr);
 assert.match(r.stdout,/Observation: delivery uncertain/);
 assert.match(r.stdout,/Inspect the existing assignment; do not resend\./);
 assert.doesNotMatch(r.stdout,/PRIVATE/);
 const help=f.run('task','status','--help');
 assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/exact ten-character hexadecimal ID/);
});

test('saved task status refuses a Herdr agent context before returning owner details',t=>{
 const f=fixture(t,registry(),{HERDR_PANE_ID:'synthetic-pane'});
 const r=f.run('task','status',id,'--json');
 assert.equal(r.status,1);assert.equal(r.stderr,'');
 assert.equal(JSON.parse(r.stdout).reason,'owner_terminal_required');
 assert.doesNotMatch(r.stdout,/PRIVATE|123456789a/);
});
