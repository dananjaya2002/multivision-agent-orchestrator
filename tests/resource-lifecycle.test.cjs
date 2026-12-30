'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const scope=require('../src/tasks/task-scope.cjs'),assignments=require('../src/assignments/assignment-evidence.cjs');
const R=require('../src/lifecycle/resource-lifecycle.cjs');
const now='2026-11-26T02:00:00.000Z',later='2026-11-26T02:01:00.000Z',id='a'.repeat(24),op='b'.repeat(24);
function fixture(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hso-release-test-'));
 const t={id:'abc1234567',projectKey:'test',createdAt:now,state:'running',allowFileEdits:false,taskScope:scope.normalize({implementation:false,testing:false,required_roles:['cto']},false,['cto','security','qa']),specialists:['cto'],delegations:{cto:'done'},reportsRead:{cto:now},assignmentIds:{cto:id},assignmentResults:{},workerReports:{},handoverRequests:[]};
 const output='Architecture findings\nHERDR_ASSIGNMENT_RESULT '+id+': '+JSON.stringify({outcome:'completed',requests:[]});
 t.assignmentResults.cto={assignmentId:id,outcome:'completed',report:assignments.parseReport(output,id,'cto')};
 t.workerReports.cto=path.join(dir,'cto-read-123.txt');fs.writeFileSync(t.workerReports.cto,output);
 const r={name:'owned-cto',paneId:'p1',workspaceId:'w1',phase:'ready',initialized:true,agentStartedAt:now};
 t.assignmentWorkers={cto:{assignmentId:id,name:r.name,paneId:r.paneId,workspaceId:r.workspaceId}};
 return {dir,t,r,output};
}
let root;
// Substitute artifact location and metadata facade in these policy tests.
const reportFile=require.resolve('../src/tasks/report-store.cjs');
require.cache[reportFile]={id:reportFile,filename:reportFile,loaded:true,exports:{directory:()=>root}};
const reportFiles=require.resolve('../src/tasks/report-files.cjs');
require.cache[reportFiles]={id:reportFiles,filename:reportFiles,loaded:true,exports:{directory:()=>root}};
function withFixture(fn){const f=fixture();root=f.dir;try{fn(f);}finally{fs.rmSync(f.dir,{recursive:true,force:true});}}
test('release requires current settled assignment and a ready owned specialist',()=>withFixture(({t,r})=>{
 assert.doesNotThrow(()=>R.eligible(t,'cto',r));
 for(const phase of ['exiting','initializing','exited'])assert.throws(()=>R.eligible(t,'cto',{...r,phase}),/not verified ready/);
 assert.throws(()=>R.eligible(t,'ceo',r),/assigned specialist/);
 t.delegations.cto='working';assert.throws(()=>R.eligible(t,'cto',r),/completed specialist report/);
 t.delegations.cto='done';t.assignmentIds.cto=op;assert.throws(()=>R.eligible(t,'cto',r),/completed specialist report/);
}));
test('required follow-up prevents release even if report was retrieved',()=>withFixture(({t,r})=>{
 t.handoverRequests.push({id:op,sourceRole:'security',targetRole:'cto',status:'accepted',blocking:true});
 assert.throws(()=>R.eligible(t,'cto',r),/unresolved required handover/);
}));
test('archive is a durable copy, tied to the current assignment and immutable name',()=>withFixture(({t,output})=>{
 const report=R.archiveReport(t,'cto',op),receipt={id:op,role:'cto',report};
 assert.equal(R.readArchive(t,receipt),output);assert.match(report.sha256,/^[a-f0-9]{64}$/);
 assert.throws(()=>R.archiveReport(t,'cto',op));
 fs.unlinkSync(t.workerReports.cto);assert.equal(R.readArchive(t,receipt),output);
 fs.appendFileSync(path.join(root,report.file),'tampered');assert.throws(()=>R.readArchive(t,receipt),/integrity mismatch/);
}));
test('stale or misplaced report cannot be archived',()=>withFixture(({t,dir})=>{
 fs.writeFileSync(t.workerReports.cto,'unrelated transcript');assert.throws(()=>R.archiveReport(t,'cto',op),/current assignment/);
 t.workerReports.cto=path.join(dir,'../outside.txt');assert.throws(()=>R.archiveReport(t,'cto',op));
}));
test('capacity cannot be freed by unverified exit or changed worker identity',()=>withFixture(({t,r})=>{
 const receipt={id:op,role:'cto',name:r.name,paneId:r.paneId,workspaceId:r.workspaceId,assignmentId:id,requestedAt:now,status:'prepared',report:R.archiveReport(t,'cto',op)};
 t.lifecycleRequest={action:'release',role:'cto',receiptId:op};t.resourceReleases=[receipt];
 assert.throws(()=>R.finalize(t,r,receipt,later),/not verified/);
 assert.deepEqual(t.specialists,['cto']);
 const exited={...r,phase:'exited',exitRequestedAt:now,exitedAt:later,exitShellPid:42,resumeArchived:true};
 assert.throws(()=>R.finalize(t,{...exited,paneId:'other'},receipt,later));
 const result=R.finalize(t,exited,receipt,later);
 assert.equal(result.status,'verified');assert.equal(result.observed_runtime_ms,60000);assert.equal(result.resume_context_archived,true);
 assert.deepEqual(t.specialists,[]);assert.deepEqual(t.retiredRoles,['cto']);assert.equal(t.lifecycleRequest,undefined);
 assert(assignments.completed(t,'cto'));assert(scope.requiredRoles(t).includes('cto'));
 assert.equal(R.latestReleased(t,'cto'),receipt);assert.equal(R.view(t).memory_bytes,null);
}));
test('legacy tasks preserve original lifecycle contract',()=>withFixture(({t,r})=>{
 delete t.taskScope;assert.throws(()=>R.eligible(t,'cto',r),/owner-scoped/);
}));

test('an old completed assignment cannot authorize release of a newly allocated worker',()=>withFixture(({t,r})=>{
 assert.throws(()=>R.eligible(t,'cto',{...r,paneId:'new-pane'}),/not bound to the current worker/);
 assert.throws(()=>R.eligible(t,'cto',{...r,initializationToken:'new-initialization'}),/not bound to the current worker/);
 delete t.assignmentWorkers;
 assert.throws(()=>R.eligible(t,'cto',r),/fresh assignment/);
}));

test('release accepts the exact attested native creation report but refuses changed text, files or attempt',()=>withFixture(({t,dir})=>{
 const crypto=require('node:crypto'),c=require('../src/common.cjs'),projects=require('../src/project-identity.cjs');
 const folder=require('../src/tasks/folder-checkpoint.cjs'),role='engineer',site=fs.realpathSync.native(fs.mkdirSync(path.join(dir,'site'),{recursive:true}));
 const identity=projects.directory(site),initial=folder.inspect(site),paths=['index.html','script.js','style.css'];
 Object.assign(t,{oneTimeFolder:true,ownerId:c.localOwnerId(),projectKey:'folder-'+t.id,checkoutMode:'plain_folder',
  worktreePath:site,projectIdentity:identity,checkoutIdentity:identity,approvedAt:now,allowFileEdits:true,
  artifactStorage:'private_in_place',plainFolderFiles:paths,gitCheckpoint:initial,assignmentIds:{engineer:id},
  assignmentCheckpoints:{engineer:initial},taskScope:{implementation:true,testing:false,
   opencode_edit:{role,version:'2.5.0',paths,model:'localtrial/qwen3-instruct-4b'}}});
 for(const file of paths)fs.writeFileSync(path.join(site,file),file);
 const snapshot=folder.inspect(site),text='Created all three files.';
 const evidence={taskId:t.id,assignmentId:id,receiptHash:'d'.repeat(64),files:paths.map(path=>({path,beforeHash:null,afterHash:snapshot.manifest[path]}))};
 const captured=assignments.parseCapturedReport(t,role,text,snapshot,{text,evidence});
 assert.equal(captured?.source,'native_file_creation');
 assert(assignments.record(t,role,captured,snapshot,now,evidence));
 const filename=path.join(dir,'engineer-read-124.txt');
 t.workerReports.engineer=filename;fs.writeFileSync(filename,text);
 t.assignmentAttempts=[{id,role,status:'completed',reportSha256:crypto.createHash('sha256').update(text).digest('hex')}];
 const first=R.archiveReport(t,role,op);
 assert.equal(R.readArchive(t,{id:op,role,report:first}),text);
 const reject=()=>assert.throws(()=>R.archiveReport(t,role,'c'.repeat(24)),/current assignment/);
 fs.appendFileSync(filename,'changed');reject();fs.writeFileSync(filename,text);
 fs.appendFileSync(path.join(site,'style.css'),'changed');reject();fs.writeFileSync(path.join(site,'style.css'),'style.css');
 fs.writeFileSync(path.join(site,'extra.txt'),'not approved');reject();fs.unlinkSync(path.join(site,'extra.txt'));
 t.assignmentAttempts[0].id='e'.repeat(24);reject();
}));

function pendingFixture(t,r,output,dir){
 const crypto=require('node:crypto');
 Object.assign(r,{role:'cto',harness:'opencode',opencodeSessionId:'ses_pending_fixture',opencodeV2:{taskId:t.id,shellPid:45,terminalId:'term_original'},tabId:'tab1',phase:'exiting',exitRequestedAt:now});
 Object.assign(t.assignmentWorkers.cto,{harness:'opencode',opencodeSessionId:r.opencodeSessionId});
 const report=R.archiveReport(t,'cto',op);
 t.assignmentAttempts=[{role:'cto',id,status:'completed',reportSha256:crypto.createHash('sha256').update(output).digest('hex')}];
 const receipt={...r,id:op,role:'cto',assignmentId:id,status:'exit_pending',report};
 t.lifecycleRequest={action:'release',role:'cto',receiptId:op};
 t.resourceReleases=[receipt];return receipt;
}
test('same exact pending V2 worker harness transition is wait-only, never release proof',()=>withFixture(({t,r,output,dir})=>{
 const receipt=pendingFixture(t,r,output,dir),live={name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'shell'};
 assert.equal(R.pendingV2Transition(t,r,[live]),true);assert.equal(R.pendingV2Report(t,r),output);
 assert.equal(receipt.status,'exit_pending');assert.deepEqual(t.specialists,['cto']);
 assert.equal(R.pendingV2Transition(t,r,[]),false);
 assert.equal(R.pendingV2Transition(t,r,[{...live,agent:'opencode'}]),false);
 assert.throws(()=>R.pendingV2Transition(t,r,[{...live,pane_id:'other'}]),/identity changed/);
 assert.throws(()=>R.pendingV2Transition(t,r,[live,{...live,name:'foreign'}]),/identity changed/);
 assert.throws(()=>R.pendingV2Transition(t,r,[{...live,agent_session:{kind:'id',source:'herdr:opencode',value:'ses_foreign'}}]),/native session changed/);
 t.cancelRequestedAt=now;assert.equal(R.pendingV2Transition(t,r,[live]),false);delete t.cancelRequestedAt;
 t.background=true;t.deadlineAt='2000-01-01';assert.equal(R.pendingV2Transition(t,r,[live]),false);
 t.background=false;fs.appendFileSync(path.join(dir,receipt.report.file),'tamper');
 assert.throws(()=>R.pendingV2Report(t,r),/integrity mismatch/);
}));
test('pending archive cannot replace the current saved worker report or assignment',()=>withFixture(({t,r,output,dir})=>{
 pendingFixture(t,r,output,dir);
 fs.appendFileSync(t.workerReports.cto,'changed');assert.throws(()=>R.pendingV2Report(t,r),/bound completed assignment/);
 fs.writeFileSync(t.workerReports.cto,output);t.assignmentIds.cto=op;assert.equal(R.pendingV2Release(t,r),null);
}));
test('two fresh original idle shell and terminal samples are required for pending V2 exit',()=>{
 const {verifyPendingV2Exit}=require('../src/reconcile-exited-worker.cjs');
 const r={name:'owned',paneId:'p1',workspaceId:'w1',tabId:'tab1',opencodeV2:{shellPid:45,terminalId:'term_original'}};
 const sample=()=>({roster:[],pane:{pane_id:'p1',workspace_id:'w1',terminal_id:'term_original',tab_id:'tab1'},processInfo:{pane_id:'p1',shell_pid:45,foreground_process_group_id:45,foreground_processes:[{name:'pwsh.exe',pid:45}]}});
 assert.equal(verifyPendingV2Exit(r,sample(),sample()),45);
 const old=sample();assert.throws(()=>verifyPendingV2Exit(r,old,old));
 for(const mutate of [x=>x.roster=[{name:'foreign',pane_id:'p1'}],x=>x.pane.terminal_id='replacement',x=>x.pane.tab_id='other',x=>x.pane.workspace_id='other',x=>x.processInfo.shell_pid=46,x=>x.processInfo.foreground_processes.push({pid:46,name:'opencode.exe'}),x=>x.processInfo.foreground_processes=[]]){
  const next=sample();mutate(next);assert.throws(()=>verifyPendingV2Exit(r,sample(),next));
 }
});
test('runner exits transition polling without issuing any Herdr action on same owned pending mismatch',async()=>{
 const f=fixture();root=f.dir;
 const {t,r,output,dir}=f,c=require('../src/common.cjs'),runner=require('../src/runner.cjs'),sid='offline_pending_owner_fixture_123';
 const session={id:sid,tag:c.sessionTag(sid),tasks:[t],workers:{cto:r}};
 r.name=runner.agentName(session,'cto');t.assignmentWorkers.cto.name=r.name;pendingFixture(t,r,output,dir);
 const original=c.herdr;let calls=0;c.herdr=async()=>{calls++;throw Error('No Herdr call allowed during pending mismatch');};
 try{const live={name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'shell'};assert.equal(await runner.tryRetire(sid,'cto',session,[live],[]),false);assert.equal(await runner.tryRetire(sid,'cto',session,[live],[]),false);assert.equal(calls,0);t.cancelRequestedAt=now;assert.equal(await runner.tryRetire(sid,'cto',session,[live],[]),false);assert.equal(calls,0);}finally{c.herdr=original;fs.rmSync(dir,{recursive:true,force:true});}
});

test('runner verifies actual replacement-free absence and original shell twice, then finalizes one archived release',async()=>{
 const f=fixture();root=f.dir;
 const {t,r,output,dir}=f,c=require('../src/common.cjs'),runner=require('../src/runner.cjs'),layout=require('../src/lifecycle/workspace-lifecycle.cjs'),sid='offline_pending_owner_fixture_456';
 const session={id:sid,tag:c.sessionTag(sid),tasks:[t],workers:{cto:r}};
 r.name=runner.agentName(session,'cto');t.assignmentWorkers.cto.name=r.name;const receipt=pendingFixture(t,r,output,dir);
 const original={herdr:c.herdr,state:c.withState,read:c.readHerdrPane,remember:layout.remember},calls=[];
 c.withState=async fn=>fn({sessions:{[sid]:session}});
 c.herdr=async args=>{calls.push(args);if(args[0]==='agent'&&args[1]==='list')return {result:{agents:[]}};if(args[0]==='pane'&&args[1]==='get')return {result:{pane:{pane_id:r.paneId,workspace_id:r.workspaceId,tab_id:r.tabId,terminal_id:r.opencodeV2.terminalId}}};if(args[0]==='pane'&&args[1]==='process-info')return {result:{process_info:{pane_id:r.paneId,shell_pid:45,foreground_process_group_id:45,foreground_processes:[{pid:45,name:'pwsh.exe'}]}}};throw Error('Unexpected process action');};
 c.readHerdrPane=async()=>'';layout.remember=()=>{};
 try{const transitional={name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'shell'};assert.equal(await runner.tryRetire(sid,'cto',session,[transitional],[]),false);assert.equal(calls.length,0);
  assert.equal(await runner.tryRetire(sid,'cto',session,[],[]),true);assert.equal(r.phase,'exited');assert.equal(r.exitShellPid,45);assert.equal(receipt.status,'exit_pending');assert.equal(calls.filter(a=>a[1]==='process-info').length,2);assert.ok(calls.every(a=>['get','process-info','list'].includes(a[1])));
  const verified=R.finalize(t,r,receipt,later);assert.equal(verified.status,'verified');assert.deepEqual(t.specialists,[]);
 }finally{c.herdr=original.herdr;c.withState=original.state;c.readHerdrPane=original.read;layout.remember=original.remember;fs.rmSync(dir,{recursive:true,force:true});}
});
test('pending release wait is bounded and stops on cancellation/refusal without claiming exit',async()=>{
 const {waitForExit}=require('../src/lifecycle/specialist-lifecycle.cjs');let clock=0,steps=0;
 await assert.rejects(waitForExit(async()=>{steps++;return {exited:false,exitRequested:true}},{timeoutMs:3,intervalMs:1,now:()=>clock,sleep:async n=>{clock+=n;}}),/within the wait limit/);assert.equal(steps,3);
 await assert.rejects(waitForExit(async()=>({exited:false,exitRequested:false})),/not verified/);
});

test('directory verifier receives the exact saved current writer report after that writer exits; tampering and stale checkpoints refuse dispatch',()=>withFixture(({t,output})=>{
 const hash=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
 const before={kind:'directory-work-v1',head:null,branch:null,indexFingerprint:hash('identity'),fingerprint:hash('before'),manifest:{'index.html':hash('old')}};
 const after={...before,fingerprint:hash('after'),manifest:{'index.html':hash('new'),'docs/guide.md':hash('docs')}};
 Object.assign(t,{directoryWork:true,allowFileEdits:true,approvedAt:now,mode:'implementation',evidenceSchema:1,
  taskScope:scope.normalize({implementation:true,testing:true,directory_work:true,testing_optional:true,testing_role:'engineer',required_roles:['cto','engineer']},true,['cto','engineer']),
  directoryCapabilityPlan:{cto:['read','edit'],engineer:['test']},gitCheckpoint:before,engineerHandoff:after,
  assignmentCheckpoints:{cto:before},assignmentAttempts:[{role:'cto',id,status:'completed',reportFile:path.basename(t.workerReports.cto),reportSha256:hash(output)}]});
 t.assignmentResults.cto.finalCheckpoint=after;
 const live=R.directoryReviewHandoff(t,'engineer',after);assert.match(live,/SAVED IMPLEMENTATION HANDOFF VERIFIED/);assert.match(live,/Architecture findings/);
 assert.equal(R.directoryReviewHandoff(t,'cto',after),null);
 const report=R.archiveReport(t,'cto',op),receipt={id:op,role:'cto',assignmentId:id,status:'verified',exitVerifiedAt:later,report};
 t.resourceReleases=[receipt];t.specialists=[];t.retiredRoles=['cto'];fs.unlinkSync(t.workerReports.cto);
 const released=R.directoryReviewHandoff(t,'engineer',after);const data=JSON.parse(released.slice(released.indexOf('{')));
 assert.match(released,/do not query Herdr/);assert.equal(data.checkpoint,after.fingerprint);assert.deepEqual(data.reports[0].changedFiles,['docs/guide.md','index.html']);assert.equal(data.reports[0].released,true);assert.equal(data.reports[0].reportSha256,hash(output));
 assert.throws(()=>R.directoryReviewHandoff(t,'engineer',before),/stale/);
 const altered={...after,fingerprint:hash('changed')};t.engineerHandoff=altered;
 assert.throws(()=>R.directoryReviewHandoff(t,'engineer',altered),/matches the final/);t.engineerHandoff=after;
 receipt.assignmentId='c'.repeat(24);assert.throws(()=>R.directoryReviewHandoff(t,'engineer',after));receipt.assignmentId=id;
 fs.appendFileSync(path.join(root,report.file),'tampered');assert.throws(()=>R.directoryReviewHandoff(t,'engineer',after),/integrity mismatch/);
}));

test('unused replacement startup retains archived assignment without treating its new pane as exited',()=>withFixture(({t,r})=>{
 Object.assign(t,{directoryWork:true,directoryReportPolicy:'coordinator-v1',allowFileEdits:true,
  taskScope:scope.normalize({implementation:true,testing:false,directory_work:true,required_roles:['cto']},true,['cto']),
  directoryCapabilityPlan:{cto:['read','edit']}});
 Object.assign(r,{role:'cto',agentId:'b'.repeat(16),initializationToken:'ready'});
 Object.assign(t.assignmentWorkers.cto,{agentId:r.agentId,initializationToken:r.initializationToken});
 const report=R.archiveReport(t,'cto',op),receipt={...r,id:op,assignmentId:id,status:'verified',exitVerifiedAt:later,report};
 t.resourceReleases=[receipt];
 t.assignmentAttempts=[{id,role:'cto',status:'completed',reportSha256:report.sha256}];
 const next={role:'cto',agentId:r.agentId,name:r.name,paneId:'p2',workspaceId:r.workspaceId,phase:'workspace_created',initialized:false};
 assert.equal(R.unusedReplacementArchive(t,next),receipt);
 assert.equal(next.phase,'workspace_created');
 for(const altered of [{initialized:true},{phase:'started'},{initializationAttemptedAt:now},{agentStartedAt:now},{agentId:'c'.repeat(16)},{paneId:r.paneId}])
  assert.equal(R.unusedReplacementArchive(t,{...next,...altered}),null);
 t.assignmentIds.cto='c'.repeat(24);assert.equal(R.unusedReplacementArchive(t,next),null);t.assignmentIds.cto=id;
 t.delegations.cto='working';assert.equal(R.unusedReplacementArchive(t,next),null);t.delegations.cto='done';
 receipt.status='prepared';assert.equal(R.unusedReplacementArchive(t,next),null);receipt.status='verified';
 fs.appendFileSync(path.join(root,report.file),'tampered');
 assert.throws(()=>R.unusedReplacementArchive(t,next),/integrity mismatch/);
}));

test('ordinary Codex release waits through the exact transient shell label and requires verified foreground exit before finalize',async()=>{
 const f=fixture();root=f.dir;
 const {t,r,output,dir}=f,c=require('../src/common.cjs'),runner=require('../src/runner.cjs'),layout=require('../src/lifecycle/workspace-lifecycle.cjs'),sid='offline_pending_codex_owner_567';
 const session={id:sid,tag:c.sessionTag(sid),tasks:[t],workers:{cto:r}};
 Object.assign(t,{directoryWork:true,directoryReportPolicy:'coordinator-v1',allowFileEdits:true,taskScope:scope.normalize({implementation:true,testing:false,directory_work:true,required_roles:['cto']},true,['cto']),directoryCapabilityPlan:{cto:['read','edit']}});
 Object.assign(r,{name:runner.agentName(session,'cto'),role:'cto',harness:'codex',agentId:'1234567890abcdef',tabId:'tab1',initializationToken:'fixture-ready',codexSessionId:'fixture-native',phase:'exiting',exitRequestedAt:now});
 Object.assign(t.assignmentWorkers.cto,{name:r.name,harness:'codex',initializationToken:r.initializationToken,agentId:r.agentId});
 const report=R.archiveReport(t,'cto',op);
 t.assignmentAttempts=[{role:'cto',id,status:'completed',reportSha256:report.sha256}];
 const receipt={...r,id:op,role:'cto',assignmentId:id,status:'exit_pending',report};
 t.lifecycleRequest={action:'release',role:'cto',receiptId:op};t.resourceReleases=[receipt];
 const original={herdr:c.herdr,state:c.withState,read:c.readHerdrPane,remember:layout.remember},calls=[];
 c.withState=async fn=>fn({sessions:{[sid]:session}});
 let foreground=false,moved=false,roster=[];
 c.herdr=async args=>{calls.push(args);if(args[0]==='agent'&&args[1]==='list')return {result:{agents:roster}};if(args[0]==='pane'&&args[1]==='get')return {result:{pane:{pane_id:r.paneId,workspace_id:moved?'other':r.workspaceId,tab_id:r.tabId,terminal_id:'term-original'}}};if(args[0]==='pane'&&args[1]==='process-info')return {result:{process_info:{pane_id:r.paneId,shell_pid:45,foreground_process_group_id:45,foreground_processes:foreground?[{pid:45,name:'pwsh.exe'}]:[{pid:46,name:'codex.exe'}]}}};throw Error('Unexpected process action');};
 c.readHerdrPane=async()=>'';layout.remember=()=>{};
 try{
  const live={name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'shell'};
  assert.equal(R.pendingCodexReport(t,r),output);
  assert.equal(await runner.tryRetire(sid,'cto',session,[live],[]),false);assert.equal(calls.length,0);
  await assert.rejects(runner.tryRetire(sid,'cto',session,[{...live,pane_id:'other'}],[]),/identity changed/);
  await assert.rejects(runner.tryRetire(sid,'cto',session,[{...live,agent_session:{kind:'id',value:'other'}}],[]),/native session changed/);
  assert.equal(await runner.tryRetire(sid,'cto',session,[],[]),false,'absent registration alone does not prove exit');
  foreground=true;moved=true;assert.equal(await runner.tryRetire(sid,'cto',session,[],[]),false);
  moved=false;roster=[{name:'foreign',pane_id:r.paneId}];assert.equal(await runner.tryRetire(sid,'cto',session,[],[]),false);
  assert.equal(receipt.status,'exit_pending');assert.deepEqual(t.specialists,['cto']);
  roster=[];assert.equal(await runner.tryRetire(sid,'cto',session,[],[]),true);
  assert.equal(r.phase,'exited');assert.equal(r.exitShellPid,45);assert.equal(receipt.status,'exit_pending');
  assert.equal(R.finalize(t,r,receipt,later).status,'verified');assert.deepEqual(t.specialists,[]);
  assert.ok(calls.every(a=>['get','list','process-info'].includes(a[1])));
  const sample=()=>({roster:[],pane:{pane_id:r.paneId,workspace_id:r.workspaceId,tab_id:r.tabId,terminal_id:'term-original'},processInfo:{pane_id:r.paneId,shell_pid:45,foreground_process_group_id:45,foreground_processes:[{pid:45,name:'pwsh.exe'}]}});
  const verify=require('../src/reconcile-exited-worker.cjs').verifyPendingCodexExit;
  assert.equal(verify(r,sample(),sample()),45);
  const oldShape=()=>{const v=sample();delete v.pane.tab_id;delete v.pane.terminal_id;return v;};
  assert.equal(verify(r,oldShape(),oldShape()),45);assert.throws(()=>verify(r,sample(),oldShape()),/terminal identity/);
  const wrong=sample();wrong.pane.terminal_id='different';assert.throws(()=>verify(r,sample(),wrong),/terminal identity/);
  const otherShell=sample();Object.assign(otherShell.processInfo,{shell_pid:46,foreground_process_group_id:46,foreground_processes:[{pid:46,name:'pwsh.exe'}]});assert.throws(()=>verify(r,sample(),otherShell),/shell changed/);
 }finally{c.herdr=original.herdr;c.withState=original.state;c.readHerdrPane=original.read;layout.remember=original.remember;fs.rmSync(dir,{recursive:true,force:true});}
});

test('pending Codex release broker returns verified receipt after transient exact native label without sending exit twice',async()=>{
 const f=fixture();root=f.dir;
 const {t,r,dir}=f,c=require('../src/common.cjs'),runner=require('../src/runner.cjs'),layout=require('../src/lifecycle/workspace-lifecycle.cjs'),broker=require('../src/worker-bridge.cjs'),sid='offline_pending_codex_owner_678';
 const session={id:sid,tag:c.sessionTag(sid),tasks:[t],workers:{cto:r}};
 Object.assign(t,{directoryWork:true,directoryReportPolicy:'coordinator-v1',allowFileEdits:true,taskScope:scope.normalize({implementation:true,testing:false,directory_work:true,required_roles:['cto']},true,['cto']),directoryCapabilityPlan:{cto:['read','edit']}});
 Object.assign(r,{name:runner.agentName(session,'cto'),role:'cto',harness:'codex',agentId:'1234567890abcdef',tabId:'tab1',initializationToken:'fixture-ready',phase:'exiting',exitRequestedAt:now});
 Object.assign(t.assignmentWorkers.cto,{name:r.name,harness:'codex',initializationToken:r.initializationToken,agentId:r.agentId});
 const report=R.archiveReport(t,'cto',op);
 t.assignmentAttempts=[{role:'cto',id,status:'completed',reportSha256:report.sha256}];
 const receipt={...r,id:op,role:'cto',assignmentId:id,status:'exit_pending',report};
 t.lifecycleRequest={action:'release',role:'cto',receiptId:op};t.resourceReleases=[receipt];
 const state={sessions:{[sid]:session}},calls=[];
 const original={herdr:c.herdr,state:c.withState,readState:c.readState,read:c.readHerdrPane,remember:layout.remember,sleep:c.sleep,caller:broker.assertCeoCaller,live:broker.validateLive};
 c.withState=async fn=>fn(state);c.readState=()=>state;broker.assertCeoCaller=()=>({session,task:t});broker.validateLive=async(s,role)=>{assert.equal(role,'ceo');return {live:{agent_status:'working'}};};
 let lists=0,pause=0;
 const live={name:r.name,pane_id:r.paneId,workspace_id:r.workspaceId,agent:'shell'};
 c.herdr=async args=>{calls.push(args);if(args[0]==='agent'&&args[1]==='list')return {result:{agents:++lists<=2?[live]:[]}};if(args[0]==='pane'&&args[1]==='get')return {result:{pane:{pane_id:r.paneId,workspace_id:r.workspaceId,tab_id:r.tabId,terminal_id:'term-original'}}};if(args[0]==='pane'&&args[1]==='process-info')return {result:{process_info:{pane_id:r.paneId,shell_pid:45,foreground_process_group_id:45,foreground_processes:[{pid:45,name:'pwsh.exe'}]}}};throw Error('Unexpected process action');};
 c.readHerdrPane=async()=>'';layout.remember=()=>{};c.sleep=async()=>{pause++;assert.equal(receipt.status,'exit_pending');assert.deepEqual(t.specialists,['cto']);};
 try{
  const result=await R.release(session,t,'cto',['Complete the reserved normal release'],{});
  assert.equal(result.released,true);assert.equal(result.receipt.status,'verified');assert.equal(receipt.status,'verified');
  assert.deepEqual(t.specialists,[]);assert.equal(t.lifecycleRequest,undefined);assert.equal(pause,1);
  assert.equal(calls.filter(a=>a[1]==='process-info').length,2);assert.ok(calls.every(a=>['get','list','process-info'].includes(a[1])));
 }finally{c.herdr=original.herdr;c.withState=original.state;c.readState=original.readState;c.readHerdrPane=original.read;layout.remember=original.remember;c.sleep=original.sleep;broker.assertCeoCaller=original.caller;broker.validateLive=original.live;fs.rmSync(dir,{recursive:true,force:true});}
});
