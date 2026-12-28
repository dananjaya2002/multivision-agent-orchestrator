'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createPeriodicCleanup}=require('../dashboard/idle-cleanup.cjs');
test('periodic cleanup is opt-in to the normal owner dashboard, non-overlapping and stoppable',async()=>{
 let minutes=30;let now=Date.parse('2026-12-26T12:00:00Z'),enabled=false,mayRun=true,runs=0,last=null,unrefs=0,release;
 const timers=new Map();let seq=0;
 const schedule=(fn,ms)=>{const timer={id:++seq,unref(){unrefs++;}};timers.set(timer,{fn,ms});return timer;};
 const fire=()=>{const [timer,{fn,ms}]=timers.entries().next().value;timers.delete(timer);now+=ms;return fn();};
 const controller=createPeriodicCleanup({enabled:()=>enabled,mayRun:()=>mayRun,run:()=>{runs++;return new Promise(resolve=>{release=()=>resolve(last={source:'dashboard_periodic',timestamp:new Date(now).toISOString(),outcome:'completed',workers_retired:1,pending_cleanup:0,actions:['private']});});},latest:()=>last,idleMinutes:()=>minutes,now:()=>now,schedule,cancel:id=>timers.delete(id),interval:60000,initialDelay:15000});
 controller.start();controller.start();assert.equal(timers.size,1);assert.equal(controller.status().enabled,false);await fire();assert.equal(runs,0);
 assert.equal(controller.status().idleMinutes,30);minutes=10;assert.equal(controller.status().idleMinutes,10);assert.equal(controller.status().intervalSeconds,60);assert.equal([...timers.values()][0].ms,60000);
 enabled=true;mayRun=false;await fire();assert.equal(runs,0);mayRun=true;
 let running=fire();assert.equal(runs,1);assert.equal(controller.status().running,true);assert.equal(timers.size,0);release();await running;
 assert.equal(controller.status().last.released,1);assert.equal(controller.status().last.actions,undefined);assert.equal(timers.size,1);assert.equal(unrefs,4);
 last={...last,timestamp:new Date(now+59000).toISOString()};await fire();assert.equal(runs,1,'recent run in another dashboard skips duplicate');
 running=fire();assert.equal(runs,2);controller.stop();release();await running;assert.equal(timers.size,0);assert.equal(controller.status().enabled,false);
});
