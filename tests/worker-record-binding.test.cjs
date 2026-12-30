'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
test('recorded worker identity checks do not load native execution or lifecycle commands',()=>{
 const script=`
 const assert=require('node:assert/strict');
 const b=require('./src/lifecycle/worker-record-binding.cjs');
 const identity={schema:1,path:require('node:path').resolve('fixture-not-created'),device:'1',inode:'2'};
 const record={name:'owned-worker',paneId:'pane',workspaceId:'workspace',initializationToken:'token',agentId:'agent',projectIdentity:identity,checkoutIdentity:identity,nativeSessionId:'native',harness:'opencode',opencodeSessionId:'ses_fixture'};
 assert.equal(b.sameWorker(record,{...record}),true);
 for(const key of ['name','paneId','workspaceId','initializationToken','agentId','nativeSessionId','opencodeSessionId'])assert.equal(b.sameWorker({...record,[key]:'other'},record),false,key);
 assert.equal(b.sameWorker({...record,projectIdentity:{...identity,inode:'3'}},record),false);
 assert.equal(b.sameWorker({...record,checkoutIdentity:{...identity,device:'3'}},record),false);
 assert.equal(b.sameWorker({...record,harness:'codex'},record),false);
 assert.throws(()=>b.sameWorker({...record,harness:'other'},record),/Unsupported agent harness/);
 const legacy={name:'legacy',paneId:'p',workspaceId:'w'};
 assert.equal(b.sameWorker(legacy,{...legacy,harness:'codex'}),true);
 assert.equal(b.sameWorker({},{}),true);
 assert.equal(b.sameWorker(null,record),false);
 const task={assignmentWorkers:{engineer:{...record,assignmentId:'current'}},assignmentIds:{engineer:'current'}};
 assert.equal(b.assignmentWorkerMatches(task,'engineer',record),true);
 assert.equal(b.assignmentWorkerMatches({...task,assignmentIds:{engineer:'history'}},'engineer',record),false);
 assert.equal(b.assignmentWorkerMatches(task,'qa',record),false);
 for(const name of ['./src/common.cjs','./src/runner.cjs','./src/worker-bridge.cjs','./src/lifecycle/resource-lifecycle.cjs','./src/runtimes/agent-adapters.cjs','./src/runtimes/codex.cjs','./src/runtimes/opencode.cjs','./src/project-identity.cjs'])assert.equal(!!require.cache[require.resolve(name)],false,name);
 const facade=require('./src/lifecycle/resource-lifecycle.cjs');assert.equal(facade.sameWorker,b.sameWorker);assert.equal(facade.assignmentWorkerMatches,b.assignmentWorkerMatches);
 const adapters=require('./src/agent-adapters.cjs');assert.equal(adapters.sameHarness,require('./src/runtimes/runtime-policy.cjs').sameRecordedHarness);
 for(const id of ['codex','opencode'])assert.equal(adapters.resolve(id).id,id);
 `;
 const r=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});assert.equal(r.status,0,r.stderr);
});
