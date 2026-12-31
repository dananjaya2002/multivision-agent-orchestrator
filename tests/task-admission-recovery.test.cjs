'use strict';
// A durable acceptance survives derived write and fenced launch failures.
// Recovery must retain the accepted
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
 assert.equal(history.status(id,task.id).launch_status,'blocked');
 assert.equal(history.list(id).tasks.find(row=>row.task_id===task.id)?.launch_status,'blocked');
 return task;
}
async function failAdmission(id,reason){
 const old=process.env.HSO_TEST_MODE;
 try{
  // Exercise the real reservation path, but all native effects are mocked.
  process.env.HSO_TEST_MODE='0';
  const receipt=await m.requestTask(input(id));
  assert.match(receipt.task_id,/^[a-f0-9]{10}$/);assert.equal(receipt.state,'queued');
  assert.equal(receipt.launch_status,'blocked');assert.equal(receipt.launch_reason,reason);
  assert.equal(receipt.owner_action_required,true);assert.match(receipt.message,/do not submit again/i);
  return receipt;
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
 const receipt=await failAdmission(id,'report_preparation_failed');
 assert.equal(spawn.mock.callCount(),0);
 const task=persisted(id);assert.equal(task.id,receipt.task_id);assert.equal(fs.existsSync(path.join(store.directory(task),'metadata.json')),false);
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
 const receipt=await failAdmission(id,'runner_launch_failed');
 const task=persisted(id);assert.equal(task.id,receipt.task_id);assert.equal(spawn.mock.callCount(),1);
 const meta=JSON.parse(fs.readFileSync(path.join(store.directory(task),'metadata.json'),'utf8'));
 assert.equal(meta.id,task.id);assert.equal(meta.status,'queued');
 await proveNoReplay(id,task);assert.equal(spawn.mock.callCount(),1);
});

test('unstarted blocked work cannot be picked by an unfenced runner and owner can recover the exact same task once',async t=>{
 const id='admission_resume_fixture_789';await m.registerSession({session_id:id,cwd:project});
 const metadata=t.mock.method(store,'record',()=>{throw Error('Synthetic metadata failure');});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected launch before reviewed recovery');});
 const receipt=await failAdmission(id,'report_preparation_failed'),task=persisted(id);
 await runner.runSession(id);
 assert.equal(persisted(id).id,task.id);assert.equal(spawn.mock.callCount(),0);
 metadata.mock.restore();spawn.mock.restore();
 let launches=0;const resumedSpawn=t.mock.method(c,'spawnRunner',(selected,sweep,env)=>{assert.equal(selected,id);assert.equal(sweep,false);assert.match(env.HSO_RUNNER_LAUNCH_ID,/^[a-f0-9]{32}$/);launches++;return 345678901;});
 const old=process.env.HSO_TEST_MODE;
 try{process.env.HSO_TEST_MODE='0';const resumed=await m.resumeTask(id,receipt.task_id);assert.equal(resumed.task_id,receipt.task_id);assert.equal(resumed.state,'queued');assert.equal(launches,1);await assert.rejects(m.resumeTask(id,receipt.task_id));assert.equal(launches,1);}
 finally{process.env.HSO_TEST_MODE=old;}
 const current=c.readState().sessions[id];assert.equal(current.tasks.length,1);assert.equal(current.tasks[0].id,task.id);assert.equal(current.tasks[0].deadlineAt,task.deadlineAt);assert.equal(current.tasks[0].admission.phase,'ready');assert.equal(current.tasks[0].ceoDispatched,undefined);assert.equal(current.runnerPid,345678901);assert.equal(resumedSpawn.mock.callCount(),1);
 assert.equal(JSON.parse(fs.readFileSync(path.join(store.directory(current.tasks[0]),'metadata.json'),'utf8')).id,task.id);
 await history.cancel(id,task.id);
});

test('sweep blocks abandoned unfenced preparation without dispatching or changing the original task',async t=>{
 const id='admission_abandoned_fixture_123';await m.registerSession({session_id:id,cwd:project});
 const metadata=t.mock.method(store,'record',()=>{throw Error('Synthetic metadata failure');});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 const receipt=await failAdmission(id,'report_preparation_failed');const before=persisted(id);
 metadata.mock.restore();
 const deadPid=2147483646,livePid=2147483645;
 const active=c.runnerActive;const check=t.mock.method(c,'runnerActive',pid=>pid===deadPid?false:pid===livePid?true:active(pid));
 await c.withState(st=>{const a=st.sessions[id].tasks[0].admission;a.phase='preparing';delete a.reason;a.ownerPid=livePid;});
 await runner.sweep();assert.equal(c.readState().sessions[id].tasks[0].admission.phase,'preparing');
 await c.withState(st=>{st.sessions[id].tasks[0].admission.ownerPid=deadPid;});
 const result=await runner.sweep();assert.equal(result.exit_code,0);
 const after=persisted(id);assert.equal(after.id,receipt.task_id);assert.equal(after.deadlineAt,before.deadlineAt);assert.equal(after.admission.reason,'preparation_interrupted');
 assert.equal(spawn.mock.callCount(),0);await history.cancel(id,receipt.task_id);check.mock.restore();
});

test('blocked admission cannot recover against changed configuration, deadline, cancellation, native scope or an unknown runner',async t=>{
 const id='admission_recovery_guards_123';await m.registerSession({session_id:id,cwd:project});
 const metadata=t.mock.method(store,'record',()=>{throw Error('Synthetic metadata failure');});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 const receipt=await failAdmission(id,'report_preparation_failed'),task=persisted(id);metadata.mock.restore();
 const cfg=c.config;const changed=t.mock.method(c,'config',()=>({...cfg(),maxActiveSpecialists:1}));
 await assert.rejects(m.resumeTask(id,receipt.task_id),/Configuration or approved team changed/);changed.mock.restore();
 const attempts=[
  ['deadlineAt',new Date(0).toISOString(),/no longer a verified unstarted/],
  ['cancelRequestedAt',new Date().toISOString(),/no longer a verified unstarted/],
  ['allowFileEdits',true,/requires fresh owner review/],
  ['mode','implementation',/requires fresh owner review/],
  ['oneTimeFolder',true,/requires fresh owner review/],
  ['opencodeCeoModel','synthetic',/cannot be resumed/],
  ['admission',{...task.admission,id:'invalid'},/admission identity/]
 ];
 for(const [key,value,pattern] of attempts){
  await c.withState(st=>{st.sessions[id].tasks[0][key]=value;});
  await assert.rejects(m.resumeTask(id,receipt.task_id),pattern);
  await c.withState(st=>{const saved=st.sessions[id].tasks[0];if(Object.hasOwn(task,key))saved[key]=task[key];else delete saved[key];});
 }
 await c.withState(st=>{st.sessions[id].runnerPid=-1;});
 await assert.rejects(m.resumeTask(id,receipt.task_id),/not verified idle/);
 await c.withState(st=>{st.sessions[id].runnerPid=null;});
 assert.equal(persisted(id).id,receipt.task_id);assert.equal(spawn.mock.callCount(),0);await history.cancel(id,receipt.task_id);
});

test('a task accepted just as an idle runner exits obtains a fresh launch reservation',async t=>{
 const id='admission_runner_exit_race_123';await m.registerSession({session_id:id,cwd:project});
 const actual=c.withState;let calls=0,receipt;
 const spawn=t.mock.method(c,'spawnRunner',(selected,sweep,env)=>{assert.equal(selected,id);assert.equal(sweep,false);assert.match(env.HSO_RUNNER_LAUNCH_ID,/^[a-f0-9]{32}$/);return 345678902;});
 const transaction=t.mock.method(c,'withState',async (...args)=>{
  const call=++calls;const result=await actual(...args);
  if(call===2){assert.equal(result,null);receipt=await m.requestTask(input(id));}
  return result;
 });
 const old=process.env.HSO_TEST_MODE;
 try{process.env.HSO_TEST_MODE='0';await runner.runSession(id);}finally{process.env.HSO_TEST_MODE=old;transaction.mock.restore();}
 assert.match(receipt.task_id,/^[a-f0-9]{10}$/);assert.equal(spawn.mock.callCount(),1);
 const current=c.readState().sessions[id];assert.equal(current.runnerPid,345678902);assert.equal(current.tasks[0].state,'queued');assert.equal(current.tasks[0].admission.phase,'ready');
 await history.cancel(id,receipt.task_id);
});

test('cancelling after saved metadata but before ready prevents any runner launch',async t=>{
 const id='admission_cancel_race_123';await m.registerSession({session_id:id,cwd:project});
 let cancelId=null;const record=store.record,actual=c.withState;
 t.mock.method(store,'record',task=>{const result=record(task);if(task.ownerId===c.localOwnerId()&&task.admission?.phase==='preparing')cancelId=task.id;return result;});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 t.mock.method(c,'withState',async (...args)=>{if(cancelId){const taskId=cancelId;cancelId=null;await history.cancel(id,taskId);}return actual(...args);});
 const old=process.env.HSO_TEST_MODE;
 try{process.env.HSO_TEST_MODE='0';const result=await m.requestTask(input(id));assert.equal(result.state,'cancelled');assert.equal(result.task_id,c.readState().sessions[id].tasks[0].id);assert.equal(spawn.mock.callCount(),0);}
 finally{process.env.HSO_TEST_MODE=old;}
});

test('deadline settlement is durable even if derived admission metadata remains unavailable',async t=>{
 const id='admission_expiry_io_fixture_123';await m.registerSession({session_id:id,cwd:project});
 const metadata=t.mock.method(store,'record',()=>{throw Error('Synthetic metadata I/O failure');});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 const receipt=await failAdmission(id,'report_preparation_failed');
 await c.withState(st=>{st.sessions[id].tasks[0].deadlineAt=new Date(0).toISOString();});
 const result=await runner.sweep();assert.equal(result.exit_code,0);
 const saved=c.readState().sessions[id].tasks[0];assert.equal(saved.state,'needs_attention');assert.equal(saved.id,receipt.task_id);assert.ok(saved.cancelRequestedAt);assert.equal(spawn.mock.callCount(),0);
 metadata.mock.restore();await assert.rejects(m.resumeTask(id,saved.id));
});

test('blocked accepted task does not keep its submitting conversation polling forever',async t=>{
 const id='admission_blocked_wait_123';await m.registerSession({session_id:id,cwd:project});
 const metadata=t.mock.method(store,'record',()=>{throw Error('Synthetic metadata failure');});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 const receipt=await failAdmission(id,'report_preparation_failed');metadata.mock.restore();
 const pause=t.mock.method(c,'sleep',()=>{throw Error('Blocked task must not continue polling');});
 const result=await m.waitForTask(id,receipt.task_id,25000);assert.equal(result.task_id,receipt.task_id);assert.equal(result.wait_again,false);assert.equal(result.launch_status,'blocked');assert.equal(result.owner_action_required,true);assert.match(result.next_action,/resume or cancel/i);assert.equal(pause.mock.callCount(),0);assert.equal(spawn.mock.callCount(),0);
 await history.cancel(id,receipt.task_id);
});

test('cancellation after ready but before launch reservation does not spawn an unnecessary runner',async t=>{
 const id='admission_ready_cancel_race_123';await m.registerSession({session_id:id,cwd:project});
 let cancelled=false;const actual=c.withState;
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 t.mock.method(c,'withState',async (...args)=>{const result=await actual(...args);const task=c.readState().sessions[id]?.tasks[0];if(!cancelled&&task?.state==='queued'&&task.admission?.phase==='ready'){cancelled=true;await history.cancel(id,task.id);}return result;});
 const old=process.env.HSO_TEST_MODE;
 try{process.env.HSO_TEST_MODE='0';const result=await m.requestTask(input(id));assert.equal(result.state,'cancelled');assert.equal(spawn.mock.callCount(),0);assert.equal(c.readState().sessions[id].runnerPid,null);}
 finally{process.env.HSO_TEST_MODE=old;}
});

test('an authorized background task still launches if its parent conversation ends during preparation',async t=>{
 const id='admission_parent_detach_123';await m.registerSession({session_id:id,cwd:project});
 let detach=false;const record=store.record,actual=c.withState;
 t.mock.method(store,'record',task=>{const result=record(task);if(task.admission?.phase==='preparing')detach=true;return result;});
 const spawn=t.mock.method(c,'spawnRunner',(selected,sweep,env)=>{assert.equal(selected,id);assert.equal(sweep,false);assert.match(env.HSO_RUNNER_LAUNCH_ID,/^[a-f0-9]{32}$/);return 345678903;});
 t.mock.method(c,'withState',async (...args)=>{if(detach){detach=false;const ended=await m.markSessionEnd(id,'hook');assert.equal(ended.background_preserved,true);}return actual(...args);});
 const old=process.env.HSO_TEST_MODE;
 try{process.env.HSO_TEST_MODE='0';const result=await m.requestTask(input(id));assert.equal(result.state,'queued');assert.equal(result.owner_action_required,undefined);assert.equal(spawn.mock.callCount(),1);const saved=c.readState().sessions[id];assert.ok(saved.parentEndedAt);assert.equal(saved.tasks[0].admission.phase,'ready');}
 finally{process.env.HSO_TEST_MODE=old;}
});

test('a detached owner can review a durable blocked read-only admission via the new owner terminal recovery',async t=>{
 const id='admission_owner_terminal_review_123';await m.registerSession({session_id:id,cwd:project});
 const metadata=t.mock.method(store,'record',()=>{throw Error('Synthetic metadata write failure');});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected native launch');});
 const receipt=await failAdmission(id,'report_preparation_failed');metadata.mock.restore();
 const exact=persisted(id);
 // Model only a demonstrably exited admitting process in this fixture.
 const deps={...c,runnerActive:pid=>pid===exact.admission.ownerPid?false:c.runnerActive(pid)};
 const recover=require('../src/recovery/reconcile-unstarted-task.cjs');
 const review=await recover.preview(receipt.task_id,deps);
 assert.equal(review.summary.task_id,exact.id);
 await recover.reconcile(receipt.task_id,true,review,deps);
 const saved=c.readState().sessions[id].tasks[0];
 assert.equal(saved.state,'cancelled');assert.equal(saved.id,exact.id);
 assert.equal(saved.artifactPath,exact.artifactPath);
 assert.equal(spawn.mock.callCount(),0);
});

test('a runner that dies after claiming its reservation but before task startup leaves a recoverable blocked admission',async t=>{
 const id='admission_claimed_runner_crash_123';await m.registerSession({session_id:id,cwd:project});
 const receipt=await m.requestTask(input(id));
 const deadPid=2147483646,livePid=2147483645;
 const active=c.runnerActive;
 t.mock.method(c,'runnerActive',pid=>pid===deadPid?false:pid===livePid?true:active(pid));
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('A sweep must not launch native work');});
 await c.withState(st=>{st.sessions[id].runnerPid=livePid;});
 await runner.sweep();
 const alive=c.readState().sessions[id];
 assert.equal(alive.runnerPid,livePid);assert.equal(alive.tasks[0].admission.phase,'ready');
 await c.withState(st=>{st.sessions[id].runnerPid=deadPid;});
 const result=await runner.sweep();assert.equal(result.exit_code,0);
 const task=persisted(id);assert.equal(task.id,receipt.task_id);
 assert.equal(task.admission.reason,'runner_launch_failed');
 assert.equal(task.admission.ownerPid,process.pid);assert.equal(task.startedAt,undefined);
 await runner.runSession(id);assert.equal(persisted(id).id,receipt.task_id);
 assert.equal(spawn.mock.callCount(),0);
 await history.cancel(id,receipt.task_id);
});

test('ordinary blocked or malformed admission is visible as owner review without leaking raw marker data',async t=>{
 const id='admission_monitor_review_123';await m.registerSession({session_id:id,cwd:project});
 const receipt=await m.requestTask(input(id)),taskId=receipt.task_id;
 const read=()=>history.status(id,taskId);
 assert.equal(read().monitoring.blockers.some(b=>b.code==='task_launch_blocked'),false);
 assert.equal(history.dashboardDetails(id,taskId,c.readState()).attention,null);
 const marker=c.readState().sessions[id].tasks[0].admission;
 for(const bad of [{...marker,phase:'blocked',reason:'runner_launch_failed'},{...marker,reason:'PRIVATE_SYNTHETIC_MARKER',phase:'blocked'}]){
  await c.withState(st=>{st.sessions[id].tasks[0].admission=bad;});
  const view=read();
  assert.equal(view.state,'queued');assert.equal(view.owner_action_required,true);assert.equal(view.launch_status,'blocked');
  assert.deepEqual(history.dashboardDetails(id,taskId,c.readState()).attention,{kind:'owner_review',roles:[]});
  assert.ok(view.monitoring.blockers.some(b=>b.code==='task_launch_blocked'&&b.role===null));
  assert.equal(JSON.stringify(view).includes('PRIVATE_SYNTHETIC_MARKER'),false);
 }
 await history.cancel(id,taskId);
 assert.equal(read().monitoring.blockers.some(b=>b.code==='task_launch_blocked'),false);
});

test('malformed or unfenced runner reservations must not be silently erased or claimed by a late child',async t=>{
 const id='admission_ambiguous_runner_123';await m.registerSession({session_id:id,cwd:project});
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected launch from ambiguous reservation');});
 const prior=process.env.HSO_RUNNER_LAUNCH_ID;
 try{
  const fence={id:'fixture-invalid-fence',ownerPid:process.pid,createdAt:c.ISO()};
  await c.withState(st=>{st.sessions[id].runnerPid=-1;st.sessions[id].runnerLaunch=fence;});
  const before=c.readState().sessions[id];
  process.env.HSO_RUNNER_LAUNCH_ID=fence.id;await runner.runSession(id);
  assert.deepEqual(c.readState().sessions[id],before);
  delete process.env.HSO_RUNNER_LAUNCH_ID;
  await assert.rejects(m.requestTask(input(id)),/runner reservation.*unverified/i);
  await c.withState(st=>{st.sessions[id].runnerPid=null;});
  const malformed=c.readState().sessions[id];
  const sweep=await runner.sweep();assert.equal(sweep.exit_code,1);
  assert.deepEqual(c.readState().sessions[id],malformed);
  await c.withState(st=>{st.sessions[id].runnerPid=-1;delete st.sessions[id].runnerLaunch;});
  const legacy=c.readState().sessions[id];await runner.runSession(id);
  assert.deepEqual(c.readState().sessions[id],legacy);
  assert.equal(spawn.mock.callCount(),0);
  await c.withState(st=>{st.sessions[id].runnerPid=null;});
 }finally{if(prior===undefined)delete process.env.HSO_RUNNER_LAUNCH_ID;else process.env.HSO_RUNNER_LAUNCH_ID=prior;}
});

test('a valid interrupted fence must be recovered before another task can be admitted, while a live fence is preserved',async t=>{
 const id='admission_valid_fence_review_123';await m.registerSession({session_id:id,cwd:project});
 const dead=2147483646,live=2147483645,launch={id:'ef'.repeat(16),ownerPid:process.pid,createdAt:c.ISO()};
 const active=c.runnerActive;t.mock.method(c,'runnerActive',pid=>pid===dead?false:pid===live?true:active(pid));
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Sweep must not launch native work');});
 await c.withState(st=>{const s=st.sessions[id];s.runnerPid=live;s.runnerLaunch=launch;});
 await runner.sweep();const retained=c.readState().sessions[id];assert.equal(retained.runnerPid,live);assert.deepEqual(retained.runnerLaunch,launch);
 await c.withState(st=>{st.sessions[id].runnerPid=dead;});
 await assert.rejects(m.requestTask(input(id)),/runner reservation.*interrupted/i);
 assert.equal(c.readState().sessions[id].tasks.length,0);
 const result=await runner.sweep();assert.equal(result.exit_code,0);const recovered=c.readState().sessions[id];assert.equal(recovered.runnerPid,null);assert.equal(recovered.runnerLaunch,undefined);
 const receipt=await m.requestTask(input(id));assert.equal(receipt.state,'queued');assert.equal(c.readState().sessions[id].tasks.length,1);assert.equal(spawn.mock.callCount(),0);
 await history.cancel(id,receipt.task_id);
});

test('a fence appearing after admission preparation is not overwritten by the launch reservation',async t=>{
 const id='admission_raced_fence_123';await m.registerSession({session_id:id,cwd:project});
 const dead=2147483646,launch={id:'fa'.repeat(16),ownerPid:process.pid,createdAt:c.ISO()},active=c.runnerActive;
 t.mock.method(c,'runnerActive',pid=>pid===dead?false:active(pid));
 const spawn=t.mock.method(c,'spawnRunner',()=>{throw Error('Unexpected replacement launch');});
 const actual=c.withState;let injected=false;
 const transaction=t.mock.method(c,'withState',async (...args)=>{const result=await actual(...args);
  const live=c.readState().sessions[id];if(!injected&&live?.tasks[0]?.admission?.phase==='ready'){
   injected=true;await actual(st=>{const s=st.sessions[id];s.runnerPid=dead;s.runnerLaunch=launch;});
  }return result;});
 const old=process.env.HSO_TEST_MODE;let receipt;
 try{process.env.HSO_TEST_MODE='0';receipt=await m.requestTask(input(id));}finally{process.env.HSO_TEST_MODE=old;transaction.mock.restore();}
 assert.equal(injected,true);assert.equal(receipt.launch_status,'unverified');assert.equal(receipt.owner_action_required,true);
 const saved=c.readState().sessions[id];assert.equal(saved.runnerPid,dead);assert.deepEqual(saved.runnerLaunch,launch);
 assert.equal(saved.tasks[0].id,receipt.task_id);assert.equal(spawn.mock.callCount(),0);
 const swept=await runner.sweep();assert.equal(swept.exit_code,0);
 const recovered=c.readState().sessions[id];assert.equal(recovered.tasks[0].state,'needs_attention');assert.equal(recovered.ceo,null);assert.equal(spawn.mock.callCount(),0);
});
