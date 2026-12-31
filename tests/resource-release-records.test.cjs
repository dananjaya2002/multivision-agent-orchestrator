'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const lifecycle=require('../src/lifecycle/resource-lifecycle.cjs');

test('resource summary preserves historical defaults, stored order and bounded public fields',()=>{
 const verified={id:'a'.repeat(24),role:'qa',assignmentId:'b'.repeat(24),status:'verified',requestedAt:'2026-12-30T00:00:00Z',exitVerifiedAt:'2026-12-30T00:00:01Z',runtimeMs:0,resumeArchived:false,report:{file:'qa-release-fixture.txt',sha256:'c'.repeat(64),bytes:123},paneId:'private-pane',initializationToken:'private-token',projectIdentity:{path:'private-path'}};
 const pending={...verified,id:'d'.repeat(24),harness:'opencode',status:'exit_pending',exitVerifiedAt:undefined,runtimeMs:undefined,resumeArchived:undefined};
 const task={specialists:['qa','engineer','qa'],retiredRoles:['qa','qa'],lifecycleRequest:{action:'release',role:'engineer'},resourceReleases:[verified,pending]};
 const expected={id:verified.id,role:'qa',harness:'codex',assignment_id:verified.assignmentId,status:'verified',requested_at:verified.requestedAt,exit_requested_at:null,exit_verified_at:verified.exitVerifiedAt,observed_runtime_ms:0,resume_context_archived:false,report_file:'qa-release-fixture.txt',report_sha256:'c'.repeat(64)};
 const before=structuredClone(task);
 assert.deepEqual(lifecycle.publicReceipt(verified),expected);
 assert.deepEqual(lifecycle.view(task),{reserved_roles:['qa','engineer'],retired_roles:['qa'],release_pending:'engineer',releases:[expected,{...expected,id:pending.id,harness:'opencode',status:'exit_pending',exit_verified_at:null,observed_runtime_ms:null,resume_context_archived:null}],memory_bytes:null,note:'Reservations are not process counts. Runtime is observed startup-to-verified-exit time when available; memory usage is not measured.'});
 assert.deepEqual(task,before);
 assert.deepEqual(lifecycle.view({lifecycleRequest:{action:'request',role:'qa'}}),{reserved_roles:[],retired_roles:[],release_pending:null,releases:[],memory_bytes:null,note:'Reservations are not process counts. Runtime is observed startup-to-verified-exit time when available; memory usage is not measured.'});
});

test('latest recorded verified receipt ignores pending, refused and other roles',()=>{
 const a={id:'first',role:'qa',status:'verified'},b={id:'second',role:'qa',status:'verified'};
 const task={resourceReleases:[a,b,{role:'engineer',status:'verified'},{role:'qa',status:'exit_pending'},{role:'qa',status:'refused'}]};
 assert.equal(lifecycle.latestReleased(task,'qa'),b);
 assert.equal(lifecycle.latestReleased(task,'notetaker'),undefined);
 assert.equal(lifecycle.latestReleased({},'qa'),undefined);
});

test('release read model is independent of native operations and live authorization',()=>{
 const script=`
 const assert=require('node:assert/strict');
 const records=require('./src/lifecycle/resource-release-records.cjs');
 assert.deepEqual(Object.keys(records).sort(),['latestReleased','publicReceipt','view']);
 assert.deepEqual(records.view({}).releases,[]);
 assert.equal(records.latestReleased({resourceReleases:[{role:'qa',status:'exit_pending'}]},'qa'),undefined);
 for(const name of ['./src/common.cjs','./src/runner.cjs','./src/worker-bridge.cjs','./src/lifecycle/resource-lifecycle.cjs','./src/tasks/task-scope.cjs','./src/assignments/assignment-evidence.cjs','./src/runtimes/agent-adapters.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Read model loaded '+name);
 const legacy=require('./src/lifecycle/resource-lifecycle.cjs');
 for(const name of Object.keys(records))assert.equal(legacy[name],records[name]);
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:root,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
