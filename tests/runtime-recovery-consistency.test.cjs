'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const scope=require('../src/tasks/task-scope.cjs');
const assignments=require('../src/assignments/assignment-evidence.cjs');
const roles=['engineer','qa','cto','security','devops','notetaker'];
const now='2026-12-11T00:00:00.000Z',id='a'.repeat(24),next='b'.repeat(24),taskId='abcdef0123';
function task(runtime){
 const input={implementation:false,testing:false,required_roles:['cto'],
  ...(runtime==='opencode'?{opencode_read:{role:'cto',path:'src/guard.cjs',version:'2.5.0'}}:{})};
 return {id:taskId,taskScope:scope.normalize(input,false,roles),allowFileEdits:false,delegations:{},reportsRead:{}};
}
test('interrupted and stale assignments cannot be duplicated or completed across runtimes',()=>{
 for(const runtime of ['codex','opencode']){
  const t=task(runtime);assignments.start(t,'cto',id,null,now);
  const before=structuredClone(t);
  assert.throws(()=>assignments.start(t,'cto',next,null,now),/Current assignment is not settled|allows one assignment/);
  assert.deepEqual(t,before);
  assert.equal(assignments.record(t,'cto',{assignmentId:next,outcome:'completed',requests:[],qa:null},null,now),false);
  assert.deepEqual(t,before);
  assert.equal(assignments.completed(t,'cto'),false);
 }
});
test('completion requires the current report and OpenCode read receipt, and repeated reports are idempotent',()=>{
 for(const runtime of ['codex','opencode']){
  const t=task(runtime);assignments.start(t,'cto',id,null,now);
  const report={assignmentId:id,outcome:'completed',requests:[],qa:null};
  const receipt={taskId,assignmentId:id,path:'src/guard.cjs',receiptHash:'c'.repeat(64)};
  if(runtime==='opencode'){
   assert.equal(assignments.record(t,'cto',report,null,now,{...receipt,assignmentId:next}),true);
   assert.equal(t.assignmentResults.cto.outcome,'unverified');
   assert.equal(assignments.completed(t,'cto'),false);
  }
  assert.equal(assignments.record(t,'cto',report,null,now,runtime==='opencode'?receipt:undefined),true);
  t.delegations.cto='done';t.reportsRead.cto=now;
  assert.equal(assignments.completed(t,'cto'),true);
  const before=structuredClone(t);
  assert.equal(assignments.record(t,'cto',report,null,now,runtime==='opencode'?receipt:undefined),true);
  assert.deepEqual(t,before);
  assert.throws(()=>assignments.record(t,'cto',{...report,outcome:'failed'},null,now,runtime==='opencode'?receipt:undefined),/report changed/);
  assert.deepEqual(t,before);
 }
});
