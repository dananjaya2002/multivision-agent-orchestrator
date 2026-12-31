'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const profiles=require('../src/config/permission-profiles.cjs');

test('historical profile fingerprints and capability ordering remain exact',()=>{
 const fixtures=[
  [{role:'ceo'},['delegate'],'aefa6f1e1d93f7ae729af471a56a7c9e6cfd5c04a0aab3539097811cdafb441f'],
  [{role:'engineer',mcpServers:{alpha:true,beta:false}},['edit'],'4699258f6579f7a463685f28ff304b940d2088739532dd591c90c4c948221ee5'],
  [{role:'reviewer',harness:'codex',capability:'read',capabilities:['test','edit','read'],appsEnabled:false},['read','edit','test'],'27b43795eb3efde9210904cb6e47fa7027ce79f2c9c4629a176c006cc4461004'],
  [{role:'engineer',harness:'opencode',capabilities:['read','edit'],opencodeReviewed:true,appsEnabled:false,mcpServers:{}},['edit','read'],'754ccee342f637bd7eca78e714a9b5cf58abf1a366f47ca2e606d6a0e8162b41'],
  [{role:'ceo',ceoBrokerRoutineApprovals:true},['delegate'],'5e2d1040607f5a5c9ccc4b389db809aa9f34be09f804e7e1cd6509940e34d60a']
 ];
 for(const [agent,caps,digest] of fixtures){
  assert.deepEqual(profiles.capabilitiesFor(agent),caps);
  assert.equal(profiles.identity(agent),digest);
  assert.equal(profiles.identity({...agent,model:'another-model'}),digest);
  assert.deepEqual(profiles.plan({agents:[agent]}),{[agent.role]:digest});
 }
 assert.ok(Object.isFrozen(profiles.CAPABILITIES));
});

test('declared edit, reviewed runtime, and exact approved native sandbox are separate decisions',()=>{
 const scope=require('../src/tasks/task-scope.cjs');
 const agent={role:'engineer',harness:'opencode',capabilities:['read','edit'],opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
 const task={directoryWork:true,oneTimeFolder:true,approvedAt:'2026-12-30T00:00:00Z',allowFileEdits:true,checkoutMode:'plain_folder',
  harnessPlan:{engineer:'opencode'},directoryCapabilityPlan:{engineer:['edit','read']},
  opencodeDirectoryEditModel:'localtrial/qwen3-instruct-4b',taskScope:scope.normalize({implementation:true,testing:false,directory_work:true,required_roles:['engineer']},true)};
 assert.deepEqual(profiles.capabilitiesFor(agent),['edit','read']);
 assert.equal(profiles.supportsRuntimeCapability(agent),false);
 assert.equal(profiles.supportsDirectoryRuntime(agent),false);
 assert.equal(profiles.supportsOpenCodeDirectoryEdit(agent),true);
 assert.equal(profiles.launchSandbox(agent,'opencode','implementation',task),null);
 assert.throws(()=>profiles.launchSandbox(agent,'opencode','implementation',{...task,approvedAt:null}),/Invalid owner-approved/);
 for(const change of [{appsEnabled:true},{opencodeReviewed:false},{mcpServers:{external:true}},{capabilities:['read']}]){
  assert.equal(profiles.supportsOpenCodeDirectoryEdit({...agent,...change}),false);
  assert.throws(()=>profiles.launchSandbox({...agent,...change},'opencode','implementation',task),/profile changed/);
 }
 assert.throws(()=>profiles.launchSandbox(agent,'opencode','implementation',{...task,directoryCapabilityPlan:{engineer:['read','edit']}}),/profile changed/);
 assert.equal(profiles.supportsRuntimeCapability({role:'qa',harness:'opencode'}),false);
 assert.equal(profiles.supportsRuntimeCapability({role:'reader',harness:'unknown'}),false);
 assert.equal(profiles.brokerDecision({role:'reader',capability:'delegate'},'delegate'),'block');
});

test('pure capability policy has no native launch, runtime, task state, or configuration access',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict'); const pure=require('./src/config/capability-policy.cjs'); assert.deepEqual(pure.capabilitiesFor({role:'engineer'}),['edit']); assert.equal(pure.launchSandbox,undefined); assert.equal(pure.assertRecordedSandbox,undefined); for(const name of ['./src/common.cjs','./src/config/permission-profiles.cjs','./src/config/organization-config.cjs','./src/tasks/task-scope.cjs','./src/runtimes/agent-adapters.cjs','./src/runtimes/opencode.cjs']) assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Policy loaded '+name); const legacy=require('./src/config/permission-profiles.cjs'); for(const key of Object.keys(legacy).filter(k=>!['launchSandbox','assertRecordedSandbox'].includes(k))) assert.equal(legacy[key],pure[key],key);";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});
