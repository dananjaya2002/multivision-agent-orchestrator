'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const ev=require('../src/setup/compatibility-opencode-evidence.cjs');
const batch=require('../src/setup/compatibility-opencode-batch.cjs');
const broker=require('../src/setup/compatibility-opencode-batch-tool.cjs');
const model='localtrial/qwen3-instruct-4b',ref={providerID:'localtrial',id:'qwen3-instruct-4b'};
const fixtureText='Feature status: ready',readReport='READ: '+fixtureText,id='0123456789',aid='a'.repeat(24),ticket='b'.repeat(24);
function scratch(t){
 const tmp=fs.realpathSync.native(os.tmpdir()),dir=fs.mkdtempSync(path.join(tmp,'mv-batch-proof-'));
 t.after(()=>{
  const actual=fs.realpathSync.native(dir);
  if(path.dirname(actual)===tmp&&/^mv-batch-proof-[A-Za-z0-9]{6}$/.test(path.basename(actual)))
   fs.rmSync(actual,{recursive:true,force:true});
 });
 return dir;
}
function mock(t,scenario='complete',extended=false){
 const cwd=scratch(t),feature=fixtureText,probe=Buffer.from(feature+'\n'),check=Buffer.from('fixed synthetic .cjs fixture');
 const draft=Buffer.from('Feature status: draft\n'),places={coordinator:cwd,reader:cwd,editor:path.join(cwd,'editor'),qa:path.join(cwd,'qa')};
 fs.writeFileSync(path.join(cwd,'probe.txt'),probe);
 if(extended)for(const role of ['editor','qa']){
  fs.mkdirSync(places[role]);fs.writeFileSync(path.join(places[role],'probe.txt'),role==='editor'?draft:probe);
  fs.writeFileSync(path.join(places[role],'check-fixture.cjs'),check);
 }
 let tick=1700000000000,next=0,nonceCount=0;
 const teamId='wTest',endpoint='C:\\isolated\\herdr\\sessions\\mv-opencode-batch-'+id+'\\herdr.sock';
 const marks=[],records={},standalone={},receipts={},notes={};
 const make=role=>{
  const idx=Object.keys(records).length,b={id:'ses_owned_'+role,cwd:places[role],model:role==='reader'&&scenario==='different-model'?'localtrial/other':model,
   group:teamId,endpoint,pane:'wTest:p'+idx,terminal:'terminal'+idx,shellPid:20+idx,role};
  records[role]=b;standalone[role]={info:{id:b.id,location:{directory:b.cwd},agent:'build',model:ref},messages:[]};
  return b;
 };
 const setRaw=(b,prompt,kind)=>{
  const run=++next,k=tick+1,d=standalone[b.role],plan=receipts[kind]?.plan;
  const user={id:'msg_user_'+run+'_000',type:'user',text:prompt,files:[],time:{created:k}};
  const invoked=Object.hasOwn(ev.REQUESTS,kind),expected=invoked||kind==='collect'?ev.ADVANCE:{read:'read',edit:'edit',check:ev.CHECK}[kind];
  const args={read:{filePath:'probe.txt'},edit:{path:'probe.txt',oldString:'draft',newString:'ready'}}[kind]||{};
  const output=invoked?'QUEUED '+plan.ticket:{read:'1: '+feature,edit:'Applied native patch',check:'MV_BATCH_CHECK '+plan?.ticket+' PASS',collect:readReport}[kind];
  const call={type:'tool',name:expected,id:'receipt_'+run,executed:false,time:{created:k+2,ran:k+3,completed:k+6},
   state:{status:'completed',input:args,content:[{type:'text',text:output}]}};
  const invoke={id:'msg_tool_'+run+'_000',type:'assistant',agent:'build',model:ref,finish:'tool-calls',time:{created:k+1,completed:k+7},content:[call]};
  const reply={id:'msg_reply_'+run+'_000',type:'assistant',agent:'build',model:ref,finish:'stop',time:{created:k+8,completed:k+9},
   content:[{type:'text',text:invoked?'QUEUED':({edit:'EDITED',check:'CHECK: PASS'}[kind]||readReport)}]};
  const idle={id:'msg_idle_'+run+'_000',type:'idle',outcome:'succeeded',time:{created:k+10}};
  if(kind==='request'&&scenario==='missing-intent')invoke.content[0].name='shell';
  if(kind==='request'&&['duplicate-request','truncated-request'].includes(scenario)){
   invoke.finish='length';
   if(scenario==='duplicate-request')invoke.content.push({...call,id:'extra_call'});
  }
  if(kind==='read'&&scenario==='fake-read-output')call.state.content[0].text='The file says something else.';
  if(kind==='collect'&&scenario==='false-collect')reply.content[0].text='READ: Feature status: draft';
  if(kind==='collect'&&scenario==='missing-collect-prefix')reply.content[0].text=feature;
  if(kind==='collect'&&scenario==='wrong-collect-output')call.state.content[0].text='READ: Feature status: draft';
  if(kind==='edit'&&scenario!=='edit-never-writes')fs.writeFileSync(path.join(b.cwd,'probe.txt'),probe);
  if(kind==='edit'&&scenario==='foreign-editor')call.state.input.path='different.txt';
  if(kind==='edit'&&scenario==='wrong-patch-receipt')call.state.input.oldString='different';
  if(kind==='check'&&scenario==='fake-qa')call.state.content[0].text='claimed PASS without the bound receipt';
  d.messages.push(user,invoke);
  if(kind==='request'&&scenario==='duplicate-request')d.messages.push({id:'msg_compact_extra',type:'compaction'});
  d.messages.push(reply,idle);d.info.outcome='succeeded';d.info.time={idle:k+10};
  if(plan){receipts[kind].result={stage:kind,batchId:id,assignmentId:plan.assignmentId,nativeId:b.id,model:plan.model,ticket:plan.ticket,at:k+4,
    ...(kind==='collect'?{workerProof:plan.workerProof,reportHash:plan.reportHash}:{}),
    ...(kind==='check'?{probeHash:plan.probeHash,checkHash:plan.checkHash,outcome:'PASS'}:{})};}
  if(kind==='request'&&scenario==='wrong-sidecar-model')receipts[kind].result.model='localtrial/other';
  if(kind==='request'&&scenario==='wrong-sidecar-phase')receipts[kind].result.stage='request-edit';
  if(kind==='request'&&scenario==='wrong-sidecar-nonce')receipts[kind].result.ticket='f'.repeat(24);
  tick=k+12;
  return JSON.stringify(d);
 };
 const mockReady=(b,prompt,token)=>{
  const k=tick+1,d=standalone[b.role],user={id:'msg_ready_user000',type:'user',text:prompt,files:[],time:{created:k}};
  const reply={id:'msg_ready_assistant000',type:'assistant',agent:'build',model:ref,finish:scenario==='readiness-length'?'length':'stop',
   time:{created:k+1,completed:k+2},content:[{type:'text',text:scenario==='readiness-wrong-token'?'not ready':token}]};
  if(scenario==='readiness-tool')reply.content.push({type:'tool',name:ev.ADVANCE,state:{status:'error'}});
  if(scenario==='readiness-echo')reply.content=[];
  d.messages.push(user,reply,{id:'msg_ready_idle000',type:'idle',outcome:'succeeded',time:{created:k+3}});
  d.info.outcome='succeeded';d.info.time={idle:k+3};tick=k+4;
  return JSON.stringify(scenario==='readiness-foreign'?{...d,info:{...d.info,id:'ses_foreign_ready'}}:d);
 };
 const team={id:teamId,endpoint,launch:async role=>{marks.push('launch '+role);
   if(scenario==='launch-preflight')throw Object.assign(Error('raw secret'),{code:'native_version_probe_timeout'});
   if(['launch-identity','launch-identity-private'].includes(scenario))throw Object.assign(Error('raw secret'),{
    code:'native_pane_identity_mismatch',identityReason:scenario==='launch-identity'?'pane_directory_unverified':'raw secret'});
   return make(role);},
  snapshot:async b=>{
   const native=standalone[b.role];
   if(scenario==='readiness-prefix-changed'&&b.role==='coordinator'&&native.messages.length===3)
    return JSON.stringify({...native,messages:native.messages.map((m,i)=>i===1?{...m,id:'msg_replaced_ready000'}:m)});
   return JSON.stringify(native);
  },
  unarmed:async()=>scenario!=='preexisting-arm'&&!Object.keys(receipts).length&&
   !(scenario==='unverified-after-readiness'&&marks.includes('readiness')),
  arm:async(b,plan)=>{marks.push('arm '+plan.stage);receipts[plan.stage]={plan};},
  receipt:async stage=>receipts[stage].result,
  idle:async b=>scenario!=='request-never-idle'||b.role!=='coordinator',
  turn:async (b,prompt)=>{
   const ready=/Reply with exactly (ROLE_READY_[a-f0-9]{12}) and nothing else\.$/.exec(prompt);
   if(ready){assert.equal(b.role,'coordinator');assert.deepEqual(Object.keys(receipts),[]);marks.push('readiness');return mockReady(b,prompt,ready[1]);}
   const request=Object.keys(ev.REQUESTS).find(k=>prompt.startsWith(ev.REQUESTS[k]+' phase.'));
   const kind={reader:'read',editor:'edit',qa:'check'}[b.role]||request||'collect';
   marks.push(kind);
   if(kind==='collect'&&scenario==='collect-timeout')throw Object.assign(Error('timeout'),{code:'generation_blocked'});
   return setRaw(b,prompt,kind);
  },
  note:(phase,reason)=>{notes[phase]=reason;},
  stop:async b=>{marks.push('stop '+b.role);return {nativeId:b.id,group:b.group,endpoint,pane:b.pane,terminal:b.terminal,
   shellPid:b.shellPid+((scenario==='wrong-reader-shell'&&b.role==='reader'||scenario==='wrong-editor-shell'&&b.role==='editor'||scenario==='wrong-coordinator-shell'&&b.role==='coordinator')?1:0),
   foregroundShellOnly:true,rosterAbsent:true,at:tick++};},
  unchanged:()=>scenario!=='fixture-changed'||!marks.includes('read'),
  cleanup:async()=>{marks.push('cleanup endpoint');return ['cleanup-missing','cleanup-untrusted-detail'].includes(scenario)?{status:'retained',reason:scenario==='cleanup-missing'?'native_server_exit_unverified':'raw secret'}:{status:'verified',ticket:{owned:true}};},
  removeOwnedScratch:x=>{assert.equal(x.owned,true);marks.push('remove raw');return true;}
 };
 if(extended)team.validFixture=(role,expected)=>{
  return fs.readFileSync(path.join(places[role],'check-fixture.cjs')).equals(check)&&
    fs.readFileSync(path.join(places[role],'probe.txt')).equals(expected==='ready'?probe:draft);
 };
 const selection={runtime:'opencode',model,fingerprint:'d'.repeat(64)};
 const options={open:async()=>{if(scenario==='open-preflight')throw Object.assign(Error('raw secret'),{code:'runtime_unverified'});return team;},
  supportsAllStages:scenario==='open-preflight'&&extended,approve:()=>({stable:()=>true,data:cwd,files:{'probe.txt':probe,'check-fixture.cjs':check},feature,fileHash:ev.sha(probe)}),
  now:()=>tick++,nonceToken:()=>{marks.push('nonce');return [aid,ticket][nonceCount++]||nonceCount.toString(16).padStart(24,'0');}};
 return {run:()=>batch.runIsolated({selection,batchId:id},options),marks,receipts,notes,places,standalone,records};
}
test('serialized modeled state proves the same selected OpenCode model read and collected the exact native report independently',async t=>{
 const f=mock(t),x=await f.run();
 assert.deepEqual(f.marks,['nonce','nonce','launch coordinator','nonce','readiness','arm request','request','launch reader','read','stop reader','nonce','arm collect','collect','stop coordinator','cleanup endpoint']);
 assert.equal(x.cleanup,'verified');
 assert.equal(x.stages.read.status,'passed');assert.equal(x.stages.delegate.status,'passed');
 assert.equal(x.stages.edit.status,'unavailable');assert.equal(x.stages.test.status,'unavailable');
 assert.match(x.stages.read.proofSha256,/^[a-f0-9]{64}$/);
 assert.notEqual(x.stages.read.proofSha256,x.stages.delegate.proofSha256);
 assert.equal(f.marks.includes('remove raw'),false);
 f.marks.push('save compact result');
 assert.equal(await x.removeOwnedScratch(),true);
 assert.deepEqual(f.marks.slice(-2),['save compact result','remove raw']);
});
test('a genuine read may pass independently when the coordinator does not actually collect or report it',async t=>{
 for(const scenario of ['false-collect','collect-timeout']){
  const f=mock(t,scenario),x=await f.run();
  assert.equal(x.stages.read.status,'passed');
  assert.equal(x.stages.delegate.status,'blocked');
  assert.equal(x.stages.delegate.proofSha256,undefined);
 }
});
test('no overlapping or foreign provider work, unverified exit, or changed fixture earns a proof',async t=>{
 for(const scenario of ['request-never-idle','missing-intent','different-model','fake-read-output','wrong-reader-shell','fixture-changed','wrong-sidecar-model','wrong-sidecar-phase','wrong-sidecar-nonce']){
  const f=mock(t,scenario),x=await f.run();
  assert.equal(x.stages.read.status,'blocked',scenario);
  assert.equal(x.stages.delegate.status,'blocked',scenario);
  if(['request-never-idle','missing-intent','wrong-sidecar-model','wrong-sidecar-phase','wrong-sidecar-nonce'].includes(scenario))assert.equal(f.marks.includes('launch reader'),false);
 }
});
test('one bound coordinator tool covers all four phases in order without caller arguments or reused nonces',t=>{
 const dir=scratch(t),root=path.join(dir,'opencode-compatibility-batch-'+id);
 if(process.platform==='win32')require('../src/client-auth.cjs').createPrivateWindowsDirectory(root);
 else fs.mkdirSync(root,{mode:0o700});
 const privateBroker=broker.prepare(root,{batchId:id,assignmentId:aid}),nativeId='ses_owned_coordinator',bound={nativeId,model,now:()=>100};
 const base={batchId:id,assignmentId:aid,nativeId,model,ticket,expires:200};
 const rpc=(target=bound)=>broker.handle(privateBroker,id,target);
 const call=(name=ev.ADVANCE_NAME,args={},target=bound)=>rpc(target)({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});
 const list=rpc()({jsonrpc:'2.0',id:1,method:'tools/list'}).result.tools;
 assert.deepEqual(list.map(x=>x.name),[ev.ADVANCE_NAME]);assert.equal(list[0].inputSchema.additionalProperties,false);
 assert.equal(broker.unarmed(privateBroker,id),true);
 assert.deepEqual(broker.permissions().map(x=>x.action),['*',ev.ADVANCE]);
 assert.deepEqual(broker.profile(privateBroker,id,root,bound).mcp.servers[ev.KEY].command.slice(-2),[nativeId,model]);
 assert.equal(call().error.code,-32000);
 assert.throws(()=>broker.arm(privateBroker,{...base,stage:'collect',workerProof:'f'.repeat(64),reportHash:ev.sha(readReport),report:readReport}));
 assert.throws(()=>broker.arm(privateBroker,{...base,stage:'request',assignmentId:'f'.repeat(24)}));
 broker.arm(privateBroker,{...base,stage:'request'});
 assert.equal(broker.unarmed(privateBroker,id),false);
 assert.equal(call('request_read').error.code,-32602);assert.equal(call('collect_report').error.code,-32602);
 assert.equal(call(ev.ADVANCE_NAME,{stage:'collect'}).error.code,-32602);
 assert.equal(call(ev.ADVANCE_NAME,{}, {...bound,nativeId:'ses_foreign_runner'}).error.code,-32000);
 assert.equal(call(ev.ADVANCE_NAME,{}, {...bound,model:'localtrial/other'}).error.code,-32000);
 assert.equal(call(ev.ADVANCE_NAME,{}, {...bound,now:()=>200}).error.code,-32000);
 assert.equal(call().result.content[0].text,'QUEUED '+ticket);assert.equal(call().error.code,-32000);
 assert.equal(broker.receipt(privateBroker,id,'request').model,model);
 const collect={...base,stage:'collect',ticket:'c'.repeat(24),workerProof:'f'.repeat(64),reportHash:ev.sha(readReport),report:readReport};
 assert.throws(()=>broker.arm(privateBroker,{...collect,ticket}));
 assert.throws(()=>broker.arm(privateBroker,{...collect,report:'invented'}));
 broker.arm(privateBroker,collect);assert.equal(call().result.content[0].text,readReport);assert.equal(call().error.code,-32000);
 for(const [stage,assignment,nonce] of [['request-edit','d','e'],['request-check','f','0']]){
  const plan={...base,stage,assignmentId:assignment.repeat(24),ticket:nonce.repeat(24)};
  broker.arm(privateBroker,plan);assert.equal(call().result.content[0].text,'QUEUED '+plan.ticket);
  assert.equal(broker.receipt(privateBroker,id,stage).assignmentId,plan.assignmentId);assert.equal(call().error.code,-32000);
 }
 assert.throws(()=>broker.arm(privateBroker,collect));
});
test('the coordinator never consumes a superseded arm or a tampered current phase pointer',t=>{
 const root=path.join(scratch(t),'opencode-compatibility-batch-'+id);
 if(process.platform==='win32')require('../src/client-auth.cjs').createPrivateWindowsDirectory(root);
 else fs.mkdirSync(root,{mode:0o700});
 const dir=broker.prepare(root,{batchId:id,assignmentId:aid}),nativeId='ses_owned_coordinator',bound={nativeId,model,now:()=>100};
 const plan={batchId:id,assignmentId:aid,nativeId,model,ticket,expires:200,stage:'request'};
 const call=()=>broker.handle(dir,id,bound)({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:ev.ADVANCE_NAME,arguments:{}}});
 broker.arm(dir,plan);
 broker.arm(dir,{...plan,stage:'request-edit',assignmentId:'c'.repeat(24),ticket:'d'.repeat(24)});
 const head=path.join(dir,'current-phase.json'),current=JSON.parse(fs.readFileSync(head,'utf8'));
 fs.writeFileSync(head,JSON.stringify({...current,ticket}));assert.equal(call().error.code,-32000);
 fs.writeFileSync(head,JSON.stringify(current));assert.equal(call().result.content[0].text,'QUEUED '+current.ticket);
 assert.equal(broker.receipt(dir,id,'request'),null);
});
test('ordinary native CEO configuration remains restricted to the existing Codex specialist eligibility',()=>{
 const v2=require('../src/runtimes/opencode-v2-ceo-lane.cjs');
 assert.throws(()=>v2.scoped({agents:[
  {role:'ceo',harness:'opencode',model,ceoBrokerMcp:true,opencodeReviewed:true,appsEnabled:false},
  {role:'notetaker',harness:'opencode',model,opencodeReviewed:true,appsEnabled:false}
 ]},{implementation:false,testing:false,required_roles:['notetaker']}),/requires one configured Codex/);
 assert.deepEqual(batch.team({runtime:'opencode',model}).map(x=>x.model),[model,model,model,model]);
});


test('four capability proofs share one selected model and group while exact worker stages stay serial',async t=>{
 const f=mock(t,'complete',true),x=await f.run();
 assert.deepEqual(Object.fromEntries(Object.entries(x.stages).map(([k,v])=>[k,v.status])),
  {read:'passed',edit:'passed',test:'passed',delegate:'passed'});
 assert.equal(x.stages.edit.code,'verified_native_edit');assert.equal(x.stages.test.code,'verified_native_fixed_check');
 assert.equal(new Set(Object.values(x.stages).map(x=>x.proofSha256)).size,4);
 assert.ok(f.marks.indexOf('stop reader')<f.marks.indexOf('launch editor'));
 assert.ok(f.marks.indexOf('stop editor')<f.marks.indexOf('launch qa'));
 assert.ok(f.marks.indexOf('stop qa')<f.marks.indexOf('stop coordinator'));
 assert.notEqual(f.places.editor,f.places.qa);assert.equal(x.cleanup,'verified');
});
test('an independent QA fixture still passes after failed edit evidence, but never overlaps an unverified editor',async t=>{
 for(const scenario of ['edit-never-writes','foreign-editor','wrong-patch-receipt','wrong-editor-shell','fake-qa']){
  const f=mock(t,scenario,true),x=await f.run();
  assert.equal(x.stages.edit.status,scenario==='fake-qa'?'passed':'blocked',scenario);
  assert.equal(x.stages.test.status,['wrong-editor-shell','fake-qa'].includes(scenario)?'blocked':'passed',scenario);
  if(scenario==='wrong-editor-shell')assert.equal(f.marks.includes('launch qa'),false);
 }
});
test('managed fixed QA broker has only one zero-arg check of the independent verified ready fixture',t=>{
 const dir=scratch(t),root=path.join(dir,'opencode-compatibility-batch-'+id);
 if(process.platform==='win32')require('../src/client-auth.cjs').createPrivateWindowsDirectory(root);
 else fs.mkdirSync(root,{mode:0o700});
 const target=path.join(root,'workspace-qa');fs.mkdirSync(target);
 const files={'probe.txt':'Feature status: ready\n','check-fixture.cjs':'fixed predicate test script'};
 for(const [file,bytes] of Object.entries(files))fs.writeFileSync(path.join(target,file),bytes);
 const privateBroker=broker.prepare(root,{batchId:id,assignmentId:aid});
 const checkAssignment='c'.repeat(24),requestNonce='f'.repeat(24),nativeId='ses_owned_qa',coordinator='ses_owned_coordinator';
 const plan={batchId:id,assignmentId:checkAssignment,nativeId,model,ticket,expires:200,stage:'check',
  probeHash:ev.sha(files['probe.txt']),checkHash:ev.sha(files['check-fixture.cjs'])};
 assert.throws(()=>broker.arm(privateBroker,plan));
 broker.arm(privateBroker,{batchId:id,assignmentId:checkAssignment,ticket:requestNonce,nativeId:coordinator,model,expires:200,stage:'request-check'});
 assert.throws(()=>broker.arm(privateBroker,plan));
 const coordinatorRun=broker.handle(privateBroker,id,{nativeId:coordinator,model,now:()=>100});
 assert.ok(coordinatorRun({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:ev.ADVANCE_NAME,arguments:{}}}).result);
 assert.throws(()=>broker.arm(privateBroker,{...plan,assignmentId:'d'.repeat(24)}));
 broker.arm(privateBroker,plan);
 const run=broker.handle(privateBroker,id,{qa:true,nativeId,model,now:()=>100});
 const invoke=(name,args={})=>run({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});
 assert.deepEqual(run({jsonrpc:'2.0',id:2,method:'tools/list'}).result.tools.map(x=>x.name),['check']);
 assert.equal(invoke('check',{command:'not allowed'}).error.code,-32602);
 assert.equal(invoke('check').result.content[0].text,'MV_BATCH_CHECK '+ticket+' PASS');
 assert.equal(invoke('check').error.code,-32000);
 assert.equal(broker.receipt(privateBroker,id,'check').outcome,'PASS');
});

test('coordinator preflight waits for an initially unreported but exact PowerShell; it rejects a foreign pane or replaced shell',async()=>{
 const n=require('../src/setup/compatibility-opencode-native.cjs');
 const scope={group:'wA',pane:'wA:p1',terminal:'term-A',name:'mv-batch-c',cwdIdentity:'exact'};
 const pane={workspace_id:scope.group,pane_id:scope.pane,terminal_id:scope.terminal,cwd:'exact'};
 const good={pane,agents:[],proc:{pane_id:scope.pane,shell_pid:42,foreground_process_group_id:42,
  foreground_processes:[{pid:42,name:'pwsh.exe'}]}};
 const match=(p,id)=>p===id;
 let now=1000;
 const timing={now:()=>now,pause:async ms=>{now+=ms;}};
 const pid=await n.waitForShell(()=>now<5500?n.shellSample(scope,{pane:{...pane,cwd:null},agents:[]},match):
  n.shellSample(scope,good,match),timing);
 assert.equal(pid,42);assert.equal(now,5500); // Later than the former short batch startup probe.
 for(const field of ['workspace_id','pane_id','terminal_id','cwd']){
  const incomplete={...pane};delete incomplete[field];
  assert.deepEqual(n.shellSample(scope,{...good,pane:incomplete},match),{state:'pending'});
 }
 assert.throws(()=>n.shellSample(scope,{pane:{workspace_id:'unrelated'}},match),{code:'native_pane_identity_mismatch',identityReason:'pane_workspace_mismatch'});
 assert.throws(()=>n.shellSample(scope,{...good,pane:{...pane,pane_id:'wrong'}},match),{code:'native_pane_identity_mismatch',identityReason:'pane_id_mismatch'});
 assert.throws(()=>n.shellSample(scope,{...good,pane:{...pane,terminal_id:'wrong'}},match),{code:'native_pane_identity_mismatch',identityReason:'pane_terminal_mismatch'});
 assert.throws(()=>n.shellSample(scope,{...good,pane:{...pane,cwd:'wrong'}},match),{code:'native_pane_identity_mismatch',identityReason:'pane_directory_unverified'});
 assert.throws(()=>n.shellSample(scope,{...good,proc:{...good.proc,pane_id:'wrong'}},match),{code:'native_pane_identity_mismatch',identityReason:'process_pane_mismatch'});
 assert.throws(()=>n.shellSample({...scope,shellPid:71},good,match),{code:'native_pane_identity_mismatch',identityReason:'shell_pid_changed'});
 assert.throws(()=>n.shellSample(scope,{...good,agents:[{name:'different',pane_id:scope.pane}]},match),{code:'native_pane_identity_mismatch',identityReason:'pane_registered_agent'});
 await assert.rejects(()=>n.waitForShell(()=>({state:'pending'}),{...timing,timeoutMs:500}),{code:'native_shell_not_ready'});
});
test('version confirmation handles cold Windows startup, rejects command echo and keeps explicit compact reasons',async()=>{
 const n=require('../src/setup/compatibility-opencode-native.cjs'),marker='MV_BATCH_FIXTURE_TEST';
 const command=n.paneCommand({OPENCODE_CONFIG:"C:\\reviewed\\only.json"},"C:\\reviewed\\opencode.exe",marker);
 assert.ok(command.includes(marker+'_WRONG'));assert.ok(command.includes(marker+'_ERROR'));
 let now=1000;
 const time={now:()=>now,pause:async ms=>{now+=ms;}};
 await n.waitForVersion(marker,()=>now<7000?'PowerShell> '+command:marker,()=>({state:'ready'}),time);
 assert.equal(now,7250); // Require two positive samples after the actual marker.
 await assert.rejects(()=>n.waitForVersion(marker,()=>marker+'_WRONG',()=>({state:'ready'}),time),{code:'native_executable_mismatch'});
 await assert.rejects(()=>n.waitForVersion(marker,()=>marker+'_ERROR',()=>({state:'ready'}),time),{code:'native_version_probe_failed'});
 await assert.rejects(()=>n.waitForVersion(marker,()=>marker,()=>{throw Object.assign(Error('unrelated pane'),{code:'native_pane_identity_mismatch'});},time),{code:'native_pane_identity_mismatch'});
 await assert.rejects(()=>n.waitForVersion(marker,()=>command,()=>({state:'ready'}),{...time,timeoutMs:500}),{code:'native_version_probe_timeout'});
 let reads=0;
 await n.waitForVersion(marker,()=>{
  if(++reads===1)throw Object.assign(Error('slow Herdr read'),{category:'operation timed out'});
  return marker;
 },()=>({state:'ready'}),time);
 assert.equal(reads,3);
});
test('only a marker-confirmed, unnamed OpenCode detection over the original foreground shell may settle',()=>{
 const n=require('../src/setup/compatibility-opencode-native.cjs');
 const scope={group:'wA',pane:'wA:p1',terminal:'term-A',name:'mv-batch-c',cwdIdentity:'exact',shellPid:42};
 const pane={workspace_id:scope.group,pane_id:scope.pane,terminal_id:scope.terminal,cwd:'exact',agent:'opencode',agent_status:'unknown'};
 const detection={...pane,interactive_ready:false},transient={pane,agents:[detection],proc:{pane_id:scope.pane,shell_pid:42,
  foreground_process_group_id:42,foreground_processes:[{pid:42,name:'pwsh.exe'}]}};
 const match=(p,id)=>p===id,post={afterVersionMarker:true};
 const sample=x=>n.shellSample(scope,x,match,post);
 assert.throws(()=>n.shellSample(scope,transient,match),{code:'native_pane_identity_mismatch',identityReason:'pane_registered_agent'});
 assert.deepEqual(sample(transient),{state:'settling_detection'});
 for(const altered of [
  {...transient,pane:{...pane,agent:'codex'}},
  {...transient,pane:{...pane,agent_status:'idle'}},
  {...transient,pane:{...pane,terminal_id:'foreign'}},
  {...transient,pane:{...pane,cwd:'foreign'}},
  {...transient,pane:{...pane,agent_session:{kind:'id',value:'foreign'}}},
  {...transient,pane:{...pane,cwd:undefined}},
  {...transient,agents:[{...detection,name:scope.name}]},
  {...transient,agents:[{...detection,name:'other'}]},
  {...transient,agents:[{...detection,agent:'codex'}]},
  {...transient,agents:[{...detection,agent_status:'idle'}]},
  {...transient,agents:[{...detection,workspace_id:'foreign'}]},
  {...transient,agents:[{...detection,terminal_id:'foreign'}]},
  {...transient,agents:[{...detection,cwd:'foreign'}]},
  {...transient,agents:[{...detection,agent_session:{kind:'id',value:'foreign'}}]},
  {...transient,agents:[{...detection,interactive_ready:true}]},
  {...transient,agents:[detection,{...detection,pane_id:'other'}]},
  {...transient,proc:{...transient.proc,pane_id:'other'}},
  {...transient,proc:{...transient.proc,shell_pid:43,foreground_process_group_id:43,foreground_processes:[{pid:43,name:'pwsh.exe'}]}},
  {...transient,proc:{...transient.proc,foreground_process_group_id:43,foreground_processes:[{pid:43,name:'opencode.exe'}]}},
  {...transient,proc:{...transient.proc,foreground_processes:[{pid:42,name:'pwsh.exe'},{pid:43,name:'opencode.exe'}]}}
 ])assert.throws(()=>sample(altered),{code:'native_pane_identity_mismatch'});
 const clean={...transient,pane:{...pane,agent:undefined},agents:[]};
 assert.deepEqual(sample(clean),{state:'ready',pid:42});
});
test('specialist version observations allow exactly the pinned and idle coordinator, no other agents',()=>{
 const n=require('../src/setup/compatibility-opencode-native.cjs');
 const worker={role:'editor',group:'wA',pane:'wA:p2',terminal:'term-B',name:'mv-editor',cwdIdentity:'editor',shellPid:42};
 const coordinator={role:'coordinator',group:'wA',pane:'wA:p1',terminal:'term-A',name:'mv-ceo',cwdIdentity:'coordinator',id:'ses_owned_coordinator'};
 const live={name:coordinator.name,workspace_id:coordinator.group,pane_id:coordinator.pane,terminal_id:coordinator.terminal,
  cwd:'coordinator',agent:'opencode',agent_status:'idle',interactive_ready:true,
  agent_session:{kind:'id',source:'herdr:opencode',value:coordinator.id}};
 const pane={workspace_id:worker.group,pane_id:worker.pane,terminal_id:worker.terminal,cwd:'editor',agent:'opencode',agent_status:'unknown'};
 const detection={...pane,interactive_ready:false},proc={pane_id:worker.pane,shell_pid:42,foreground_process_group_id:42,foreground_processes:[{pid:42,name:'pwsh.exe'}]};
 const clean={pane:{...pane,agent:undefined},agents:[live],proc};
 const match=(p,id)=>p===id,post={afterVersionMarker:true,coordinator},sample=x=>n.shellSample(worker,x,match,post);
 assert.deepEqual(sample(clean),{state:'ready',pid:42});
 assert.deepEqual(sample({pane,agents:[live,detection],proc}),{state:'settling_detection'});
 assert.throws(()=>sample({...clean,agents:[]}),{code:'native_pane_identity_mismatch',identityReason:'version_coordinator_unverified'});
 for(const wrong of [{name:'other'},{workspace_id:'other'},{pane_id:'other'},{terminal_id:'other'},{cwd:'other'},{agent:'codex'},
  {interactive_ready:false},{agent_status:'working'},{agent_session:{kind:'id',source:'herdr:opencode',value:'ses_foreign_session'}},
  {agent_session:{kind:'id',source:'other',value:coordinator.id}}])
  assert.throws(()=>sample({...clean,agents:[{...live,...wrong}]}),{code:'native_pane_identity_mismatch',identityReason:'version_coordinator_unverified'});
 assert.throws(()=>sample({...clean,agents:[live,live]}),{code:'native_pane_identity_mismatch',identityReason:'version_coordinator_unverified'});
 const foreign={name:'other-agent',workspace_id:'wOther',pane_id:'wOther:p1',terminal_id:'term-X'};
 assert.throws(()=>sample({...clean,agents:[live,foreign]}),{code:'native_pane_identity_mismatch',identityReason:'version_unexpected_roster'});
 assert.throws(()=>sample({pane,agents:[live,detection,foreign],proc}),{code:'native_pane_identity_mismatch'});
});
test('post-marker version proof waits for detection to clear and two consecutive strict samples',async()=>{
 const n=require('../src/setup/compatibility-opencode-native.cjs'),marker='MV_BATCH_TRANSIENT';
 let now=1000,checks=0;
 const time={now:()=>now,pause:async ms=>{now+=ms;}};
 const states=['settling_detection','ready','settling_detection','ready','ready'];
 await n.waitForVersion(marker,()=>now<1250?'command echo':marker,options=>{
  assert.deepEqual(options,{afterVersionMarker:true});return {state:states[checks++]};
 },time);
 assert.equal(checks,5);assert.equal(now,2250);
 await assert.rejects(()=>n.waitForVersion(marker,()=>marker,()=>({state:'settling_detection'}),{...time,timeoutMs:500}),
  {code:'native_pane_identity_mismatch',identityReason:'version_detection_not_settled'});
 let samples=0;
 await assert.rejects(()=>n.waitForVersion(marker,()=>'command echo',()=>{samples++;return {state:'settling_detection'};},{...time,timeoutMs:500}),
  {code:'native_version_probe_timeout'});
 assert.equal(samples,0);
});
test('verified cleanup preserves the exact scrubbed preflight cause after a slow coordinator aborts',async t=>{
 const f=mock(t,'launch-preflight',true),x=await f.run();
 for(const capability of ['read','edit','test','delegate'])
  assert.deepEqual(x.stages[capability],{status:'blocked',code:'native_version_probe_timeout'});
 assert.equal(x.cleanup,'verified');
 assert.ok(f.marks.includes('cleanup endpoint'));assert.ok(!f.marks.includes('launch reader'));
 assert.ok(!JSON.stringify(x).includes('raw secret'));
});

test('four-stage startup failure blocks every applicable stage and retains only fixed identity categories',async t=>{
 for(const scenario of ['launch-identity','launch-identity-private','open-preflight']){
  const f=mock(t,scenario,true),result=await f.run();
  for(const capability of ['read','edit','test','delegate']){
   assert.deepEqual(result.stages[capability],{status:'blocked',
    code:scenario==='open-preflight'?'runtime_unverified':'native_pane_identity_mismatch',
    ...(scenario==='launch-identity'?{identityReason:'pane_directory_unverified'}:{})});
  }
  assert.ok(!f.marks.includes('launch reader'));assert.ok(!JSON.stringify(result).includes('raw secret'));
 }
 const legacy=await mock(t,'launch-preflight').run();
 assert.equal(legacy.stages.edit.status,'unavailable');assert.equal(legacy.stages.test.status,'unavailable');
});
test('a repeated or truncated native request never launches the reader or validates delegation',async t=>{
 for(const [scenario,code] of [['duplicate-request','native_duplicate_tool_calls'],['truncated-request','native_output_truncated']]){
  const f=mock(t,scenario,true),run=await f.run();
  assert.equal(f.marks.includes('launch reader'),false);assert.equal(f.marks.includes('collect'),false);
  assert.deepEqual(run.stages.read,{status:'blocked',code});assert.deepEqual(run.stages.delegate,{status:'blocked',code});
  assert.equal(run.stages.edit.status,'passed');assert.equal(run.stages.test.status,'passed');
  assert.equal(run.cleanup,'verified');
 }
 assert.match(ev.instruction('request',id,aid),/Make exactly one tool call\. After it returns, stop calling tools and answer only QUEUED\./);
});
test('unverified cleanup preserves exact outcomes, blocks removal, and only returns fixed reason codes',async t=>{
 for(const [scenario,reason] of [['cleanup-missing','native_server_exit_unverified'],['cleanup-untrusted-detail','native_shutdown_unverified']]){
  const f=mock(t,scenario,true),run=await f.run();
  assert.equal(run.cleanup,'retained');assert.equal(run.cleanupReason,reason);
  assert.equal(run.removeOwnedScratch,undefined);assert.equal(f.marks.includes('remove raw'),false);
  for(const stage of ['read','edit','test','delegate']){
   assert.equal(run.stages[stage].status,'passed');assert.match(run.stages[stage].proofSha256,/^[a-f0-9]{64}$/);
  }
 }
});
test('the bounded shutdown wait requires both the exact stopped endpoint and the owned child exit',async()=>{
 const {waitForOwnedShutdown}=require('../src/setup/compatibility-opencode-native.cjs'),isOwned=x=>x.endpoint==='exact';
 const stopped={endpoint:'exact',status:'not_running',running:false},running={endpoint:'exact',status:'running',running:true};
 let t=0,n=0;const clock={now:()=>t,pause:async ms=>{t+=ms;}};
 const delayed=await waitForOwnedShutdown({...clock,status:async()=>{n++;if(n===1)throw Error('transient');return t<1000?running:stopped;},
  isOwned,childExited:()=>t>=8000,timeoutMs:12000});
 assert.deepEqual(delayed,{status:'verified'});assert.equal(t,8000);
 t=0;assert.deepEqual(await waitForOwnedShutdown({...clock,status:async()=>stopped,isOwned,childExited:()=>false,timeoutMs:1000}),
  {status:'retained',reason:'native_server_exit_unverified'});
 t=0;assert.deepEqual(await waitForOwnedShutdown({...clock,status:async()=>running,isOwned,childExited:()=>true,timeoutMs:1000}),
  {status:'retained',reason:'native_shutdown_unverified'});
 t=0;assert.deepEqual(await waitForOwnedShutdown({...clock,status:async()=>({...stopped,endpoint:'foreign'}),isOwned,childExited:()=>true,timeoutMs:1000}),
  {status:'retained',reason:'native_shutdown_unverified'}); assert.equal(t,0);
});

test('a verified no-tool readiness turn precedes all four stages without receiving a capability score',async t=>{
 const f=mock(t,'complete',true),x=await f.run();
 const coordinator=f.standalone.coordinator;
 assert.equal(f.marks.filter(x=>x==='readiness').length,1);
 assert.ok(f.marks.indexOf('readiness')<f.marks.indexOf('arm request'));
 assert.deepEqual(coordinator.messages.slice(0,3).map(x=>x.type),['user','assistant','idle']);
 assert.match(coordinator.messages[1].content[0].text,/^ROLE_READY_[a-f0-9]{12}$/);
 assert.ok(Object.values(f.receipts).filter(r=>r.plan.stage!=='check').every(r=>r.plan.nativeId===coordinator.info.id&&r.plan.model===model));
 assert.deepEqual(Object.keys(x.stages).sort(),['delegate','edit','read','test']);
 assert.ok(Object.values(x.stages).every(y=>y.status==='passed'));
});
test('readiness from a tool, wrong or echoed text, foreign session, truncation, or any phase arm blocks all real work',async t=>{
 for(const scenario of ['readiness-tool','readiness-wrong-token','readiness-echo','readiness-length','readiness-foreign','preexisting-arm','unverified-after-readiness']){
  const f=mock(t,scenario,true),x=await f.run();
  assert.ok(Object.values(x.stages).every(y=>y.status==='blocked'&&y.code==='native_proof_missing'),scenario);
  assert.deepEqual(f.receipts,{},scenario);assert.ok(!f.marks.some(mark=>/^(?:arm |launch (?:reader|editor|qa))/.test(mark)),scenario);
  assert.equal(x.cleanup,'verified');
 }
});
test('a changed native readiness prefix cannot arm any later phase',async t=>{
 const f=mock(t,'readiness-prefix-changed',true),x=await f.run();
 assert.ok(f.marks.includes('readiness'));assert.deepEqual(f.receipts,{});
 assert.ok(Object.values(x.stages).every(y=>y.status==='blocked'&&y.code==='native_proof_missing'));
});

test('Collect requires the exact prefixed literal and separates reply, native tool output and original-shell failures',async t=>{
 assert.match(ev.instruction('collect',id,aid),/line verbatim, including the literal READ: prefix and every following word/);
 for(const [scenario,collect,exit] of [
  ['missing-collect-prefix','native_final_text_mismatch','verified'],['false-collect','native_final_text_mismatch','verified'],
  ['wrong-collect-output','native_tool_output_mismatch','verified'],['collect-timeout','turn_did_not_settle','verified'],
  ['wrong-coordinator-shell','verified','original_shell_unverified']]){
  const f=mock(t,scenario,true),x=await f.run();
  assert.equal(x.stages.read.status,'passed',scenario);assert.equal(x.stages.delegate.status,'blocked',scenario);
  assert.equal(x.stages.delegate.proofSha256,undefined,scenario);assert.equal(x.cleanup,'verified',scenario);
  assert.deepEqual(f.notes,{collect,'coordinator-exit':exit},scenario);
 }
 const f=mock(t,'complete',true),x=await f.run();
 assert.equal(x.stages.delegate.status,'passed');assert.deepEqual(f.notes,{collect:'verified','coordinator-exit':'verified'});
});
