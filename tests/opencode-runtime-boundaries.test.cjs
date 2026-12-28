'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const managed=require('../src/runtimes/opencode-v2-managed.cjs');
const executable=require('../src/runtimes/opencode-executable.cjs');
const discovery=require('../src/runtimes/opencode-discovery.cjs');

test('unavailable and relative executable discoveries do not become native launch targets',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-runtime-missing-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 assert.equal(executable.findOpenCode({platform:'win32',localAppData:root,find:()=>null}),null);
 assert.equal(executable.findOpenCode({platform:'win32',localAppData:root,find:()=> 'relative-opencode.exe'}),null);
 assert.equal(executable.parseOpenCodeVersion('opencode v2.5.0'),'2.5.0');
 assert.equal(executable.parseOpenCodeVersion('opencode v2.5.0\nextra output'),null);
});

test('a cancelled or stale launch is rejected before a worker or profile is created',async()=>{
 const record={phase:'workspace_created',opencodeV2:{},name:'fixture'};
 let persisted=false,checks=0;
 const opts={persistLaunch:async()=>{persisted=true;},active:async()=>{checks++;return false;}};
 await assert.rejects(managed.start(record,10000,opts),/Owner task ended/);
 assert.equal(checks,1);assert.equal(persisted,false);assert.deepEqual(record.opencodeV2,{});
 for(const invalid of [{...record,phase:'running'},{...record,resumeSessionId:'ses_old123'},
  {...record,opencodeSessionId:'ses_old123'},{...record,opencodeV2:{shellPid:1}}]){
  await assert.rejects(managed.start(invalid,10000,opts),/fresh persisted owner-reviewed launch/);
 }
 assert.equal(checks,1);
});

test('session export rejects stale IDs, missing profiles and unpinned sessions',async()=>{
 const record={opencodeSessionId:'ses_current1',opencodeV2:{profile:'reader-abc123'}};
 assert.equal(await managed.exportSession(record,'ses_stale123'),null);
 assert.equal(await managed.exportSession({...record,opencodeV2:{}},record.opencodeSessionId),null);
 assert.equal(await managed.exportSession({...record,opencodeV2:{profile:'../outside'}},record.opencodeSessionId),null);
 assert.equal(managed.identity({agent_session:{kind:'id',source:'herdr:opencode',value:'ses_current1'}}),'ses_current1');
 for(const agent_session of [{kind:'id',source:'other',value:'ses_current1'},{kind:'id',source:'herdr:opencode',value:'invalid'},{kind:'other',source:'herdr:opencode',value:'ses_current1'}])
  assert.equal(managed.identity({agent_session}),null);
});

test('managed discovery rejects unavailable models and provider fetch failures',async()=>{
 const file=path.join(os.tmpdir(),'mv-runtime-profile.json');
 const readConfig=async()=>({provider:{local:{npm:'@ai-sdk/openai-compatible',options:{baseURL:'http://127.0.0.1:18084/v1'},models:{wanted:{}}}}});
 assert.deepEqual(await discovery.listManagedOpenCodeModels({configFiles:[file],readConfig,fetchImpl:async()=>Response.json({data:[{id:'different'}]})}),[]);
 assert.deepEqual(await discovery.listManagedOpenCodeModels({configFiles:[file],readConfig,fetchImpl:async()=>{throw new Error('offline');}}),[]);
});
