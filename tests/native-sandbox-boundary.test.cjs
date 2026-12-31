'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const profiles=require('../src/config/permission-profiles.cjs');
const scope=require('../src/tasks/task-scope.cjs');
const writer={role:'engineer',harness:'codex',capabilities:['edit','read']};
const selected={directoryWork:true,directoryCapabilityPlan:{engineer:['edit','read']},taskScope:{testing:true,testing_roles:['engineer']}};
test('native sandbox keeps pinned directory capabilities, checker restrictions and legacy path denial',()=>{
 assert.equal(profiles.launchSandbox(writer,'codex','implementation',selected),'read-only');
 assert.equal(profiles.launchSandbox(writer,'codex','implementation',{...selected,taskScope:{testing:false}}),'workspace-write');
 assert.equal(profiles.launchSandbox(writer,'codex','read_only',{...selected,taskScope:{testing:false}}),'read-only');
 assert.throws(()=>profiles.launchSandbox(writer,'codex','implementation',{...selected,directoryCapabilityPlan:{engineer:['edit']}}),/capability selection changed/);
 assert.throws(()=>profiles.launchSandbox({role:'qa'},'codex','implementation',{qaAllowedPaths:['tests/a.test.js']}),/Native enforcement for approved QA test-write paths is unsupported/);
 assert.equal(profiles.launchSandbox({role:'qa'},'codex','implementation',{qaAllowedPaths:[]}),'read-only');
 const opencode={role:'engineer',harness:'opencode',capabilities:['edit','read'],opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
 const task={directoryWork:true,oneTimeFolder:true,approvedAt:'2026-12-30T00:00:00Z',allowFileEdits:true,checkoutMode:'plain_folder',harnessPlan:{engineer:'opencode'},directoryCapabilityPlan:{engineer:['edit','read']},opencodeDirectoryEditModel:'localtrial/qwen3-instruct-4b',taskScope:scope.normalize({implementation:true,testing:false,directory_work:true,required_roles:['engineer']},true)};
 assert.equal(profiles.launchSandbox(opencode,'opencode','implementation',task),null);
 assert.throws(()=>profiles.launchSandbox(opencode,'opencode','implementation',{...task,approvedAt:null}),/Invalid owner-approved OpenCode directory binding/);
 assert.throws(()=>profiles.launchSandbox({...opencode,appsEnabled:true},'opencode','implementation',task),/profile changed/);
});
test('legacy unpinned worker validation works without loading live configuration',()=>{
 assert.doesNotThrow(()=>profiles.assertRecordedSandbox(undefined,'unused',undefined));
 assert.doesNotThrow(()=>profiles.assertRecordedSandbox({},'unused',undefined));
});
test('native sandbox policy requires explicit scope and lazy role lookup, independently of global state',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict');const {createNativeSandboxPolicy}=require('./src/config/native-sandbox-policy.cjs');assert.throws(()=>createNativeSandboxPolicy({}),/trusted scope and role lookup/i);let calls=0,checks=0;const scope={isCheckRole:()=>{checks++;return false},nativeDirectoryEdit:()=>{throw Error('unexpected edit query')},allowedPaths:()=>{throw Error('unexpected paths query')}};const roleForName=role=>{calls++;assert.equal(role,'engineer');return {role:'engineer'}};const p=createNativeSandboxPolicy({scope:()=>scope,roleForName});p.assertRecordedSandbox({},'unused',undefined);assert.equal(calls,0);const task={mode:'implementation',permissionProfilePlan:{engineer:'known'},directoryWork:true,directoryCapabilityPlan:{engineer:['edit']}};assert.throws(()=>p.assertRecordedSandbox(task,'engineer',{harness:'codex',permissionProfileIdentity:'other'}),/differs from the required native sandbox/);assert.equal(calls,1);assert.equal(checks,0);p.assertRecordedSandbox(task,'engineer',{harness:'codex',permissionProfileIdentity:'known',sandboxMode:'workspace-write'});assert.equal(calls,2);assert.equal(checks,1);for(const name of ['./src/common.cjs','./src/config/permission-profiles.cjs','./src/tasks/task-scope.cjs','./src/runtimes/agent-adapters.cjs','./src/config/organization-reader.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Sandbox loaded '+name);";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});