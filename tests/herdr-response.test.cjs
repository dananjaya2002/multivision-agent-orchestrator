'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {decodeHerdrResponse}=require('../src/common.cjs');
test('only explicitly opted-in display mutations accept empty successful stdout',()=>{
 for(const op of ['rename','report-metadata'])assert.equal(decodeHerdrResponse('', ['pane',op,'w8:p1'],true).result.type,'display_update_accepted');
 for(const args of [['agent','list'],['pane','get'],['pane','move'],['agent','start'],['agent','prompt'],['tab','create']])
  assert.throws(()=>decodeHerdrResponse('',args,true),/did not return JSON/);
 assert.throws(()=>decodeHerdrResponse('',['pane','rename'],false),/did not return JSON/);
 assert.throws(()=>decodeHerdrResponse('bad output',['pane','rename'],true),/did not return JSON/);
 assert.deepEqual(decodeHerdrResponse('{"result":{"type":"ok"}}',['pane','rename'],true),{result:{type:'ok'}});
});
