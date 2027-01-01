'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {sessionTag}=require('../src/session-identity.cjs'),admission=require('../src/tasks/task-admission.cjs');
const id='owner_session_fixture',tag=sessionTag(id),taskId='abc0123456',owner='local-owner';
function fixture(){
 const marker=admission.begin('a'.repeat(24),12345,'2026-12-31T00:00:00Z','b'.repeat(64));
 marker.phase='blocked';marker.reason='report_preparation_failed';
 const task={id:taskId,ownerId:owner,state:'queued',mode:'read_only',allowFileEdits:false,admission:marker,goal:'PRIVATE GOAL'};
 const session={id,tag,ownerId:owner,status:'active',runnerPid:null,ceo:null,workers:{},ownedLayouts:{},tasks:[task]};
 const state={sessions:{[id]:session},taskIndex:{[taskId]:{sessionId:id,ownerId:owner}}};
 const deps={readState:()=>state,localOwnerId:()=>owner,runnerActive:()=>false,withState:async fn=>fn(state),ISO:()=> '2026-12-31T01:00:00Z'};
 return {deps,state,session,task};
}
test('owner can review and cancel only a verified never-started blocked task, retaining its history',async()=>{
 const {preview,reconcile}=require('../src/recovery/reconcile-unstarted-task.cjs');
 const {deps,state,task}=fixture(),before=structuredClone(state);
 const review=await preview(taskId,deps);
 assert.deepEqual(state,before);
 assert.deepEqual(review.summary,{task_id:taskId,session_tag:tag,state:'queued',reason:'report_preparation_failed',action:'cancel_unstarted_task'});
 assert.doesNotMatch(JSON.stringify(review.summary),/PRIVATE|local-owner/);
 await assert.rejects(reconcile(taskId,false,review,deps),/confirmation/i);
 assert.deepEqual(state,before);
 const result=await reconcile(taskId,true,review,deps);
 assert.equal(result.state,'cancelled');assert.equal(task.state,'cancelled');
 assert.equal(task.goal,'PRIVATE GOAL');assert.equal(task.admission.reason,'report_preparation_failed');
 assert.deepEqual(state.taskIndex,before.taskIndex);
});
test('ambiguous, active, foreign or changed records cannot be cancelled by recovery',async()=>{
 const {preview,reconcile}=require('../src/recovery/reconcile-unstarted-task.cjs');
 for(const mutate of [
  x=>x.task.ownerId='foreign',x=>x.state.taskIndex[taskId].sessionId='foreign',
  x=>x.session.runnerPid=-1,x=>x.session.runnerLaunch={id:'fence'},
  x=>x.session.ceo={phase:'ready'},x=>x.session.workers.qa={phase:'exited'},
  x=>x.task.startedAt='started',x=>x.task.ceoDispatchAttempt={id:'pending'},
  x=>x.task.workflow={},x=>x.task.state='running',x=>x.task.admission.phase='ready',
  x=>x.task.assignmentIds={qa:'assignment'},x=>x.deps.runnerActive=()=>true,
  x=>x.task.lifecycleRequest={},x=>x.task.artifactPath='artifact'
 ]){
  const x=fixture();mutate(x);const before=structuredClone(x.state);
  await assert.rejects(preview(taskId,x.deps),/verify|review|active|ownership|unstarted|blocked/i);
  assert.deepEqual(x.state,before);
 }
 const x=fixture(),review=await preview(taskId,x.deps);
 x.task.goal='changed';const before=structuredClone(x.state);
 await assert.rejects(reconcile(taskId,true,review,x.deps),/changed/i);assert.deepEqual(x.state,before);
});

const {PassThrough}=require('node:stream');
const {reconcileTask}=require('../src/cli.cjs');
function terminal(answer,env={},tty=true,before){
 const stdin=new PassThrough(),stdout=new PassThrough();
 stdin.isTTY=tty;stdout.isTTY=tty;let text='',prompted=false;
 stdout.on('data',chunk=>{text+=chunk;if(!prompted&&text.includes('cancel the verified unstarted task: ')){prompted=true;setImmediate(()=>{before?.();if(answer===undefined)stdin.end();else stdin.write(answer+'\n');});}});
 return {stdin,stdout,env,output:()=>text};
}
test('owner CLI requires interactive exact confirmation and refuses changed evidence',async()=>{
 for(const [arg,term,reason] of [
  [taskId,terminal('CANCEL '+taskId,{},false),/interactive/],
  [taskId,terminal('CANCEL '+taskId,{HERDR_ENV:'1'}),/outside Herdr/],
  ['not-a-task',terminal(''),/ten hexadecimal/],
  [taskId,terminal('no'),/cancelled/],
  [taskId,terminal('CANCEL '+taskId+' '),/cancelled/],
  [taskId,terminal(undefined),/cancelled/]
 ]){
  const x=fixture(),before=structuredClone(x.state);
  await assert.rejects(reconcileTask([arg],term,x.deps),reason);
  assert.deepEqual(x.state,before);
 }
 const x=fixture(),term=terminal('CANCEL '+taskId,{},true,()=>{x.session.runnerPid=-1;});
 await assert.rejects(reconcileTask([taskId],term,x.deps),/active|unverified/);
 assert.equal(x.task.state,'queued');
 assert.doesNotMatch(term.output(),/PRIVATE GOAL|local-owner/);
 const y=fixture(),good=terminal('CANCEL '+taskId);
 assert.equal((await reconcileTask([taskId],good,y.deps)).state,'cancelled');
 assert.doesNotMatch(good.output(),/PRIVATE GOAL|local-owner/);
});

test('an explicitly ending never-started session with no roles or layouts closes without inventing exit proof',async()=>{
 const {preview,reconcile}=require('../src/recovery/reconcile-unstarted-task.cjs');
 const x=fixture();x.session.status='ending';x.session.endRequestedAt='2026-12-31T00:30:00Z';
 const review=await preview(taskId,x.deps);
 const result=await reconcile(taskId,true,review,x.deps);
 assert.equal(result.session_closed,true);assert.equal(x.session.status,'closed');
 assert.equal(x.session.ceo,null);assert.deepEqual(x.session.workers,{});
 assert.equal(x.task.state,'cancelled');assert.equal(x.session.closedAt,x.task.settledAt);
 const y=fixture();y.session.status='ending';
 await assert.rejects(preview(taskId,y.deps),/verify|unstarted/i);
});
