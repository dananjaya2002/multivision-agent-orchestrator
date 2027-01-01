'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const path=require('node:path');
const {createHerdrLifecycle}=require('../src/setup/herdr-lifecycle.cjs');
const socket=path.win32.join('C:\\fixture','example-herdr.sock');
const exe=path.win32.join('C:\\fixture','herdr.exe');

// These fixtures emulate Windows even when Node runs on an Ubuntu CI worker.
test.beforeEach(t=>{
 if(process.platform!=='win32')t.mock.method(path,'isAbsolute',path.win32.isAbsolute);
});
const started={status:'running',running:true,compatible:true,endpoint_compatible:true,socket};
const stopped={status:'not_running',running:false,socket};
function fixture({initial=stopped,conflict=false}={}){
 let status=initial;
 const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stderr:new PassThrough(),unref(){}});
 const calls=[];
 const launch=(bin,args,options)=>{
  calls.push(['spawn',...args]);
  assert.equal(bin,exe);assert.equal(options.windowsHide,true);
  assert.equal(options.env.HERDR_SOCKET_PATH,socket);assert.equal(options.shell,undefined);
  status=started;
  setImmediate(()=>{
   if(conflict){child.exitCode=1;child.emit('exit',1);}
   else child.stderr.write('herdr server running; you can use any herdr CLI command in another terminal.\r\napi socket: '+socket+'\r\n');
  });
  return child;
 };
 const run=async(bin,args,{env})=>{
  assert.equal(bin,exe);calls.push(args);
  assert.deepEqual(args,['status','server','--json'],'dashboard startup or closure cannot stop Herdr');
  if(env.HERDR_SOCKET_PATH)assert.equal(env.HERDR_SOCKET_PATH,socket);
  return JSON.stringify(status);
 };
 return {calls,child,lifecycle:createHerdrLifecycle({platform:'win32',env:{},find:()=>exe,run,launch})};
}
const action=result=>result.action;

test('coalesces starts and detaches without stopping the headless child',async()=>{
 const {lifecycle:x,calls,child}=fixture();
 assert.deepEqual((await Promise.all([x.start(),x.start()])).map(action),['started','started']);
 assert.equal(action(await x.start()),'already-running');
 x.close();
 assert.equal(action(await x.start()),'unavailable');
 assert.equal(child.exitCode,null);
 assert.equal(calls.filter(x=>x[0]==='spawn').length,1);
 assert.ok(!calls.some(x=>x.join(' ')==='server stop'));
});
test('reuses an existing server or a concurrent launcher',async()=>{
 for(const options of [{initial:started},{conflict:true}]){
  const {lifecycle:x,calls}=fixture(options);
  assert.equal(action(await x.start()),'already-running');
  x.close();
  assert.ok(!calls.some(x=>x.join(' ')==='server stop'));
 }
});
test('an incompatible status does not spawn a server',async()=>{
 const {lifecycle:x,calls}=fixture({initial:{...started,compatible:false}});
 await assert.rejects(x.start(),/incompatible/);
 assert.ok(!calls.some(x=>x[0]==='spawn'));
});
test('closing while probing prevents a late server launch',async()=>{
 const {lifecycle:x,calls}=fixture();
 const pending=x.start();
 x.close();
 assert.equal(action(await pending),'unavailable');
 assert.ok(!calls.some(x=>x[0]==='spawn'));
});
test('a path without a Windows drive cannot start Herdr',async()=>{
 const {lifecycle:x,calls}=fixture({initial:{...started,socket:'/fixture/example-herdr.sock'}});
 await assert.rejects(x.start(),/Could not verify the local Herdr endpoint/);
 assert.ok(!calls.some(x=>x[0]==='spawn'));
});

test('unconfirmed startup reports failure without stopping the launched server',async()=>{
 const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stderr:new PassThrough(),unref(){}});
 const calls=[];
 const lifecycle=createHerdrLifecycle({
  platform:'win32',env:{},find:()=>exe,
  run:async(_bin,args)=>{calls.push(args);return JSON.stringify(stopped);},
  launch:()=>child,
  waitReady:async()=>{throw new Error('Startup acknowledgement unavailable');}
 });
 await assert.rejects(lifecycle.start(),/Startup acknowledgement unavailable/);
 lifecycle.close();
 assert.equal(child.exitCode,null);
 assert.deepEqual(calls,[['status','server','--json']]);
});

test('explicit Herdr stop requires the locked idle guard, startup child, and empty live rosters',async()=>{
 for(const blocked of ['none','agent','workspace','unknown','busy','replaced','existing']){
  const own={exitCode:null,signalCode:null,stderr:new PassThrough(),unref(){},on(){}};
  let status=blocked==='existing'?started:stopped,stops=0,locked=false;
  const x=createHerdrLifecycle({platform:'win32',env:{},find:()=>exe,
   launch:()=>{status=started;return own;},waitReady:async()=>{},
   lock:async fn=>{locked=true;try{return await fn();}finally{locked=false;}},
   ensureIdle:async()=>{assert.ok(locked);if(blocked==='busy')throw Error('busy');},
   run:async(_bin,args,{env})=>{
    if(args[0]==='status')return JSON.stringify(status);
    assert.ok(locked);
    assert.equal(env.HERDR_SOCKET_PATH,socket);
    if(args[0]==='agent')return JSON.stringify({result:blocked==='unknown'?{}:{agents:blocked==='agent'?[{}]:[]}});
    if(args[0]==='workspace')return JSON.stringify({result:{workspaces:blocked==='workspace'?[{}]:[]}});
    assert.deepEqual(args,['server','stop']);stops++;status=stopped;return '';
   }});
  await x.start();
  if(blocked==='replaced')own.exitCode=0;
  if(blocked==='busy')await assert.rejects(x.stopOwnedIdle(),/busy/);
  else assert.equal((await x.stopOwnedIdle()).action,blocked==='none'?'stopped':'kept');
  assert.equal(stops,blocked==='none'?1:0);
 }
});

test('reset session review requires this launcher to own the exact idle server PID and socket',async()=>{
 const host={status:'running',running:true,compatible:true,endpoint_compatible:true,socket};
 for(const variant of ['owned','foreign-pid','foreign-socket','already-running','exit-after-review']){
  let status=variant==='already-running'?host:stopped,stops=0;
  const child=Object.assign(new EventEmitter(),{pid:12345,exitCode:null,signalCode:null,stderr:new PassThrough(),unref(){}});
  const proof={name:'default',default:true,socket:variant==='foreign-socket'?'C:\\other\\herdr.sock':socket,
   stamp:(variant==='foreign-pid'?'54321':'12345')+':1234567890123',workspaceCount:1,idlePanes:[['w1','w1:p1',null,'term','C:\\fixture',42,'hash']]};
  const state={sessions:{}};
  const lifecycle=createHerdrLifecycle({platform:'win32',env:{},find:()=>exe,
   run:async()=>JSON.stringify(status),launch:()=>{status=host;return child;},waitReady:async()=>{},
   createFinder:()=>({review:async(name,value)=>{assert.equal(name,'default');assert.equal(value,state);return proof;},
    apply:async(value,s)=>{assert.equal(value,proof);assert.equal(s,state);stops++;return {state:'stopped'};}})
  });
  await lifecycle.start();
  if(['foreign-pid','foreign-socket','already-running'].includes(variant)){
   await assert.rejects(()=>lifecycle.reviewOwnedReset(state),/could not be verified|did not start/);
   assert.equal(stops,0);
  }else{
   const reviewed=await lifecycle.reviewOwnedReset(state);
   if(variant==='exit-after-review'){
    child.exitCode=0;
    await assert.rejects(()=>lifecycle.applyOwnedReset(reviewed,state),/ownership changed/);assert.equal(stops,0);
   }else{
    assert.deepEqual(await lifecycle.applyOwnedReset(reviewed,state),{state:'stopped'});assert.equal(stops,1);
   }
  }
 }
});


test('closing a stopped or already exited owned server reports stopped without sending a stop command',async()=>{
 for(const owns of [false,true,'still-exiting']){
  let status=stopped,stops=0;
  const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,stderr:new PassThrough(),unref(){}});
  const lifecycle=createHerdrLifecycle({platform:'win32',env:{},find:()=>exe,
   launch:()=>{status=started;return child;},waitReady:async()=>{},lock:fn=>fn(),ensureIdle:async()=>{},
   run:async(_bin,args)=>{if(args[0]==='server'){stops++;assert.fail('already stopped');}return JSON.stringify(status);}
  });
  if(owns){await lifecycle.start();if(owns===true)child.exitCode=0;status=stopped;}
  assert.equal((await lifecycle.stopOwnedIdle()).action,'already-stopped');
  assert.equal(stops,0);
 }
});


test('background Herdr stop additionally pins native default server identity and empty workspace proof',async()=>{
 for(const variant of ['owned','foreign-pid','foreign-socket','workspace','existing']){
  let status=variant==='existing'?started:stopped,applies=0,direct=0;
  const child=Object.assign(new EventEmitter(),{pid:12345,exitCode:null,signalCode:null,stderr:new PassThrough(),unref(){}});
  const state={sessions:{}};
  const proof={name:'default',default:true,socket:variant==='foreign-socket'?'C:\\other\\herdr.sock':socket,
   stamp:(variant==='foreign-pid'?'54321':'12345')+':1234567890123',workspaceCount:variant==='workspace'?1:0,
   idlePanes:variant==='workspace'?[['w1']]:[]};
  const x=createHerdrLifecycle({platform:'win32',env:{},find:()=>exe,readState:()=>state,
   launch:()=>{status=started;return child;},waitReady:async()=>{},lock:fn=>fn(),ensureIdle:async()=>{},
   run:async(_bin,args)=>{
    if(args[0]==='status')return JSON.stringify(status);
    if(args[0]==='agent')return JSON.stringify({result:{agents:[]}});
    if(args[0]==='workspace')return JSON.stringify({result:{workspaces:[]}});
    direct++;throw Error('Unverified direct shutdown');
   },createFinder:()=>({review:async(_name,value)=>{assert.equal(value,state);return proof;},
    apply:async(value,s)=>{assert.equal(value,proof);assert.equal(s,state);status=stopped;applies++;return {state:'stopped'};}})
  });
  await x.start();
  if(['foreign-pid','foreign-socket'].includes(variant))await assert.rejects(x.stopOwnedIdle({verifyNativeOwner:true}),/could not be verified/);
  else assert.equal((await x.stopOwnedIdle({verifyNativeOwner:true})).action,variant==='owned'?'stopped':'kept');
  assert.equal(direct,0);assert.equal(applies,variant==='owned'?1:0);
 }
});
