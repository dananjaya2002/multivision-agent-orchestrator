'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),p=require('node:path'),os=require('node:os');
const work=require('../src/setup/compatibility-codex-native-work.cjs'),tool=require('../src/setup/compatibility-codex-fixed-check.cjs'),ids=require('../src/project-identity.cjs');
const {ROUTINE_SCOPE}=require('../src/setup/compatibility-codex-binding.cjs');
const batchId='da1ef0aa01',ownerId='a'.repeat(64),model='gpt-6-luna',fingerprint='b'.repeat(64),nativeId='1234abcd-5678-4abc-a123-000000000004';
const msg=(role,text,phase)=>({type:'response_item',payload:{type:'message',role,phase,content:[{text}]}});
const opCall=(type,payload)=>({type:'response_item',payload:{type,...payload}});
const event=(type,payload)=>({type:'event_msg',payload:{type,...payload}});
const patch='*** Begin Patch\n*** Update File: probe.txt\n@@\n-Feature status: draft\n+Feature status: ready\n*** End Patch';
function copy(t){
 const parent=fs.realpathSync.native(fs.mkdtempSync(p.join(os.tmpdir(),'mv-codex-native-work-test-')));
 t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const base=p.join(parent,'mv-managed-ceo-'+'e'.repeat(24));fs.mkdirSync(base);
 const c=p.join(base,'ceo');fs.mkdirSync(c);return {base,c};
}
function mock(t,{invalidEdit=false,workingEditor=false,foreignPane=false,blockEdit=false,extraEffectiveTool=false,noQaNative=false,wrongQaMarker=false,inlineQaMarker=false,lateEdit=false,interruptedEdit=false,neverDeliveredEdit=false,pendingEdit=false,ambiguousEdit=false,wrongInit=0,lateInit=false,missingInit=false,ambiguousInit=false,noNativeId=false,ambiguousCandidates=false}={}){
 const {base,c}=copy(t),panes=new Map(),agents=new Map(),rows=new Map(),started=[],ownerActions=[],launched=new Map(),assignments=[],initPrompts=[];
 let tick=Date.parse('2026-12-23T16:00:00Z'),idx=10,alive=true,delayed;
 const ceo={name:'owned-ceo',workspaceId:'group-1',paneId:'ceo-pane',allocationTerminalId:'ceo-terminal',harness:'codex',model,checkoutIdentity:ids.directory(c)};
 const response=result=>({result}),asLive=(pane,name,status='done')=>({...pane,name,agent:'codex',interactive_ready:true,agent_status:status});
 const first={workspace_id:'group-1',pane_id:'ceo-pane',terminal_id:'ceo-terminal',cwd:c};
 panes.set(first.pane_id,{...first,agent:'codex'});agents.set(ceo.name,asLive(first,ceo.name));
 function native(argv){
  const [a,b,i]=argv;
  if(a==='agent'&&b==='list')return response({agents:[...agents.values()]});
  if(a==='tab'&&b==='create'){
   const cwd=argv[argv.indexOf('--cwd')+1],pane_id='pane'+(++idx),created={pane_id,terminal_id:'term'+idx,workspace_id:'group-1',cwd};
   panes.set(pane_id,created);
   return response({root_pane:foreignPane?{...created,workspace_id:'wrong'}:created});
  }
  if(a==='pane'&&b==='get')return response({pane:panes.get(i)});
  if(a==='pane'&&b==='process-info'){
   const id=argv[3],shell_pid=200+Number(id.slice(4));return response({process_info:{pane_id:id,shell_pid,
    foreground_process_group_id:shell_pid,foreground_processes:[{pid:shell_pid,name:'pwsh.exe'}]}});
  }
  if(a==='agent'&&b==='start'){
   const pane=panes.get(argv[argv.indexOf('--pane')+1]),edit=p.basename(pane.cwd)==='batch-editor';
   assert.equal(argv[argv.indexOf('--model')+1],model);
   assert.equal(argv[argv.indexOf('--sandbox')+1],edit?'workspace-write':'read-only');
   assert.ok(!argv.some(v=>typeof v==='string'&&/approval_policy|trust_level|default_tools_approval_mode/.test(v)));
   assert.deepEqual(argv.filter(v=>v.includes('.approval_mode=')),edit?[]:['mcp_servers.mvcheck.tools.check_ready_fixture.approval_mode="approve"']);
   pane.agent='codex';agents.set(i,asLive(pane,i,edit&&blockEdit?'blocked':'done'));started.push(edit?'edit':'test');
   launched.set(i,argv);return response({agent:agents.get(i)});
  }
  if(a==='agent'&&b==='prompt'){
   const prompt=argv[3],rec=agents.get(i),pane=panes.get(rec.pane_id);
   assert.ok(ready(rec));
   if(prompt==='/exit'){
    ownerActions.push(i+':exit');
    if(workingEditor&&p.basename(pane.cwd)==='batch-editor')return response({agent:rec});
    agents.delete(i);delete pane.agent;return response({});
   }
   if(prompt.startsWith('Initialization only')){
    const token=prompt.split('\n').at(-1);
    const edit=p.basename(pane.cwd)==='batch-editor',attempt=initPrompts.filter(x=>x.op===(edit?'edit':'test')).length+1;
    initPrompts.push({op:edit?'edit':'test',token});
    if(!noNativeId)rec.agent_session={kind:'id',value:nativeId};
    if(!rows.has(i))rows.set(i,[{type:'session_meta',payload:{id:nativeId,cwd:rec.cwd}}]);
    const turn='init-'+i+'-'+attempt,append=()=>rows.get(i).push(
     {...event('task_started',{turn_id:turn}),timestamp:new Date(tick).toISOString()},
     {type:'turn_context',payload:{turn_id:turn,cwd:rec.cwd,model}},msg('user',prompt),
     msg('assistant',edit&&attempt<=wrongInit?token+'1':token,'final_answer'),
     event('task_complete',{turn_id:turn}));
    if(edit&&missingInit)return response({agent:rec});
    if(edit&&lateInit&&attempt===1){delayed={at:tick+2400,run:append};throw Error('Initialization prompt response errored before delivery');}
    append();
    if(edit&&ambiguousInit)rows.get(i).push(event('task_started',{turn_id:'foreign-turn'}),msg('user','different prompt'));
    return response({agent:rec});
   }
   const id=/CURRENT ASSIGNMENT ID: ([a-f0-9]{24})\./.exec(prompt)[1],turn='turn-'+i,
    common=[{...event('task_started',{turn_id:turn}),timestamp:new Date(tick).toISOString()},
     {type:'turn_context',payload:{turn_id:turn,cwd:rec.cwd,model}},msg('user',prompt)];
   let actual,called,done,output,catalog=[];
   const edit=p.basename(pane.cwd)==='batch-editor';
   assignments.push(edit?'edit':'test');
   if(edit&&neverDeliveredEdit)throw Error('Native prompt request errored without transcript evidence');
   if(edit&&pendingEdit){
    rows.get(i).push(...common);rec.agent_status='working';return response({agent:rec});
   }
   if(edit&&(interruptedEdit||ambiguousEdit)){
    rows.get(i).push(...common,event('turn_aborted',{turn_id:turn,reason:'interrupted'}));
    if(ambiguousEdit)rows.get(i).push(event('task_started',{turn_id:'another-turn'}),msg('user','another prompt'));
    return response({agent:rec});
   }
   if(edit){
    if(!invalidEdit&&!lateEdit)fs.writeFileSync(p.join(rec.cwd,'probe.txt'),tool.READY);
    actual='EDIT: ready';
    called=opCall('custom_tool_call',{name:'apply_patch',call_id:'call-edit',input:patch});
    done=event('item_completed',{turn_id:turn,item:{type:'FileChange',id:'call-edit',status:invalidEdit?'failed':'completed',
     changes:{[p.join(rec.cwd,'probe.txt')]:{type:'update',move_path:null,unified_diff:'@@ -1 +1 @@\n-Feature status: draft\n+Feature status: ready\n'}}}});
    output=opCall('custom_tool_call_output',{call_id:'call-edit',output:'tool output'});
   }else{
    const args=launched.get(i).find(x=>x.startsWith('mcp_servers.mvcheck.args='));
    const [,base,secret,assignmentId,cwd]=JSON.parse(args.slice(args.indexOf('=')+1));
    const handler=tool.makeHandler({base,token:secret,assignmentId,cwd},{now:()=>tick});
    assert.deepEqual(handler({jsonrpc:'2.0',id:3,method:'tools/list'}).result.tools.map(x=>x.name),[tool.toolName]);
    assert.equal(handler({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'another_tool',arguments:{}}}).error.code,-32602);
    const result=handler({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:tool.toolName,arguments:{}}}).result;
    const shown=wrongQaMarker?'WRONG':result.content[0].text.split('\n')[1];
    actual=inlineQaMarker?'The fixed check returned '+String.fromCharCode(96)+shown+String.fromCharCode(96)+'.':'A short native check report.\n\nCHECK: '+shown;
    catalog=[opCall('custom_tool_call',{name:'exec',call_id:'catalog-fixed',input:'const xs = ALL_TOOLS.filter(x => /mvcheck.*check_ready_fixture|check_ready_fixture/.test(x.name + " " + x.description));\ntext(xs);\n'}),
     opCall('custom_tool_call_output',{call_id:'catalog-fixed',output:'[fixed synthetic tool metadata]'})];
    called=opCall('custom_tool_call',{name:'exec',call_id:'call-test',input:'const r = await tools.mcp__mvcheck__check_ready_fixture({});\ntext(r);\n'});
    done=event('item_completed',{turn_id:turn,item:{type:'McpToolCall',id:'call-test',status:'completed',server:'mvcheck',tool:'check_ready_fixture'}});
    output=opCall('custom_tool_call_output',{call_id:'call-test',output:JSON.stringify(result)});
   }
   const complete=()=>rows.get(i).push(...common,...catalog,called,...(noQaNative&&catalog.length?[]:[done]),output,msg('assistant',actual+'\n'+work.footer(id),'final_answer'),event('task_complete',{turn_id:turn}));
   if(edit&&lateEdit){
    // Real-world failure: Herdr returned an error, then the queued dispatch
    // appeared in the native transcript seconds later. The old idle state
    // is intentionally left visible until the delayed native completion.
    delayed={at:tick+2400,run:()=>{fs.writeFileSync(p.join(rec.cwd,'probe.txt'),tool.READY);complete();}};
    throw Error('Native prompt response errored before queued dispatch');
   }
   complete();return response({agent:rec});
  }
  throw Error('Unapproved command '+argv.slice(0,2));
 }
 const ready=a=>['idle','done'].includes(a.agent_status)&&a.interactive_ready;
 const transport=work.create({base,ownerId,batchId,routineScope:ROUTINE_SCOPE,selection:{runtime:'codex',model,fingerprint},coordinator:ceo,
  verifyEndpoint:async()=>alive,h:async args=>native(args),fixtureCurrent:()=>true,
  home:base,now:()=>tick,delay:async ms=>{tick+=ms;if(delayed&&tick>=delayed.at){const d=delayed;delayed=null;d.run();}},
  selectMcp:(cwd,args,requested)=>require('../src/runtimes/codex-cli.cjs').verifiedMcpSelection(cwd,requested,args,async(_cwd,{launchFlags})=>{
    const qa=p.basename(cwd)==='batch-fixed-qa';assert.deepEqual(requested,qa?{mvcheck:true}:{});
    if(qa)assert.ok(launchFlags.includes('mcp_servers.mvcheck.tools.check_ready_fixture.approval_mode="approve"'));
    return [{name:'inherited',enabled:extraEffectiveTool||!launchFlags.includes('mcp_servers.inherited.enabled=false')},
     ...(qa?[{name:'mvcheck',enabled:true}]:[])];
  }),
  recentIds:()=>ambiguousCandidates?[nativeId,'00000000-0000-0000-0000-000000000000']:[nativeId],
  transcriptRows:b=>{const result=rows.get(b.name)||[];return ambiguousCandidates&&b.codexSessionId!==nativeId&&result.length?[{...result[0],payload:{...result[0].payload,id:b.codexSessionId}},...result.slice(1)]:result;}});
 return {transport,started,ownerActions,assignments,initPrompts,stopEndpoint:()=>{alive=false;}};
}
test('one verified shared Herdr group runs exact Editor and QA assignments serially, posting neither shell work nor native approvals',async t=>{
 const {transport,started,ownerActions}=mock(t);
 const edit=await transport.run('edit');assert.equal(edit.status,'passed',JSON.stringify({edit,started,ownerActions}));
 assert.equal((await transport.run('test')).code,'verified_native_fixed_check');
 assert.deepEqual(started,['edit','test']);
 assert.deepEqual(ownerActions,['mvc'+batchId+'e:exit','mvc'+batchId+'q:exit']);
 assert.equal(transport.owned.length,2);
});
test('a failed Herdr prompt response waits for delayed native edit evidence without exiting or dispatching twice',async t=>{
 const m=mock(t,{lateEdit:true});
 const edit=await m.transport.run('edit');
 assert.equal(edit.code,'verified_native_edit');
 assert.deepEqual(m.assignments,['edit']);
 assert.equal(m.transport.requiresCleanupReview(),false);
 assert.deepEqual(m.ownerActions,['mvc'+batchId+'e:exit']);
 assert.equal((await m.transport.run('test')).code,'verified_native_fixed_check');
});
test('an exact interrupted edit is reported without a retry or inferred pass',async t=>{
 const m=mock(t,{interruptedEdit:true});
 const edit=await m.transport.run('edit');
 assert.deepEqual(edit,{status:'blocked',code:'native_turn_interrupted'});
 assert.deepEqual(m.assignments,['edit']);
 assert.deepEqual(m.ownerActions,['mvc'+batchId+'e:exit']);
 assert.equal((await m.transport.run('test')).code,'verified_native_fixed_check');
});
test('pending, undelivered or ambiguous assignments are never exited or followed by QA on the old idle snapshot',async t=>{
 for(const options of [{neverDeliveredEdit:true},{pendingEdit:true},{ambiguousEdit:true}]){
  const m=mock(t,options),edit=await m.transport.run('edit');
  assert.equal(edit.code,'generation_blocked');
  assert.deepEqual(m.assignments,['edit']);
  assert.deepEqual(m.ownerActions,[]);
  assert.equal(m.transport.requiresCleanupReview(),true);
  assert.equal((await m.transport.run('test')).status,'blocked');
  assert.deepEqual(m.started,['edit']);
 }
});
test('QA can verify its independent fixture after a failed editor only if editor exit was verified',async t=>{
 const failed=mock(t,{invalidEdit:true});assert.equal((await failed.transport.run('edit')).status,'blocked');
 const qa=await failed.transport.run('test');assert.equal(qa.status,'passed',JSON.stringify({qa,started:failed.started,ownerActions:failed.ownerActions}));
 const occupied=mock(t,{workingEditor:true});assert.equal((await occupied.transport.run('edit')).status,'blocked');
 assert.equal((await occupied.transport.run('test')).status,'blocked');
 assert.deepEqual(occupied.started,['edit']);
});
test('a mismatched effective MCP inventory never launches fixed QA',async t=>{
 const mismatch=mock(t,{extraEffectiveTool:true});
 assert.notEqual((await mismatch.transport.run('test')).status,'passed');
 assert.deepEqual(mismatch.started,[]);
});

test('a foreign pane or native owner prompt is not auto-approved or scored',async t=>{
 const foreign=mock(t,{foreignPane:true});assert.equal((await foreign.transport.run('edit')).code,'native_pane_identity_mismatch');
 assert.deepEqual(foreign.started,[]);
 const blocked=mock(t,{blockEdit:true});assert.equal((await blocked.transport.run('edit')).code,'native_owner_action');
 assert.deepEqual(blocked.ownerActions,[]);
 assert.equal((await blocked.transport.run('test')).status,'blocked');
 assert.deepEqual(blocked.started,['edit']);
});

test('fixed Codex QA answers only one exact zero-argument call after arming and returns no value if identity changes',t=>{
 const {base}=copy(t),cwd=p.join(base,'batch-fixed-qa');fs.mkdirSync(cwd);
 fs.writeFileSync(p.join(cwd,'probe.txt'),tool.READY);
 const input={base,cwd,token:'f'.repeat(32),assignmentId:'e'.repeat(24)},when=Date.now();
 const rec={codexSessionId:nativeId,name:'qa-owned',paneId:'qa-pane',workspaceId:'same-team',model};
 const handler=tool.makeHandler(input,{now:()=>when});
 const call=args=>handler({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:tool.toolName,arguments:args}});
 assert.ok(call({}).error);
 const prepared=tool.prepare(input);
 assert.equal(prepared.launchArgs.some(x=>x.includes('.approval_mode=')),false);
 const grant=tool.arm(input,rec,prepared.baseline,when);
 for(const args of [null,[],{path:'outside'}])assert.ok(call(args).error);
 const result=call({}).result;assert.ok(result.content[0].text.startsWith('PASS: synthetic feature is ready\nMV-QA-'));
 assert.ok(call({}).error);assert.equal(tool.readReceipt(input,grant).text,result.content[0].text);
 fs.writeFileSync(p.join(cwd,'unexpected.txt'),'unexpected');
 assert.equal(tool.readReceipt(input,grant),null);
});

test('the synthetic Editor and Fixed QA recommend only their exact tool syntax, with optional discovery',()=>{
 const id='e'.repeat(24),edit=work.instructions('edit',batchId,id),qa=work.instructions('test',batchId,id);
 assert.ok(edit.includes('text(await tools.apply_patch('+JSON.stringify(patch)+'));'));
 assert.ok(edit.includes('const t = ALL_TOOLS.find(x => x.name === "apply_patch"); text(t ? t.name : "not found");'));
 assert.ok(edit.includes('Skip discovery if apply_patch is already available.'));
 assert.doesNotMatch(qa,/tools\.apply_patch/);
 assert.ok(qa.includes('text(await tools.mcp__mvcheck__check_ready_fixture({}));'));
 assert.ok(qa.includes('Skip discovery if available.'));
});

test('fixed QA refuses correct fixture output without native completion or with a different report marker',async t=>{
 for(const options of [{noQaNative:true},{wrongQaMarker:true}]){
  const m=mock(t,options);const r=await m.transport.run('test');
  assert.equal(r.status,'blocked');assert.equal(r.code,'native_fixed_receipt_missing');
 }
});

test('fixed QA accepts an exact inline marker only after one native check and paired sidecar',async t=>{
 const fixture=mock(t,{inlineQaMarker:true});assert.equal((await fixture.transport.run('test')).code,'verified_native_fixed_check');
});

// Windows may expose the volume only after opening the file. Keep the receipt's
// path-stat identity even though both verified handles expose the real volume.
test('fixed Codex reader accepts the verified Windows zero-device case without changing receipt identity',{skip:process.platform!=='win32'},t=>{
 const {c}=copy(t),file=p.join(c,'probe.txt');
 fs.writeFileSync(file,tool.READY);
 const lstat=fs.lstatSync,fstat=fs.fstatSync,inode=lstat(file,{bigint:true}).ino;
 let pathDevice=0n;
 t.mock.method(fs,'lstatSync',(target,options)=>{
  const info=lstat(target,options);
  if(target===file&&options?.bigint===true)info.dev=pathDevice;
  return info;
 });
 t.mock.method(fs,'fstatSync',(descriptor,options)=>{
  const info=fstat(descriptor,options);
  if(options?.bigint===true&&info.ino===inode)info.dev=3864104718n;
  return info;
 });
 const read=tool.regular(file,80);
 assert.ok(read.bytes.equals(tool.READY));
 assert.deepEqual(read.identity,['0',String(inode)]);
 pathDevice=3864104717n;
 assert.equal(tool.regular(file,80),null,'Different reported real volumes must still fail');
});

test('a completed initialization acknowledgement typo retries once with a fresh token, without repeating the assignment',async t=>{
 const m=mock(t,{wrongInit:1});
 assert.equal((await m.transport.run('edit')).code,'verified_native_edit');
 assert.deepEqual(m.assignments,['edit']);
 assert.equal(m.initPrompts.length,2);
 assert.notEqual(m.initPrompts[0].token,m.initPrompts[1].token);
 assert.equal(m.transport.requiresCleanupReview(),false);
 assert.equal((await m.transport.run('test')).code,'verified_native_fixed_check');
});
test('two wrong initialization acknowledgements retire only the verified settled editor and allow independent QA',async t=>{
 const m=mock(t,{wrongInit:2});
 assert.deepEqual(await m.transport.run('edit'),{status:'blocked',code:'native_initialization_mismatch'});
 assert.deepEqual(m.assignments,[]);
 assert.equal(m.initPrompts.length,2);
 assert.deepEqual(m.ownerActions,['mvc'+batchId+'e:exit']);
 assert.equal(m.transport.requiresCleanupReview(),false);
 assert.equal((await m.transport.run('test')).code,'verified_native_fixed_check');
});
test('a late initialization arrival is observed without duplicate dispatch',async t=>{
 const m=mock(t,{lateInit:true});
 assert.equal((await m.transport.run('edit')).code,'verified_native_edit');
 assert.equal(m.initPrompts.length,1);
 assert.deepEqual(m.assignments,['edit']);
});
test('absent or ambiguous initialization is not retried or retired from an old idle snapshot',async t=>{
 for(const options of [{missingInit:true},{ambiguousInit:true}]){
  const m=mock(t,options);
  assert.deepEqual(await m.transport.run('edit'),{status:'blocked',code:'native_initialization_unverified'});
  assert.equal(m.initPrompts.length,1);
  assert.deepEqual(m.assignments,[]);
  assert.deepEqual(m.ownerActions,[]);
  assert.equal(m.transport.requiresCleanupReview(),true);
  assert.deepEqual(await m.transport.run('test'),{status:'blocked',code:'native_previous_worker_unverified'});
 }
});

test('initialization proof is pinned to the exact fresh turn, runtime and directory and never accepts native tool use',t=>{
 const {c}=copy(t),observed=require('../src/evidence/managed-codex-work-evidence.cjs');
 const token='ROLE_READY_123456789abc',prompt='Initialization only. Do not use tools. Reply with exactly this token, without punctuation:\n'+token;
 const sent=Date.parse('2026-12-23T16:00:00Z'),turn='exact-init',ctx={sessionId:nativeId,cwd:c,model,prompt,token,sent};
 const rows=[{type:'session_meta',payload:{id:nativeId,cwd:c}},
  {...event('task_started',{turn_id:turn}),timestamp:new Date(sent).toISOString()},
  {type:'turn_context',payload:{turn_id:turn,cwd:c,model}},msg('user',prompt),
  msg('assistant',token,'final_answer'),event('task_complete',{turn_id:turn})];
 const verify=(r=rows,x=ctx)=>observed.initializationTurn(r,x);
 assert.equal(verify(),'confirmed');
 assert.equal(verify(rows.slice(0,-1)),'pending');
 assert.equal(verify(rows.filter((_,i)=>i!==4)),'mismatch');
 assert.equal(verify([...rows.slice(0,-1),event('turn_aborted',{turn_id:turn})]),'interrupted');
 assert.equal(verify([...rows.slice(0,4),msg('assistant',token+'1','final_answer'),rows[5]]),'mismatch');
 for(const bad of [{...ctx,model:'wrong-model'},{...ctx,cwd:p.dirname(c)},{...ctx,sent:sent+1},{...ctx,sessionId:'00000000-0000-0000-0000-000000000000'}])assert.equal(verify(rows,bad),null);
 assert.equal(verify([...rows.slice(0,4),opCall('custom_tool_call',{name:'apply_patch',input:patch}),...rows.slice(4)]),null);
 assert.equal(verify([...rows,event('task_started',{turn_id:'foreign_turn'})]),null);
 assert.equal(verify([...rows,rows[3]]),null);
 assert.equal(verify([...rows.slice(0,-1),event('task_complete',{turn_id:'foreign'})]),null);
});

test('late native session id publication uses only one exact fresh transcript candidate',async t=>{
 const m=mock(t,{noNativeId:true,wrongInit:1});
 assert.equal((await m.transport.run('edit')).code,'verified_native_edit');
 assert.equal(m.initPrompts.length,2);
 const ambiguous=mock(t,{noNativeId:true,ambiguousCandidates:true});
 assert.equal((await ambiguous.transport.run('edit')).code,'native_initialization_unverified');
 assert.equal(ambiguous.initPrompts.length,1);
 assert.deepEqual(ambiguous.assignments,[]);
 assert.deepEqual(ambiguous.ownerActions,[]);
});
