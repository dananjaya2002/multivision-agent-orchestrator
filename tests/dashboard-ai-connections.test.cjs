'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {mkdtemp,writeFile,rm}=require('node:fs/promises');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {checkConnections}=require('../dashboard/connections/ai-connections.cjs');
const {listOpenCodeModels,listManagedOpenCodeModels}=require('../dashboard/connections/connection-models.cjs');

test('OpenCode reports only models declared in its config and returned by its loopback endpoint',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mv-catalog-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const configFile=join(dir,'opencode.jsonc');
  await writeFile(configFile,'{// config for the local runtime\n"provider":{"local":{"options":{"baseURL":"http://localhost:18084/v1"},"models":{"qwen":{"name":"Qwen 4B","id":"qwen3-instruct-4b"},"offline":{"name":"Offline"}}},},}');
  const calls=[];
  const result=await listOpenCodeModels({configFile,fetchImpl:async(url,options)=>{
    calls.push(url);
    assert.equal(options.redirect,'error');
    assert.deepEqual(options.headers,{Accept:'application/json'});
    return Response.json({data:[{id:'qwen3-instruct-4b'},{id:'unconfigured'}]});
  }});
  assert.deepEqual(result,[{id:'local/qwen',name:'Qwen 4B'}]);
  assert.deepEqual(calls,['http://127.0.0.1:18084/v1/models']);
});

test('OpenCode discovery never probes remote, credential-bearing, malformed, or disabled providers',async()=>{
  const provider=(baseURL)=>({options:{baseURL},models:{qwen:{}}});
  let calls=0;
  const result=await listOpenCodeModels({configFile:join(tmpdir(),'mv-test.json'),readConfig:async()=>({
    disabled_providers:['disabled'],
    provider:{
      remote:provider('http://example.com:18084/v1'),
      credential:provider('http://a:b@127.0.0.1:18084/v1'),
      defaultPort:provider('http://127.0.0.1/v1'),
      disabled:provider('http://127.0.0.1:18084/v1'),
      path:provider('http://127.0.0.1:18084/internal')
    }
  }),fetchImpl:async()=>{calls++;return Response.json({data:[{id:'qwen'}]});}});
  assert.deepEqual(result,[]);
  assert.equal(calls,0);
});

test('managed discovery checks each live provider model and keeps launch metadata private',async()=>{
  const configFile=join(tmpdir(),'installed-profile.json');
  const checked=[];
  const rows=await listManagedOpenCodeModels({configFiles:[configFile],readConfig:async()=>({providers:{
    local:{package:'aisdk:@ai-sdk/openai-compatible',settings:{baseURL:'http://localhost:18084/v1',apiKey:'not-for-agents'},
      models:{qwen:{id:'qwen-model',name:'Qwen'},coder:{name:'Coder'},offline:{}}},
    invalid:{package:'arbitrary-plugin',settings:{baseURL:'http://127.0.0.1:9123/v1'},models:{bad:{}}}
  }}),fetchImpl:async url=>{checked.push(url);return Response.json({data:[{id:'qwen-model'},{id:'coder'},{id:'unconfigured'}]});}});
  assert.deepEqual(rows.map(x=>x.id),['local/qwen-model','local/coder']);
  assert.equal(rows[1].baseURL,'http://127.0.0.1:18084/v1');
  assert.deepEqual(checked,['http://127.0.0.1:18084/v1/models']);
  assert.ok(!JSON.stringify(rows).includes('not-for-agents'));
});

test('runtime refresh checks only the selected model catalog',async()=>{
  const calls=[];
  const deps={
    platform:'linux',codex:()=>{calls.push('codex');return 'codex';},find:names=>join(tmpdir(),names[0]),
    run:async()=>'codex: current (v10) (mock)\nopencode: current (v13) (mock)',
    roster:async()=>({result:{agents:[]}}),
    catalog:async()=>({models:[{id:'model-one',name:'Model One'}]}),
    openCodeCatalog:async()=>{calls.push('opencode');return [{id:'local/qwen',name:'Qwen'}];}
  };
  const local=await checkConnections({...deps,runtime:'opencode'});
  assert.deepEqual(local.providers.map(x=>x.id),['opencode']);
  assert.equal(local.providers[0].integration,'Installed');
  assert.equal(local.providers[0].models[0].id,'local/qwen');
  assert.deepEqual(local.models,[]);
  assert.deepEqual(calls,['opencode']);
  calls.length=0;
  assert.deepEqual((await checkConnections({...deps,runtime:'codex'})).providers.map(x=>x.id),['codex']);
  assert.deepEqual(calls,['codex']);
  assert.deepEqual((await checkConnections(deps)).providers.map(x=>x.id),['codex','opencode','copilot']);
  await assert.rejects(checkConnections({...deps,runtime:'other'}),/unknown connection runtime/i);
});

test('connection readiness separates supported use, missing Herdr and Copilot detection',async()=>{
  const calls=[];
  const deps={
    platform:'win32',codex:()=> 'codex.exe',find:names=>join(tmpdir(),names[0]),
    run:async(bin,args)=>{
      calls.push([bin,args]);
      return args[0]==='--version'?'1.18.29':
        'codex: current (v10)\nopencode: not installed\ncopilot: current (v4)';
    },
    roster:async()=>({result:{agents:[]}}),catalog:async()=>({models:[{id:'codex-one'}]}),
    openCodeCatalog:async()=>[{id:'local/qwen'}]
  };
  const result=await checkConnections(deps);
  assert.deepEqual(result.providers.map(x=>[x.id,x.detected,x.readiness]),[
    ['codex',true,'ready'],['opencode',true,'integration_missing'],['copilot',true,'managed_unavailable']
  ]);
  assert.equal(result.providers[1].models[0].id,'local/qwen');
  assert.equal(result.providers[2].integration,'Installed');
  assert.deepEqual(result.providers[2].models,[]);
  assert.ok(!calls.some(([bin])=>bin.includes('copilot.exe')));
  calls.length=0;
  const selected=await checkConnections({...deps,runtime:'copilot'});
  assert.deepEqual(selected.providers.map(x=>x.id),['copilot']);
  assert.ok(calls.every(([,args])=>args[0]==='integration'));
  const stopped=await checkConnections({...deps,runtime:'codex',roster:async()=>null});
  assert.equal(stopped.providers[0].readiness,'herdr_unreachable');
  const unsupported=await checkConnections({...deps,runtime:'opencode',run:async(_bin,args)=>args[0]==='--version'?'opencode v2.5.0':'opencode: current (v13)'});
  assert.equal(unsupported.providers[0].version,'2.5.0');
  assert.equal(unsupported.providers[0].readiness,'managed_v2_unverified');
  const v2={...deps,runtime:'opencode',run:async(_bin,args)=>args[0]==='--version'?'opencode v2.5.0':'opencode: current (v13)',
    verifyOpenCodeV2:async(_dir,bin)=>assert.equal(bin,deps.find(['opencode.exe'])),
    opencodeReadRoles:['notetaker'],canRunOpenCodeRead:true};
  const live=await checkConnections({...v2,managedCatalog:async()=>[{id:'localtrial/qwen3-instruct-4b',name:'Qwen',baseURL:'http://127.0.0.1:18084/v1'},
    {id:'local/coder',name:'Coder',baseURL:'http://127.0.0.1:19191/v1'}]});
  assert.deepEqual(live.providers[0].pilotModels,[{id:'localtrial/qwen3-instruct-4b',name:'Qwen'},{id:'local/coder',name:'Coder'}]);
  assert.ok(!JSON.stringify(live).includes('19191'));
  assert.equal(live.providers[0].readiness,'managed_v2_read_ready');
  assert.deepEqual(live.providers[0].pilotRoles,['notetaker']);
  assert.equal(live.providers[0].canRunRead,true);
  assert.ok(live.providers[0].models.some(m=>m.id==='localtrial/qwen3-instruct-4b'));
  const selectedOffline=await checkConnections({...v2,opencodeRoleModels:{notetaker:'offline/coder'},managedCatalog:async()=>[{id:'local/coder',name:'Coder'}]});
  assert.equal(selectedOffline.providers[0].readiness,'managed_v2_role_needed');
  assert.equal(selectedOffline.providers[0].canRunRead,false);
  const offline=await checkConnections({...v2,managedCatalog:async()=>[]});
  assert.equal(offline.providers[0].readiness,'managed_v2_model_offline');
  const noRole=await checkConnections({...v2,opencodeReadRoles:[],managedCatalog:async()=>[{id:'localtrial/qwen3-instruct-4b',name:'Qwen'}]});
  assert.equal(noRole.providers[0].readiness,'managed_v2_role_needed');
  const engineer=await checkConnections({...v2,opencodeReadRoles:[],opencodeEngineerModel:'local/coder',canRunOpenCodeEdit:true,
    managedCatalog:async()=>[{id:'local/coder',name:'Coder'}]});
  assert.equal(engineer.providers[0].readiness,'managed_v2_edit_ready');
  assert.equal(engineer.providers[0].canRunEdit,true);
  assert.equal(engineer.providers[0].canRunRead,false);
  const preview=await checkConnections({...v2,canRunOpenCodeRead:false,managedCatalog:async()=>[{id:'localtrial/qwen3-instruct-4b',name:'Qwen'}]});
  assert.equal(preview.providers[0].readiness,'managed_v2_read_ready');
  assert.equal(preview.providers[0].canRunRead,false);
  const absent=await checkConnections({...deps,runtime:'copilot',find:()=>null});
  assert.equal(absent.providers[0].readiness,'cli_missing');
});

test('sync current managed route metadata is canonical and rejects ambiguous local providers',()=>{
 const {configuredManagedOpenCodeModel}=require('../src/runtimes/opencode-discovery.cjs');
 const cfg=(port,context=8192)=>({provider:{local:{package:'@ai-sdk/openai-compatible',options:{baseURL:'http://localhost:'+port+'/v1/'},models:{coder:{modelID:'coder',limit:{context}}}}}});
 const create=(rows)=>configuredManagedOpenCodeModel('local/coder',{configFiles:rows.map((_,i)=>[String(i)]),readConfig:file=>rows[Number(file)]});
 assert.deepEqual(create([cfg(8080)]),{id:'local/coder',provider:'local',nativeId:'coder',baseURL:'http://127.0.0.1:8080/v1',context:8192});
 assert.equal(create([cfg(8080),cfg(8081)]),null);assert.equal(create([cfg(8080),cfg(8080,4096)]),null);
 assert.equal(create([{...cfg(8080),disabled_providers:['local']}]),null);
});

test('historical successful probe plus Copilot discovery and missing native registration cannot grant directory execution',async()=>{
 const commands=[],connection=await checkConnections({runtime:'copilot',platform:'win32',
  find:names=>join(tmpdir(),names[0]),run:async(bin,args)=>{commands.push([bin,args]);return 'copilot: current (v4)';},
  roster:async()=>({result:{agents:[]}})});
 const [provider]=connection.providers;
 assert.equal(provider.detected,true);assert.equal(provider.integration,'Installed');assert.equal(provider.readiness,'managed_unavailable');
 // Simulate a stale optimistic direct/read-only result, not real Copilot output.
 const model='copilot-synthetic-read',optimistic={...provider,readiness:'ready',models:[{id:model}],capabilityBindings:{[model]:'d'.repeat(64)},directReadPassed:true};
 const diagnostics=require('../dashboard/connections/capability-compatibility.cjs');
 assert.equal(diagnostics.targetCapability({runtime:'copilot',model,capability:'read',executionPath:'direct',runtimeFingerprint:'d'.repeat(64)}),null);
 assert.ok(diagnostics.describeCapabilityCompatibility(optimistic,true).models[0].checks.every(r=>!r.runnable));
 const role={role:'external-reader',harness:'copilot',capability:'read',model,effort:'low'},config={useModelOverrides:true,agents:[{role:'ceo',harness:'codex',model:'lead'},{role:'engineer',harness:'codex',model:'writer'},role]};
 const directory=require('../src/tasks/directory-team-policy.cjs'),runtime=require('../src/runtimes/agent-adapters.cjs');
 assert.ok(directory.directoryPlan(config).excluded_roles.includes(role.role));
 assert.throws(()=>directory.directoryPlan(config,[role.role]),/unavailable/);
 assert.throws(()=>runtime.resolve('copilot'),/Unsupported agent harness/);
 assert.throws(()=>runtime.forRecord({harness:'copilot',name:'synthetic-detached',phase:'ready'}),/Unsupported agent harness/);
 assert.ok(commands.every(([,args])=>args[0]==='integration'));
});
test('connection discovery and preflight share the native resolution boundary for an incomplete Windows Codex shim',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'mv-shim-no-native-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const shim=join(dir,'codex.cmd');await writeFile(shim,'synthetic launcher not executed');
 const calls=[],find=names=>names.includes('codex.cmd')?shim:join(dir,names[0]);
 const result=await checkConnections({runtime:'codex',platform:'win32',find,
  run:async(bin,args)=>{calls.push(args);return 'codex: current (v10)';},roster:async()=>({result:{agents:[]}}),
  catalog:async()=>{throw Error('No model discovery without verified native executable');}});
 const [p]=result.providers;assert.equal(p.detected,true);assert.equal(p.native,false);assert.equal(p.readiness,'cli_unverified');assert.deepEqual(p.models,[]);
 const inspect=require('../src/runtimes/native-runtime-discovery.cjs').inspect;
 assert.deepEqual(inspect('codex',{platform:'win32',arch:'x64',find}),{detected:true,nativePath:null});
 assert.deepEqual(inspect('copilot',{find:()=>{throw Error('Detection-only runtime cannot resolve');}}),{detected:false,nativePath:null});
 assert.deepEqual(calls,[['integration','status']]);
});