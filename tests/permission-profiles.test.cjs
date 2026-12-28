'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const profiles=require('../src/config/permission-profiles.cjs');

test('role profiles are independent of model and runtime and preserve stable role contracts',()=>{
 for(const harness of ['codex','opencode']){
  assert.equal(profiles.resolve({role:'qa',harness,model:'any'}),'qa');
  assert.equal(profiles.resolve({role:'engineer',harness,model:'any'}),'engineer');
  assert.equal(profiles.resolve({role:'notetaker',harness,model:'any'}),'note-taker');
 }
 assert.throws(()=>profiles.resolve({role:'qa',permissionProfile:'engineer'}),/incompatible/);
 assert.throws(()=>profiles.resolve({role:'observer',permissionProfile:'ceo'}),/incompatible/);
 assert.throws(()=>profiles.resolve({role:'ceo',permissionProfile:'unknown'}),/Unknown permission profile/);
});

test('only a CEO profile can authorize fixed worker broker actions',()=>{
 assert.equal(profiles.brokerDecision({role:'ceo'},'release'),'allow');
 for(const role of ['notetaker','engineer','qa']){
  assert.equal(profiles.brokerDecision({role},'request'),'block');
 }
 assert.equal(profiles.brokerDecision({role:'ceo'},'exec'),'block');
});

test('narrow paths fail closed and explicit native restrictions require support',()=>{
 const engineer={role:'engineer',permissionProfile:'backend-engineer'};
 for(const harness of ['codex','opencode']){
  assert.throws(()=>profiles.launchSandbox(engineer,harness,'implementation'),/unsupported/);
 }
 assert.equal(profiles.launchSandbox({role:'notetaker'},'codex','implementation'),'read-only');
 assert.equal(profiles.launchSandbox({role:'ceo'},'codex','implementation'),'read-only');
 assert.equal(profiles.launchSandbox({role:'engineer'},'codex','read_only'),'read-only');
 assert.equal(profiles.launchSandbox({role:'engineer'},'codex','implementation'),'workspace-write');
 assert.throws(()=>profiles.launchSandbox({role:'notetaker',permissionProfile:'note-taker'},'opencode','read_only'),/unsupported/);
});

test('pinned launch policy changes when permissions change, independent of model',()=>{
 const before={role:'engineer',harness:'codex',model:'first',mcpServers:{example:false,another:true}};
 assert.equal(profiles.identity(before),profiles.identity({...before,model:'second',mcpServers:{another:true,example:false}}));
 for(const change of [{mcpServers:{example:true,another:true}},{appsEnabled:false},{mcpSelectionOnly:true},{permissionProfile:'backend-engineer'}]){
  assert.notEqual(profiles.identity(before),profiles.identity({...before,...change}));
 }
});

test('explicit capability is a declaration, not authority to enter an unrelated legacy lane',()=>{
 assert.deepEqual(profiles.CAPABILITIES,['read','edit','test','delegate']);
 for(const [role,capability,preset] of [['ceo','delegate','ceo'],['engineer','edit','engineer'],['qa','test','qa'],['reviewer','read','note-taker']]){
  const before={role,harness:'codex'},after={...before,capability};
  assert.deepEqual(profiles.capabilitiesFor(before),[capability]);
  assert.deepEqual(profiles.capabilitiesFor(after),[capability]);
  assert.equal(profiles.resolve(after),preset);
  assert.notEqual(profiles.identity(before),profiles.identity(after));
  assert.equal(profiles.supportsLegacyLane(after),true);
  assert.equal(profiles.supportsRuntimeCapability(after,'codex'),true);
  assert.equal(profiles.supportsRuntimeCapability(after,'opencode'),role!=='qa');
 }
 const declared={role:'reviewer',capability:'delegate'};
 assert.equal(profiles.resolve(declared),'ceo');
 assert.deepEqual(profiles.capabilitiesFor(declared),['delegate']);
 assert.equal(profiles.supportsLegacyLane(declared),false);
 assert.equal(profiles.supportsRuntimeCapability(declared,'codex'),false);
 assert.equal(profiles.brokerDecision(declared,'delegate'),'block');
 assert.throws(()=>profiles.launchSandbox(declared,'codex','read_only'),/no reviewed task dispatch lane/);
 assert.throws(()=>profiles.launchSandbox({role:'reader',capability:'edit'},'codex','implementation'),/no reviewed task dispatch lane/);
 assert.throws(()=>profiles.launchSandbox({role:'engineer',capability:'read'},'codex','implementation'),/no reviewed task dispatch lane/);
 assert.equal(profiles.brokerDecision({role:'ceo',capability:'read'},'delegate'),'block');
 assert.throws(()=>profiles.resolve({role:'reader',capability:'unknown'}),/Unknown agent capability/);
 assert.throws(()=>profiles.resolve({role:'reader',capability:'read',permissionProfile:'engineer'}),/incompatible/);
 assert.equal(profiles.supportsRuntimeCapability({role:'engineer',capability:'edit',permissionProfile:'backend-engineer'},'codex'),false);
});
test('native capability predicates reject incompatible role and coordinator claims',()=>{
 const runtime=require('../src/runtimes/opencode-v2-managed.cjs');
 const lane=require('../src/runtimes/opencode-v2-ceo-lane.cjs');
 const adapter=require('../src/runtimes/opencode.cjs');
 const local={harness:'opencode',model:'localtrial/qwen3-instruct-4b',opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
 const config={agents:[{role:'ceo',harness:'codex'},{...local,role:'engineer',capability:'read'},{...local,role:'reader',capability:'edit'},{...local,role:'observer',capability:'read'}]};
 assert.deepEqual(runtime.eligibleReadRoles(config),['observer']);
 assert.equal(runtime.eligibleEngineer(config),false);
 const reviewedEditor={...local,role:'reviewer',capability:'edit'};
 assert.doesNotThrow(()=>adapter.validateRole(reviewedEditor));
 assert.equal(runtime.eligibleDirectoryEditor({...config,agents:[...config.agents,reviewedEditor]},'reviewer'),true);
 assert.throws(()=>profiles.launchSandbox(reviewedEditor,'opencode','implementation'),/no reviewed task dispatch lane/);
 assert.throws(()=>adapter.validateRole({...local,role:'reviewer',capability:'test'}),/QA is unsupported/);
 assert.equal(lane.configured({...local,role:'ceo',capability:'read',ceoBrokerMcp:true}),false);
 assert.equal(lane.configured({...local,role:'ceo',capability:'delegate',ceoBrokerMcp:true}),true);
 assert.equal(lane.configured({...local,role:'coordinator',capability:'delegate',ceoBrokerMcp:true}),false);
});
