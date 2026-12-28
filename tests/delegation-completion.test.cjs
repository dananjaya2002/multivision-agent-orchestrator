'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {unfinishedDelegations}=require('../src/runner.cjs');

test('delegations require both a settled result and a retrieved report',()=>{
 assert.deepEqual(unfinishedDelegations({delegations:{engineer:'running'}}),['engineer']);
 assert.deepEqual(unfinishedDelegations({delegations:{engineer:'blocked'},reportsRead:{engineer:'earlier'}}),['engineer']);
 assert.deepEqual(unfinishedDelegations({delegations:{engineer:'done'}}),['engineer']);
 assert.deepEqual(unfinishedDelegations({delegations:{engineer:'done'},reportsRead:{engineer:'now'}}),[]);
 assert.deepEqual(unfinishedDelegations({}),[]);
});
