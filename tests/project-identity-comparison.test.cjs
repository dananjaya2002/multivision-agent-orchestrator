'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const projects=require('../src/project-identity.cjs');
test('recorded directory identity compares exact schema, lexical path, volume and full-width inode strings',()=>{
 const base={schema:1,path:path.resolve('project-identity-fixture'),device:'3864104718',inode:'23080948092456776'};
 assert.equal(projects.equal(base,{...base}),true);
 assert.equal(projects.equal(base,{...base,path:path.join(base.path,'nested','..')}),true);
 assert.equal(projects.equal(base,{...base,path:base.path.toUpperCase()}),process.platform==='win32');
 for(const changed of [
  null,undefined,{}, {...base,schema:'1'}, {...base,schema:2},{...base,path:null},{...base,path:path.resolve('other-project')},
  {...base,device:'3864104719'}, {...base,device:3864104718},{...base,device:'0'},
  {...base,inode:'23080948092456777'}, {...base,inode:23080948092456776},{...base,inode:undefined}
 ])assert.equal(projects.equal(base,changed),false);
 assert.equal(projects.equal(null,null),false);
});

test('recorded identity comparison loads no live filesystem or project authorization module',()=>{
 const {execFileSync}=require('node:child_process');
 const script="const assert=require('node:assert/strict');const I=require('./src/project-identity-comparison.cjs');const path=require('node:path').resolve('synthetic-uncreated-root');const a={schema:1,path,device:'1',inode:'23080948092456776'};assert.equal(I.equal(a,{...a}),true);assert.equal(I.equal(a,{...a,inode:'23080948092456777'}),false);const S=require('./src/tasks/task-scope.cjs');const t={id:'task',ownerId:'owner',mode:'read_only',allowFileEdits:false,checkoutMode:'direct',artifactStorage:'private_read_only',checkoutIdentity:a,taskScope:{implementation:false,testing:false},capabilityQa:{contract:'managed-opencode-fixed-check-v1',taskId:'task',ownerId:'owner',revision:'a'.repeat(64),model:'localtrial/qwen3-instruct-4b',workspace:{...a}}};assert.equal(S.fixedQa(t).fixed,true);assert.throws(()=>S.fixedQa({...t,checkoutIdentity:{...a,inode:'23080948092456777'}}),/Invalid private fixed QA task scope/);for(const name of ['./src/common.cjs','./src/project-identity.cjs','./src/verified-file.cjs','./src/tasks/task-workspace.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Loaded '+name);for(const k of ['directory','assertTask','assertDirectory','resolve','assertWorker'])assert.equal(I[k],undefined);assert.equal(require('./src/project-identity.cjs').equal,I.equal);";
 execFileSync(process.execPath,['-e',script],{cwd:process.cwd(),stdio:'pipe'});
});
