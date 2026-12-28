'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../src/config/idle-worker-timeout.cjs');
test('idle timeout defaults to 30 minutes, preserves legacy positive settings and bounds new values',()=>{
 assert.equal(p.configuredMinutes({}),30);assert.equal(p.configuredMinutes({idleWorkerMinutes:1441}),1441);
 for(const value of [1,30,1440])assert.equal(p.validateMinutes(value),value);
 for(const value of [0,1441,1.5,'10',null,true])assert.throws(()=>p.validateMinutes(value),/whole number/);
 for(const value of [0,1.5,'10',null,true])assert.throws(()=>p.configuredMinutes({idleWorkerMinutes:value}),/Invalid idleWorkerMinutes/);
});
