'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os');
const runtime=require('../src/runtimes/opencode-discovery.cjs');
const dashboard=require('../dashboard/connections/connection-models.cjs');

test('dashboard discovery exports share the runtime implementation',()=>{
 for(const name of ['listOpenCodeModels','listManagedOpenCodeModels','validManagedModel','listOpenCodeMcpServers'])
  assert.equal(dashboard[name],runtime[name]);
});
test('discovery fails closed on profile read errors and omits ambiguous managed providers',async()=>{
 const file=path.join(os.tmpdir(),'fixture-opencode.json');
 assert.deepEqual(await runtime.listOpenCodeModels({configFile:file,readConfig:async()=>{throw new Error('unreadable');}}),[]);
 const cfg=port=>({provider:{local:{npm:'@ai-sdk/openai-compatible',options:{baseURL:`http://127.0.0.1:${port}/v1`},models:{qwen:{}}}}});
 const rows=await runtime.listManagedOpenCodeModels({configFiles:[file,file+'2'],readConfig:async f=>cfg(f===file?18084:18085),
  fetchImpl:async()=>Response.json({data:[{id:'qwen'}]})});
 assert.deepEqual(rows,[]);
});
