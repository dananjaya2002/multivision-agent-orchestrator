'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {test}=require('node:test');
const fc=require('fast-check');
const scope=require('../src/tasks/task-scope.cjs');
const history=require('../src/tasks/task-history.cjs');
const assignments=require('../src/assignments/assignment-evidence.cjs');

const SEED=20261210,RUNS=200;
const roles=['engineer','qa','cto','security','devops','notetaker'];
const options=offset=>({seed:SEED+offset,numRuns:RUNS,verbose:2});
const segment=fc.tuple(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'),
 fc.array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'),{maxLength:12}))
 .map(([first,rest])=>first+rest.join(''));

test('approved relative paths stay inside a temporary workspace',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'herdr-path-property-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fc.assert(fc.property(fc.array(segment,{minLength:1,maxLength:5}),parts=>{
  const file=parts.join('/');
  assert.equal(scope.validRelativeFile(file),true);
  assert.equal(path.posix.isAbsolute(file),false);
  assert.equal(path.win32.isAbsolute(file),false);
  assert.equal(file.includes('\\'),false);
  assert(parts.every(part=>part!=='.'&&part!=='..'));
  const resolved=path.resolve(root,...parts);
  const relative=path.relative(root,resolved);
  assert(relative!== '..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative));
 }),options(0));
});

test('absolute, traversal, drive-relative and reserved device paths are rejected',()=>{
 const invalid=fc.oneof(
  fc.constantFrom('','/rooted','\\\\server\\share\\file','C:\\absolute\\file','C:drive-relative',
   '../escape','a/../escape','./dot','a//b','a\\b','CON','con.txt','nul','COM1.log','LPT9','trailing.'),
  fc.string({maxLength:80}).map(value=>'../'+value),
  fc.string({maxLength:80}).map(value=>'C:'+value)
 );
 fc.assert(fc.property(invalid,value=>assert.equal(scope.validRelativeFile(value),false)),options(1));
});

test('relative path type, length boundary and embedded device-name behavior are explicit',()=>{
 fc.assert(fc.property(fc.constantFrom(null,undefined,0,1,{},[]),value=>
  assert.equal(scope.validRelativeFile(value),false)),options(5));
 fc.assert(fc.property(fc.constantFrom('a'.repeat(239),'a'.repeat(240)),value=>
  assert.equal(scope.validRelativeFile(value),true)),options(6));
 assert.equal(scope.validRelativeFile('a'.repeat(241)),false);
 assert.equal(scope.validRelativeFile('folder/xcon.txt'),true);
});

test('scope normalization is idempotent and permission decisions preserve owner exclusions',()=>{
 const optional=fc.constantFrom('cto','security','devops');
 fc.assert(fc.property(fc.boolean(),fc.boolean(),fc.uniqueArray(optional,{maxLength:3}),
  (implementation,testing,excluded)=>{
   const input={implementation,testing,required_roles:['notetaker'],excluded_roles:excluded};
   const normalized=scope.normalize(input,implementation,roles);
   assert.deepEqual(scope.normalize(normalized,implementation,roles),normalized);
   const task={taskScope:normalized,allowFileEdits:implementation};
   assert.equal(scope.allowed(task,'qa'),testing);
   assert.equal(scope.allowed(task,'engineer'),true);
   assert.equal(scope.allowed(task,'notetaker'),true);
   assert.equal(scope.allowed(task,'ceo'),false);
   for(const role of excluded)assert.equal(scope.allowed(task,role),false);
   if(!testing)assert(normalized.excluded_roles.includes('qa'));
  }),options(2));
});

test('malformed task IDs never reach history lookup',()=>{
 fc.assert(fc.property(fc.string({maxLength:280}),id=>{
  const valid=/^[a-f0-9]{10}$/.test(id);
  if(valid)assert.throws(()=>history.locate(id,'owner',{}),/Task not found/);
  else assert.throws(()=>history.locate(id,'owner',null),/Invalid task ID/);
 }),options(3));
});

test('completion evidence must remain bound to its task, assignment, path and receipt',()=>{
 const assignmentId='0123456789abcdef01234567';
 const normalized=scope.normalize({implementation:false,testing:false,required_roles:['cto'],
  opencode_read:{role:'cto',path:'src/guard.cjs'}},false,roles);
 const task={id:'abcdef0123',taskScope:normalized,allowFileEdits:false,assignmentIds:{cto:assignmentId},
  assignmentResults:{cto:{assignmentId,outcome:'completed',nativeReadEvidence:{taskId:'abcdef0123',
   assignmentId,path:'src/guard.cjs',receiptHash:'a'.repeat(64)}}},delegations:{cto:'done'},reportsRead:{cto:'now'}};
 assert.equal(assignments.completed(task,'cto'),true);
 fc.assert(fc.property(fc.constantFrom('taskId','assignmentId','path','receiptHash','missing'),field=>{
  const candidate=structuredClone(task);
  const evidence=candidate.assignmentResults.cto.nativeReadEvidence;
  if(field==='missing')delete candidate.assignmentResults.cto.nativeReadEvidence;
  else if(field==='taskId')evidence.taskId='different-task';
  else if(field==='assignmentId')evidence.assignmentId='fedcba9876543210fedcba98';
  else if(field==='path')evidence.path='src/other.cjs';
  else evidence.receiptHash='invalid';
  assert.equal(assignments.completed(candidate,'cto'),false,field);
 }),options(4));
});
