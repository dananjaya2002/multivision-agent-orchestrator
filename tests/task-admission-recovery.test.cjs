'use strict';
// Characterization only: admission persists before derived reports / runner launch.
// A later reliability patch can change recovery, but must retain the accepted
// record and must never blindly re-submit or dispatch unverified native work.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mv-admission-boundary-')),project=path.join(tmp,'project');
fs.mkdirSync(project);
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.HSO_CONFIG=path.join(tmp,'organization.json');
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');
process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,
 agents:['ceo','engineer'].map(role=>({role,model:'choose-with-codex',effort:'low'})),projects:[{key:'demo',path:project}]}));
const c=require('../src/common.cjs'),m=require('../src/manager.cjs'),history=require('../src/tasks/task-history.cjs'),store=require('../src/tasks/report-store.cjs'),runner=require('../src/runner.cjs');
test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));

const input=id=>({session_id:id,project_key:'demo',goal:'Read-only synthetic characterization of accepted task admission.'});
function persisted(id){
 const state=c.readState(),session=state.sessions[id],task=session.tasks[0];
 assert.equal(session.tasks.length,1);
 assert.deepEqual(state.taskIndex[task.id],{sessionId:id,ownerId:session.ownerId});
 assert.equal(task.state,'queued');
 assert.equal(task.ceoDispatched,undefined);
 assert.equal(session.ceo,null);
 assert.equal(session.runnerPid,null);
 assert.equal(session.runnerLaunch,undefined);
 assert.equal(history.list(id).tasks.find(row=>row.task_id===task.id)?.status,'queued');
 return task;
}
async function failAdmission(id,expected){
 const old=process.env.HSO_TEST_MODE;
 try{
  // Exercise the real reservation path, but all native effects are mocked.
  process.env.HSO_TEST_MODE='0';
  await assert.rejects(m.requestTask(input(id)),expected);
 }finally{process.env.HSO_TEST_MODE=old;}
}
async function proveNoReplay(id,task){
 await assert.rejects(m.requestTask(input(id)),/Another task is active/);
 await runner.sweep();
 assert.equal(persisted(id).id,task.id);
 await history.cancel(id,task.id);
 const cancelled=c.readState().sessions[id].tasks[0];
 assert.equal(cancelled.id,task.id);assert.equal(cancelled.state,'cancelled');
}
test('a metadata-write failure after durable task admission retains the indexed task and dispatches nothing',async t=>{
 const id='admission_metadata_fixture_123';
 await m.registerSession({session_id:id,cwd:project});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 const metadata=t.mock.method(store,'record',()=>{throw Error('Synthetic metadata I/O failure');});
 await failAdmission(id,/Synthetic metadata I\/O failure/);
 assert.equal(spawn.mock.callCount(),0);
 const task=persisted(id);assert.equal(fs.existsSync(path.join(store.directory(task),'metadata.json')),false);
 metadata.mock.restore();
 await proveNoReplay(id,task);assert.equal(spawn.mock.callCount(),0);
});
test('a synchronous launch failure after reservation keeps the accepted task and clears only its own fence',async t=>{
 const id='admission_spawn_fixture_456';
 await m.registerSession({session_id:id,cwd:project});
 const spawn=t.mock.method(c,'spawnRunner',(selected,sweep,env)=>{
  assert.equal(selected,id);assert.equal(sweep,false);
  const session=c.readState().sessions[id];
  assert.equal(session.runnerPid,-1);assert.match(env.HSO_RUNNER_LAUNCH_ID,/^[a-f0-9]{32}$/);
  assert.equal(session.runnerLaunch.id,env.HSO_RUNNER_LAUNCH_ID);assert.equal(session.runnerLaunch.ownerPid,process.pid);
  throw Error('Synthetic runner launch failure');
 });
 await failAdmission(id,/Synthetic runner launch failure/);
 const task=persisted(id);assert.equal(spawn.mock.callCount(),1);
 const meta=JSON.parse(fs.readFileSync(path.join(store.directory(task),'metadata.json'),'utf8'));
 assert.equal(meta.id,task.id);assert.equal(meta.status,'queued');
 await proveNoReplay(id,task);assert.equal(spawn.mock.callCount(),1);
});
