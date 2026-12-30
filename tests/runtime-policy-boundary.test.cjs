'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const adapters=require('../src/runtimes/agent-adapters.cjs');
const lane=require('../src/runtimes/opencode-v2-ceo-lane.cjs');
const ceo={role:'ceo',harness:'opencode',model:'localtrial/qwen3-instruct-4b',opencodeReviewed:true,appsEnabled:false,ceoBrokerMcp:true,mcpServers:{}};
const config={agents:[ceo,{role:'qa'},{role:'reader',harness:'codex',capability:'read'}]};
test('harness planning preserves defaults, exact identifiers and required check capability',()=>{
 assert.equal(adapters.plan({agents:[{role:'ceo'},{role:'qa',harness:'codex'}]},null),null);
 assert.deepEqual(adapters.plan(config,{testing:false}),{ceo:'opencode',qa:'codex',reader:'codex'});
 assert.deepEqual(adapters.plan(config,{testing:true}),{ceo:'opencode',qa:'codex',reader:'codex'});
 assert.throws(()=>adapters.plan(config,null),/Multi-harness tasks require explicit owner task_scope/);
 for(const invalid of ['',null,{},['codex'],'constructor','prototype','../../external','claude',false,0]) {
  assert.throws(()=>adapters.plan({agents:[{role:'ceo',harness:invalid}]},null),/Unsupported agent harness; use a reviewed built-in adapter/);
  assert.throws(()=>adapters.resolve(invalid),/Unsupported agent harness; use a reviewed built-in adapter/);
 }
 for(const scope of [{testing:true,testing_roles:['reader']},{testing:true,testing_role:'missing'},{testing:true,testing_roles:['qa','ceo']}])assert.throws(()=>adapters.plan(config,scope),/Verified testing requires a configured Codex check-capable specialist/);
 assert.deepEqual(adapters.plan({agents:[...config.agents,{role:'reviewer',capability:'test'}]},{testing:true,testing_roles:['reviewer']}),{ceo:'opencode',qa:'codex',reader:'codex',reviewer:'codex'});
});
test('narrow configured OpenCode coordinator eligibility cannot become a general runtime grant',()=>{
 assert.equal(lane.configured(ceo),true);
 for(const change of [{role:'coordinator'},{harness:'codex'},{opencodeReviewed:false},{appsEnabled:true},{ceoBrokerMcp:false},{ceoBrokerRoutineApprovals:true},{mcpSelectionOnly:true},{mcpServers:{other:true}},{permissionProfile:'ceo'},{capability:'read'},{model:'plain-model'},{model:'constructor/x'},{model:'prototype/x'}])assert.equal(lane.configured({...ceo,...change}),false);
 assert.notEqual(lane.configured(null),true);
});
test('harness identifier, plan and coordinator policy need no native adapter or task state',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict');const P=require('./src/runtimes/runtime-policy.cjs');assert.equal(P.harnessId(undefined),'codex');assert.equal(P.harnessId('opencode'),'opencode');assert.throws(()=>P.harnessId(null),/Unsupported agent harness/);assert.deepEqual(P.plan({agents:[{role:'ceo'},{role:'reader',harness:'opencode'}]},{testing:false}),{ceo:'codex',reader:'opencode'});assert.equal(P.configuredOpenCodeCoordinator({role:'ceo',harness:'opencode',model:'localtrial/qwen',opencodeReviewed:true,appsEnabled:false,ceoBrokerMcp:true}),true);for(const name of ['./src/common.cjs','./src/runtimes/agent-adapters.cjs','./src/runtimes/codex.cjs','./src/runtimes/opencode.cjs','./src/runtimes/opencode-v2-ceo-lane.cjs','./src/ceo-broker-mcp.cjs','./src/tasks/capability-qa-grant.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Policy loaded '+name);const A=require('./src/runtimes/agent-adapters.cjs'),L=require('./src/runtimes/opencode-v2-ceo-lane.cjs');assert.equal(A.plan,P.plan);assert.equal(L.configured,P.configuredOpenCodeCoordinator);assert.equal(A.resolve('codex').id,'codex');assert.equal(A.resolve('opencode').id,'opencode');";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});