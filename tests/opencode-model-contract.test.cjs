'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validManagedModel}=require('../src/runtimes/opencode-model.cjs');
const compatibility=require('../dashboard/connections/connection-models.cjs');
test('managed model identifiers retain their validation contract and dashboard export',()=>{
 assert.equal(compatibility.validManagedModel,validManagedModel);
 for(const value of ['local/model','provider/model:tag','provider/a/b'])assert.equal(validManagedModel(value),true,value);
 for(const value of [null,'','constructor/model','prototype/model','provider/../model','provider/','/model','a/'.padEnd(201,'x')])assert.equal(validManagedModel(value),false,String(value));
});
