'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classify}=require('../tools/ci-scope.cjs');
const merge=['a','b','c'].map(x=>x.repeat(40)).join(' ')+'\n';
const gitFor=(paths,parents=merge)=>args=>{
 if(args[0]==='rev-list')return parents;
 assert.deepEqual(args,['diff','--name-only','-z','--no-renames','HEAD^1','HEAD','--']);
 return paths.join('\0')+'\0';
};
test('only known documentation paths qualify for the smaller package gate',()=>{
 assert.equal(classify({event:'pull_request',git:gitFor(['README.md','docs/WINDOWS-QUICKSTART.md','docs/development/plan.md'])}),'docs');
 for(const path of ['roles/ceo.md','src/cli.cjs','dashboard/app.js','tests/broker.test.cjs','package-lock.json','.github/workflows/source-import-smoke.yml','website/index.html','docs/asset.svg','LICENSE','unknown.md','docs/../roles/ceo.md']){
  assert.equal(classify({event:'pull_request',git:gitFor(['README.md',path])}),'full',path);
 }
 assert.equal(classify({event:'pull_request',git:gitFor(['roles/old.md','docs/new.md'])}),'full');
});
test('push, manual, incomplete, empty and failed diffs fail closed to the complete suite',()=>{
 for(const event of ['push','workflow_dispatch','pull_request_target','unknown'])assert.equal(classify({event,git:gitFor(['README.md'])}),'full');
 assert.equal(classify({event:'pull_request',git:gitFor(['README.md'],'a'.repeat(40)+' '+ 'b'.repeat(40)+'\n')}),'full');
 assert.equal(classify({event:'pull_request',git:gitFor([])}),'full');
 assert.equal(classify({event:'pull_request',git:()=>{throw Error('missing base')}}),'full');
});
