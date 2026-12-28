'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),os=require('node:os'),p=require('node:path'),fs=require('node:fs');
const sha=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
const mod=require('../src/setup/managed-opencode-rehearsal.cjs'),workerProof=require('../src/setup/managed-opencode-work-proof.cjs');
const model='localtrial/qwen3-instruct-4b';
test('managed OpenCode remains unavailable and cannot launch; direct capabilities are separate',async()=>{
 const spawnProcess=()=>assert.fail('Unavailable diagnostics must not launch'),readProfile=()=>assert.fail('Do not read isolated profile for disabled diagnostics');
 for(const [operation,message] of [['read',/exact worker report and cleanup/],['edit',/native Git checkout/],['test',/assignment-bound/],['qa',/assignment-bound/]]){
  assert.equal(mod.supports(operation,model),false);
  assert.match(mod.unavailableReason(operation,model),message);
  const res=await mod.runDashboardProbe({operation,model,data:os.tmpdir(),platform:'win32',spawnProcess,readProfile});assert.equal(res.result,'failed');assert.match(res.reason,message);
 }
 assert.equal(mod.supports('read','other/qwen'),false);
});
test('an unsuccessful stop request cannot substitute for verification of exact endpoint shutdown',async()=>{
 const endpoint='test-named-socket';
 const owned=s=>s.split('\n').includes('socket: '+endpoint);
 const running='status: running\nsocket: '+endpoint,stopped='status: not running\nsocket: '+endpoint;
 const waitForStop=(status,owns)=>require('../src/setup/ceo-rehearsal.cjs').waitForOwnedStop(status,owns,async()=>{});
 let calls=0,polls=0;
 const stop=()=>{calls++;throw Error('Stop command exit 1');};
 await mod.verifyOwnedShutdown(()=>++polls<3?running:stopped,owned,stop,waitForStop);
 assert.equal(calls,1);
 calls=0;await assert.rejects(mod.verifyOwnedShutdown(()=>running,owned,stop,waitForStop),/cleanup was not verified/i);
 assert.equal(calls,1);
 calls=0;polls=0;await assert.rejects(mod.verifyOwnedShutdown(()=>++polls===1?running:'status: not running\nsocket: another',owned,stop,waitForStop),/endpoint changed/i);
 assert.equal(calls,1);
 calls=0;await mod.verifyOwnedShutdown(()=>stopped,owned,stop,waitForStop);
 assert.equal(calls,0);
});
test('approved Codex installation aliases resolve to the exact canonical native executable',()=>{
 const alias=p.join(os.tmpdir(),'App alias','codex.exe'),native=p.join(os.tmpdir(),'Official install','codex.exe');
 const regular={isFile:()=>true,isSymbolicLink:()=>false};
 const args={lookup:()=>alias,realpath:file=>{assert.equal(file,alias);return native;},lstat:file=>{assert.equal(file,native);return regular;}};
 assert.equal(mod.resolveCoordinator(args),native);
 assert.equal(mod.resolveCoordinator({...args,lookup:()=>p.join(os.tmpdir(),'codex.cmd')}),null);
 assert.equal(mod.resolveCoordinator({...args,realpath:()=>p.join(os.tmpdir(),'unapproved.exe')}),null);
 assert.equal(mod.resolveCoordinator({...args,lstat:()=>({...regular,isSymbolicLink:()=>true})}),null);
});
test('named rehearsal only recognizes its unique normalized Herdr endpoint',()=>{
 const label='mv-oc-work-acde';
 const endpoint='socket: C:/Users/Somewhere/herdr/sessions/'+label+'/herdr.sock';
 assert.ok(mod.ownerSocket(endpoint+'\nstatus: running',label));
 assert.equal(mod.ownerSocket(endpoint,label+'x'),null);
 assert.equal(mod.ownerSocket(endpoint+'\n'+endpoint,label),null);
 assert.equal(mod.ownerSocket('socket: C:/Users/Somewhere/herdr/herdr.sock',label),null);
});
function workspace(t,operation){
 const root=fs.mkdtempSync(p.join(os.tmpdir(),'managed-opencode-proof-'));t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
 const role=workerProof.roleFor(operation),edit=operation==='edit',id='a'.repeat(24),taskId='e'.repeat(10),sessionId='test-managed-opencode',marker='TEST-MARKER',before=edit?'before\n':marker+'\n',after=marker+'\n';
 fs.writeFileSync(p.join(root,workerProof.file),after);
 if(edit)fs.writeFileSync(p.join(root,'.git'),'mock');
 const identity={path:root},nativeSession='ses_fixture_e2e',attemptText='FIXTURE: '+marker+'\nHERDR_ASSIGNMENT_RESULT '+id+':'+JSON.stringify({outcome:'completed',requests:[]}),reportPath='saved';
 const worker={harness:'opencode',model,phase:'exited',checkoutIdentity:identity,opencodeSessionId:nativeSession,exitShellPid:17,opencodeV2:{shellPid:17,taskId}};
 const ceo={harness:'codex',model:'test-coordinator',checkoutIdentity:identity,brokerMcp:{taskId,digest:'owned'}};
 const checkpoint={verified:true},native={taskId,assignmentId:id,path:workerProof.file,receiptHash:'0'.repeat(64),beforeHash:sha(before),afterHash:sha(after)};
 const task={state:'reported',id:taskId,projectKey:workerProof.projectKey,ownerId:'owner',projectIdentity:identity,checkoutIdentity:identity,
  ceoDispatched:true,ceoBrokerClaim:'owned',allowFileEdits:edit,engineerHandoff:checkpoint,assignmentCheckpoints:{[role]:checkpoint},workerReports:{[role]:reportPath},
  assignmentIds:{[role]:id},assignmentWorkers:{[role]:{harness:'opencode',assignmentId:id,promptHash:'0'.repeat(64),opencodeSessionId:nativeSession,dispatchedNotBefore:1}},
  assignmentResults:{[role]:{assignmentId:id,outcome:'completed',[edit?'nativeEditEvidence':'nativeReadEvidence']:native}},
  assignmentAttempts:[{id,role,status:'completed',reportSha256:sha(attemptText)}],
  resourceReleases:[{status:'verified',role,assignmentId:id,opencodeSessionId:nativeSession,exitVerifiedAt:'now'}]};
 const session={id:sessionId,ownerId:'owner',projectIdentity:identity,tasks:[task],workers:{[role]:worker},ceo};
 const deps={identity:{equal:(x,y)=>x===y,samePath:(x,y)=>x===y},resources:{sameWorker:()=>true,readArchive:()=>attemptText},
  resolve:x=>x.checkoutIdentity,inspect:()=>checkpoint,scope:{nativeEditCompatible:()=>true,sameCheckout:(a,b)=>a===b,nativeV2Read:()=>({path:workerProof.file})},evidence:{completed:()=>true,parseReport:require('../src/assignments/assignment-evidence.cjs').parseReport},
  store:{readWorker:()=>attemptText,readFinal:()=> 'real archived final'},ceoProof:()=>true};
 return {config:{operation,model,coordinator:ceo.model,session,task,workspace:root,ownerId:'owner',sessionId,marker,before,after,deps},worker,task,native,root,role};
}
for(const operation of ['read','edit']){
 test('managed '+operation+' requires exact session, native evidence, report, fixture, and release together',async t=>{
  const {config,worker,task,native,root}=workspace(t,operation);
  assert.equal(await workerProof.verify(config),true);
  const capture=config.deps.store.readWorker();
  const expected=task.assignmentAttempts[0].reportSha256;
  for(const text of [capture.split('\n')[1],capture.replace(/^FIXTURE: .+/,'FIXTURE: INCORRECT'),capture+'\nCommentary']){
   task.assignmentAttempts[0].reportSha256=sha(text);
   assert.equal(await workerProof.verify({...config,deps:{...config.deps,resources:{...config.deps.resources,readArchive:()=>text},
    store:{...config.deps.store,readWorker:()=>text}}}),false);
  }
  task.assignmentAttempts[0].reportSha256=expected;
  const phase=worker.phase;worker.phase='ready';assert.equal(await workerProof.verify(config),false);worker.phase=phase;
  const session=task.resourceReleases[0].opencodeSessionId;task.resourceReleases[0].opencodeSessionId='ses_wrong_identity';assert.equal(await workerProof.verify(config),false);task.resourceReleases[0].opencodeSessionId=session;
  assert.equal(await workerProof.verify({...config,sessionId:'elsewhere'}),false);
  assert.equal(await workerProof.verify({...config,deps:{...config.deps,ceoProof:()=>false}}),false);
  const hash=native.receiptHash;native.receiptHash='missing';assert.equal(await workerProof.verify(config),false);native.receiptHash=hash;
  task.assignmentAttempts.push({...task.assignmentAttempts[0]});assert.equal(await workerProof.verify(config),false);task.assignmentAttempts.pop();
  fs.writeFileSync(p.join(root,'unexpected.txt'),'extra');assert.equal(await workerProof.verify(config),false);
 });
}
test('Codex coordinator marker must be a native final response in the exact task turn',t=>{
 const root=fs.mkdtempSync(p.join(os.tmpdir(),'managed-opencode-ceo-'));t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
 const file=p.join(root,'record.jsonl'),turn='turn-id',task='01234abcde',marker='MV-TEST';
 const record=(type,payload)=>({type,payload});
 const event=(type,fields)=>record('event_msg',{type,...fields});
 const msg=(role,value,phase)=>record('response_item',{type:'message',role,phase,content:[{text:value}]});
 const rows=[event('task_started',{turn_id:turn}),msg('user','TASK ID: '+task+'\nHERDR CEO TURN ID: '+'a'.repeat(24)),msg('assistant','FIXTURE: '+marker,'final_answer'),event('task_complete',{turn_id:turn})];
 const verify=(items=rows)=>{fs.writeFileSync(file,items.map(JSON.stringify).join('\n'));return workerProof.capturedCeo(file,task,marker);};
 assert.equal(verify(),true);
 assert.equal(verify([rows[0],rows[1],rows[3]]),false);
 assert.equal(verify([rows[0],rows[1],event('command_execution',{}),rows[2],rows[3]]),false);
 assert.equal(verify([rows[0],rows[1],event('mcp_tool_call_end',{invocation:{server:'external',tool:'read'}}),rows[2],rows[3]]),false);
 assert.equal(verify([rows[0],rows[1],rows[2],event('task_complete',{turn_id:'another'})]),false);
});
