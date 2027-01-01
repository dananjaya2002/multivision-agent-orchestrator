'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-restart-')),proj=path.join(tmp,'repo');fs.mkdirSync(proj);
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.HSO_CONFIG=path.join(tmp,'config.json');
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,
 agents:['ceo','engineer'].map(role=>({role,model:'gpt-6.1-sol',effort:'low'})),projects:[{key:'demo',path:proj},{key:'other',path:proj}]}));
const c=require('../src/common.cjs'),m=require('../src/manager.cjs'),r=require('../src/runner.cjs');
const sid='restart_same_authenticated_owner';
const task=()=>m.requestTask({session_id:sid,project_key:'demo',specialists:['engineer'],goal:'Read-only bounded restart acceptance, no edits.'});
test('explicit new task restarts a fully exited team in the same owner conversation',async()=>{
 await m.registerSession({session_id:sid,cwd:proj});await task();await r.runSession(sid);
 const before=c.readState().sessions[sid],oldWorkspace=before.ceo.workspaceId,report=before.tasks[0].reportPath;
 await m.markSessionEnd(sid);for(let i=0;i<4;i++)await r.sweep();
 assert.equal(c.readState().sessions[sid].status,'closed');assert.ok(fs.existsSync(c.pendingEndPath(sid)));
 const next=await task();assert.equal(next.state,'queued');
 assert.equal(c.readState().sessions[sid].endRequestedAt,null);assert.equal(fs.existsSync(c.pendingEndPath(sid)),false);
 await r.runSession(sid);
 const after=c.readState().sessions[sid];assert.equal(after.status,'active');
 assert.notEqual(after.ceo.workspaceId,oldWorkspace);assert.equal(after.tasks.length,2);
 const layouts=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE)).workspaces;
 assert.ok(!layouts.some(w=>w.workspace_id===oldWorkspace));
 assert.equal(layouts.find(w=>w.workspace_id===after.ceo.workspaceId).label,'demo | Team');
 assert.equal(after.tasks[1].state,'reported');assert.ok(fs.existsSync(report));
});
test('restart rejects pending cleanup, live names, invalid rosters and project switches',async()=>{
 await m.markSessionEnd(sid);
 await assert.rejects(task(),/cleanup is still pending/);
 for(let i=0;i<4;i++)await r.sweep();
 await assert.rejects(m.requestTask({session_id:sid,project_key:'other',goal:'Different project must stay prohibited',specialists:[]}),/already bound/);
 const original=c.herdr;
 try{
  c.herdr=async()=>({result:{agents:[{name:`hso${c.sessionTag(sid)}c`}]}});
  await assert.rejects(task(),/previous team name is still live/);
  c.herdr=async()=>({result:{}});await assert.rejects(task(),/live agent roster/);
  assert.equal(c.readState().sessions[sid].status,'closed');assert.ok(fs.existsSync(c.pendingEndPath(sid)));
 }finally{c.herdr=original;}
 await c.withState(st=>{st.sessions[sid].workers.engineer.phase='exiting';});
 await assert.rejects(task(),/unverified exits/);
});

test('reconnect before retirement preserves the same task and never queues behind cleanup',async()=>{
 const owner='restart_pending_retirement_owner';
 await m.registerSession({session_id:owner,cwd:proj});
 const accepted=await m.requestTask({session_id:owner,project_key:'demo',specialists:[],goal:'Read-only continuation fixture.'});
 await r.runSession(owner);
 const before=c.readState().sessions[owner].tasks[0];
 assert.equal(before.ceoDispatchAttempt.state,'observed');
 await c.withState(st=>{const t=st.sessions[owner].tasks[0];t.state='incomplete';t.delegations={engineer:'running'};});
 await m.markSessionEnd(owner,'hook');
 await r.sweep(); // exit requested, not yet verified
 await m.registerSession({session_id:owner,cwd:proj,source:'resume'});
 await m.registerSession({session_id:owner,cwd:proj,source:'resume'});
 let s=c.readState().sessions[owner];assert.equal(s.status,'ending');assert.ok(s.endRequestedAt);assert.equal(s.parentEndedAt,null);
 const waiting=await m.resumeTask(owner,accepted.task_id);
 assert.equal(waiting.state,'cleanup_pending');
 assert.equal(c.readState().sessions[owner].tasks[0].state,'incomplete');
 for(let i=0;i<4;i++)await r.sweep();
 s=c.readState().sessions[owner];
 assert.equal(s.status,'closed');assert.equal(s.ceo.phase,'exited');
 // A persisted intent without an observed acknowledgment is not safe to replay.
 await c.withState(st=>{st.sessions[owner].tasks[0].ceoDispatchAttempt.state='pending';});
 await assert.rejects(m.resumeTask(owner,accepted.task_id),/dispatch is unverified/);
 await c.withState(st=>{st.sessions[owner].tasks[0].ceoDispatchAttempt.state='observed';});
 const continuation=await m.resumeTask(owner,accepted.task_id);
 assert.equal(continuation.state,'queued');
 s=c.readState().sessions[owner];assert.equal(s.tasks.length,1);assert.equal(s.tasks[0].id,before.id);
 assert.equal(s.tasks[0].reportPath,before.reportPath);assert.deepEqual(s.tasks[0].checkoutIdentity,before.checkoutIdentity);
 assert.equal(s.endRequestedAt,null);
});

test('fenced launch interruption requires explicit same-task resume and rejects a delayed child',async t=>{
 const owner='restart_launch_reservation_owner';
 await m.registerSession({session_id:owner,cwd:proj});
 const accepted=await m.requestTask({session_id:owner,project_key:'demo',specialists:[],goal:'Read-only initial launch fixture.'});
 const launch={id:'ab'.repeat(16),ownerPid:987654321,createdAt:c.ISO()};
 const running=c.runnerActive;
 t.mock.method(c,'runnerActive',pid=>pid===launch.ownerPid?false:running(pid));
 await c.withState(st=>{const s=st.sessions[owner];s.runnerPid=-1;s.runnerLaunch=launch;});
 await r.sweep();
 let s=c.readState().sessions[owner];assert.equal(s.runnerPid,null);assert.equal(s.runnerLaunch,undefined);
 assert.equal(s.tasks[0].state,'needs_attention');assert.equal(s.tasks[0].ceoDispatched,undefined);
 const prior=process.env.HSO_RUNNER_LAUNCH_ID;
 try{process.env.HSO_RUNNER_LAUNCH_ID=launch.id;await r.runSession(owner);}
 finally{if(prior===undefined)delete process.env.HSO_RUNNER_LAUNCH_ID;else process.env.HSO_RUNNER_LAUNCH_ID=prior;}
 s=c.readState().sessions[owner];assert.equal(s.tasks[0].state,'needs_attention');assert.equal(s.ceo,null);
 const queued=await m.resumeTask(owner,accepted.task_id);
 assert.equal(queued.state,'queued');s=c.readState().sessions[owner];assert.equal(s.tasks.length,1);assert.equal(s.tasks[0].resumePending,false);
});

test('an interrupted fenced launch is durably settled even if derived report metadata cannot be saved',async t=>{
 const owner='restart_launch_metadata_failure_owner';
 await m.registerSession({session_id:owner,cwd:proj});
 const accepted=await m.requestTask({session_id:owner,project_key:'demo',specialists:[],goal:'Read-only interrupted launch fixture.'});
 const launch={id:'cd'.repeat(16),ownerPid:987654322,createdAt:c.ISO()};
 const running=c.runnerActive;
 t.mock.method(c,'runnerActive',pid=>pid===launch.ownerPid?false:running(pid));
 await c.withState(st=>{const s=st.sessions[owner];s.runnerPid=-1;s.runnerLaunch=launch;});
 const store=require('../src/tasks/report-store.cjs'),record=store.record;
 const metadata=t.mock.method(store,'record',task=>{if(task.id===accepted.task_id)throw Error('Synthetic metadata I/O failure');return record(task);});
 const result=await r.sweep(),s=c.readState().sessions[owner];
 assert.equal(result.exit_code,0);
 assert.equal(s.runnerPid,null);assert.equal(s.runnerLaunch,undefined);
 assert.equal(s.tasks[0].id,accepted.task_id);assert.equal(s.tasks[0].state,'needs_attention');
 assert.ok(s.tasks[0].runnerLaunchInterruptedAt);assert.equal(s.tasks[0].ceoDispatched,undefined);
 assert.equal(s.ceo,null);assert.equal(metadata.mock.callCount(),1);
 const prior=process.env.HSO_RUNNER_LAUNCH_ID;
 try{process.env.HSO_RUNNER_LAUNCH_ID=launch.id;await r.runSession(owner);}
 finally{if(prior===undefined)delete process.env.HSO_RUNNER_LAUNCH_ID;else process.env.HSO_RUNNER_LAUNCH_ID=prior;}
 assert.equal(c.readState().sessions[owner].tasks[0].state,'needs_attention');
 assert.equal(c.readState().sessions[owner].ceo,null);
});
