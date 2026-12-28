'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {pending,progress}=require('../src/setup/managed-diagnostic-progress.cjs');
const runId='abcde12345',ownerId='reviewed-owner';
function input(operation='edit'){
 const projectKey=(operation==='edit'?'folder-':'qa-fixture-')+runId;
 const task={ownerId,projectKey,id:runId,state:'awaiting_report',ceoStatus:'blocked',ceoDispatched:true,
  ...(operation==='edit'?{capabilityEditDiagnostic:true}:{capabilityQa:{contract:'managed-opencode-fixed-check-v1',ownerId,taskId:runId}})};
 const session={ownerId,projectKey,status:'active',ceo:{role:'ceo',harness:'codex',phase:'ready',initialized:true,brokerMcp:{taskId:runId}},workers:{}};
 return {session,task,operation,runId,ownerId};
}
test('marks only the exact owner-managed run with a blocked coordinator and no worker or prior assignment',()=>{
 assert.equal(pending(input()),true);assert.equal(pending(input('test')),true);
 for(const change of [
  x=>{x.task.capabilityEditDiagnostic=false;},
  x=>{x.task.ownerId='foreign';},
  x=>{x.task.projectKey='ordinary-project';},
  x=>{x.task.id='bad1234567';},
  x=>{x.task.state='cancelled';},
  x=>{x.task.cancelRequestedAt=123;},
  x=>{x.task.ceoStatus='working';},
  x=>{x.task.ceoDispatched=false;},
  x=>{x.session.ceo.brokerMcp.taskId='bad1234567';},
  x=>{x.session.ceo.phase='initializing';},
  x=>{x.session.workers.engineer={phase:'exited'};},
  x=>{x.task.assignmentAttempts=[{outcome:'failed'}];},
  x=>{x.task.specialists=['engineer'];},
  x=>{x.task.lifecycleRequest={role:'engineer'};}
 ]){const x=input();change(x);assert.equal(pending(x),false);}
});
test('native confirmation is distinct from a coordinator stall; changed owner/run cannot reuse result',async()=>{
 const rec={runId},base={binding:{ownerId,taskId:runId},state:{},dataDir:'fixture'};
 const params={rec,ownerId,still:()=>true,read:()=>base};
 const noNative=await progress({...params,observe:async()=>({state:'unavailable'})});
 assert.equal(noNative.state,'coordinator_blocked');assert.match(noNative.reason,/No prompt was verified/);
 const yesNative=await progress({...params,observe:async ctx=>{
  assert.equal(ctx.readBinding().taskId,runId);
  return {state:'waiting_for_owner',reason:'private terminal details never returned'};
 }});
 assert.equal(yesNative.state,'waiting_for_owner');assert.doesNotMatch(yesNative.reason,/private terminal details/);
 let active=true;
 assert.equal(await progress({...params,still:()=>active,observe:async()=>{active=false;return {state:'waiting_for_owner'};}}),null);
 assert.equal(await progress({...params,read:()=>null,observe:async()=>{throw Error('must not observe');}}),null);
});
