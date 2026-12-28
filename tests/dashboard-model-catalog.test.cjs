'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { listCodexModels } = require('../dashboard/connections/model-catalog.cjs');

function fixture(reply) {
  const requests = [];
  let closed = false;
  const launch = (file,args) => {
    assert.equal(file,'fixture-codex');
    assert.deepEqual(args,['app-server']);
    const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()});
    child.kill = () => { closed=true; };
    child.stdin.on('data',bytes => {
      const req = JSON.parse(bytes);
      requests.push(req);
      const response = reply(req);
      if (response) queueMicrotask(() => child.stdout.write(JSON.stringify(response)+'\n'));
    });
    return child;
  };
  return { requests, launch, executable:'fixture-codex', isClosed:() => closed };
}
test('reads the paged visible catalog without starting a thread',async()=>{
  const f=fixture(r=>{
    if(r.id===1)return {id:1,result:{}};
    if(r.method!=='model/list')return;
    assert.equal(r.params.includeHidden,false);
    return r.params.cursor ? {id:2,result:{data:[{model:'beta',displayName:'Beta'},{model:'alpha'}],nextCursor:null}} :
      {id:2,result:{data:[{model:'alpha',displayName:'Alpha'},{model:'hidden',hidden:true}],nextCursor:'more'}};
  });
  assert.deepEqual(await listCodexModels(f),[{id:'alpha',name:'Alpha',efforts:[],defaultEffort:null},{id:'beta',name:'Beta',efforts:[],defaultEffort:null}]);
  assert.deepEqual(f.requests.map(r=>r.method),['initialize','initialized','model/list','model/list']);
  assert.equal(f.isClosed(),true);
});
test('times out and closes an unresponsive catalog connection',async()=>{
  const f=fixture(()=>null);
  await assert.rejects(listCodexModels({...f,timeoutMs:25}),/timed out/);
  assert.equal(f.isClosed(),true);
});
test('does not present an unavailable provider catalog as an empty verified menu',async()=>{
  const f=fixture(r=>r.id===1?{id:1,result:{}}:r.id===2?{id:2,error:{code:-32000}}:null);
  await assert.rejects(listCodexModels(f),/unavailable/);
  assert.equal(f.isClosed(),true);
});
