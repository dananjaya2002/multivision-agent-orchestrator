'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-harness-adapter-'));
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const cwd=path.join(tmp,'project');fs.mkdirSync(cwd);
process.env.HSO_CONFIG=path.join(tmp,'organization.json');
process.env.HSO_DATA_DIR=path.join(tmp,'data');
process.env.CODEX_HOME=path.join(tmp,'codex');
const cfg={maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,
 agents:[{role:'ceo',model:'gpt-6.1-sol',effort:'medium',instructions:'ceo.md'},
 {role:'qa',model:'gpt-6.1-sol',effort:'low',instructions:'qa.md',appsEnabled:false,mcpServers:{playwright:false}}],projects:[{key:'test',path:cwd}]};
const write=()=>fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));write();
const C=require('../src/common.cjs'),R=require('../src/agent-adapters.cjs'),S=require('../src/sessions/saved-role-session.cjs');

test('runtime compatibility paths resolve from an unrelated working directory',()=>{
 const result=require('node:child_process').spawnSync(process.execPath,['-e',
  "const path=require('node:path');const root=process.argv[1];const old=require(path.join(root,'src/agent-adapters.cjs'));const current=require(path.join(root,'src/runtimes/agent-adapters.cjs'));if(old!==current||old.resolve('codex')!==require(path.join(root,'src/adapters/codex.cjs'))||old.resolve('opencode')!==require(path.join(root,'src/adapters/opencode.cjs')))process.exit(1);",
  path.resolve(__dirname,'..')],{cwd:tmp,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
const adapter=R.resolve(),id='12345678-1234-1234-1234-123456789abc';
const rec={role:'qa',harness:'codex',name:'owned-qa',paneId:'owned-pane',workspaceId:'owned-workspace',cwd,sandboxMode:'workspace-write'};
const live={name:rec.name,agent:'codex',pane_id:rec.paneId,workspace_id:rec.workspaceId,agent_status:'done',interactive_ready:true};
test('static registry defaults only historical missing identifiers; unsupported or injected adapters are refused',()=>{
 assert.equal(R.resolve(),adapter);assert.equal(R.resolve('codex'),adapter);
 assert.equal(R.forRole('qa'),adapter);assert.equal(R.forRecord({}),adapter);
 assert(R.sameHarness({},rec));assert(Object.isFrozen(adapter));
 for(const value of ['claude','../../external','constructor','',null,{},['codex']]){
  assert.throws(()=>R.resolve(value),/Unsupported agent harness/);
 }
 cfg.agents[1].harness='opencode';write();
 try{assert.throws(()=>C.config(),/OpenCode QA is unsupported/);assert.throws(()=>R.forRole('qa'),/OpenCode QA is unsupported/);}
 finally{delete cfg.agents[1].harness;write();}
 assert.equal(fs.existsSync(process.env.HSO_DATA_DIR),false);
});
test('new owned records require the expected live kind; historical records retain compatibility',()=>{
 assert.equal(R.assertLive(rec,live),adapter);
 assert.equal(R.assertLive({},{}),adapter);
 for(const agent of ['other','',undefined])assert.throws(()=>R.assertLive(rec,{...live,agent}),/harness differs/);
 assert.throws(()=>R.assertLive({}, {...live,agent:'other'}),/harness differs/);
 assert.throws(()=>R.forRecord({harness:'other'}),/Unsupported agent harness/);
});
test('capabilities are explicit and unavailable usage is not presented as zero consumption',()=>{
 const caps=R.list();assert.equal(caps.length,1);assert.equal(caps[0].harness,'codex');
 assert.equal(caps[0].runtime,'herdr');assert.equal(caps[0].context_resume,'verified_native_session_only');
 assert.equal(caps[0].approval_handling,'owner_interactive_only');assert.equal(caps[0].usage,'unavailable');
 assert.deepEqual(adapter.getUsage(rec),{available:false,input_tokens:null,output_tokens:null,cost:null,reason:'No verified usage adapter; never infer token counts or cost from runtime'});
 assert.deepEqual(adapter.executableNames('win32'),['codex.exe','codex.cmd']);
 assert.deepEqual(adapter.executableNames('linux'),['codex']);
});
test('explicit default harness preserves native context key and existing role launch arguments',()=>{
 const original=adapter.contextKey('qa',cwd,'test','workspace-write');
 const args=C.modelArgs('qa');assert.deepEqual(args,adapter.modelArgs('qa'));
 assert(args.includes('--disable'));assert(args.includes('mcp_servers.playwright.enabled=false'));
 cfg.agents[1].harness='codex';write();
 try{assert.equal(adapter.contextKey('qa',cwd,'test','workspace-write'),original);assert.deepEqual(C.modelArgs('qa'),args);}
 finally{delete cfg.agents[1].harness;write();}
 assert.equal(adapter.sandboxForRole('ceo'),null);assert.equal(adapter.sandboxForRole('qa'),'workspace-write');
});
test('adapter translates owned lifecycle calls and refuses unverified resume without issuing commands',async()=>{
 const calls=[],oldHerdr=C.herdr,oldRead=C.readHerdrAgent;
 C.herdr=async(args,options)=>{calls.push({args,options});return {result:{agent:live}};};
 C.readHerdrAgent=async(...args)=>{calls.push({read:args});return 'fixture output';};
 try{
  const options={inventory:async(cwd,{launchFlags})=>[{name:'playwright',enabled:!launchFlags.includes('mcp_servers.playwright.enabled=false')}]};
  await adapter.start(rec,30000,options);
  const updateFlag='check_for_update_on_startup=false';
  assert.deepEqual(calls[0].args,['agent','start',rec.name,'--kind','codex','--pane',rec.paneId,'--timeout','30000',...S.launchArgs('qa',null,'workspace-write',[...C.modelArgs('qa'),'-c',updateFlag])]);
  assert.equal(calls[0].options.timeoutMs,50000);
  assert.throws(()=>adapter.start({...rec,resumeSessionId:id},30000),/exact-context resume/);
  assert.throws(()=>adapter.resume({...rec,resumeSessionId:id},30000),/missing or ambiguous/);
  assert.equal(calls.length,1);
  const folder=path.join(process.env.CODEX_HOME,'sessions','2026','11','27');fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'fixture-'+id+'.jsonl'),JSON.stringify({type:'session_meta',payload:{id,cwd}})+'\n');
  await adapter.resume({...rec,resumeSessionId:id},30000,options);
  assert.deepEqual(calls[1].args.slice(-2),['resume',id]);assert(!calls[1].args.includes('--last'));
  assert.equal(calls[1].args.filter(arg=>arg===updateFlag).length,1);
  assert.equal(adapter.interactiveBlocker('Do you trust the contents of this directory?'),'approval_or_trust');
  await adapter.delegate(rec,'bounded task',{waitMs:240000,timeoutMs:260000});
  assert.deepEqual(calls[2].args,['agent','prompt',rec.name,'bounded task','--wait','--timeout','240000']);
  assert.equal(await adapter.getStatus(rec),live);
  assert.equal(await adapter.getReport(rec,'visible',30,{timeoutMs:5000}),'fixture output');
  assert.deepEqual(calls[4].read,[rec.name,'visible',30,{timeoutMs:5000}]);
  await adapter.stop(rec);await adapter.stop(rec,{verifiedFailedStartup:true});
  assert.deepEqual(calls.slice(-2).map(x=>x.args),[['agent','prompt',rec.name,'/exit'],['agent','prompt',rec.paneId,'/exit']]);
  C.herdr=async()=>({result:{agent:{...live,agent:'different'}}});
  await assert.rejects(adapter.getStatus(rec),/harness differs/);
 }finally{C.herdr=oldHerdr;C.readHerdrAgent=oldRead;}
});
test('adapter role acknowledgment retains native marker verification and checks the live kind',async()=>{
 const token='ROLE_READY_123456abcdef',record={...rec,initializationToken:token};
 const options={read:async()=> '  \u2022 '+token,get:async()=>({result:{agent:live}}),transcript:()=>null,timeoutMs:0};
 const result=await adapter.waitForAcknowledgment(record,token,options);assert.equal(result.name,rec.name);
 await assert.rejects(adapter.waitForAcknowledgment(record,token,{...options,get:async()=>({result:{agent:{...live,agent:'different'}}})}),/harness differs/);
});
test('ready Codex output cannot recover a missing, stale or wrong-checkout native transcript',t=>{
 const folder=fs.mkdtempSync(path.join(tmp,'codex-home-'));
 const previous=process.env.CODEX_HOME;process.env.CODEX_HOME=folder;
 t.after(()=>{if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;fs.rmSync(folder,{recursive:true,force:true});});
 const sessions=path.join(folder,'sessions');fs.mkdirSync(sessions);
 const sessionId='1234abcd-5678-4abc-a123-000000000001';
 const transcript=path.join(sessions,'fixture-'+sessionId+'.jsonl');
 const ready={...live,agent_session:{kind:'id',value:sessionId}};
 assert.deepEqual(adapter.discoverContext(rec,ready),{});
 fs.writeFileSync(transcript,JSON.stringify({type:'session_meta',payload:{id:sessionId,cwd:path.join(tmp,'other')}})+'\n');
 assert.deepEqual(adapter.discoverContext(rec,ready),{});
 fs.writeFileSync(transcript,JSON.stringify({type:'session_meta',payload:{id:sessionId,cwd}})+'\n');
 assert.deepEqual(adapter.discoverContext(rec,ready),{codexSessionId:sessionId});
 assert.throws(()=>adapter.assertSession({...rec,codexSessionId:sessionId},{...ready,agent_session:{kind:'id',value:'stale'}}),/identity differs/);
 assert.throws(()=>adapter.rememberContext({...rec,resumeSessionId:sessionId},{agent_session:{kind:'id',value:'stale'}}),/identity was not verified/);
});
test('launch errors propagate and invalid timeouts never start a worker',async()=>{
 const old=C.herdr;let calls=0;
 C.herdr=async()=>{calls++;throw new Error('synthetic startup failure');};
 try{
  const options={inventory:async()=>[{name:'playwright',enabled:false}]};
  await assert.rejects(adapter.start(rec,3000,options),/Invalid agent startup timeout/);
  assert.equal(calls,0);
  await assert.rejects(adapter.start(rec,30000,options),/synthetic startup failure/);
  assert.equal(calls,1);
 }finally{C.herdr=old;}
});
test('acknowledgment rejects changed pane, workspace and owner shutdown',async()=>{
 const token='ROLE_READY_123456abcdef',record={...rec,initializationToken:token};
 const options={read:async()=>token,get:async()=>({result:{agent:live}}),transcript:()=>null,timeoutMs:0};
 for(const changes of [{pane_id:'other-pane'},{workspace_id:'other-workspace'}])
  await assert.rejects(adapter.waitForAcknowledgment(record,token,{...options,get:async()=>({result:{agent:{...live,...changes}}})}),/identity mismatch/);
 await assert.rejects(adapter.waitForAcknowledgment(record,token,{...options,active:()=>false}),/shutdown/);
});

test('built-in runtime adapters declare exact versioned life-cycle contracts and cannot inherit or omit required hooks',()=>{
 const policy=require('../src/runtimes/runtime-policy.cjs'),runtime=require('../src/runtimes/runtime-contract.cjs');
 for(const id of ['codex','opencode']){
  const a=R.resolve(id),d=runtime.descriptor(id);
  assert.equal(a.contractVersion,1);assert.equal(d.version,a.contractVersion);assert.equal(d.id,id);assert.equal(d.herdrKind,a.herdrKind);assert.equal(d.transport,'herdr');
  assert.ok(Object.isFrozen(d)&&Object.isFrozen(d.requiredMethods));assert.ok(d.requiredMethods.includes('assertSession'));
  assert.equal(policy.assertAdapterContract(a,id),a);assert.equal(runtime.assertAdapterContract(a,id),a);
  assert.equal(Object.hasOwn(a.getCapabilities(),'contractVersion'),false);
  for(const change of [{contractVersion:undefined},{contractVersion:2},{herdrKind:'foreign'},{assertSession:undefined},{id:'foreign'}])
   assert.throws(()=>policy.assertAdapterContract({...a,...change},id),/Invalid built-in harness adapter contract/);
  assert.throws(()=>policy.assertAdapterContract(Object.create(a),id),/Invalid built-in harness adapter contract/);
 }
 const codex=R.resolve('codex'),open=R.resolve('opencode');
 for(const name of ['needsBroker','teamLaunchArgs'])assert.throws(()=>policy.assertAdapterContract({...codex,[name]:undefined},'codex'),/Invalid built-in harness adapter contract/);
 for(const name of ['validateRole','validateFixedQaOverlay','assignmentFailure','nativeFinal','nativeCeoFinal','promptDigest'])assert.throws(()=>policy.assertAdapterContract({...open,[name]:undefined},'opencode'),/Invalid built-in harness adapter contract/);
 assert.equal(runtime.descriptor(undefined),runtime.descriptor('codex'));
 for(const bad of ['constructor','__proto__','../opencode',null,'',{},['codex']]){
  assert.equal(runtime.isBuiltIn(bad),false);assert.throws(()=>runtime.descriptor(bad),/Unsupported agent harness/);
 }
 assert.throws(()=>runtime.assertAdapterContract(codex,undefined),/Invalid built-in harness adapter contract/);
 assert.equal(runtime.isBuiltIn(undefined),false);assert.equal(runtime.isBuiltIn('codex'),true);
});
test('runtime contract metadata loads without native runtime, configuration or process dependencies',()=>{
 const result=require('node:child_process').spawnSync(process.execPath,['-e',
  "const assert=require('node:assert/strict');const file=require.resolve('./src/runtimes/runtime-contract.cjs');const c=require(file);assert.equal(c.descriptor('codex').transport,'herdr');assert.deepEqual(Object.keys(require.cache),[file]);",
 ],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
test('versioned adapter metadata does not alter existing approved native binding fingerprints',()=>{
 const {fingerprint}=require('../src/runtimes/runtime-binding.cjs'),hash=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const stamp=['synthetic-file','0','1','2','3','4'],codex={id:'choose-with-codex'},open={id:'local/sample',provider:'local',nativeId:'sample',context:4096,baseURL:'http://127.0.0.1:18084/v1'};
 assert.equal(fingerprint('codex',stamp,codex),hash(['codex',codex.id,['official-openai'],stamp]));
 assert.equal(fingerprint('opencode',stamp,open),hash(['opencode',open.id,[open.provider,open.nativeId,'http://127.0.0.1:18084',open.context],stamp]));
 assert.equal(fingerprint(undefined,stamp,codex),null);assert.equal(fingerprint('constructor',stamp,codex),null);
 assert.equal(fingerprint('opencode',stamp,{...open,baseURL:'https://example.com/v1'}),null);
});
test('current model binding uses only the exact reviewed runtime discovery strategy, never a fallback',t=>{
 const binding=require('../src/runtimes/runtime-binding.cjs'),codex=require('../src/runtimes/codex-cli.cjs'),open=require('../src/runtimes/opencode-executable.cjs'),discovery=require('../src/runtimes/opencode-discovery.cjs'),calls=[];
 const model={id:'localtrial/qwen3-instruct-4b',provider:'localtrial',nativeId:'qwen3-instruct-4b',context:8192,baseURL:'http://127.0.0.1:18084/v1'};
 t.mock.method(codex,'codexExecutable',()=>{calls.push('codex-executable');return process.execPath;});
 t.mock.method(open,'findOpenCode',()=>{calls.push('opencode-executable');return {path:process.execPath};});
 t.mock.method(discovery,'configuredManagedOpenCodeModel',id=>{calls.push('opencode-model:'+id);return id===model.id?model:null;});
 assert.equal(binding.fingerprintCurrent('codex',{id:'choose-with-codex'}),binding.fingerprint('codex',binding.nativeStamp(process.execPath),{id:'choose-with-codex'}));
 assert.deepEqual(calls,['codex-executable']);calls.length=0;
 assert.equal(binding.fingerprintCurrent('opencode',{id:model.id}),binding.fingerprint('opencode',binding.nativeStamp(process.execPath),model));
 assert.deepEqual(calls,['opencode-executable','opencode-model:'+model.id]);calls.length=0;
 for(const bad of [undefined,'copilot','constructor','unknown','../codex',null,{},['codex']])assert.equal(binding.fingerprintCurrent(bad,{id:model.id}),null);
 assert.deepEqual(calls,[]);
 assert.equal(binding.fingerprintCurrent('opencode',{id:'not-reviewed'}),null);
});
test('owned native record compatibility pins reject incompatible versions before adapter use and retain historical v1',()=>{
 for(const harness of ['codex','opencode']){
  const adapter=R.resolve(harness);
  assert.equal(R.forRecord({harness}),adapter);
  assert.equal(R.forRecord({harness,runtimeContractVersion:1}),adapter);
  for(const runtimeContractVersion of [2,0,-1,null,undefined,'1',1.5,{},[]]){
   assert.throws(()=>R.forRecord({harness,runtimeContractVersion}),/runtime contract version/i);
  }
 }
 assert.equal(R.forRecord({}),R.resolve('codex'));
});
test('owner task runtime contract plan is exact per role while old v1 tasks retain compatibility',()=>{
 const contract=require('../src/runtimes/runtime-contract.cjs');
 const plan=contract.taskPlan({ceo:'codex',engineer:'opencode',qa:'codex'});
 assert.deepEqual(plan,{ceo:{runtime:'codex',version:1},engineer:{runtime:'opencode',version:1},qa:{runtime:'codex',version:1}});
 assert.doesNotThrow(()=>R.assertTaskRole({},'qa','codex'));
 assert.doesNotThrow(()=>R.assertTaskRole({harnessPlan:{engineer:'opencode'}},'engineer','opencode'));
 assert.doesNotThrow(()=>R.assertTaskRole({runtimeContractPlan:plan},'qa','codex'));
 for(const invalid of [null,{}, {qa:{runtime:'codex',version:2}},{qa:{runtime:'opencode',version:1}},{qa:{runtime:'codex',version:'1'}},{qa:{runtime:'codex',version:1,extra:true}},{qa:null}]){
  assert.throws(()=>R.assertTaskRole({runtimeContractPlan:invalid},'qa','codex'),/runtime contract version/i);
 }
 assert.throws(()=>contract.taskPlan({qa:'copilot'}),/Unsupported agent harness/);
});
test('a future runtime contract epoch changes native approval identity but v1 keeps exact historical fingerprints',()=>{
 const contract=require('../src/runtimes/runtime-contract.cjs'),binding=require('../src/runtimes/runtime-binding.cjs'),hash=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const stamp=['synthetic-file','0','1','2','3','4'],model={id:'choose-with-codex'},tuple=['codex',model.id,['official-openai'],stamp];
 assert.deepEqual(contract.approvalEpoch(1),[]);assert.deepEqual(contract.approvalEpoch(2),[['runtime-contract-version',2]]);
 assert.equal(binding.fingerprint('codex',stamp,model),hash([...tuple,...contract.approvalEpoch(1)]));
 assert.notEqual(hash([...tuple,...contract.approvalEpoch(2)]),hash(tuple));
 for(const invalid of [undefined,null,0,'1',1.5])assert.throws(()=>contract.approvalEpoch(invalid),/runtime contract version/i);
});