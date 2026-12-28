'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const common=require('../src/common.cjs'),bridge=require('../src/worker-bridge.cjs');
const projects=require('../src/project-identity.cjs'),mcp=require('../src/ceo-broker-mcp.cjs');
const grant='mvceo_'+'a'.repeat(64),native='ses_reviewed_fixture',model='localtrial/qwen3',taskId='aaaabbbb12',profile='b'.repeat(64),assignmentID='c'.repeat(24);
const env={HERDR_ENV:'1',HERDR_PANE_ID:'pane',HERDR_WORKSPACE_ID:'space',HSO_CEO_MCP_RUNTIME:'opencode-v2'};
const nativeCall=(name,args={},id=native)=>({jsonrpc:'2.0',id:3,method:'tools/call',params:{name,arguments:args,_meta:{'ai.opencode/sessionID':id}}});
const init={jsonrpc:'2.0',id:1,method:'initialize'};
const list={jsonrpc:'2.0',id:2,method:'tools/list'};

function setup(t,options={}){
 const record={phase:'ready',paneId:'pane',workspaceId:'space',harness:'opencode',allocationTerminalId:'terminal',
  brokerMcp:{taskId,digest:mcp.digest(grant),runtime:'opencode-v2'},opencodeSessionId:native,
  opencodeV2:{ceo:true,taskId},model,permissionProfileIdentity:profile};
 const task={id:taskId,state:'starting',harnessPlan:{ceo:'opencode'},permissionProfilePlan:{ceo:profile},opencodeCeoModel:model,
  assignmentIds:{notetaker:assignmentID},assignmentWorkers:{notetaker:{assignmentId:assignmentID}}};
 const state={sessions:{owner:{status:'active',ceo:record,tasks:[task]}}},calls=[];
 const saved={state:common.readState,lock:common.withState,worker:projects.assertWorker,command:bridge.command};
 common.readState=()=>state;
 common.withState=async fn=>fn(state);
 projects.assertWorker=(t,r)=>{assert.equal(t,task);assert.equal(r,record);};
 bridge.command=async(argv,caller)=>{
  assert.equal(bridge.assertCeoCaller(state,caller).task,task);
  calls.push(argv);
  return JSON.stringify(argv[0]==='delegate'?{role:argv[1],status:'done'}:{task_id:taskId});
 };
 t.after(()=>{
  common.readState=saved.state;common.withState=saved.lock;projects.assertWorker=saved.worker;bridge.command=saved.command;
 });
 return {record,task,calls,handle:mcp.createSession({...env,...options},grant)};
}

test('OpenCode consumes the grant only for the exact native session after task start; Standard exposes only scoped tools',async t=>{
 const {record,task,handle,calls}=setup(t);
 assert.ok((await handle(init)).result);
 assert.equal(task.ceoBrokerClaim,undefined);
 const tools=(await handle(list)).result.tools.map(row=>row.name);
 assert.deepEqual(tools,['list_workers','request_worker','delegate_worker','worker_status','read_worker_report']);
 assert.equal((await handle(nativeCall('list_workers'))).result.isError,true);
 assert.equal(task.ceoBrokerClaim,undefined);
 task.state='running';
 assert.equal((await handle(nativeCall('list_workers',{},'ses_wrong_fixture'))).result.isError,true);
 assert.equal(task.ceoBrokerClaim,undefined);
 assert.equal((await handle(nativeCall('list_workers'))).result.isError,undefined);
 assert.equal(task.ceoBrokerClaim,mcp.digest(grant));
 const delegated=await handle(nativeCall('delegate_worker',{role:'notetaker',detail:'Read the reviewed exact file.'}));
 assert.equal(JSON.parse(delegated.result.content[0].text).assignment_id,assignmentID);
 assert.equal((await handle(nativeCall('retry_worker',{role:'notetaker',detail:'Do not retry in this diagnostic.'}))).result.isError,true);
 record.opencodeSessionId='ses_changed_fixture';
 assert.equal((await handle(nativeCall('read_worker_report',{role:'notetaker'}))).result.isError,true);
 assert.deepEqual(calls.map(x=>x[0]),['list','delegate']);
});

test('Global Routine and stale task model cannot initialize a native OpenCode broker',async t=>{
 const {record,task,handle}=setup(t);
 record.brokerMcp.routineApprovals=true;
 assert.ok((await handle(init)).error);
 record.brokerMcp.routineApprovals=false;
 task.opencodeCeoModel='localtrial/stale';
 assert.ok((await handle(init)).error);
 assert.equal(task.ceoBrokerClaim,undefined);
});

test('isolated Routine requires matching task, record, and launch profile and cannot expand its tools',async t=>{
 const {record,task,handle,calls}=setup(t,{HSO_CEO_MCP_OPENCODE_APPROVAL_PROFILE:'routine'});
 task.opencodeCeoApprovalProfile='routine';
 assert.ok((await handle(init)).error);
 record.brokerMcp.approvalProfile='standard';
 assert.ok((await handle(init)).error);
 record.brokerMcp.approvalProfile='routine';
 task.opencodeCeoApprovalProfile='standard';
 assert.ok((await handle(init)).error);
 assert.equal(task.ceoBrokerClaim,undefined);
 task.opencodeCeoApprovalProfile='routine';
 assert.ok((await handle(init)).result);
 assert.deepEqual((await handle(list)).result.tools.map(row=>row.name),
  ['list_workers','request_worker','delegate_worker','worker_status','read_worker_report']);
 task.state='running';
 task.background=true;task.deadlineAt=new Date(Date.now()-1000).toISOString();
 assert.equal((await handle(nativeCall('list_workers'))).result.isError,true);
 assert.equal(task.ceoBrokerClaim,undefined);
 task.deadlineAt=new Date(Date.now()+60000).toISOString();
 assert.equal((await handle(nativeCall('list_workers'))).result.isError,undefined);
 assert.equal(task.ceoBrokerClaim,mcp.digest(grant));
 for(const forbidden of ['retry_worker','release_worker','decide_handover','shell','read_file','webfetch']){
  assert.equal((await handle(nativeCall(forbidden))).result.isError,true);
 }
 // Even if both persisted records agree, an attached grant cannot switch profile.
 record.brokerMcp.approvalProfile='standard';task.opencodeCeoApprovalProfile='standard';
 assert.equal((await handle(nativeCall('read_worker_report',{role:'notetaker'}))).result.isError,true);
 assert.deepEqual(calls.map(args=>args[0]),['list']);
});

test('native broker refuses task or pane splices during broker tool use',async t=>{
 const {record,task,handle,calls}=setup(t);
 assert.ok((await handle(init)).result);
 task.state='running';
 assert.equal((await handle(nativeCall('list_workers'))).result.isError,undefined);
 record.allocationTerminalId='other-terminal';
 assert.equal((await handle(nativeCall('read_worker_report',{role:'notetaker'}))).result.isError,true);
 assert.deepEqual(calls.map(x=>x[0]),['list']);
 record.allocationTerminalId='terminal';
 record.model='localtrial/other';
 assert.equal((await handle(nativeCall('read_worker_report',{role:'notetaker'}))).result.isError,true);
 delete record.brokerMcp;
 assert.equal((await handle(nativeCall('read_worker_report',{role:'notetaker'}))).result.isError,true);
 assert.deepEqual(calls.map(x=>x[0]),['list']);
});
