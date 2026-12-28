'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {waitForExit}=require('../src/lifecycle/specialist-lifecycle.cjs');
test('replacement waits for delayed verified exit after the single retirement request',async()=>{
 let time=0,calls=0;
 await waitForExit(async()=>({exitRequested:true,exited:++calls===4}),{now:()=>time,sleep:async ms=>{time+=ms;},timeoutMs:5000});
 assert.equal(calls,4);assert.equal(time,3000);
});
test('busy or blocked worker fails immediately without waiting',async()=>{
 let calls=0;
 await assert.rejects(waitForExit(async()=>{calls++;return {exited:false,exitRequested:false};},{sleep:async()=>assert.fail('must not wait')}),/busy, blocked/);
 assert.equal(calls,1);
});
test('uncertain requested exit has a bounded wait and no successful replacement',async()=>{
 let time=0;
 await assert.rejects(waitForExit(async()=>({exitRequested:true,exited:false}),{now:()=>time,sleep:async ms=>{time+=ms;},timeoutMs:2500}),/wait limit/);
 assert.equal(time,2500);
});
