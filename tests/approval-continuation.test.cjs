'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {follow}=require('../src/tasks/approval-continuation.cjs');
const record={name:'owned-ceo',paneId:'w1:p1',workspaceId:'w1'};
const live=status=>({name:record.name,pane_id:record.paneId,workspace_id:record.workspaceId,agent_status:status,interactive_ready:true});
test('approval pause stays observable and resumes same CEO without prompt resubmission',async()=>{
 const updates=[],states=['blocked','working','done'];
 const result=await follow({agent:live('blocked')},{record,active:async()=>true,sleep:async()=>{},observe:async()=>live(states.shift()),update:async s=>updates.push(s)});
 assert.deepEqual(updates,['blocked','working']);assert.equal(result.agent.agent_status,'done');
});
test('continuation rejects ownership changes and owner shutdown',async()=>{
 const options={record,active:async()=>true,sleep:async()=>{},update:async()=>{},observe:async()=>({...live('done'),pane_id:'w2:p1'})};
 await assert.rejects(follow({agent:live('blocked')},options),/identity changed/);
 await assert.rejects(follow({agent:live('blocked')},{...options,active:async()=>false}),/Owner ended/);
 await assert.rejects(follow({agent:live('blocked')},{...options,observe:async()=>live('unknown')}),/uncertain/);
});
test('settled initial result requires no observation; approval wait is bounded',async()=>{
 const result={agent:live('done')};assert.equal(await follow(result,{}),result);
 await assert.rejects(follow({agent:live('blocked')},{record,timeoutMs:0,update:async()=>{}}),/timed out/);
});

test('specialist approval waits for the same assignment, even after coordinator settles',async()=>{
 const {pendingWorkers,followWorker}=require('../src/tasks/approval-continuation.cjs');
 const task={delegations:{engineer:'blocked',notetaker:'done',qa:'blocked'},assignmentIds:{engineer:'a',qa:'b'},
  assignmentWorkers:{engineer:{assignmentId:'a'},qa:{assignmentId:'b'}},assignmentResults:{qa:{assignmentId:'b',outcome:'failed'}}};
 assert.deepEqual(pendingWorkers(task),['engineer']);
 const updates=[],states=['blocked','blocked','working','done'];
 const result=await followWorker({record,active:async()=>true,deadline:10,now:()=>0,sleep:async()=>{},
  observe:async()=>live(states.shift()),update:async s=>updates.push(s),terminalFailure:async()=>false});
 assert.deepEqual(updates,['blocked','working','done']);
 assert.deepEqual(result,{status:'done',terminalFailure:false});
});
test('specialist approval never adopts a different worker or assumes a native failure is a prompt',async()=>{
 const {followWorker}=require('../src/tasks/approval-continuation.cjs');
 const base={record,active:async()=>true,deadline:10,now:()=>0,sleep:async()=>{},update:async()=>{}};
 await assert.rejects(followWorker({...base,observe:async()=>({...live('done'),pane_id:'foreign'})}),/identity changed/);
 assert.deepEqual(await followWorker({...base,observe:async()=>live('blocked'),terminalFailure:async()=>true}),{status:'blocked',terminalFailure:true});
 await assert.rejects(followWorker({...base,active:async()=>false,observe:async()=>live('blocked')}),/cancelled/);
 let time=0;
 await assert.rejects(followWorker({...base,deadline:2,now:()=>time,sleep:async()=>{time++},observe:async()=>live('blocked')}),/approval deadline/);
});

test('approval polling is independent of application configuration and persistence',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict'); require('./src/tasks/approval-continuation.cjs'); for(const name of ['./src/common.cjs','./src/state-repository.cjs','./src/config/organization-config.cjs','./src/runtimes/agent-adapters.cjs']) assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Unexpected engine module: '+name);";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});

test('approval polling accepts the default timer and retains observation order',async()=>{
 const events=[];
 const result=await follow({agent:live('blocked')},{record,intervalMs:1,timeoutMs:5000,
  active:async()=>{events.push('active');return true;},
  observe:async()=>{events.push('observe');return live('done');},update:async s=>events.push(s)});
 assert.deepEqual(result,{agent:live('done')});
 assert.deepEqual(events,['blocked','active','observe']);
 const {followWorker}=require('../src/tasks/approval-continuation.cjs');
 const states=['blocked','done'];events.length=0;
 const worker=await followWorker({record,intervalMs:1,deadline:Date.now()+5000,
  active:async()=>{events.push('active');return true;},
  observe:async()=>{events.push('observe');return live(states.shift());},update:async s=>events.push(s)});
 assert.deepEqual(worker,{status:'done',terminalFailure:false});
 assert.deepEqual(events,['active','observe','blocked','active','observe','done']);
});

test('injected polling delays retain exact intervals and cannot bypass identity or settlement',async()=>{
 const calls=[];
 await assert.rejects(follow({agent:live('blocked')},{record,
  active:async()=>{calls.push('active');return true;},sleep:async ms=>calls.push(ms),
  observe:async()=>{calls.push('observe');return {...live('done'),workspace_id:'foreign'};},update:async()=>{}}),/identity changed/);
 assert.deepEqual(calls,['active',1000,'observe']);
 const {followWorker}=require('../src/tasks/approval-continuation.cjs');
 let settled=0,time=0;calls.length=0;
 const worker=await followWorker({record,deadline:10,now:()=>time,active:async()=>true,
  sleep:async ms=>{calls.push(ms);time++;},observe:async()=>{calls.push('observe');return live('done');},settled:async()=>++settled===2,update:async()=>{}});
 assert.deepEqual(worker,{status:'done',terminalFailure:false});
 assert.deepEqual(calls,['observe',1500,'observe']);
});
