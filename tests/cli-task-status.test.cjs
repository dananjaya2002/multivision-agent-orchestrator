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

test('task list discovers exact owner task IDs in newest-first order without raw reports or foreign tasks',t=>{
 const s=registry(),second='123456789b';
 s.sessions[sid].tasks[0].createdAt='2026-01-01T00:00:00Z';
 s.sessions[sid].tasks.push({id:second,ownerId:owner,state:'running',createdAt:'2026-01-02T00:00:00Z',goal:'PRIVATE NEXT'});
 s.taskIndex[second]={sessionId:sid,ownerId:owner};
 s.sessions.foreign={id:'foreign-session',ownerId:'foreign-owner',tasks:[{id:'dddddddddd',ownerId:'foreign-owner',state:'running',goal:'FOREIGN PRIVATE'}]};
 const f=fixture(t,s),r=f.run('task','list','--json');
 assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');
 const parsed=JSON.parse(r.stdout);
 assert.equal(parsed.schema,1);assert.equal(parsed.status,'ok');assert.equal(parsed.tasks.length,2);
 assert.deepEqual(parsed.tasks.map(row=>row.task_id),[second,id]);
 assert.deepEqual(parsed.tasks[0],{task_id:second,session_tag:sessionTag(sid),state:'running',created_at:'2026-01-02T00:00:00.000Z',report_recorded:false});
 assert.doesNotMatch(r.stdout,/PRIVATE|FOREIGN|dddddddddd/);
 const plain=f.run('task','list');assert.equal(plain.status,0,plain.stderr);assert.match(plain.stdout,/multivision task status TASK_ID/);
 const help=f.run('--help');assert.match(help.stdout,/Tasks and sessions/);assert.match(help.stdout,/task list \[--json\]/);
 const empty=fixture(t,{sessions:{}}).run('task','list','--json');assert.deepEqual(JSON.parse(empty.stdout),{schema:1,status:'ok',tasks:[]});
 s.sessions.foreign.tasks.push({id,ownerId:'foreign-owner',state:'running'});
 const duplicate=fixture(t,s).run('task','list','--json');assert.equal(duplicate.status,1);assert.equal(JSON.parse(duplicate.stdout).reason,'task_identity_unverified');
});

test('session status accepts only the exact saved owner tag and describes blockers without exposing native identifiers',t=>{
 const s=registry();Object.assign(s.sessions[sid],{status:'ending',workers:{engineer:{phase:'ready',name:'PRIVATE AGENT'}},tasks:[{id,ownerId:owner,state:'queued',goal:'PRIVATE GOAL'}]});
 const f=fixture(t,s),tag=sessionTag(sid),r=f.run('session','status',tag,'--json');
 assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');
 assert.deepEqual(JSON.parse(r.stdout),{schema:1,status:'ok',session:{session_tag:tag,state:'ending',task_count:1,recorded_retained_agents:1,recorded_blockers:['active_task','ending_session','retained_agent']}});
 assert.doesNotMatch(r.stdout,/PRIVATE|synthetic-owner-session/);
 const human=f.run('session','status',tag);assert.equal(human.status,0,human.stderr);assert.match(human.stdout,/Saved session state: ending/);assert.match(human.stdout,/not proof of native exit/);
 const bad=f.run('session','status',sid,'--json');assert.equal(bad.status,2);assert.equal(JSON.parse(bad.stdout).reason,'invalid_usage');
 const foreign=registry();foreign.sessions[sid].ownerId='foreign';
 const denied=fixture(t,foreign).run('session','status',tag,'--json');assert.equal(denied.status,1);assert.equal(JSON.parse(denied.stdout).reason,'session_not_found');
 const duplicate=registry();duplicate.sessions.foreign={tag,ownerId:'foreign',tasks:[]};
 const refused=fixture(t,duplicate).run('session','status',tag,'--json');assert.equal(refused.status,1);assert.equal(JSON.parse(refused.stdout).reason,'session_identity_unverified');
});
