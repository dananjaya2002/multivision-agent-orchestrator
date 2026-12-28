'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const gate=require('../src/setup/managed-codex-work.cjs');
test('managed Codex Edit and Run checks stay unavailable without native verification',async()=>{
 for(const operation of ['edit','test','engineer','qa','read','delegate','__proto__']){
  assert.equal(gate.supports(operation,'gpt-6.1-terra'),false);
  assert.deepEqual(await gate.runDashboardProbe({operation,model:'gpt-6.1-terra'}),
   {result:'failed',reason:gate.unavailableReason(operation)});
 }
 assert.match(gate.unavailableReason('edit'),/does not change Codex sandbox or folder trust/);
 assert.match(gate.unavailableReason('test'),/native execution receipt/);
 assert.deepEqual(Object.keys(gate).sort(),['VERSION','runDashboardProbe','supports','unavailableReason']);
});
