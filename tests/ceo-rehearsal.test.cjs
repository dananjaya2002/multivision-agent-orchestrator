'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),{EventEmitter}=require('node:events');
const {run}=require('../src/setup/ceo-rehearsal.cjs');

test('the packed rehearsal requires exact --run and does not spawn for help, malformed inputs or non-Windows',()=>{
 const noSpawn=()=>assert.fail('must not start a child without owner opt-in');
 for(const argv of [[],['--help'],['--run','--another'],null])
  assert.throws(()=>run(argv,{platform:'win32',spawnProcess:noSpawn}),/ceo-rehearsal --run/);
 assert.throws(()=>run(['--run'],{platform:'linux',spawnProcess:noSpawn}),/Windows/);
});

test('the approved rehearsal uses a fresh child without inherited Herdr or MultiVision settings',async t=>{
 const changes={HERDR_SESSION:'outside-session',HSO_CONFIG:'outside-config',hso_data_dir:'outside-data'};
 const before=Object.fromEntries(Object.keys(changes).map(k=>[k,process.env[k]]));
 Object.assign(process.env,changes);
 t.after(()=>{for(const [key,value] of Object.entries(before)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
 const start=(cmd,argv,options)=>{
  assert.equal(cmd,process.execPath);
  assert.deepEqual(argv,[path.resolve(__dirname,'../src/setup/ceo-rehearsal.cjs'),'--run']);
  for(const key of Object.keys(options.env))assert.doesNotMatch(key,/^(HERDR_|HSO_)/i);
  assert.equal(options.windowsHide,true);
  assert.equal(options.stdio,'inherit');
  const child=new EventEmitter();
  queueMicrotask(()=>child.emit('close',7));
  return child;
 };
 assert.equal(await run(['--run'],{platform:'win32',spawnProcess:start}),7);
 for(const [key,value] of Object.entries(changes))assert.equal(process.env[key],value);
});

const {runDashboardProbe,verifyStoredProof}=require('../src/setup/ceo-rehearsal.cjs');
const operation='multivision-ceo-compatibility-v1';
test('dashboard observes exactly one valid IPC proof and clean close, never raw output',async()=>{
 const msg={operation,verified:true};
 const mock=(events,{cmd,argv,options})=>{
  assert.equal(cmd,process.execPath);
  assert.match(argv[0],/ceo-rehearsal\.cjs$/);
  assert.equal(argv[1],'--dashboard-child');
  assert.deepEqual(options.stdio,['ignore','ignore','ignore','ipc']);
  assert.ok(!Object.keys(options.env).some(key=>/^(?:HERDR_|HSO_)/i.test(key)));
  const child=new EventEmitter();
  queueMicrotask(()=>events.forEach(([name,arg])=>child.emit(name,arg)));
  return child;
 };
 for(const [events,expected] of [
  [[['message',msg],['close',0]],'passed'],
  [[['close',0]],'failed'],
  [[['message',msg],['close',1]],'failed'],
  [[['message',msg],['message',msg],['close',0]],'failed'],
  [[['message',{...msg,stdout:'private report'}],['close',0]],'failed'],
 ]){
  const r=await runDashboardProbe({platform:'win32',spawnProcess:(cmd,argv,options)=>mock(events,{cmd,argv,options})});
  assert.equal(r.result,expected);
  assert.deepEqual(Object.keys(r).sort(),['reason','result']);
 }
});
test('dashboard cutoff requests scoped child cancellation and never reports late pass',async()=>{
 const result=await runDashboardProbe({platform:'win32',timeoutMs:2,spawnProcess:()=>{
  const child=new EventEmitter();
  child.connected=true;
  child.send=(message,cb)=>{
   assert.deepEqual(message,{operation,cancel:true});cb();
   queueMicrotask(()=>{child.emit('message',{operation,verified:true});child.emit('close',0);});
  };
  return child;
 }});
 assert.equal(result.result,'failed');
 assert.match(result.reason,/time/);
});
test('dashboard proof binds the precise assignment, native report hash, and marker in both results',()=>{
 const marker='MV-ABC1DEF2',id='2'.repeat(24),promptHash='a'.repeat(64);
 const final='Coordinator result:\nMARKER: '+marker, specialist='MARKER: '+marker;
 const reportSha256=require('node:crypto').createHash('sha256').update(final).digest('hex');
 const state={state:'completed',opencodeCeoApprovalProfile:'routine',opencodeCeoModel:'localtrial/qwen3-instruct-4b',
  opencodeCeoProbeMarker:marker,harnessPlan:{ceo:'opencode'},assignmentIds:{notetaker:id},ceoPromptHash:promptHash,
  assignmentWorkers:{notetaker:{assignmentId:id,harness:'codex'}},assignmentResults:{notetaker:{assignmentId:id,outcome:'completed'}},
  ceoNativeEvidence:{promptHash,reportSha256,file:'ceo.log'},reportsRead:{notetaker:true},workerReports:{notetaker:'worker.log'}};
 const read=(_task,role)=>role==='ceo'?final:specialist;
 assert.equal(verifyStoredProof(state,marker,read),true);
 assert.equal(verifyStoredProof({...state,opencodeCeoModel:'otherwise'},marker,read),false);
 assert.equal(verifyStoredProof({...state,assignmentResults:{notetaker:{assignmentId:'f'.repeat(24),outcome:'completed'}}},marker,read),false);
 assert.equal(verifyStoredProof({...state,ceoPromptHash:'c'.repeat(64)},marker,read),false);
 assert.equal(verifyStoredProof(state,marker,(_task,role)=>role==='ceo'?final+'!':specialist),false);
 assert.equal(verifyStoredProof(state,marker,(_task,role)=>role==='ceo'?final:'no marker'),false);
});

test('dashboard waits for its exact named server to exit after stop',async()=>{
 const {waitForOwnedStop}=require('../src/setup/ceo-rehearsal.cjs');
 const ok=s=>s.startsWith('mine '),wait=async()=>{};let n=0;
 await waitForOwnedStop(()=>++n<3?'mine status: running':'mine status: not running',ok,wait);
 if(n!==3)throw Error('Expected to wait through two still-running reads');
 const assert=require('node:assert/strict');
 await assert.rejects(waitForOwnedStop(()=> 'other status: not running',ok,wait),/endpoint changed/);
 await assert.rejects(waitForOwnedStop(()=> 'mine status: running',ok,wait),/cleanup was not verified/);
});

test('dashboard shows an approved startup reason without relaying raw diagnostics',async()=>{
 const launch=messages=>()=>{const child=new EventEmitter();queueMicrotask(()=>{
  messages.forEach(m=>child.emit('message',m));child.emit('close',1);
 });return child;};
 const report={operation,verified:false,failure:'herdr_start'};
 const real=await runDashboardProbe({platform:'win32',spawnProcess:launch([report])});
 assert.equal(real.result,'failed');assert.match(real.reason,/No delegation was attempted/);
 for(const messages of [[{...report,failure:'private process message'}],[report,report]]){
  const invalid=await runDashboardProbe({platform:'win32',spawnProcess:launch(messages)});
  assert.equal(invalid.result,'failed');assert.doesNotMatch(invalid.reason,/No delegation|private process/);
 }
});

test('real dashboard subprocess IPC returns pass only after matched native proof and verified cleanup',
 {skip:process.platform!=='win32',timeout:12000},async t=>{
 const fs=require('node:fs'),os=require('node:os'),{spawn}=require('node:child_process');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-ceo-ipc-fixture-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const preload=path.join(root,'mock-ceo.cjs');
 const module=(relative)=>JSON.stringify(require.resolve(relative));
 // The executable marker is never run. The real Node child uses mocked
 // Herdr commands and task I/O, and its actual packaged IPC entrypoint.
 fs.writeFileSync(path.join(root,'herdr.exe'),'test placeholder');
 fs.writeFileSync(preload,
  'const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");'+
  'const processTools=require("node:child_process"),{EventEmitter}=require("node:events");'+
  'const scenario=process.env.MV_CEO_SCENARIO;let started=false,stopped=false,native,marker;'+
  'const put=(path,exports)=>{require.cache[path]={id:path,filename:path,loaded:true,exports}};'+
  'processTools.spawnSync=(exe,args)=>{if(path.basename(exe)!=="herdr.exe")throw Error("Unexpected process");'+
   'if(args[0]==="--default-config")return {status:0,stdout:"[fixture]"};'+
   'if(!/^mv-ceo-check-[a-f0-9]{10}$/.test(args[1]))throw Error("Unexpected test server");'+
   'const prefix="\\\\sessions\\\\"+args[1]+"\\\\herdr.sock ";'+
   'if(args[2]==="server"&&args[3]==="stop"){stopped=true;return {status:0,stdout:"stopped"};}'+
   'if(args[2]!=="status")throw Error("Unexpected test command");'+
   'return {status:0,stdout:prefix+(stopped&&scenario==="cleanup"?"status: recovering":started&&!stopped?"status: running":"status: not running")};};'+
  'processTools.spawn=(exe,args)=>{if(path.basename(exe)!=="herdr.exe"||args[2]!=="server")throw Error("Unexpected spawn");'+
   'started=true;const child=new EventEmitter();child.unref=()=>{};return child;};'+
  'put('+module('../src/private-windows-storage.cjs')+',{createPrivateWindowsDirectory:p=>fs.mkdirSync(p)});'+
  'put('+module('../src/client-auth.cjs')+',{'+
   'enroll:async()=>({credential_file:"noncredential fixture"}),readCredential:()=>({}),authorize:(_b,_n,args)=>args});'+
  'put('+module('../src/manager.cjs')+',{requestTask:async(_p,_b,_prev,_folder,settings)=>{marker=settings.opencodeCeoProbeMarker;'+
   'const id="c".repeat(24),sha="f".repeat(64);'+
   'const final="MARKER: "+marker;const digest=crypto.createHash("sha256").update(final).digest("hex");'+
   'native={id:"1234567890",state:"reported",opencodeCeoApprovalProfile:"routine",opencodeCeoModel:"localtrial/qwen3-instruct-4b",'+
   'opencodeCeoProbeMarker:marker,harnessPlan:{ceo:"opencode"},assignmentIds:{notetaker:id},ceoPromptHash:sha,'+
   'assignmentWorkers:{notetaker:{assignmentId:id,harness:"codex"}},assignmentResults:{notetaker:{assignmentId:id,outcome:"completed"}},'+
   'ceoNativeEvidence:{promptHash:sha,reportSha256:digest,file:"ceo"},reportsRead:{notetaker:true},workerReports:{notetaker:"worker"}};'+
   'return {task_id:native.id};}});'+
  'put('+module('../src/common.cjs')+',{readState:()=>({sessions:{exact:{tasks:[native]}}})});'+
  'put('+module('../src/tasks/report-store.cjs')+',{readWorker:(_t,role)=>scenario==="receipt"&&role==="notetaker"?"marker absent":"MARKER: "+marker});'+
  // Avoid sleeping for 7 seconds for a deliberately invalid proof.
  'require("node:timers/promises").setTimeout=ms=>Promise.resolve().then(()=>{if(scenario==="receipt"&&ms===500){const stamp=Date.now();Date.now=()=>stamp+8000;}});');
 async function runScenario(scenario){
  return runDashboardProbe({platform:'win32',timeoutMs:5000,spawnProcess(exe,args,options){
   return spawn(exe,['--require',preload,...args],{...options,
    env:{...options.env,Path:root,TEMP:root,TMP:root,MV_CEO_SCENARIO:scenario}});
  }});
 }
 const result=await runScenario('pass');
 assert.equal(result.result,'passed',result.reason);
 const unverified=await runScenario('cleanup');
 assert.equal(unverified.result,'failed');assert.match(unverified.reason,/shutdown.*not verified/);
 const failedProof=await runScenario('receipt');
 assert.equal(failedProof.result,'failed');assert.match(failedProof.reason,/native CEO and specialist report/);
 for(const reply of [result,unverified,failedProof])assert.deepEqual(Object.keys(reply).sort(),['reason','result']);
});

test('owned shutdown proof tolerates slow exit and transient status timeout without trusting another endpoint',async()=>{
 const {waitForOwnedStop}=require('../src/setup/ceo-rehearsal.cjs'),assert=require('node:assert/strict');
 const owned=s=>s.startsWith('mine ');let elapsed=0,reads=0;
 const pause=async ms=>{elapsed+=ms;};const now=()=>elapsed;
 await waitForOwnedStop(()=>{reads++;if(reads===2){elapsed+=1000;throw Object.assign(Error('status timeout'),{code:'ETIMEDOUT'});}return elapsed<9000?'mine status: running':'mine status: not running';},owned,pause,now);
 assert.ok(elapsed>=9000&&elapsed<=18000);assert.ok(reads<=10);
 elapsed=0;reads=0;
 await assert.rejects(waitForOwnedStop(()=>{reads++;return reads===2?'other status: not running':'mine status: running';},owned,pause,now),/endpoint changed/);
 assert.equal(reads,2);
 elapsed=0;reads=0;
 await assert.rejects(waitForOwnedStop(()=>{reads++;elapsed+=19000;return 'mine status: not running';},owned,pause,now),/cleanup was not verified/);
 assert.equal(reads,1,'late proof must not be reported as a pass');
});
