'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),p=require('node:path'),os=require('node:os'),fs=require('node:fs'),crypto=require('node:crypto');
const {launchArgs,ROUTINE_SCOPE}=require('../src/setup/compatibility-codex-binding.cjs');
const {scores,team,confirmsChatGpt}=require('../src/setup/compatibility-codex-batch.cjs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const nonce='a'.repeat(24),secret='b'.repeat(32),a='f'.repeat(64);
function make(t){
 const parent=fs.realpathSync.native(fs.mkdtempSync(p.join(os.tmpdir(),'mv-codex-binding-test-')));
 t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const root=p.join(parent,'mv-managed-ceo-'+nonce);fs.mkdirSync(root);
 const data=p.join(root,'state'),cwd=p.join(root,'mv-managed-codex-'+nonce);fs.mkdirSync(data);fs.mkdirSync(cwd);
 const configPath=p.join(root,'organization.json'),ticket=p.join(root,'batch-launch.json');fs.writeFileSync(configPath,'test-only');
 const ownerId='owner',sessionId='session',model='candidate-codex',taskId='da1ef0aa01';
 const task={id:taskId,state:'running',ownerId,projectKey:'codex-probe',mode:'read_only',allowFileEdits:false,checkoutIdentity:{path:cwd},
  taskScope:{implementation:false,testing:false,required_roles:['notetaker']}};
 const record={harness:'codex',model,sandboxMode:'read-only',cwd,role:'notetaker'};
 fs.writeFileSync(ticket,JSON.stringify({schema:1,routineScope:ROUTINE_SCOPE,secretHash:hash(secret),configHash:hash('test-only'),sessionId,ownerId,
  nonce:secret,fixtureHash:a,model}));
 fs.writeFileSync(p.join(data,'state.json'),JSON.stringify({sessions:{[sessionId]:{ownerId,projectKey:'codex-probe',tasks:[task]}}}));
 const endpoint=p.join(parent,'sessions','mv-codex-batch-'+nonce,'herdr.sock');
 return {record,task,ctx:{ticket,configPath,data,endpoint,secret}};
}
test('a single owner-bound transient team uses only the fixed reader MCP and scoped Routine tools',t=>{
 const {record,task,ctx}=make(t);
 assert.equal(launchArgs(record,task,{}),null);
 const worker=launchArgs(record,task,ctx);
 assert.ok(worker.after.some(x=>x==='mcp_servers.mvread.enabled_tools=["read_fixture"]'));
 assert.deepEqual([...worker.before,...worker.after].filter(x=>x.includes('.approval_mode=')),
  ['mcp_servers.mvread.tools.read_fixture.approval_mode="approve"']);
 assert.doesNotMatch([...worker.before,...worker.after].join(' '),/approval_policy|sandbox_mode|trust|authorization|default_tools_approval_mode/);
 const ceo=launchArgs({...record,role:'ceo',brokerMcp:{routineApprovals:true,taskId:task.id}},task,ctx);
 assert.ok(ceo.after.some(x=>x.includes('release_worker')));
 assert.doesNotMatch(ceo.after.join(' '),/mvread|retry_worker|handover/);
 assert.deepEqual(team({model:'candidate-codex'}).map(x=>x.model),Array(4).fill('candidate-codex'));
});
test('a wrong checkout, owner, role, model, secret, parallel task or writable scope never gains transient tools',t=>{
 const {record,task,ctx}=make(t);
 for(const [r,x,c] of [
  [{...record,role:'engineer'},task,ctx],[{...record,model:'different'},task,ctx],
  [{...record,cwd:p.dirname(record.cwd)},task,ctx],[{...record,sandboxMode:'workspace-write'},task,ctx],
  [record,{...task,id:'aa11111111'},ctx],[record,{...task,ownerId:'foreign'},ctx],
  [record,{...task,allowFileEdits:true},ctx],[record,task,{...ctx,secret:'a'.repeat(32)}],
  [record,task,{...ctx,endpoint:p.resolve('ordinary-herdr.sock')}]
 ])assert.throws(()=>launchArgs(r,x,c),/not verified/);
 const manifest=JSON.parse(fs.readFileSync(ctx.ticket,'utf8'));
 fs.writeFileSync(ctx.ticket,JSON.stringify({...manifest,routineScope:'standard'}));
 assert.throws(()=>launchArgs(record,task,ctx),/not verified/);
 fs.writeFileSync(ctx.ticket,JSON.stringify(manifest));
 fs.writeFileSync(ctx.configPath,'modified');
 assert.throws(()=>launchArgs(record,task,ctx),/not verified/);
});
test('read and delegation are scored independently, with other Codex managed capabilities not fabricated',()=>{
 const r=scores({read:a},{ceoStatus:'blocked'},true);
 assert.equal(r.read.status,'passed');assert.equal(r.delegate.status,'blocked');
 assert.equal(scores(null,{delegations:{notetaker:'blocked'}},true).read.code,'native_owner_action');
 assert.equal(scores(null,{delegations:{notetaker:'blocked'}},true).delegate.status,'blocked');
 assert.equal(r.edit.status,'unavailable');assert.equal(r.test.status,'unavailable');
 assert.equal(scores({read:a,delegate:a},{ceoStatus:'working'},false).read.status,'blocked');
});

test('compatibility startup budget leaves pending work blocked rather than claiming a failed native capability',()=>{
 const {READ_DELEGATE_BUDGET_MS,BATCH_BUDGET_MS}=require('../src/setup/compatibility-codex-batch.cjs');
 assert.ok(READ_DELEGATE_BUDGET_MS>=240000&&BATCH_BUDGET_MS>READ_DELEGATE_BUDGET_MS+240000);
 const pending=scores({read:a},{ceoStatus:'working'},true,true);
 assert.equal(pending.read.status,'passed');assert.equal(pending.delegate.status,'blocked');
 assert.equal(pending.delegate.code,'generation_blocked');
});
test('Codex 0.180 ChatGPT login status is read from stderr without matching warnings or other credentials',()=>{
 assert.equal(confirmsChatGpt({status:0,stdout:'',stderr:'Logged in using ChatGPT\r\n'}),true);
 assert.equal(confirmsChatGpt({status:1,stderr:'Logged in using ChatGPT'}),false);
 assert.equal(confirmsChatGpt({status:0,stderr:'API key configured'}),false);
 assert.equal(confirmsChatGpt({status:0,stderr:'Warning: Logged in using ChatGPT'}),false);
});

test('the private CEO stdio environment carries only its validated batch grant into the same managed Note-taker startup',async t=>{
 const {record,task,ctx}=make(t);
 const meta=JSON.parse(fs.readFileSync(ctx.ticket,'utf8')),digest=require('../src/ceo-broker-mcp.cjs').digest;
 const marker='MV-'+'D'.repeat(24)+'\n',validHash=hash(marker);
 fs.writeFileSync(p.join(record.cwd,'probe.txt'),marker);
 fs.writeFileSync(ctx.ticket,JSON.stringify({...meta,fixtureHash:validHash}));
 const {runnerOptions}=require('../src/setup/compatibility-codex-binding.cjs');
 const runtime=require('../src/runtimes/codex.cjs'),commonEntry=require.resolve('../src/common.cjs');
 const previousEntry=require.cache[commonEntry],keys=['HSO_COMPAT_BATCH_TICKET','HSO_COMPAT_BATCH_SECRET','HERDR_SOCKET_PATH','HERDR_SESSION','UNRELATED_PRIVATE_TOKEN'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]])),spawned=[],probes=[];
 const defs={ceo:{role:'ceo',harness:'codex',ceoBrokerMcp:true,ceoBrokerRoutineApprovals:true,mcpSelectionOnly:true,mcpServers:{},model:record.model,effort:'low'},
  notetaker:{role:'notetaker',harness:'codex',mcpSelectionOnly:true,mcpServers:{},model:record.model,effort:'low'}};
 require.cache[commonEntry]={exports:{DATA_DIR:ctx.data,CONFIG_PATH:ctx.configPath,config:()=>({useModelOverrides:true}),
  roleForName:role=>defs[role],herdr:async args=>{spawned.push(args);return {result:{}};}}};
 t.after(()=>{
  if(previousEntry)require.cache[commonEntry]=previousEntry;else delete require.cache[commonEntry];
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 });
 const envFrom={
  HSO_COMPAT_BATCH_TICKET:ctx.ticket,HSO_COMPAT_BATCH_SECRET:ctx.secret,HERDR_SOCKET_PATH:ctx.endpoint
 };
 Object.assign(process.env,envFrom,{UNRELATED_PRIVATE_TOKEN:'DO_NOT_FORWARD'});
 function describeNativeRegistration(cwd,{launchFlags}){
  assert.equal(cwd,record.cwd);probes.push(launchFlags);
  if(launchFlags.includes('mcp_servers.multivision_ceo.enabled=true'))return [{name:'multivision_ceo',enabled:true}];
  if(launchFlags.includes('mcp_servers.mvread.enabled=true')){
   const args=JSON.parse(launchFlags.find(x=>x.startsWith('mcp_servers.mvread.args=')).split('=').slice(1).join('='));
   assert.equal(args[0],require.resolve('../src/setup/managed-codex-fixture.cjs'));
   const fixture=require(args[0]),[directory,expectedHash,statePath,nonce]=args.slice(1);
   const safe=fixture.createReadTool(directory,expectedHash,fixture.managedOptions(directory,expectedHash,statePath,nonce));
   const list=safe({jsonrpc:'2.0',id:1,method:'tools/list'}).result.tools;
   assert.deepEqual(list.map(x=>x.name),['read_fixture']);
   assert.ok(safe({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'read_fixture',arguments:{}}}).error);
   return [{name:'mvread',enabled:true}];
  }
  return [];
 }
 const grant='mvceo_'+'f'.repeat(64);
 const ceo={...record,role:'ceo',name:'owned-coordinator',paneId:'c-pane',
  brokerMcp:{digest:digest(grant),taskId:task.id,routineApprovals:true}};
 await runtime.start(ceo,30000,{...runnerOptions(ceo,task,envFrom),brokerGrant:grant,inventory:describeNativeRegistration});
 const line=spawned[0].find(x=>x.startsWith('mcp_servers.multivision_ceo.env='));
 const actualEnv=Object.fromEntries([...line.matchAll(/([A-Z_]+)=("(?:[^"\\]|\\.)*")/g)].map(x=>[x[1],JSON.parse(x[2])]));
 for(const [name,value] of Object.entries(envFrom))assert.equal(actualEnv[name],value);
 assert.ok(!line.includes('DO_NOT_FORWARD'));
 delete process.env.HSO_COMPAT_BATCH_TICKET;delete process.env.HSO_COMPAT_BATCH_SECRET;
 assert.equal(runnerOptions(record,task,process.env),undefined); // a normal specialist remains unmodified
 // Simulate the actual broker boundary with only the captured stdio env.
 Object.assign(process.env,actualEnv);
 const worker={...record,name:'owned-reader',paneId:'r-pane'};
 await runtime.start(worker,30000,{...runnerOptions(worker,task,actualEnv),inventory:describeNativeRegistration});
 assert.equal(spawned.length,2);
 assert.ok(spawned[1].includes('mcp_servers.mvread.enabled_tools=["read_fixture"]'));
 assert.deepEqual(spawned[1].filter(x=>x.includes('.approval_mode=')),
  ['mcp_servers.mvread.tools.read_fixture.approval_mode="approve"']);
 assert.deepEqual(spawned[1].slice(spawned[1].indexOf('--disable'),spawned[1].indexOf('--disable')+4),
  ['--disable','shell_tool','--disable','unified_exec']);
 assert.ok(!JSON.stringify(spawned[1]).includes('HSO_COMPAT_BATCH_SECRET'));
 assert.ok(probes.some(args=>args.includes('mcp_servers.mvread.enabled=true')));
 await assert.rejects(runtime.start(worker,30000,{...runnerOptions(worker,task,actualEnv),inventory:async()=>[]}),
  /exact launch-local compatibility MCP discovery failed/);
 assert.equal(spawned.length,2);
 assert.throws(()=>runnerOptions(worker,{...task,projectKey:'ordinary'},actualEnv),/launch task is unavailable/);
});

test('bounded private Windows retry revalidates the same exact root and stops immediately for ambiguity',async()=>{
 const {retryOwnedScratch}=require('../src/setup/compatibility-codex-batch.cjs');
 const expected={dev:'1',ino:'2'}, seen=[],delays=[];
 const result=await retryOwnedScratch('known-token',expected,{attempt:(token,stamp)=>{
  assert.equal(token,'known-token');assert.equal(stamp,expected);
  seen.push(stamp);return seen.length===3?'verified':'scratch_windows_busy';
 },delay:async n=>delays.push(n)});
 assert.deepEqual(result,{removed:true,reason:'verified'});assert.equal(seen.length,3);
 assert.deepEqual(delays,[150,400]);
 let ambiguous=0;
 assert.deepEqual(await retryOwnedScratch('known-token',expected,{attempt:()=>++ambiguous===1?'scratch_windows_busy':'scratch_owner_unverified',delay:async()=>{}}),
  {removed:false,reason:'scratch_owner_unverified'});
 assert.equal(ambiguous,2);
 let busy=0;
 assert.deepEqual(await retryOwnedScratch('known-token',expected,{attempt:()=>{busy++;return 'scratch_windows_busy';},delay:async()=>{}}),
  {removed:false,reason:'scratch_windows_busy'});
 assert.equal(busy,4);
});

test('isolated shutdown tolerates no-response, never reissues stop, and requires actual spawned process exit',async()=>{
 const {verifyBatchShutdown}=require('../src/setup/compatibility-codex-batch.cjs');
 const running='status: running exact',stopped='status: not running exact',delays=[];let stops=0,polls=0,processPolls=0;
 const owned=x=>x.endsWith(' exact');
 await verifyBatchShutdown(()=>{polls++;if(polls===2)throw Error('socket temporarily unavailable');return polls===1?running:stopped;},
  owned,()=>{stops++;},{processExited:()=>++processPolls===2,delay:async n=>delays.push(n)});
 assert.equal(stops,1);assert.equal(polls,4);assert.deepEqual(delays,[200,400]);
 // No response may be transient. A positively returned foreign endpoint is ambiguity.
 let other=0;
 await assert.rejects(()=>verifyBatchShutdown(()=>++other===1?running:'status: not running foreign',owned,()=>{},
  {processExited:()=>true,delay:async()=>{}}),e=>e.code==='native_shutdown_unverified');assert.equal(other,2);
 await assert.rejects(()=>verifyBatchShutdown(()=>stopped,owned,()=>{throw Error('no stop allowed');},
  {processExited:()=>false,delay:async()=>{}}),e=>e.code==='native_server_exit_unverified');
});

test('isolated shutdown retains an unresolved native assignment instead of killing its owned endpoint',async()=>{
 const {verifyBatchShutdown}=require('../src/setup/compatibility-codex-batch.cjs');
 let stopped=0,statusReads=0;
 const status=()=>{statusReads++;return 'status: running exact';},owns=x=>x.endsWith(' exact');
 await assert.rejects(()=>verifyBatchShutdown(status,owns,()=>{stopped++;},
  {workSettled:()=>false,processExited:()=>false,delay:async()=>{}}),e=>e.code==='native_work_exit_unverified');
 assert.equal(statusReads,0);assert.equal(stopped,0);
 let checks=0;
 await assert.rejects(()=>verifyBatchShutdown(status,owns,()=>{stopped++;},
  {workSettled:()=>++checks===1,processExited:()=>false,delay:async()=>{}}),e=>e.code==='native_work_exit_unverified');
 assert.equal(statusReads,1);assert.equal(stopped,0);
});
test('shared catalog grammar accepts fifth Luna metadata shapes and rejects any tool call, property breakout or unbound identifier',()=>{
 const {passiveCatalog}=require('../src/evidence/codex-code-mode-proof.cjs');
 const x=input=>({type:'custom_tool_call',name:'exec',input});
 const read='// @exec: {"max_output_tokens": 1000}\ntext(ALL_TOOLS.filter(x => /mvread|command|terminal|exec/i.test(x.name+" "+x.description)));';
 const qa='const xs = ALL_TOOLS.filter(x => /mvcheck.*check_ready_fixture|check_ready_fixture/.test(x.name + " " + x.description));\ntext(xs);';
 assert.ok(passiveCatalog(x(read),'read'));assert.ok(passiveCatalog(x(qa),'fixed'));
 for(const [input,scope] of [[read,'fixed'],[qa,'read'],[read+'; tools.mcp__mvread__read_fixture({});','read'],
  [read.replace('1000','10000'),'read'],[read.replace('x.description','x.constructor'),'read'],
  [read.replace('x.description','x["description"]'),'read'],[qa.replace('text(xs)','text(other)'),'fixed'],
  [qa.replace('/mvcheck.*check_ready_fixture|check_ready_fixture/','/mvcheck(.*)/'),'fixed'],
  [qa.replace('x.name + " " + x.description','process.env'),'fixed'],[qa.replace('filter','map'),'fixed']])
  assert.equal(passiveCatalog(x(input),scope),false);
});

test('private compatibility binding loads lexical path comparison without project authority or task state',()=>{
 const script=`
 const assert=require('node:assert/strict');
 const B=require('./src/setup/compatibility-codex-binding.cjs');
 assert.equal(B.ROUTINE_SCOPE,'synthetic-fixed-tools-v1');
 assert.equal(B.launchArgs({},{}),null);
 for(const name of ['./src/project-identity.cjs','./src/project-directory.cjs','./src/common.cjs','./src/manager.cjs','./src/state-repository.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'binding loaded '+name);
 `;
 const result=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:require('node:path').resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});

test('isolated runner cleanup refuses missing, foreign, malformed or unresolved runner records',()=>{
 const {verified}=require('../src/setup/isolated-runner-exit.cjs');
 const sid='synthetic-isolated-session',tag='aa12345678',owner='fixture-owner';
 const base={id:sid,tag,ownerId:owner,runnerPid:null},launch={id:'cd'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 let record=base,live=false;
 const common={readState:()=>({sessions:record?{[sid]:record}:{}}),runnerActive:()=>live,localOwnerId:()=>owner,sessionTag:()=>tag};
 assert.equal(verified(common,sid),true);
 for(const changed of [null,{...base,id:'other'},{...base,ownerId:'foreign'},{...base,tag:'wrong-tag'},{...base,runnerPid:72,runnerLaunch:launch},{...base,runnerPid:null,runnerLaunch:launch},{...base,runnerPid:-1},{...base,runnerPid:0}]){
  record=changed;assert.equal(verified(common,sid),false);
 }
 record={...base,runnerPid:72};live=true;assert.equal(verified(common,sid),false);
 live=false;assert.equal(verified(common,sid),true);
});

test('isolated exit observation rechecks identity and waits within the original budget without granting native release',async()=>{
 const {verified,wait}=require('../src/setup/isolated-runner-exit.cjs');
 const sid='synthetic-isolated-session',tag='aa12345678',owner='fixture-owner';
 const base={id:sid,tag,ownerId:owner,runnerPid:null},fence={id:'cd'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 const common={localOwnerId:()=>owner,sessionTag:()=>tag,runnerActive:()=>false};
 let count=0;
 common.readState=()=>({sessions:{[sid]:++count===1?base:{...base,runnerPid:72,runnerLaunch:fence}}});
 assert.equal(verified(common,sid),false);
 count=0;common.readState=()=>({sessions:{[sid]:{...base,runnerPid:++count===1?72:73}}});
 assert.equal(verified(common,sid),false);
 common.readState=()=>{throw Error('state inaccessible');};assert.equal(verified(common,sid),false);
 let clock=0,pauses=0;
 common.readState=()=>({sessions:{[sid]:clock<500?{...base,runnerPid:72,runnerLaunch:fence}:base}});
 const options={timeoutMs:1000,intervalMs:250,now:()=>clock,sleep:async ms=>{clock+=ms;pauses++;}};
 assert.equal(await wait(common,sid,options),true);assert.equal(clock,500);assert.equal(pauses,2);
 clock=0;pauses=0;common.readState=()=>({sessions:{}});
 assert.equal(await wait(common,sid,options),false);assert.equal(clock,1000);assert.equal(pauses,4);
});
