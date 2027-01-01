'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const temp=fs.realpathSync.native(os.tmpdir()),root=fs.realpathSync.native(fs.mkdtempSync(path.join(temp,'mv-workflow-native-')));
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(root,'data');process.env.HSO_CONFIG=path.join(root,'organization.json');process.env.CODEX_HOME=path.join(root,'synthetic-codex');process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(root,'mock.json');fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,workspaces:[],panes:[],agents:[],calls:[],fixtureEndpointReady:true}));
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,agents:['ceo','engineer','qa','notetaker'].map(role=>({role,model:'choose-with-codex',effort:'low',instructions:role+'.md'})),projects:[]}));
const c=require('../src/common.cjs'),manager=require('../src/manager.cjs'),here=require('../src/tasks/current-folder-task.cjs'),attachment=require('../src/tasks/workflow-attachment.cjs'),ledger=require('../src/tasks/workflow-ledger.cjs'),native=require('../src/tasks/workflow-native-report.cjs'),receipts=require('../src/tasks/workflow-receipts.cjs'),intent=require('../src/tasks/workflow-native-intent.cjs'),{createWorkflowRoute}=require('../src/tasks/workflow-native-route.cjs');
const A=require('../src/assignments/assignment-evidence.cjs'),T=require('../src/assignments/assignment-attempts.cjs'),V=require('../src/evidence/execution-verification.cjs'),F=require('./execution-fixture.cjs'),R=require('../src/tasks/report-files.cjs'),dir=require('../src/tasks/directory-checkpoint.cjs');
const owner=c.localOwnerId(),now=()=>new Date().toISOString(),id=()=>crypto.randomBytes(12).toString('hex');let count=0;
after(()=>{assert.equal(path.dirname(root),temp);assert.ok(path.basename(root).startsWith('mv-workflow-native-'));fs.rmSync(root,{recursive:true,force:true});});
async function fixture(models=['choose-with-codex'],parallel=false){const n=++count,project=path.join(root,'project-'+n),sid='workflow_native_fixture_'+n;fs.mkdirSync(project);fs.writeFileSync(path.join(project,'sample.txt'),'before');await manager.registerSession({session_id:sid,cwd:project});const accepted=await here.workHere(sid,'Implement a bounded synthetic sample and check it.',async()=>true,async()=>({account:'connected',models:models.map(id=>({id}))}),['engineer','qa']),get=()=>c.readState().sessions[sid].tasks.find(t=>t.id===accepted.task_id),task=get(),proposal={schema:1,steps:[{id:'read',goal:'Read requirements',capability:'read',agentId:task.directoryAgentPlan.notetaker.id,dependsOn:[]},{id:'edit',goal:'Edit sample',capability:'edit',agentId:task.directoryAgentPlan.engineer.id,dependsOn:['read']},{id:'test',goal:'Run checks',capability:'test',agentId:task.directoryAgentPlan.qa.id,dependsOn:['edit']}]};if(parallel){proposal.schema=2;proposal.executionPolicy={mode:'parallel-read-only',maxReaders:2};proposal.steps.find(s=>s.id==='edit').dependsOn=['read','other'];proposal.steps.push({id:'other',goal:'Inspect the independent requirements',capability:'read',dependsOn:[],agentId:task.directoryAgentPlan.analyst.id});assert.throws(()=>attachment.review(sid,task.id,proposal,owner),/native.*policy|native.*serial/i);for(const mutate of [x=>x.executionPolicy.maxReaders=3,x=>x.steps.find(s=>s.id==='other').agentId=x.steps.find(s=>s.id==='read').agentId,x=>x.steps.find(s=>s.id==='edit').dependsOn=['read']]){const invalid=structuredClone(proposal);mutate(invalid);assert.throws(()=>attachment.reviewOfflineParallel(sid,task.id,invalid,owner),/policy|distinct|both reviewed/i);assert.equal(get().workflow,undefined);}const unavailable=attachment.reviewOfflineParallel(sid,task.id,proposal,owner),testMode=process.env.HSO_TEST_MODE;delete process.env.HSO_TEST_MODE;try{assert.throws(()=>attachment.reviewOfflineParallel(sid,task.id,proposal,owner),/test-only/i);await assert.rejects(attachment.apply(unavailable.grant,owner),/offline.*native|review/i);}finally{process.env.HSO_TEST_MODE=testMode;}assert.equal(get().workflow,undefined);const preview=attachment.reviewOfflineParallel(sid,task.id,proposal,owner);assert.deepEqual(preview.preview.executionPolicy,proposal.executionPolicy);assert.equal(preview.preview.nativeExecutionEnabled,false);assert.equal(get().workflow,undefined);assert.equal(preview.preview.steps.length,4);const fingerprint=preview.preview.fingerprint;preview.preview.executionPolicy.maxReaders=99;await attachment.apply(preview.grant,owner);assert.equal(get().workflow.ledger.plan.fingerprint,fingerprint);assert.equal(get().workflow.offlineParallel,true);assert.equal(get().workflow.ledger.plan.executionPolicy.maxReaders,2);await assert.rejects(attachment.apply(preview.grant,owner),/consumed|review/i);}else {const reviewed=attachment.review(sid,task.id,proposal,owner);assert.equal(reviewed.preview.autoReview,require('../src/config/capability-approvals.cjs').workflowRoutineFor(task)?'routine-limited':'manual');await attachment.apply(reviewed.grant,owner);}const state=c.readState();return {task:state.sessions[sid].tasks.find(t=>t.id===accepted.task_id),state,sid,project};}
function change(t,command,execution=false){const x=ledger.apply(t.workflow.ledger,t.workflow.authority,{...command,requestId:id(),expectedRevision:t.workflow.ledger.events.length},{now:now(),...(execution?{executionAllowed:true,capacity:{limit:2,externalActive:0,busyAgentIds:[],writerBusy:false}}:{})});t.workflow.ledger=x.ledger;return x;}
function settled(f,role,stepId,{outcome='completed',edit=false,qa,checks=[],uncertain=false}={}){
 const t=f.task,agentId=t.directoryAgentPlan[role].id,assignmentId=id(),attemptId=id(),ident={stepId,agentId,attemptId},before=dir.inspect(f.project),worker={name:'synthetic-'+role,paneId:'pane-'+role,workspaceId:'workspace',initializationToken:'ROLE_READY_'+id().slice(0,12),codexSessionId:crypto.randomUUID(),cwd:f.project,agentId,harness:'codex',phase:'ready',projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,permissionProfileIdentity:t.permissionProfilePlan[role],sandboxMode:role==='engineer'?'workspace-write':'read-only'};
 change(t,{kind:'reserve',...ident},true);T.begin(t,role,assignmentId,'delegate',now());A.start(t,role,assignmentId,before,now());t.specialists=[...new Set([...(t.specialists||[]),role])];t.assignmentWorkers??={};t.assignmentWorkers[role]={...worker,assignmentId};change(t,{kind:'dispatch',...ident,assignmentId},true);if(uncertain)change(t,{kind:'uncertain',...ident,assignmentId});
 if(edit)fs.writeFileSync(path.join(f.project,'sample.txt'),'after');const after=dir.inspect(f.project),reportText='Synthetic captured report\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':'+JSON.stringify({outcome,requests:[],...(qa?{qa}:{})}),prompt='TASK '+t.id+' / PROJECT '+t.projectKey+' / ROLE '+role+' / MODE '+t.mode+'\nCURRENT ASSIGNMENT ID: '+assignmentId+'.';
 F.write(process.env.CODEX_HOME,worker,[...F.initial(worker),...F.turn(worker,t,assignmentId,prompt,reportText,checks)]);const final=require('../src/evidence/qa-transcript.cjs').assignmentFinal(worker,t,role,process.env.CODEX_HOME);assert.equal(final,reportText);const report=A.parseCapturedReport(t,role,final,after,final);assert.ok(report);
 const file=R.workerCapture(t,role,final);t.workerReports??={};t.workerReports[role]=file;t.reportsRead??={};t.reportsRead[role]=now();t.delegations[role]='done';A.record(t,role,report,after,now());const receipt=qa?V.capture(worker,t,report,after,now()):null;T.record(t,role,report,final,file,receipt,now());return {worker,after,final,file,assignmentId,attemptId,role};
}
const derive=(f,s)=>native.derive(f.task,s.role,s.worker,s.final,s.after);
function finish(f,s){return receipts.record(f.task,f.task.workflow.authority,s.role,s.worker,s.final,s.after,now());}

test('two reviewed workflows in separate checkouts cannot reserve the same last global slot',async()=>{
 const a=await fixture(),b=await fixture(),fixtures=[a,b],config={...c.config(),maxActiveSpecialists:1};
 const context=(state,f)=>({state,sessionId:f.sid,taskId:f.task.id,owner,config});
 const request=f=>({kind:'reserve',requestId:'capacity-'+f.sid,stepId:'read',agentId:f.task.directoryAgentPlan.notetaker.id});
 const saved=f=>c.readState().sessions[f.sid].tasks[0];
 try{
  await c.withState(state=>{for(const f of fixtures)state.sessions[f.sid].tasks[0].state='running';});
  const results=await Promise.allSettled(fixtures.map(f=>c.withState(state=>intent.reserve(context(state,f),request(f),dir.inspect(f.project),now()))));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1,'one global slot admits only one durable intent');
  const rejected=results.find(r=>r.status==='rejected');assert.match(rejected.reason.message,/capacity/i);
  const winner=fixtures[results.findIndex(r=>r.status==='fulfilled')],loser=fixtures.find(f=>f!==winner);
  assert.equal(saved(winner).workflow.ledger.events.length,1);
  assert.equal(saved(loser).workflow.ledger.events.length,0);
  assert.deepEqual(saved(winner).specialists,[]);
  assert.deepEqual(c.readState().sessions[winner.sid].workers,{});
  const replay=await c.withState(state=>intent.reserve(context(state,winner),request(winner),dir.inspect(winner.project),now()));
  assert.equal(replay.replayed,true);assert.equal(replay.effect,null);
 }finally{
  await c.withState(state=>{for(const f of fixtures){const t=state.sessions[f.sid].tasks[0];if(t.workflow.ledger.events.length)change(t,{kind:'cancel'});t.state='cancelled';}});
 }
});

test('logical capacity shares one slot with the native reservation and respects a lowered limit',async()=>{
 const f=await fixture(),state=f.state,t=f.task,R=require('../src/tasks/task-reservations.cjs');t.state='running';
 const config={...c.config(),maxActiveSpecialists:2},ctx={state,sessionId:f.sid,taskId:t.id,owner,config};
 const request={kind:'reserve',requestId:'logical-native-capacity',stepId:'read',agentId:t.directoryAgentPlan.notetaker.id};
 intent.reserve(ctx,request,dir.inspect(f.project),now());
 const key=f.sid+':notetaker',policy=R.createReservationPolicy(()=>config);
 assert.deepEqual([...R.occupiedKeys(state)],[key]);
 assert.deepEqual(R.capacityView(state,2),{reserved:1,limit:2});
 state.sessions.otherPhysical={workers:{engineer:{phase:'ready'}},tasks:[]};
 assert.throws(()=>policy.assertCapacity(state,'unrelated',['qa']),/capacity full/i);
 assert.doesNotThrow(()=>policy.assertCapacity(state,f.sid,['notetaker']));
 config.maxActiveSpecialists=1;
 assert.throws(()=>policy.assertCapacity(state,f.sid,['notetaker']),/capacity full/i);
 t.specialists=['notetaker'];state.sessions[f.sid].workers.notetaker={phase:'ready'};
 assert.equal(R.occupiedKeys(state).size,2,'one logical and physical role count once');
 assert.doesNotThrow(()=>policy.assertCapacity(state,f.sid,['notetaker']));
 change(t,{kind:'cancel'});t.state='cancelled';
 assert.equal(R.occupiedKeys(state).size,2,'logical cancellation does not promise native exit');
 state.sessions[f.sid].workers.notetaker.phase='exited';
 assert.equal(R.occupiedKeys(state).size,1);
});
test('invalid active workflow reservation evidence is unknown capacity, not spare capacity',async()=>{
 const f=await fixture(),state=f.state,t=f.task,R=require('../src/tasks/task-reservations.cjs');t.state='running';
 const config={...c.config(),maxActiveSpecialists:1},ctx={state,sessionId:f.sid,taskId:t.id,owner,config};
 const request={kind:'reserve',requestId:'bad-workflow-capacity',stepId:'read',agentId:t.directoryAgentPlan.notetaker.id};
 intent.reserve(ctx,request,dir.inspect(f.project),now());
 for(const damage of [
  task=>{task.workflow.ledger.events[0].fingerprint='0'.repeat(64);},
  task=>{task.workflow.authority.taskId='0'.repeat(10);},
  task=>{task.directoryAgentPlan.extra={id:request.agentId};}
 ]){
  const bad=structuredClone(state);damage(bad.sessions[f.sid].tasks[0]);
  assert.deepEqual(R.capacityView(bad,1),{reserved:null,limit:1,status:'unverified'});
  assert.throws(()=>R.occupiedKeys(bad),/capacity.*unverified/i);
  assert.throws(()=>R.createReservationPolicy(()=>config).assertCapacity(bad,'unrelated',['qa']),/capacity.*unverified/i);
 }
 change(t,{kind:'cancel'});assert.deepEqual(R.capacityView(state,1),{reserved:0,limit:1});
});

test('exact synthetic native final, owned report and actual checkpoint settle the same uncertain read attempt only once',async()=>{
 const f=await fixture(),s=settled(f,'notetaker','read',{uncertain:true}),p=derive(f,s);assert.equal(p.settlement.outcome,'succeeded');assert.equal(p.settlement.evidenceKind,'verified_read_report');assert.equal(p.acknowledgement.assignmentId,s.assignmentId);assert.equal(p.acknowledgement.attemptId,s.attemptId);assert.equal(p.observation.changedCount,0);
 assert.throws(()=>native.derive(f.task,s.role,{...s.worker,paneId:'other'},s.final,s.after),/worker/i);assert.throws(()=>native.derive(f.task,s.role,s.worker,s.final+'edited',s.after),/report/i);
 fs.appendFileSync(s.file,'tampered');assert.throws(()=>derive(f,s),/report/i);fs.writeFileSync(s.file,s.final);
 const original=structuredClone(f.task.workflow.ledger);change(f.task,{kind:'acknowledge',proof:{...p.acknowledgement,receiptSha256:'e'.repeat(64)}});assert.throws(()=>derive(f,s),/acknowledgement/i);f.task.workflow.ledger=original;
 finish(f,s);assert.throws(()=>derive(f,s),/current.*attempt/i);
});

test('real observed edit delta is required; no-op or partial failed edit cannot claim success or retry',async()=>{
 const f=await fixture();finish(f,settled(f,'notetaker','read'));const empty=settled(f,'engineer','edit');const p=derive(f,empty);assert.equal(p.settlement.outcome,'blocked');assert.equal(p.observation.changedCount,0);
 const g=await fixture();finish(g,settled(g,'notetaker','read'));const partial=settled(g,'engineer','edit',{outcome:'failed',edit:true});assert.equal(derive(g,partial).settlement.outcome,'blocked');
 const h=await fixture();finish(h,settled(h,'notetaker','read'));const actual=settled(h,'engineer','edit',{edit:true});const success=finish(h,actual);assert.equal(success.settlement.evidenceKind,'verified_edit_checkpoint');assert.equal(success.observation.changedCount,1);
});

test('test step requires matching native command execution and checkpoint; qualitative and stale receipts remain blocked',async()=>{
 async function ready(){const f=await fixture();finish(f,settled(f,'notetaker','read'));finish(f,settled(f,'engineer','edit',{edit:true}));return f;}
 const pass=await ready(),claim={passed:true,commands:['node --test'],exitCodes:[0]},checks=[{command:'node --test',argv:['node','--test'],exitCode:0}],s=settled(pass,'qa','test',{qa:claim,checks});assert.equal(V.verified(pass.task),true);assert.equal(derive(pass,s).settlement.evidenceKind,'verified_test_pass');
 const stale=pass.task.qaExecutionEvidence.checkoutFingerprint;pass.task.qaExecutionEvidence.checkoutFingerprint='0'.repeat(64);assert.equal(derive(pass,s).settlement.outcome,'blocked');pass.task.qaExecutionEvidence.checkoutFingerprint=stale;finish(pass,s);assert.equal(ledger.view(pass.task.workflow.ledger,pass.task.workflow.authority).status,'completed');
 const qualitative=await ready(),m=settled(qualitative,'qa','test');assert.equal(derive(qualitative,m).settlement.outcome,'blocked');
 const failure=await ready(),n=settled(failure,'qa','test',{outcome:'failed',qa:{passed:false,commands:['node --test'],exitCodes:[1]},checks:[{command:'node --test',argv:['node','--test'],exitCode:1}]});assert.equal(derive(failure,n).settlement.evidenceKind,'verified_test_failure');
});

test('durable receipt ledger binds every settled native attempt, previous checkout, and historical report bytes',async()=>{
 const f=await fixture(),read=settled(f,'notetaker','read');finish(f,read);assert.equal(receipts.verify(f.task,f.task.workflow.authority,read.after).complete,false);
 const before=structuredClone(f.task.workflow);fs.writeFileSync(path.join(f.project,'sample.txt'),'unreviewed intervention');const edit=settled(f,'engineer','edit',{edit:true}),pending=structuredClone(f.task.workflow);
 assert.throws(()=>finish(f,edit),/continuity/i);assert.deepEqual(f.task.workflow,pending);assert.equal(before.proofs.length,1);
 const g=await fixture(),r=settled(g,'notetaker','read');finish(g,r);const e=settled(g,'engineer','edit',{edit:true});finish(g,e);
 const q=settled(g,'qa','test',{qa:{passed:true,commands:['node --test'],exitCodes:[0]},checks:[{command:'node --test',argv:['node','--test'],exitCode:0}]});finish(g,q);assert.equal(receipts.verify(g.task,g.task.workflow.authority,q.after).complete,true);assert.equal(g.task.workflow.proofs.length,3);
 const corrupted=structuredClone(g.task);corrupted.workflow.proofs[0].observation.deltaSha256='f'.repeat(64);assert.throws(()=>receipts.verify(corrupted,corrupted.workflow.authority,q.after),/receipt|fingerprint/i);
 const missing=structuredClone(g.task);missing.workflow.proofs.pop();assert.throws(()=>receipts.verify(missing,missing.workflow.authority,q.after),/receipt/i);
 const alteredStatus=structuredClone(g.task);alteredStatus.assignmentAttempts.find(x=>x.id===r.assignmentId).status='failed';assert.throws(()=>receipts.verify(alteredStatus,alteredStatus.workflow.authority,q.after),/historical report/i);
 const changed=structuredClone(g.task.workflow.authority);changed.scopeFingerprint='f'.repeat(64);assert.throws(()=>receipts.verify(g.task,changed,q.after),/authority/i);
 fs.appendFileSync(r.file,'tampered historical report');assert.throws(()=>receipts.verify(g.task,g.task.workflow.authority,q.after),/report/i);fs.writeFileSync(r.file,r.final);
 fs.writeFileSync(path.join(g.project,'sample.txt'),'modified after tests');assert.throws(()=>receipts.verify(g.task,g.task.workflow.authority,dir.inspect(g.project)),/continuity/i);
});

test('trusted native intent reserves one exact reviewed step and commits one genuine assignment before returning a dispatch effect',async()=>{
 const f=await fixture(),t=f.task;t.state='running';const before=dir.inspect(f.project),reader=t.directoryAgentPlan.notetaker.id,writer=t.directoryAgentPlan.engineer.id,ctx={state:f.state,sessionId:f.sid,taskId:t.id,owner,config:c.config()};
 const request={kind:'reserve',requestId:'synthetic-read-request',stepId:'read',agentId:reader};
 assert.throws(()=>intent.reserve(ctx,{...request,stepId:'edit',agentId:writer},before,now()),/dependencies/i);
 const reserved=intent.reserve(ctx,request,before,now());assert.equal(reserved.role,'notetaker');assert.equal(reserved.receipt.status,'reserved');assert.equal(reserved.effect,null);
 assert.equal(intent.reserve(ctx,request,before,now()).replayed,true);
 assert.throws(()=>intent.reserve(ctx,{...request,requestId:'duplicate-new-request'},before,now()),/unresolved|serial/i);
 const assignmentId=id(),worker={name:'native-reader',paneId:'pane',workspaceId:'workspace',initializationToken:'ROLE_READY_abcdef123456',agentId:reader,harness:'codex',phase:'ready',projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,permissionProfileIdentity:t.permissionProfilePlan.notetaker,sandboxMode:'read-only'};
 assert.throws(()=>intent.dispatch(ctx,{stepId:'read',agentId:reader,attemptId:reserved.receipt.attemptId,assignmentId},'Read requirements',before,now()),/native assignment/i);
 t.specialists=['notetaker'];T.begin(t,'notetaker',assignmentId,'delegate',now());A.start(t,'notetaker',assignmentId,before,now());t.assignmentWorkers={notetaker:{...worker,assignmentId}};f.state.sessions[f.sid].workers={notetaker:worker};
 const selected={stepId:'read',agentId:reader,attemptId:reserved.receipt.attemptId,assignmentId};
 assert.throws(()=>intent.dispatch(ctx,selected,'Unreviewed objective',before,now()),/goal/i);
 const pending=intent.dispatch(ctx,selected,'Read requirements',before,now());assert.equal(pending.effect.assignmentId,assignmentId);assert.equal(pending.effect.kind,'native_dispatch_pending');assert.equal(ledger.view(t.workflow.ledger,t.workflow.authority).attempts[0].status,'dispatch_pending');
 assert.throws(()=>intent.dispatch(ctx,selected,'Read requirements',before,now()),/reservation|replay/i);
 assert.equal(intent.verifyBeforeEffect(ctx,selected,now()),true);f.state.sessions.syntheticOther={workers:{engineer:{phase:'ready'},qa:{phase:'ready'}},tasks:[]};assert.throws(()=>intent.verifyBeforeEffect(ctx,selected,now()),/capacity/i);delete f.state.sessions.syntheticOther;
 t.cancelRequestedAt=now();assert.throws(()=>intent.verifyBeforeEffect(ctx,selected,now()),/cannot start/i);delete t.cancelRequestedAt;
 intent.uncertain(ctx,selected,now());assert.equal(ledger.view(t.workflow.ledger,t.workflow.authority).attempts[0].status,'uncertain');assert.throws(()=>intent.reserve(ctx,{...request,requestId:'resend-forbidden'},before,now()),/unresolved|serial/i);
});

test('workflow reservation rejects capacity, other work touching the exact checkout, stale authority and changed checkout',async()=>{
 const f=await fixture(),t=f.task;t.state='running';const cp=dir.inspect(f.project),request={kind:'reserve',requestId:'capacity-request',stepId:'read',agentId:t.directoryAgentPlan.notetaker.id},ctx={state:f.state,sessionId:f.sid,taskId:t.id,owner,config:c.config()};
 f.state.sessions.syntheticOther={id:'syntheticOther',workers:{engineer:{phase:'ready'},qa:{phase:'ready'}},tasks:[]};assert.throws(()=>intent.reserve(ctx,request,cp,now()),/capacity/i);delete f.state.sessions.syntheticOther;
 f.state.sessions.syntheticOther={id:'syntheticOther',workers:{},tasks:[{id:'other',state:'running',specialists:[],checkoutIdentity:t.checkoutIdentity}]};assert.throws(()=>intent.reserve(ctx,request,cp,now()),/checkout.*active|active.*checkout/i);delete f.state.sessions.syntheticOther;
 f.state.sessions.syntheticOther={id:'syntheticOther',workers:{},tasks:[{id:'other',state:'running',specialists:[],checkoutIdentity:{...t.checkoutIdentity,path:path.dirname(t.checkoutIdentity.path),inode:'different-parent'}}]};assert.throws(()=>intent.reserve(ctx,request,cp,now()),/checkout.*active|active.*checkout/i);delete f.state.sessions.syntheticOther;
 f.state.sessions.syntheticOther={id:'syntheticOther',workers:{},tasks:[{id:'other',state:'awaiting_owner_approval',specialists:[],checkoutIdentity:{...t.checkoutIdentity,path:path.dirname(t.checkoutIdentity.path),inode:'different-parent'}}]};assert.throws(()=>intent.reserve(ctx,request,cp,now()),/checkout.*active|active.*checkout/i);delete f.state.sessions.syntheticOther;
 const changed=structuredClone(ctx.config);changed.agents.find(a=>a.role==='engineer').model='changed';assert.throws(()=>intent.reserve({...ctx,config:changed},request,cp,now()),/changed/i);
 fs.writeFileSync(path.join(f.project,'sample.txt'),'changed');assert.throws(()=>intent.reserve(ctx,request,dir.inspect(f.project),now()),/continuity/i);assert.equal(t.workflow.ledger.events.length,0);
});

test('the existing state lock commits a single competing workflow reservation and rolls back assignment plus pending intent together',async()=>{
 const f=await fixture();await c.withState(state=>{state.sessions[f.sid].tasks[0].state='running';});
 const saved=()=>c.readState().sessions[f.sid].tasks[0],getCtx=state=>({state,sessionId:f.sid,taskId:f.task.id,owner,config:c.config()}),agentId=f.task.directoryAgentPlan.notetaker.id,request={kind:'reserve',requestId:'transaction-first',stepId:'read',agentId};
 await assert.rejects(c.withState(async state=>{intent.reserve(getCtx(state),request,dir.inspect(f.project),now());throw Error('synthetic transaction abort');}),/transaction abort/);assert.equal(saved().workflow.ledger.events.length,0);
 const attempts=await Promise.allSettled(['transaction-first','transaction-second'].map(requestId=>c.withState(state=>intent.reserve(getCtx(state),{...request,requestId},dir.inspect(f.project),now()))));assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);assert.equal(attempts.filter(a=>a.status==='rejected').length,1);const reservation=attempts.find(a=>a.status==='fulfilled').value.receipt;assert.equal(saved().workflow.ledger.events.length,1);
 const assignmentId=id(),selected={stepId:'read',agentId,attemptId:reservation.attemptId,assignmentId};
 const dispatch=state=>{const ctx=getCtx(state),session=state.sessions[f.sid],t=session.tasks[0],cp=dir.inspect(f.project),worker={name:'native-reader',paneId:'pane',workspaceId:'workspace',initializationToken:'ROLE_READY_abcdef123456',agentId,harness:'codex',phase:'ready',projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,permissionProfileIdentity:t.permissionProfilePlan.notetaker,sandboxMode:'read-only'};
  t.specialists=['notetaker'];T.begin(t,'notetaker',assignmentId,'delegate',now());A.start(t,'notetaker',assignmentId,cp,now());t.assignmentWorkers={notetaker:{...worker,assignmentId}};session.workers={notetaker:worker};return intent.dispatch(ctx,selected,'Read requirements',cp,now());};
 await assert.rejects(c.withState(state=>{dispatch(state);throw Error('synthetic dispatch abort');}),/dispatch abort/);assert.equal(saved().assignmentIds?.notetaker,undefined);assert.equal(saved().workflow.ledger.events.length,1);
 const result=await c.withState(dispatch);assert.equal(result.effect.assignmentId,assignmentId);assert.equal(saved().assignmentIds.notetaker,assignmentId);assert.equal(ledger.view(saved().workflow.ledger,saved().workflow.authority).attempts[0].status,'dispatch_pending');
});

test('private workflow route binds exact reviewed step, role, operation and genuine caller object without a transferable bypass',async()=>{
 const f=await fixture(),t=f.task;t.state='running';const ctx={state:f.state,sessionId:f.sid,taskId:t.id,owner,config:c.config()},agentId=t.directoryAgentPlan.notetaker.id,cp=dir.inspect(f.project),request={kind:'reserve',requestId:'route-proof',stepId:'read',agentId};
 const reserved=intent.reserve(ctx,request,cp,now()),attemptId=reserved.receipt.attemptId,originalBinding=Object.freeze({workflowFingerprint:t.workflow.ledger.plan.fingerprint}),env={HERDR_PANE_ID:'synthetic',ceoMcpBinding:originalBinding};
 const route=createWorkflowRoute({authenticate:(state,caller)=>{if(caller.ceoMcpBinding!==originalBinding)throw Error('Unverified owner broker');return {session:state.sessions[f.sid],task:state.sessions[f.sid].tasks[0]};},readConfig:()=>c.config(),owner:()=>owner});
 assert.throws(()=>route.bind(f.state,{...env,ceoMcpBinding:{...originalBinding}},'request',attemptId),/Unverified owner/);
 assert.throws(()=>route.bind(f.state,env,'read',attemptId),/not available/i);
 const grant=route.bind(f.state,env,'dispatch',attemptId);assert.deepEqual(grant.argv,['delegate','notetaker','Read requirements']);assert.equal(route.assert(f.state,grant.env).attempt.attemptId,attemptId);
 assert.throws(()=>route.assert(f.state,{...grant.env}),/private workflow route/i);assert.throws(()=>route.assertAction(f.state,grant.env,['delegate','engineer','Read requirements']),/exact workflow command/i);assert.throws(()=>route.assertAction(f.state,grant.env,['delegate','notetaker','Changed objective']),/exact workflow command/i);
 assert.equal(route.assertAction(f.state,grant.env,grant.argv).ctx.taskId,t.id);const changed=structuredClone(f.state);changed.sessions[f.sid].tasks[0].goal='Other owner objective';assert.throws(()=>route.assert(changed,grant.env),/authority.*changed/i);
 const fake=Object.freeze({workflowFingerprint:t.workflow.ledger.plan.fingerprint});assert.throws(()=>route.assert(f.state,{...env,ceoMcpBinding:fake}),/private workflow route/i);
});

test('actual scoped workflow MCP routes one reviewed read, edit and check through native mock dispatch and collection, never old commands',async t=>{
 const originalConfig=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(originalConfig);cfg.maxActiveSpecialists=8;cfg.capabilityApprovals=require('../src/config/capability-approvals.cjs').initialPolicy(true);fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));t.after(()=>fs.writeFileSync(process.env.HSO_CONFIG,originalConfig));
 const f=await fixture(),rpc=require('../src/ceo-broker-mcp.cjs'),broker=require('../src/worker-bridge.cjs'),runner=require('../src/runner.cjs'),grant='mvceo_'+crypto.randomBytes(32).toString('hex'),session=f.state.sessions[f.sid],task=f.task,workspace='workflow-mock-workspace',tab='workflow-mock-tab';
 const roles=['ceo','notetaker','engineer','qa'],records=Object.fromEntries(roles.map(role=>[role,{role,name:runner.agentName(session,role),paneId:'workflow-pane-'+role,workspaceId:workspace,tabId:tab,allocationTerminalId:'terminal-'+role,initializationToken:'ROLE_READY_'+id().slice(0,12),codexSessionId:crypto.randomUUID(),cwd:f.project,agentId:task.directoryAgentPlan[role].id,harness:'codex',runtimeContractVersion:1,phase:'ready',initialized:true,model:task.directoryAgentPlan[role].model,projectIdentity:task.projectIdentity,checkoutIdentity:task.checkoutIdentity,permissionProfileIdentity:task.permissionProfilePlan[role],sandboxMode:role==='engineer'?'workspace-write':'read-only'}]));
 records.ceo.brokerMcp={taskId:task.id,digest:rpc.digest(grant),routineApprovals:true};
 await c.withState(state=>{const s=state.sessions[f.sid];s.ceo=records.ceo;s.workers=Object.fromEntries(roles.filter(r=>r!=='ceo').map(r=>[r,records[r]]));s.tasks[0].state='running';s.tasks[0].specialists=roles.filter(r=>r!=='ceo');});
 const mock={count:0,calls:[],fixtureEndpointReady:true,workspaces:[{workspace_id:workspace,cwd:f.project,label:'Synthetic'}],tabs:[{tab_id:tab,workspace_id:workspace}],panes:roles.map(r=>({pane_id:records[r].paneId,workspace_id:workspace,tab_id:tab,terminal_id:records[r].allocationTerminalId,cwd:f.project})),agents:roles.map(r=>({name:records[r].name,agent:'codex',pane_id:records[r].paneId,workspace_id:workspace,tab_id:tab,terminal_id:records[r].allocationTerminalId,agent_session:{kind:'id',value:records[r].codexSessionId},agent_status:r==='ceo'?'working':'idle',interactive_ready:true,cwd:f.project}))};fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(mock));
 const originalHerdr=c.herdr,submissions=[];t.mock.method(c,'herdr',async(args,options)=>{
  if(args[0]==='agent'&&args[1]==='prompt'&&args[3]!=='/exit'){
   const role=roles.find(r=>records[r].name===args[2]);assert.ok(role&&role!=='ceo');const prompt=args[3],current=c.readState().sessions[f.sid].tasks[0],assignmentId=current.assignmentIds[role],pending=ledger.view(current.workflow.ledger,current.workflow.authority).attempts.find(a=>a.assignmentId===assignmentId);assert.equal(pending.status,'dispatch_pending');assert.match(prompt,new RegExp('CURRENT ASSIGNMENT ID: '+assignmentId));submissions.push({role,assignmentId,prompt});
   if(role==='engineer')fs.writeFileSync(path.join(f.project,'sample.txt'),'after');const qa=role==='qa'?{passed:true,commands:['node --test'],exitCodes:[0]}:null,checks=qa?[{command:'node --test',argv:['node','--test'],exitCode:0}]:[],text='Synthetic native result\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':'+JSON.stringify({outcome:'completed',requests:[],...(qa?{qa}:{})});
   F.write(process.env.CODEX_HOME,records[role],[...F.initial(records[role]),...F.turn(records[role],current,assignmentId,prompt,text,checks)]);
  }
  const result=await originalHerdr(args,options);
  // Simulate accepted native delivery followed by loss of the transport ACK.
  if(args[0]==='agent'&&args[1]==='prompt'&&args[2]===records.notetaker.name&&args[3]!=='/exit')throw Error('synthetic transport lost after native accepted');
  return result;
 });
 const caller={HERDR_ENV:'1',HERDR_PANE_ID:records.ceo.paneId,HERDR_WORKSPACE_ID:workspace},handle=rpc.createSession(caller,grant);t.after(()=>handle.close());assert.ok((await handle({id:1,method:'initialize'})).result);const list=(await handle({id:2,method:'tools/list'})).result.tools.map(x=>x.name);assert.ok(list.includes('workflow_summary'));assert.ok(list.includes('workflow_reserve_initial_step'));assert.ok(!list.includes('delegate_worker'));let seq=2;
 const call=(name,args={})=>handle({id:++seq,method:'tools/call',params:{name,arguments:args}}),ok=async(name,args={})=>{const r=await call(name,args);assert.equal(r.result?.isError,undefined,JSON.stringify(r));return r.result.content[0].text;};
 assert.equal((await call('delegate_worker',{role:'engineer',detail:'unreviewed'})).result.isError,true);await assert.rejects(broker.command(['catalog'],caller),/workflow|scoped CEO/i);assert.equal((await call('workflow_reserve_initial_step',{request_id:'premature',step_id:'read',agent_id:records.notetaker.agentId})).result.isError,true);await ok('workflow_summary');assert.equal((await call('workflow_reserve_initial_step',{kind:'retry',request_id:'injected-retry',step_id:'read',agent_id:records.notetaker.agentId})).result.isError,true);
 assert.equal((await call('workflow_reserve_initial_step',{request_id:'wrong-step',step_id:'edit',agent_id:records.engineer.agentId})).result.isError,true);
 for(const [step_id,role] of [['read','notetaker'],['edit','engineer'],['test','qa']]){
  const args={request_id:'native-'+step_id+'-request',step_id,agent_id:records[role].agentId},reserved=JSON.parse(await ok('workflow_reserve_initial_step',args)),attempt_id=reserved.receipt.attemptId;
  assert.equal(JSON.parse(await ok('workflow_reserve_initial_step',args)).replayed,true);await ok('workflow_request_worker',{attempt_id});const result=JSON.parse(await ok('workflow_dispatch_step',{attempt_id}));assert.equal(result.assignment_state,'report_ready');assert.equal((await call('workflow_dispatch_step',{attempt_id})).result.isError,true);assert.match(await ok('workflow_collect_step',{attempt_id}),/"outcome":"succeeded"/);assert.equal((await call('workflow_collect_step',{attempt_id})).result.isError,true);
  const released=JSON.parse(await ok('workflow_release_worker',{attempt_id}));assert.equal(released.released,true);assert.equal(released.receipt.status,'verified');
  if(role==='notetaker')await c.withState(state=>{const s=state.sessions[f.sid];s.parentEndedAt=now();s.detachedAt=now();});
 }
 assert.equal(submissions.length,3);assert.deepEqual(submissions.map(s=>s.role),['notetaker','engineer','qa']);const final=c.readState().sessions[f.sid].tasks[0];assert.equal(ledger.view(final.workflow.ledger,final.workflow.authority).status,'completed');assert.equal(receipts.verify(final,final.workflow.authority,dir.inspect(f.project)).complete,true);assert.equal(final.workflow.proofs.length,3);assert.ok(Object.values(final.assignmentWorkers).every(r=>r.runtimeContractVersion===1));assert.ok(final.resourceReleases.every(r=>r.runtimeContractVersion===1));const completion=require('../src/tasks/workflow-completion.cjs'),milestones=require('../src/tasks/task-milestones.cjs'),readArchive=require('../src/lifecycle/resource-evidence.cjs').readArchive,sessionFinal=c.readState().sessions[f.sid],cp=dir.inspect(f.project);
 assert.equal(completion.valid(final),false);assert.ok(milestones.completionGaps(final).some(gap=>/workflow/i.test(gap)));
 const unreleased=structuredClone(final);unreleased.resourceReleases.find(r=>r.role==='notetaker').status='exit_pending';assert.throws(()=>completion.certify(sessionFinal,unreleased,unreleased.workflow.authority,cp,now(),readArchive),/release|exit/i);assert.equal(completion.valid(unreleased),false);
 fs.writeFileSync(path.join(f.project,'sample.txt'),'late owner edit');assert.throws(()=>completion.certify(sessionFinal,final,final.workflow.authority,dir.inspect(f.project),now(),readArchive),/continuity/i);assert.equal(completion.valid(final),false);fs.writeFileSync(path.join(f.project,'sample.txt'),'after');
 completion.certify(sessionFinal,final,final.workflow.authority,dir.inspect(f.project),now(),readArchive);assert.equal(completion.valid(final),true);const changedRuntime=structuredClone(final);changedRuntime.resourceReleases[0].runtimeContractVersion=2;assert.equal(completion.valid(changedRuntime),false);assert.equal(milestones.completionGaps(final).some(gap=>/workflow/i.test(gap)),false);
 const altered=structuredClone(final);altered.workflow.proofs[0].observation.changedCount=99;assert.equal(completion.valid(altered),false);const changedRelease=structuredClone(final);changedRelease.resourceReleases[0].report.sha256='f'.repeat(64);assert.equal(completion.valid(changedRelease),false);
 const changedAssignment=structuredClone(final);changedAssignment.assignmentAttempts[0].reportSha256='f'.repeat(64);assert.equal(completion.valid(changedAssignment),false);
 const reportPath=R.writeOwned(final,'REPORT.md','Synthetic scope-approved final report');await runner.settleTask(f.sid,final.id,sessionFinal,reportPath,'done');const persisted=c.readState().sessions[f.sid].tasks[0];assert.equal(persisted.state,'completed');assert.equal(completion.valid(persisted),true);assert.deepEqual(milestones.completionGaps(persisted),[]);
 const projection=require('../src/tasks/workflow-status.cjs');assert.equal(projection.view(persisted,{summary:true}).completion_verified,true);const invalidSeal=structuredClone(persisted);invalidSeal.workflow.completion.fingerprint='f'.repeat(64);assert.equal(projection.view(invalidSeal,{summary:true}).completion_verified,false);assert.equal(projection.view(invalidSeal).status,'awaiting_final_verification');const invalidState=structuredClone(c.readState());invalidState.sessions[f.sid].tasks[0]=invalidSeal;assert.equal(require('../src/tasks/task-history.cjs').ownerArchivePlan(invalidState,owner,{ids:[persisted.id]}).blocked,1);assert.equal(require('../src/tasks/task-history.cjs').ownerArchivePlan(c.readState(),owner,{ids:[persisted.id]}).records.length,1);
 if(process.env.MV_BENCH_SEALED_WORKFLOW==='1')require('../tools/benchmark-sealed-workflow-status.cjs').measure(persisted);
 if(process.env.MV_BENCH_MILESTONE_BASE)require('../tools/benchmark-sealed-workflow-status.cjs').measureMilestones(persisted,process.env.MV_BENCH_MILESTONE_BASE);
 const sealCalls=t.mock.method(completion,'valid');
 const beforeView=JSON.stringify(persisted),milestone=milestones.view(persisted);
 assert.equal(milestone.rows.find(r=>r.id==='workflow_verified').status,'passed');
 assert.equal(sealCalls.mock.callCount(),1,'one projection must validate the exact workflow seal once');
 assert.equal(JSON.stringify(persisted),beforeView);
 const damaged=structuredClone(persisted);damaged.workflow.completion.fingerprint='f'.repeat(64);
 const changedView=milestones.view(damaged);assert.equal(changedView.rows.find(r=>r.id==='workflow_verified').status,'blocked');assert.ok(changedView.required_gaps.some(g=>/workflow/i.test(g)));
 assert.equal(sealCalls.mock.callCount(),2,'fresh damaged proof must be validated again');sealCalls.mock.restore();
});

test('workflow coordinator initial and approval-continuation guidance use only reviewed plan tools and forbid arbitrary native retries or legacy dispatch',async()=>{
 const f=await fixture(),prompt=require('../src/tasks/workflow-coordinator-prompt.cjs');
 for(const continued of [false,true]){
  const msg=prompt.message(f.task,f.project,{continuation:continued});for(const name of require('../src/tasks/workflow-broker-contract.cjs').names)assert.ok(msg.includes(name));
  assert.match(msg,/never resend/i);assert.match(msg,/do not perform specialist work/i);assert.match(msg,/owner.*review/i);assert.doesNotMatch(msg,/\blist_workers\b|\bdelegate_worker\b|\bretry_worker\b/);assert.ok(msg.includes(f.task.workflow.ledger.plan.fingerprint));
  if(continued)assert.match(msg,/existing attempts/i);
 }
 const tampered=structuredClone(f.task);tampered.workflow.ledger.plan.fingerprint='f'.repeat(64);assert.throws(()=>prompt.message(tampered,f.project),/plan|authority/i);
});

test('explicit owner workflow review displays exact steps and atomically pins them before task admission, while declines and changed reviews submit nothing',async()=>{
 const roster=require('../src/config/team-catalog.cjs'),editor=roster.rosterId('engineer'),checker=roster.rosterId('qa'),reader=roster.rosterId('notetaker');
 const proposal=()=>({schema:1,steps:[{id:'read',goal:'Read sample requirements',capability:'read',dependsOn:[],agentId:reader},{id:'edit',goal:'Implement sample safely',capability:'edit',dependsOn:['read'],agentId:editor},{id:'check',goal:'Run independent checks',capability:'test',dependsOn:['edit'],agentId:checker}]});
 const models=async()=>({account:'connected',models:[{id:'choose-with-codex'}]});
 async function setup(){const n=++count,project=path.join(root,'owner-review-'+n),sid='workflow_owner_review_'+n;fs.mkdirSync(project);await manager.registerSession({session_id:sid,cwd:project});return {sid,project};}
 const invoke=(f,ask,graph)=>here.workHere(f.sid,'Implement and verify a synthetic sample website.',ask,models,['engineer','qa'],undefined,undefined,graph);
 const a=await setup(),graph=proposal(),originalGoal=graph.steps[1].goal;let reviewed;
 const result=await invoke(a,async msg=>{reviewed=msg;graph.steps[1].goal='Unreviewed substitution';return true;},graph);
 assert.match(reviewed,/reviewed workflow|workflow review/i);assert.match(reviewed,/Workflow Auto-review is manual/);assert.ok(reviewed.includes(originalGoal));assert.ok(reviewed.includes('Run independent checks'));assert.ok(reviewed.includes(editor));assert.ok(reviewed.includes('depends on: read'));assert.ok(reviewed.includes(a.project));
 const state=c.readState(),t=state.sessions[a.sid].tasks[0];assert.equal(result.task_id,t.id);assert.equal(t.state,'queued');assert.equal(t.admission.phase,'ready');assert.equal(t.workflow.ledger.plan.steps.find(s=>s.id==='edit').goal,originalGoal);assert.equal(t.workflow.ledger.events.length,0);assert.equal(state.sessions[a.sid].runnerPid,null);assert.equal(result.workflow.plan_fingerprint,t.workflow.ledger.plan.fingerprint);
 const b=await setup();let calls=0;const no=await invoke(b,async()=>{calls++;return false;},proposal());assert.equal(calls,1);assert.equal(no.state,'not_submitted');assert.equal(c.readState().sessions[b.sid].tasks.length,0);
 const bad=await setup(),invalid=proposal();invalid.steps.pop();await assert.rejects(invoke(bad,async()=>{calls++;return true;},invalid),/required capability|specialist/i);assert.equal(calls,1);assert.equal(c.readState().sessions[bad.sid].tasks.length,0);
 const parallel=await setup(),parallelGraph={...proposal(),schema:2,executionPolicy:{mode:'parallel-read-only',maxReaders:2}};
 await assert.rejects(invoke(parallel,async()=>{calls++;return true;},parallelGraph),/native.*policy|native.*serial/i);
 assert.equal(calls,1,'invalid native policy must not reach a misleading approval prompt');
 assert.equal(c.readState().sessions[parallel.sid].tasks.length,0);
 const race=await setup(),cfg=fs.readFileSync(process.env.HSO_CONFIG,'utf8');try{await assert.rejects(invoke(race,async()=>{const altered=JSON.parse(cfg);altered.agents.find(x=>x.role==='engineer').model='changed-during-review';fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(altered));return true;},proposal()),/changed|review/i);}finally{fs.writeFileSync(process.env.HSO_CONFIG,cfg);}assert.equal(c.readState().sessions[race.sid].tasks.length,0);
 const policy=require('../src/config/capability-approvals.cjs');
 const scoped=await setup(),approvalRace=await setup(),initial=JSON.parse(cfg);initial.capabilityApprovals=policy.initialPolicy(true);
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(initial));
 try{
  const accepted=await invoke(scoped,async msg=>{assert.match(msg,/Scoped Auto-review.*initial reservation.*Retry and changes to scope require review/);return true;},proposal());
  assert.equal(c.readState().sessions[scoped.sid].tasks[0].routineApprovalPlan.schema,2);
  assert.ok(accepted.task_id);
  await assert.rejects(invoke(approvalRace,async msg=>{assert.match(msg,/Scoped Auto-review/);const altered=structuredClone(initial);altered.capabilityApprovals=policy.initialPolicy(false);fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(altered));return true;},proposal()),/approval|changed|review/i);
  assert.equal(c.readState().sessions[approvalRace.sid].tasks.length,0);
 }finally{fs.writeFileSync(process.env.HSO_CONFIG,cfg);}
});

test('owner task status exposes the reviewed dependency graph and cancellation freezes reserved or uncertain work without duplicating effects',async()=>{
 const history=require('../src/tasks/task-history.cjs'),f=await fixture(),t=f.task;
 const first=history.status(f.sid,t.id).workflow;assert.equal(first.total_steps,3);assert.equal(first.completed_steps,0);assert.deepEqual(first.steps.find(s=>s.id==='edit').depends_on,['read']);assert.equal(first.steps.find(s=>s.id==='read').status,'ready');
 const dashboard=history.dashboardLocalRead(t.id,c.readState(),c.config().projects).view;assert.deepEqual(dashboard.workflow.steps,first.steps);const list=history.dashboardLocalList(c.readState(),c.config().projects,{archived:false}).tasks.find(x=>x.task_id===t.id);assert.equal(list.workflow_summary.total_steps,3);assert.equal(list.workflow_summary.steps,undefined);
 const cancelled=await history.cancel(f.sid,t.id);assert.equal(cancelled.state,'cancel_requested');const queued=c.readState().sessions[f.sid].tasks[0];assert.equal(queued.state,'cancelled');assert.equal(ledger.view(queued.workflow.ledger,queued.workflow.authority).status,'cancelled');assert.equal(history.status(f.sid,t.id).workflow.status,'cancelled');
 const g=await fixture();await c.withState(state=>{const q=state.sessions[g.sid].tasks[0];q.state='running';const agentId=q.directoryAgentPlan.notetaker.id,attemptId=id(),assignmentId=id();change(q,{kind:'reserve',stepId:'read',agentId,attemptId},true);change(q,{kind:'dispatch',stepId:'read',agentId,attemptId,assignmentId},true);change(q,{kind:'uncertain',stepId:'read',agentId,attemptId,assignmentId});});
 await history.cancel(g.sid,g.task.id);const pending=c.readState().sessions[g.sid].tasks[0],view=history.status(g.sid,g.task.id).workflow;assert.equal(ledger.view(pending.workflow.ledger,pending.workflow.authority).status,'cancelling');assert.equal(view.status,'cancelling');assert.equal(view.cleanup_pending,true);assert.equal(view.steps.find(s=>s.id==='read').status,'uncertain');assert.equal(view.active_attempts,1);
 await history.cancel(g.sid,g.task.id);assert.equal(c.readState().sessions[g.sid].tasks[0].workflow.ledger.events.filter(e=>e.command.kind==='cancel').length,1);assert.equal(JSON.stringify(view).includes('initializationToken'),false);
 const damaged=await fixture();await c.withState(state=>{state.sessions[damaged.sid].tasks[0].workflow.ledger.events='invalid';});await history.cancel(damaged.sid,damaged.task.id);const damagedTask=c.readState().sessions[damaged.sid].tasks[0];assert.equal(damagedTask.state,'cancelled');assert.equal(damagedTask.workflow.cancellationUnverified,true);assert.equal(history.status(damaged.sid,damaged.task.id).workflow.graph_status,'unverified');
});

test('mixed workflow edit requires exact native OpenCode mutation receipt plus actual observed checkout delta, not a qualitative completion claim',async t=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(original);Object.assign(cfg.agents.find(a=>a.role==='engineer'),{harness:'opencode',model:'localtrial/qwen3-instruct-4b',opencodeReviewed:true,appsEnabled:false});fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));t.after(()=>fs.writeFileSync(process.env.HSO_CONFIG,original));
 t.mock.method(require('../src/runtimes/opencode-discovery.cjs'),'listManagedOpenCodeModels',async()=>[{id:'localtrial/qwen3-instruct-4b'}]);const auth=require('../src/tasks/workflow-authority.cjs'),plans=require('../src/tasks/workflow-plan.cjs'),nativeSession=require('../src/runtimes/opencode-v2-session.cjs'),model={providerID:'localtrial',id:'qwen3-instruct-4b'};
 async function mixed({observed=true,delta=true}={}){
  const n=++count,project=path.join(root,'mixed-'+n),sid='workflow_mixed_fixture_'+n;fs.mkdirSync(project);fs.writeFileSync(path.join(project,'sample.txt'),'before');await manager.registerSession({session_id:sid,cwd:project});const accepted=await here.workHere(sid,'Edit a bounded synthetic file.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer']),state=c.readState(),task=state.sessions[sid].tasks[0],agentId=task.directoryAgentPlan.engineer.id;
  const pinned=auth.derive(state,sid,accepted.task_id,c.config(),owner,{mixed:true}),plan=plans.create({schema:1,steps:[{id:'edit',goal:'Edit the approved sample',capability:'edit',agentId,dependsOn:[]}]},pinned);task.workflow={schema:1,approvedAt:task.approvedAt,authority:pinned,ledger:ledger.create(plan,pinned)};
  const role='engineer',assignmentId=id(),attemptId=id(),ident={stepId:'edit',agentId,attemptId},before=dir.inspect(project),opencodeSessionId='ses_workflow_'+id(),prompt='Objective: Edit sample.txt.\nCURRENT ASSIGNMENT ID: '+assignmentId+'.',worker={name:'synthetic-opencode',paneId:'pane',workspaceId:'workspace',initializationToken:'ROLE_READY_abcdef123456',cwd:project,agentId,harness:'opencode',phase:'ready',projectIdentity:task.projectIdentity,checkoutIdentity:task.checkoutIdentity,permissionProfileIdentity:task.permissionProfilePlan[role],sandboxMode:null,model:'localtrial/qwen3-instruct-4b',opencodeSessionId,opencodeV2:{taskId:task.id,directoryEdit:true}};
  change(task,{kind:'reserve',...ident},true);T.begin(task,role,assignmentId,'delegate',now());A.start(task,role,assignmentId,before,now());task.specialists=[role];task.assignmentWorkers={[role]:{...worker,assignmentId,promptHash:V.digest(prompt),dispatchedNotBefore:99}};change(task,{kind:'dispatch',...ident,assignmentId},true);
  if(delta)fs.writeFileSync(path.join(project,'sample.txt'),'after');const after=dir.inspect(project),tool={type:'tool',id:'fixture-edit',name:'edit',time:{created:102,ran:103,completed:104},state:{status:'completed',input:{path:'sample.txt',oldString:'before',newString:'after'},content:[{type:'text',text:'Edited successfully'}]}};
  const raw={info:{id:opencodeSessionId,location:{directory:project},agent:'build',model,outcome:'succeeded',time:{idle:108}},messages:[{id:'msg_fixture_user',type:'user',sessionID:opencodeSessionId,text:prompt,files:[],time:{created:100}},{id:'msg_fixture_tools',type:'assistant',sessionID:opencodeSessionId,agent:'build',model,time:{created:101,completed:105},content:observed?[tool]:[{type:'tool',id:'fixture-read',name:'read',time:{created:102,ran:103,completed:104},state:{status:'completed',input:{path:'sample.txt'},content:[{type:'text',text:'before'}]}}],finish:'tool-calls'},{id:'msg_fixture_final',type:'assistant',sessionID:opencodeSessionId,agent:'build',model,time:{created:106,completed:107},content:[{type:'text',text:'Edited sample.txt.\nStatus: completed'}],finish:'stop'},{id:'msg_fixture_idle',type:'idle',sessionID:opencodeSessionId,outcome:'succeeded',time:{created:108}}]};
  const actual=nativeSession.verifyV2DirectoryReport(JSON.stringify(raw),opencodeSessionId,project,{hash:V.digest(prompt),model:'localtrial/qwen3-instruct-4b',agent:'build',notBefore:99,role,assignmentId});assert.ok(actual);actual.evidence={...actual.evidence,taskId:task.id,assignmentId};
  const report=A.parseCapturedReport(task,role,actual.text,after,actual);assert.ok(report);const file=R.workerCapture(task,role,actual.text);task.workerReports={[role]:file};task.reportsRead={[role]:now()};task.delegations[role]='done';A.record(task,role,report,after,now(),actual.evidence);T.record(task,role,report,actual.text,file,null,now());
  return {task,worker,after,actual,role,pinned};
 }
 const f=await mixed();assert.equal(f.actual.evidence.writeStatus,'observed_write');assert.equal(native.derive(f.task,f.role,f.worker,f.actual,f.after).settlement.evidenceKind,'verified_edit_checkpoint');
 const bad=structuredClone(f.actual);bad.evidence.receiptHash='f'.repeat(64);assert.throws(()=>native.derive(f.task,f.role,f.worker,bad,f.after),/receipt|report/i);const proof=receipts.record(f.task,f.pinned,f.role,f.worker,f.actual,f.after,now());assert.equal(proof.nativeHarness,'opencode');assert.equal(proof.nativeReceiptSha256,V.digest(f.actual.evidence));assert.equal(receipts.verify(f.task,f.pinned,f.after).complete,true);
 const unobserved=await mixed({observed:false,delta:true});assert.equal(native.derive(unobserved.task,unobserved.role,unobserved.worker,unobserved.actual,unobserved.after).settlement.outcome,'blocked'); assert.equal(native.derive(unobserved.task,unobserved.role,unobserved.worker,unobserved.actual,unobserved.after).reason,'native_editor_write_receipt_missing');
 const noDelta=await mixed({observed:true,delta:false});assert.equal(native.derive(noDelta.task,noDelta.role,noDelta.worker,noDelta.actual,noDelta.after).settlement.outcome,'blocked'); assert.equal(native.derive(noDelta.task,noDelta.role,noDelta.worker,noDelta.actual,noDelta.after).reason,'native_editor_no_observed_edit');
 const readOnlyClaim=await mixed({observed:false,delta:false});const claimResult=native.derive(readOnlyClaim.task,readOnlyClaim.role,readOnlyClaim.worker,readOnlyClaim.actual,readOnlyClaim.after);assert.equal(claimResult.settlement.outcome,'blocked');assert.equal(claimResult.reason,'native_editor_no_observed_edit');
});

test('actual mixed scoped MCP workflow uses one reviewed OpenCode edit and independent Codex check, with exact native receipts and verified exits',async t=>{
 const originalConfig=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(originalConfig);cfg.maxActiveSpecialists=8;Object.assign(cfg.agents.find(a=>a.role==='engineer'),{harness:'opencode',model:'localtrial/qwen3-instruct-4b',opencodeReviewed:true,appsEnabled:false});fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));t.after(()=>fs.writeFileSync(process.env.HSO_CONFIG,originalConfig));
 t.mock.method(require('../src/runtimes/opencode-discovery.cjs'),'listManagedOpenCodeModels',async()=>[{id:'localtrial/qwen3-instruct-4b'}]);const roster=require('../src/config/team-catalog.cjs'),project=path.join(root,'mixed-actual'),sid='workflow_mixed_broker_actual',rpc=require('../src/ceo-broker-mcp.cjs'),runner=require('../src/runner.cjs'),opencode=require('../src/runtimes/opencode.cjs'),v2=require('../src/runtimes/opencode-v2-managed.cjs');
 fs.mkdirSync(project);fs.writeFileSync(path.join(project,'sample.txt'),'before');await manager.registerSession({session_id:sid,cwd:project});const proposal={schema:1,steps:[{id:'edit',goal:'Edit approved sample file',capability:'edit',dependsOn:[],agentId:roster.rosterId('engineer')},{id:'test',goal:'Run independent native tests',capability:'test',dependsOn:['edit'],agentId:roster.rosterId('qa')}]};let review;
 const accepted=await here.workHere(sid,'Edit and verify the synthetic sample.',async text=>{review=text;return true;},async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer','qa'],undefined,undefined,proposal);assert.match(review,/one reviewed OpenCode editor/);
 const session=c.readState().sessions[sid],task=session.tasks[0],grant='mvceo_'+crypto.randomBytes(32).toString('hex'),workspace='mixed-workflow-mock',tab='mixed-workflow-tab',roles=['ceo','engineer','qa'],records=Object.fromEntries(roles.map(role=>[role,{role,name:runner.agentName(session,role),paneId:'mixed-pane-'+role,workspaceId:workspace,tabId:tab,allocationTerminalId:'mixed-terminal-'+role,initializationToken:'ROLE_READY_'+id().slice(0,12),codexSessionId:crypto.randomUUID(),cwd:project,agentId:task.directoryAgentPlan[role].id,harness:'codex',runtimeContractVersion:1,phase:'ready',initialized:true,model:task.directoryAgentPlan[role].model,projectIdentity:task.projectIdentity,checkoutIdentity:task.checkoutIdentity,permissionProfileIdentity:task.permissionProfilePlan[role],sandboxMode:'read-only'}]));
 const model={providerID:'localtrial',id:'qwen3-instruct-4b'},initPrompt='Return native initialization token only',engineer=records.engineer;delete engineer.codexSessionId;Object.assign(engineer,{harness:'opencode',sandboxMode:null,opencodeSessionId:'ses_mixed_workflow_'+id(),initializationPromptHash:V.digest(initPrompt),opencodeV2:{taskId:task.id,directoryEdit:true,terminalId:engineer.allocationTerminalId,shellPid:42},sessionContextKey:opencode.contextKey('engineer',project,task.projectKey)});records.ceo.brokerMcp={taskId:task.id,digest:rpc.digest(grant)};
 assert.equal(task.workflow.nativePolicy,'mixed-v1');await c.withState(state=>{const s=state.sessions[sid];s.ceo=records.ceo;s.workers={engineer:records.engineer,qa:records.qa};s.tasks[0].state='running';s.tasks[0].specialists=['engineer','qa'];});
 const mock={count:0,calls:[],fixtureEndpointReady:true,workspaces:[{workspace_id:workspace,cwd:project,label:'Mixed synthetic'}],tabs:[{tab_id:tab,workspace_id:workspace}],panes:roles.map(r=>({pane_id:records[r].paneId,workspace_id:workspace,tab_id:tab,terminal_id:records[r].allocationTerminalId,cwd:project})),agents:roles.map(r=>({name:records[r].name,agent:records[r].harness,pane_id:records[r].paneId,workspace_id:workspace,tab_id:tab,terminal_id:records[r].allocationTerminalId,agent_session:r==='engineer'?{kind:'id',value:engineer.opencodeSessionId,source:'herdr:opencode'}:{kind:'id',value:records[r].codexSessionId},agent_status:r==='ceo'?'working':'idle',interactive_ready:true,cwd:project}))};fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(mock));
 let rawOpenCode=null;const nativeSession=engineer.opencodeSessionId; t.mock.method(v2,'exportSession',async(record,requested)=>{assert.equal(record.opencodeSessionId,nativeSession);assert.equal(requested,nativeSession);return rawOpenCode;});
 const originalHerdr=c.herdr,submissions=[];t.mock.method(c,'herdr',async(args,options)=>{
  if(args[0]==='agent'&&args[1]==='send-keys'){
   assert.deepEqual(args,['agent','send-keys',engineer.name,'ctrl+d']);assert.equal(options.allowV2Action,true);
   const nativeMock=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));nativeMock.agents=nativeMock.agents.filter(a=>a.name!==engineer.name);nativeMock.calls.push(args);fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(nativeMock));return {result:{type:'ok'}};
  }
  if(args[0]==='agent'&&args[1]==='prompt'&&args[3]!=='/exit'){
   const role=roles.find(r=>records[r].name===args[2]);assert.ok(role&&role!=='ceo');const current=c.readState().sessions[sid].tasks[0],assignmentId=current.assignmentIds[role],prompt=args[3],pending=ledger.view(current.workflow.ledger,current.workflow.authority).attempts.find(a=>a.assignmentId===assignmentId);assert.equal(pending.status,'dispatch_pending');submissions.push(role);
   if(role==='engineer'){
    fs.writeFileSync(path.join(project,'sample.txt'),'after');const start=current.assignmentWorkers.engineer.dispatchedNotBefore,init=start-1000,tool={type:'tool',id:'actual-fixture-edit',name:'edit',time:{created:start+2,ran:start+3,completed:start+4},state:{status:'completed',input:{path:'sample.txt',oldString:'before',newString:'after'},content:[{type:'text',text:'Edited successfully'}]}};
    rawOpenCode=JSON.stringify({info:{id:nativeSession,location:{directory:project},agent:'build',model,outcome:'succeeded',time:{idle:start+8}},messages:[{id:'msg_initial_user',type:'user',sessionID:nativeSession,text:initPrompt,files:[],time:{created:init}},{id:'msg_initial_final',type:'assistant',sessionID:nativeSession,agent:'build',model,time:{created:init+1,completed:init+2},content:[{type:'text',text:engineer.initializationToken}],finish:'stop'},{id:'msg_initial_idle',type:'idle',sessionID:nativeSession,outcome:'succeeded',time:{created:init+3}},{id:'msg_fixture_user',type:'user',sessionID:nativeSession,text:prompt,files:[],time:{created:start}},{id:'msg_fixture_tools',type:'assistant',sessionID:nativeSession,agent:'build',model,time:{created:start+1,completed:start+5},content:[tool],finish:'tool-calls'},{id:'msg_fixture_final',type:'assistant',sessionID:nativeSession,agent:'build',model,time:{created:start+6,completed:start+7},content:[{type:'text',text:'Edited sample.txt.\nStatus: completed'}],finish:'stop'},{id:'msg_fixture_idle',type:'idle',sessionID:nativeSession,outcome:'succeeded',time:{created:start+8}}]});
   }else{const qa={passed:true,commands:['node --test'],exitCodes:[0]},text='Synthetic native result\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':'+JSON.stringify({outcome:'completed',requests:[],qa});F.write(process.env.CODEX_HOME,records[role],[...F.initial(records[role]),...F.turn(records[role],current,assignmentId,prompt,text,[{command:'node --test',argv:['node','--test'],exitCode:0}])]);}
  }
  return originalHerdr(args,options);
 });
 const caller={HERDR_ENV:'1',HERDR_PANE_ID:records.ceo.paneId,HERDR_WORKSPACE_ID:workspace},handle=rpc.createSession(caller,grant);t.after(()=>handle.close());assert.ok((await handle({id:1,method:'initialize'})).result);let seq=1;const call=(name,args={})=>handle({id:++seq,method:'tools/call',params:{name,arguments:args}}),ok=async(name,args={})=>{const r=await call(name,args);assert.equal(r.result?.isError,undefined,JSON.stringify(r));return r.result.content[0].text;};await ok('workflow_summary');
 for(const [step_id,role] of [['edit','engineer'],['test','qa']]){
  const reserve=JSON.parse(await ok('workflow_reserve_step',{kind:'reserve',request_id:'mixed-'+step_id+'-request',step_id,agent_id:records[role].agentId})),attempt_id=reserve.receipt.attemptId;
  await ok('workflow_request_worker',{attempt_id});await ok('workflow_dispatch_step',{attempt_id});assert.equal((await call('workflow_dispatch_step',{attempt_id})).result.isError,true);assert.match(await ok('workflow_collect_step',{attempt_id}),/"outcome":"succeeded"/);const released=JSON.parse(await ok('workflow_release_worker',{attempt_id}));assert.equal(released.receipt.status,'verified');
  if(role==='engineer')assert.equal((await call('workflow_reserve_step',{kind:'retry',request_id:'forbidden-opencode-retry',step_id,agent_id:records[role].agentId})).result.isError,true);
 }
 assert.deepEqual(submissions,['engineer','qa']);const finalSession=c.readState().sessions[sid],final=finalSession.tasks[0];assert.equal(final.workflow.proofs[0].nativeHarness,'opencode');assert.equal(final.workflow.proofs[1].settlement.evidenceKind,'verified_test_pass');assert.equal(ledger.view(final.workflow.ledger,final.workflow.authority).status,'completed');const report=R.writeOwned(final,'REPORT.md','Synthetic mixed final report');await runner.settleTask(sid,accepted.task_id,finalSession,report,'done');const persisted=c.readState().sessions[sid].tasks[0];assert.equal(persisted.state,'completed');assert.equal(require('../src/tasks/workflow-completion.cjs').valid(persisted),true);
});

test('interrupted workflows expose a read-only recovery boundary and preserve the exact uncertain assignment',async()=>{
 const history=require('../src/tasks/task-history.cjs'),f=await fixture();let attemptId,assignmentId;
 await c.withState(state=>{const q=state.sessions[f.sid].tasks[0];q.state='running';const agentId=q.directoryAgentPlan.notetaker.id;attemptId=id();assignmentId=id();change(q,{kind:'reserve',stepId:'read',agentId,attemptId},true);change(q,{kind:'dispatch',stepId:'read',agentId,attemptId,assignmentId},true);change(q,{kind:'uncertain',stepId:'read',agentId,attemptId,assignmentId});q.state='incomplete';});
 const saved=c.readState().sessions[f.sid].tasks[0].workflow.ledger;
 const view=history.status(f.sid,f.task.id).workflow;assert.equal(view.status,'needs_attention');assert.equal(view.requires_owner_review,true);assert.equal(view.cleanup_pending,true);assert.equal(view.recovery_status,'inspect_existing_assignment');assert.match(view.notice,/do not resend|never replay/i);assert.equal(view.steps.find(s=>s.id==='read').attempt_id,attemptId);assert.equal(view.steps.find(s=>s.id==='read').assignment_id,assignmentId);
 await assert.rejects(history.resume(f.sid,f.task.id),/exact saved plan/);assert.deepEqual(c.readState().sessions[f.sid].tasks[0].workflow.ledger,saved);
 const empty=await fixture();await c.withState(state=>{state.sessions[empty.sid].tasks[0].state='failed';});const idle=history.status(empty.sid,empty.task.id).workflow;assert.equal(idle.cleanup_pending,false);assert.equal(idle.recovery_status,'inspect_saved_plan');assert.match(idle.notice,/review/i);
});
test('owner history projects reviewed workflow status consistently and refreshes changed or corrupt ledgers on a new request',async()=>{
 const history=require('../src/tasks/task-history.cjs'),f=await fixture(),state=c.readState(),task=state.sessions[f.sid].tasks[0];
 task.state='running';
 const other=structuredClone(task);other.ownerId='0'.repeat(64);other.id='1234567890';state.sessions[f.sid].tasks.push(other);
 const read=()=>history.dashboardLocalList(state,c.config().projects,{archived:false});
 const row=()=>read().tasks.find(t=>t.task_id===task.id);
 const initial=row();assert.equal(initial.workflow_summary.status,'ready');assert.equal(initial.workflow_summary.active_attempts,0);assert.equal(read().tasks.some(t=>t.task_id===other.id),false);
 const agentId=task.directoryAgentPlan.notetaker.id,attemptId=id(),assignmentId=id();change(task,{kind:'reserve',stepId:'read',agentId,attemptId},true);change(task,{kind:'dispatch',stepId:'read',agentId,attemptId,assignmentId},true);change(task,{kind:'uncertain',stepId:'read',agentId,attemptId,assignmentId});
 const uncertain=row();assert.equal(uncertain.workflow_summary.active_attempts,1);assert.equal(uncertain.workflow_summary.status,'needs_attention');
 // Same object can change across requests: never share a stale projection.
 task.workflow.ledger.events[0].fingerprint='invalid';const corrupt=row();
 assert.equal(corrupt.workflow_summary.graph_status,'unverified');assert.equal(corrupt.workflow_summary.requires_owner_review,true);assert.equal(corrupt.owner_action_required,true);assert.deepEqual(corrupt.attention,{kind:'owner_review',roles:[]});assert.ok(read().summary.needs_attention>=1);
});
test('owner archive review cannot hide cancelled workflow with an unresolved native assignment or corrupt saved graph',async()=>{
 const history=require('../src/tasks/task-history.cjs'),f=await fixture();
 // A cancelled graph with no dispatch or live reservation may be archived.
 await history.cancel(f.sid,f.task.id);
 const clean=c.readState(),task=clean.sessions[f.sid].tasks[0];
 assert.equal(task.state,'cancelled');const initial=history.ownerArchivePlan(clean,owner,{ids:[task.id]});assert.equal(initial.records.length,1);
 const pending=structuredClone(clean),q=pending.sessions[f.sid].tasks[0];
 // Replay the same original reviewed plan with a committed uncertain dispatch
 // before cancellation. The old owner archive review must no longer apply.
 q.workflow.ledger=ledger.create(q.workflow.ledger.plan,q.workflow.authority);
 const agentId=q.directoryAgentPlan.notetaker.id,attemptId=id(),assignmentId=id();
 change(q,{kind:'reserve',stepId:'read',agentId,attemptId},true);change(q,{kind:'dispatch',stepId:'read',agentId,attemptId,assignmentId},true);change(q,{kind:'uncertain',stepId:'read',agentId,attemptId,assignmentId});change(q,{kind:'cancel'});
 const row=history.dashboardLocalList(pending,c.config().projects,{archived:false}).tasks.find(t=>t.task_id===q.id);
 assert.equal(row.workflow_summary.cleanup_pending,true);assert.equal(row.can_archive,false);assert.deepEqual(row.attention,{kind:'owner_review',roles:[]});assert.ok(history.dashboardLocalList(pending,c.config().projects,{archived:false}).summary.needs_attention>=1);
 const detail=history.dashboardLocalRead(q.id,pending,c.config().projects).view;assert.equal(detail.dashboard.can_archive,false);
 const review=history.ownerArchivePlan(pending,owner,{ids:[q.id]});assert.equal(review.records.length,0);assert.equal(review.blocked,1);assert.throws(()=>history.ownerArchiveApply(pending,owner,initial),/changed|review/i);assert.equal(q.dashboardArchivedAt,undefined);
 const damaged=structuredClone(clean);damaged.sessions[f.sid].tasks[0].workflow.ledger.events='damaged';
 assert.equal(history.ownerArchivePlan(damaged,owner,{ids:[q.id]}).blocked,1);
 assert.equal(history.ownerArchiveApply(clean,owner,initial).archived,1);
});
test('owner-reviewed exact cancelled worker exit closes cleanup but cannot settle or resend the assignment',async()=>{
 const f=await fixture(),t=f.task,s=f.state.sessions[f.sid],role='notetaker',agentId=t.directoryAgentPlan[role].id,assignmentId=id(),attemptId=id(),ident={stepId:'read',agentId,attemptId};
 const worker={role,name:require('../src/session-identity.cjs').agentName(s,role),paneId:'recovery-pane',workspaceId:'recovery-workspace',allocationTerminalId:'recovery-terminal',initializationToken:'ROLE_READY_'+id().slice(0,12),nativeSessionId:crypto.randomUUID(),codexSessionId:crypto.randomUUID(),cwd:f.project,agentId,harness:'codex',phase:'exiting',projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,permissionProfileIdentity:t.permissionProfilePlan[role],sandboxMode:'read-only'};
 change(t,{kind:'reserve',...ident},true);T.begin(t,role,assignmentId,'delegate',now());A.start(t,role,assignmentId,dir.inspect(f.project),now());t.specialists=[role];t.assignmentWorkers={[role]:{...worker,assignmentId}};
 change(t,{kind:'dispatch',...ident,assignmentId},true);change(t,{kind:'uncertain',...ident,assignmentId});
 t.state='cancelled';t.cancelRequestedAt=now();t.settledAt=now();change(t,{kind:'cancel'});s.workers={[role]:worker};s.ceo=null;s.runnerPid=null;
 const status=require('../src/tasks/workflow-status.cjs'),history=require('../src/tasks/task-history.cjs'),recovery=require('../src/team-recovery.cjs'),completion=require('../src/tasks/workflow-completion.cjs');
 const deps={withState:fn=>fn(f.state),herdr:async args=>args[0]==='agent'?{result:{agents:[]}}:args[1]==='get'?{result:{pane:{pane_id:worker.paneId,workspace_id:worker.workspaceId,terminal_id:worker.allocationTerminalId}}}:{result:{process_info:{pane_id:worker.paneId,shell_pid:123,foreground_process_group_id:123,foreground_processes:[{pid:123,name:'bash'}]}}}};
 const before=JSON.stringify(t.workflow.ledger);assert.equal(status.view(t).cleanup_pending,true);
 const mismatched=structuredClone(f.state),other=mismatched.sessions[f.sid],wrong={...deps,withState:fn=>fn(mismatched),herdr:async args=>args[0]==='agent'?{result:{agents:[]}}:args[1]==='get'?{result:{pane:{pane_id:worker.paneId,workspace_id:worker.workspaceId,terminal_id:'replacement-terminal'}}}:{result:{process_info:{pane_id:worker.paneId,shell_pid:123,foreground_process_group_id:123,foreground_processes:[{pid:123,name:'bash'}]}}}};
 const otherReview=await recovery.recover(owner,s.tag,undefined,undefined,wrong);
 await recovery.recover(owner,s.tag,otherReview.proof,undefined,wrong);
 assert.equal(other.status,'closed');assert.equal(other.tasks[0].workflow.cleanup,undefined);assert.equal(status.view(other.tasks[0]).cleanup_pending,true);
 await assert.rejects(recovery.recover('foreign',s.tag,undefined,undefined,deps),/ownership/);
 const review=await recovery.recover(owner,s.tag,undefined,undefined,deps);
 assert.equal(t.workflow.cleanup,undefined);assert.equal(worker.phase,'exiting');
 await assert.rejects(recovery.recover(owner,s.tag,review.proof+'changed',undefined,deps),/changed after review/);
 assert.equal(t.workflow.cleanup,undefined);
 const savedPin=t.assignmentWorkers[role].paneId;t.assignmentWorkers[role].paneId='changed-after-review';await assert.rejects(recovery.recover(owner,s.tag,review.proof,undefined,deps),/changed after review/);t.assignmentWorkers[role].paneId=savedPin;
 await recovery.recover(owner,s.tag,review.proof,undefined,deps);
 assert.equal(s.status,'closed');
 assert.equal(status.view(t).cleanup_pending,false);assert.equal(status.view(t).cleanup_verified,true);
 assert.equal(status.view(t).status,'cancelled');assert.equal(status.view(t).graph_status,'cancelling');assert.equal(status.view(t).steps.find(step=>step.id==='read').status,'uncertain');assert.equal(status.view(t).completion_verified,false);
 assert.match(status.view(t).notice,/do not resend/i);assert.equal(completion.valid(t),false);assert.equal(JSON.stringify(t.workflow.ledger),before);
 assert.equal(history.ownerArchivePlan(f.state,owner,{ids:[t.id]}).records.length,1);
 assert.throws(()=>change(t,{kind:'reserve',...ident},true),/cancelled/);
 for(const mutate of [q=>q.assignmentWorkers[role].paneId='different',q=>q.assignmentIds[role]=id(),q=>q.assignmentAttempts[0].invalidatedAt=now(),q=>q.workflow.cleanup.exitVerifiedAt='2000-01-01T00:00:00.000Z',q=>q.workflow.cleanup.fingerprint='f'.repeat(64),q=>q.lifecycleRequest={kind:'other'},q=>q.specialists.push('engineer')]){
  const q=structuredClone(t);mutate(q);assert.equal(status.view(q).cleanup_pending,true);assert.notEqual(status.view(q).cleanup_verified,true);
 }
});
test('each authorized task detail projects workflow once and a fresh read fails closed on damaged proof metadata',async t=>{
 const f=await fixture(),history=require('../src/tasks/task-history.cjs'),status=require('../src/tasks/workflow-status.cjs'),original=status.view;let calls=0;
 t.mock.method(status,'view',(...args)=>{calls++;return original(...args);});
 const first=history.dashboardLocalRead(f.task.id,f.state,c.config().projects).view;
 assert.equal(calls,1);assert.equal(first.workflow.status,'ready');assert.equal(first.workflow.cleanup_pending,false);
 f.task.state='cancelled';f.task.cancelRequestedAt=now();change(f.task,{kind:'cancel'});assert.equal(history.dashboardLocalRead(f.task.id,f.state,c.config().projects).view.dashboard.can_archive,true);
 f.task.workflow.proofs=[{unexpected:true}];calls=0;
 const next=history.dashboardLocalRead(f.task.id,f.state,c.config().projects).view;
 assert.equal(calls,1);assert.equal(next.workflow.graph_status,'unverified');assert.equal(next.owner_action_required,true);assert.equal(next.dashboard.can_archive,false);
 assert.equal(status.view(f.task,{summary:true}).graph_status,'unverified');assert.equal(history.ownerArchivePlan(f.state,owner,{ids:[f.task.id]}).blocked,1);
 for(const malformed of [false,null,{}]){f.task.workflow.proofs=malformed;assert.equal(status.view(f.task,{summary:true}).graph_status,'unverified');}
});
test('manager pins the exact task runtime contract, denies caller pins and binds it to reviewed workflow authority',async()=>{
 const f=await fixture(),contract=require('../src/runtimes/runtime-contract.cjs'),authority=require('../src/tasks/workflow-authority.cjs');
 for(const [role,agent] of Object.entries(f.task.directoryAgentPlan))assert.deepEqual(f.task.runtimeContractPlan[role],{runtime:agent.runtime,version:1});
 assert.doesNotThrow(()=>contract.assertTaskVersion(f.task,'qa','codex'));
 const before=authority.derive(f.state,f.sid,f.task.id,c.config(),owner);
 assert.equal(before.scopeFingerprint,f.task.workflow.authority.scopeFingerprint);
 const legacy=structuredClone(f.state),old=legacy.sessions[f.sid].tasks[0];delete old.runtimeContractPlan;
 assert.notEqual(authority.derive(legacy,f.sid,old.id,c.config(),owner).scopeFingerprint,before.scopeFingerprint);
 const stale=structuredClone(f.state),changed=stale.sessions[f.sid].tasks[0];changed.runtimeContractPlan.qa.version=2;
 assert.throws(()=>authority.derive(stale,f.sid,changed.id,c.config(),owner),/runtime contract version/i);
 await assert.rejects(manager.requestTask({session_id:f.sid,runtimeContractPlan:{qa:{runtime:'codex',version:2}}}),/private dashboard approval/);
});
test('reviewed workflow records a verified native check failure even if QA completed delivering its report',async()=>{
 async function ready(){const f=await fixture();finish(f,settled(f,'notetaker','read'));finish(f,settled(f,'engineer','edit',{edit:true}));return f;}
 const claim={passed:false,commands:['node --test'],exitCodes:[1]},checks=[{command:'node --test',argv:['node','--test'],exitCode:1}];
 const f=await ready(),q=settled(f,'qa','test',{outcome:'completed',qa:claim,checks});
 assert.equal(V.verified(f.task),true);assert.equal(V.passed(f.task),false);
 const proof=derive(f,q);assert.equal(proof.settlement.outcome,'failed');assert.equal(proof.settlement.evidenceKind,'verified_test_failure');
 finish(f,q);const graph=ledger.view(f.task.workflow.ledger,f.task.workflow.authority);
 assert.equal(graph.steps.find(step=>step.id==='test').status,'failed');
 assert.equal(f.task.assignmentAttempts.find(a=>a.id===q.assignmentId).status,'completed');
 assert.equal(receipts.verify(f.task,f.task.workflow.authority,q.after).complete,false);
 assert.equal(require('../src/tasks/workflow-completion.cjs').valid(f.task),false);
 const status=require('../src/tasks/workflow-status.cjs').view(f.task);
 const testStep=status.steps.find(step=>step.id==='test');
 assert.match(testStep.reason,/report was collected.*check failed/i);
 assert.match(testStep.reason,/fresh owner review.*correction/i);
 const prompt=require('../src/tasks/workflow-coordinator-prompt.cjs').message(f.task,f.project);
 assert.match(prompt,/completed report.*failed check/i);
 const g=await ready(),unverified=settled(g,'qa','test',{outcome:'completed',qa:claim,checks:[]});assert.equal(derive(g,unverified).settlement.outcome,'blocked');
 const h=await ready(),blocked=settled(h,'qa','test',{outcome:'blocked'});assert.equal(derive(h,blocked).settlement.outcome,'blocked');
});

test('offline transport proof binds the exact committed read intent, prompt, and native terminal without claiming completion',async()=>{
 const f=await fixture(),t=f.task,plans=require('../src/tasks/workflow-plan.cjs'),role='notetaker',agentId=t.directoryAgentPlan[role].id,attemptId=id(),assignmentId=id();
 const proposal={schema:2,executionPolicy:{mode:'parallel-read-only',maxReaders:2},steps:t.workflow.ledger.plan.steps.map(s=>({id:s.id,goal:s.goal,capability:s.capability,dependsOn:s.dependsOn,...(s.agentId?{agentId:s.agentId}:{})}))};
 t.workflow.ledger=ledger.create(plans.create(proposal,t.workflow.authority),t.workflow.authority);t.state='running';
 const before=dir.inspect(f.project),ident={stepId:'read',agentId,attemptId},nativeSessionId=crypto.randomUUID(),prompt='Exact reviewed synthetic read prompt '+assignmentId;
 const worker={name:'reader',paneId:'reader-pane',workspaceId:'workspace',allocationTerminalId:'reader-terminal',nativeSessionId,codexSessionId:nativeSessionId,initializationToken:'ROLE_READY_'+id().slice(0,12),cwd:f.project,agentId,harness:'codex',phase:'ready',projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,permissionProfileIdentity:t.permissionProfilePlan[role],sandboxMode:'read-only'};
 change(t,{kind:'reserve',...ident},true);T.begin(t,role,assignmentId,'delegate',now());A.start(t,role,assignmentId,before,now());t.specialists=[role];t.assignmentWorkers={[role]:{...worker,assignmentId,promptHash:V.digest(prompt)}};
 const effect=change(t,{kind:'dispatch',...ident,assignmentId},true).effect;
 const response={result:{type:'agent_prompted',agent:{name:worker.name,agent:'codex',pane_id:worker.paneId,workspace_id:worker.workspaceId,terminal_id:worker.allocationTerminalId,agent_session:{kind:'id',value:nativeSessionId},cwd:f.project,agent_status:'working',interactive_ready:false}}};
 const transport=require('../src/tasks/workflow-transport-receipt.cjs'),snapshot=structuredClone(t);
 const submit=(w=worker,e=effect,p=prompt,r=response)=>transport.record(t,t.workflow.authority,role,w,e,p,r,now());
 for(const mutation of [
  ()=>submit({...worker,sandboxMode:'workspace-write'}),
  ()=>submit(worker,{...effect,assignmentId:id()}),
  ()=>submit(worker,effect,'Substituted prompt'),
  ()=>submit(worker,effect,prompt,{result:{...response.result,type:'agent_get'}}),
  ()=>submit(worker,effect,prompt,{result:{...response.result,agent:{...response.result.agent,terminal_id:'foreign'}}}),
  ()=>submit(worker,effect,prompt,{result:{...response.result,agent:{...response.result.agent,agent_session:{kind:'id',value:crypto.randomUUID()}}}}),
  ()=>submit(worker,effect,prompt,{result:{...response.result,agent:{...response.result.agent,agent_session:null}}}),
  ()=>submit(worker,effect,prompt,{result:{...response.result,agent:{...response.result.agent,agent_status:'blocked'}}})
 ]){assert.throws(mutation,/transport|identity|assignment|permission|worker|prompt/i);assert.deepEqual(t,snapshot);}
 const recorded=submit();assert.equal(recorded.receipt.status,'transport_accepted');assert.equal(recorded.effect,null);
 assert.equal(ledger.view(t.workflow.ledger,t.workflow.authority).activeCount,1);assert.equal(t.workflow.transportReceipts.length,1);
 assert.equal(t.assignmentResults?.[role],undefined);assert.doesNotThrow(()=>transport.verifyHistory(t,t.workflow.authority));
 const unverifiedStart=structuredClone(t);
 change(unverifiedStart,{kind:'native_start',proof:{...ident,assignmentId,taskId:t.id,planFingerprint:t.workflow.ledger.plan.fingerprint,turnId:'fabricated-turn',startedAt:now(),startReceiptSha256:'0'.repeat(64)}});
 assert.throws(()=>receipts.verify(unverifiedStart,unverifiedStart.workflow.authority,before),/native start.*unverified/i);
 assert.deepEqual(require('../src/tasks/task-reservations.cjs').capacityView({sessions:{one:{workers:{},tasks:[unverifiedStart]}}},2),{reserved:null,limit:2,status:'unverified'});
 const serialized=JSON.stringify(t.workflow.transportReceipts);assert.equal(serialized.includes(prompt),false);assert.equal(serialized.includes(worker.initializationToken),false);
 const after=structuredClone(t);assert.throws(()=>submit(),/pending|duplicate/i);assert.deepEqual(t,after);
 const corrupt=structuredClone(t);corrupt.workflow.transportReceipts[0].promptSha256='0'.repeat(64);assert.throws(()=>transport.verifyHistory(corrupt,corrupt.workflow.authority),/transport.*receipt/i);
 const missing=structuredClone(t);missing.workflow.transportReceipts=[];assert.throws(()=>transport.verifyHistory(missing,missing.workflow.authority),/transport.*receipt/i);
 assert.throws(()=>receipts.verify(missing,missing.workflow.authority,before),/transport.*receipt/i);
 const reportText='Synthetic captured report\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':'+JSON.stringify({outcome:'completed',requests:[]}),assignmentPrompt='TASK '+t.id+' / PROJECT '+t.projectKey+' / ROLE '+role+' / MODE '+t.mode+'\nCURRENT ASSIGNMENT ID: '+assignmentId+'.';
 F.write(process.env.CODEX_HOME,worker,[...F.initial(worker),...F.turn(worker,t,assignmentId,assignmentPrompt,reportText,[])]);
 const final=require('../src/evidence/qa-transcript.cjs').assignmentFinal(worker,t,role,process.env.CODEX_HOME);assert.equal(final,reportText);
 const report=A.parseCapturedReport(t,role,final,before,final),file=R.workerCapture(t,role,final);assert.ok(report);
 t.workerReports={[role]:file};t.reportsRead={[role]:now()};t.delegations[role]='done';A.record(t,role,report,before,now());T.record(t,role,report,final,file,null,now());
 const proof=receipts.record(t,t.workflow.authority,role,worker,final,before,now());
 assert.equal(proof.settlement.outcome,'succeeded');assert.equal(proof.settlement.evidenceKind,'verified_read_report');assert.equal(ledger.view(t.workflow.ledger,t.workflow.authority).activeCount,1);
 assert.equal(receipts.verify(t,t.workflow.authority,before).verifiedReceipts,1);assert.equal(t.workflow.transportReceipts.length,1);
 // Pure event hash alone is not a native resource exit. Until the adapter is
 // available, ordinary durable history must reject any claimed reader release.
 const forged=structuredClone(t);
 change(forged,{kind:'reader_release',proof:{...ident,assignmentId,taskId:t.id,planFingerprint:t.workflow.ledger.plan.fingerprint,reportSha256:proof.settlement.reportSha256,releaseReceiptSha256:'1'.repeat(64)}});
 assert.equal(ledger.view(forged.workflow.ledger,forged.workflow.authority).activeCount,0);
 assert.throws(()=>receipts.verify(forged,forged.workflow.authority,before),/release.*proof|release.*unverified/i);
 const capacity=require('../src/tasks/task-reservations.cjs'),snapshotFor=task=>({sessions:{one:{workers:{},tasks:[task]},other:{workers:{engineer:{phase:'ready'}},tasks:[]}}});
 // Settled logical reader still counts once even when the physical record is
 // absent; an independent session has one additional slot, not the held reader.
 const recordedOnly=structuredClone(t);recordedOnly.specialists=[];
 assert.deepEqual(capacity.capacityView(snapshotFor(recordedOnly),3),{reserved:2,limit:3});
 assert.doesNotThrow(()=>capacity.createReservationPolicy(()=>({maxActiveSpecialists:3})).assertCapacity(snapshotFor(recordedOnly),'third',['qa']));
 assert.throws(()=>capacity.createReservationPolicy(()=>({maxActiveSpecialists:2})).assertCapacity(snapshotFor(recordedOnly),'third',['qa']),/capacity full/i);
 forged.specialists=[];assert.deepEqual(capacity.capacityView(snapshotFor(forged),3),{reserved:null,limit:3,status:'unverified'});
 assert.throws(()=>capacity.occupiedKeys(snapshotFor(forged)),/unverified/i);
 // Exact release is produced by the existing owned resource lifecycle, not
 // by the graph's assertion that a read succeeded.
 const resource=require('../src/lifecycle/resource-evidence.cjs'),releaseId=id(),archived=resource.archiveReport(t,role,releaseId);
 const release={id:releaseId,role,name:worker.name,paneId:worker.paneId,workspaceId:worker.workspaceId,initializationToken:worker.initializationToken,harness:'codex',projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,nativeSessionId,assignmentId,requestedAt:now(),status:'prepared',report:archived};
 t.resourceReleases=[release];t.lifecycleRequest={action:'release',role,receiptId:releaseId,at:now()};
 const exited={...worker,role,phase:'exited',exitRequestedAt:now(),exitedAt:now(),exitShellPid:4312,exitShellOutputHash:'d'.repeat(64),agentStartedAt:now()};
 const priorRelease=structuredClone(t);
 assert.throws(()=>resource.finalize(t,{...exited,allocationTerminalId:'other-terminal'},release,now()),/reader.*identity|reader.*exit|release.*proof/i);
 assert.deepEqual(t,priorRelease);
 assert.throws(()=>resource.finalize(t,{...exited,permissionProfileIdentity:'0'.repeat(64)},release,now()),/reader.*identity|reader.*exit|release.*proof/i);
 assert.deepEqual(t,priorRelease);
 assert.throws(()=>resource.finalize(t,exited,structuredClone(release),now()),/reader.*identity|reader.*exit|release.*proof/i);
 assert.throws(()=>resource.finalize(t,{...exited,exitShellOutputHash:null},release,now()),/reader.*identity|reader.*exit|release.*proof/i);
 assert.deepEqual(t,priorRelease);
 const result=resource.finalize(t,exited,release,now());assert.equal(result.status,'verified');assert.equal(Object.hasOwn(result,'readerExit'),false);
 assert.equal(release.readerExit.terminalId,worker.allocationTerminalId);
 assert.equal(release.readerExit.nativeSessionId,nativeSessionId);
 assert.equal(release.readerExit.exitShellPid,4312);
 const readerRelease=require('../src/tasks/workflow-reader-release.cjs');
 const savedBeforeRelease=structuredClone(t);
 // State must reject a pending or altered exact receipt without updating the graph.
 for(const mutation of [
  x=>x.resourceReleases[0].status='exit_pending',
  x=>x.resourceReleases[0].readerExit.terminalId='foreign-terminal',
  x=>x.resourceReleases[0].readerExit.exitShellPid=0,
  x=>x.resourceReleases[0].report.sha256='1'.repeat(64),
  x=>x.resourceReleases.push(structuredClone(x.resourceReleases[0]))
 ]){const invalid=structuredClone(savedBeforeRelease);mutation(invalid);const snapshot=structuredClone(invalid);assert.throws(()=>readerRelease.record(invalid,invalid.workflow.authority,assignmentId,now()),/release|receipt/i);assert.deepEqual(invalid,snapshot);}
 const admitted=readerRelease.record(t,t.workflow.authority,assignmentId,now());assert.equal(admitted.effect,null);assert.equal(admitted.receipt.status,'released');
 assert.equal(ledger.view(t.workflow.ledger,t.workflow.authority).activeCount,0);
 assert.equal(receipts.verify(t,t.workflow.authority,before).verifiedReceipts,1);
 assert.deepEqual(capacity.capacityView(snapshotFor(t),3),{reserved:1,limit:3});
 const savedReleased=structuredClone(t),again=readerRelease.record(t,t.workflow.authority,assignmentId,now());assert.equal(again.replayed,true);assert.equal(again.effect,null);assert.deepEqual(t,savedReleased);
 // A later role binding cannot substitute for this historical release.
 const reused=structuredClone(t);reused.assignmentIds[role]=id();reused.assignmentWorkers[role]={...worker,name:'later-reader',assignmentId:reused.assignmentIds[role]};
 assert.equal(readerRelease.record(reused,reused.workflow.authority,assignmentId,now()).replayed,true);
 assert.equal(receipts.verify(reused,reused.workflow.authority,before).verifiedReceipts,1);
 const damaged=structuredClone(t);damaged.resourceReleases[0].readerExit.exitShellPid=4321;
 assert.throws(()=>receipts.verify(damaged,damaged.workflow.authority,before),/release|receipt/i);
 assert.deepEqual(capacity.capacityView(snapshotFor(damaged),3),{reserved:null,limit:3,status:'unverified'});
 const archiveFile=path.join(R.directory(t),release.report.file),archiveBytes=fs.readFileSync(archiveFile);
 try{fs.writeFileSync(archiveFile,'changed release archive');assert.throws(()=>receipts.verify(t,t.workflow.authority,before),/release.*archive|archive.*integrity/i);}finally{fs.writeFileSync(archiveFile,archiveBytes);}
 assert.equal(receipts.verify(t,t.workflow.authority,before).verifiedReceipts,1);
 assert.deepEqual(t.specialists,[]);
 // The exact released read epoch remains verifiable after a real synthetic
 // edit and separate QA transcript at the next checkpoint. No native route
 // or final completion seal is approved by this fixture.
 const edit=settled(f,'engineer','edit',{edit:true});assert.equal(finish(f,edit).settlement.outcome,'succeeded');
 const qa=settled(f,'qa','test',{qa:{passed:true,commands:['node --test'],exitCodes:[0]},checks:[{command:'node --test',argv:['node','--test'],exitCode:0}]});
 assert.equal(finish(f,qa).settlement.evidenceKind,'verified_test_pass');
 assert.deepEqual(receipts.verify(t,t.workflow.authority,qa.after),{complete:true,status:'completed',verifiedReceipts:3});
 assert.equal(require('../src/tasks/workflow-completion.cjs').valid(t),false);
});

test('native reader start receipt observes the exact bounded Codex transcript and no queued-only peer dispatch',async()=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),config=JSON.parse(original),model='gpt-6-luna';
 config.useModelOverrides=true;for(const a of config.agents)a.model=model;
 config.agents.push({role:'analyst',model,effort:'low',instructions:'analyst.md'});
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
 try{
  const f=await fixture([model],true),t=f.task,role='notetaker',agentId=t.directoryAgentPlan[role].id,other=t.directoryAgentPlan.analyst.id,assignmentId=id();let attemptId,peerAttempt;
  // This detached scenario supplies its own registry. Earlier tests registered
  // durable synthetic sessions; those are not part of this scenario. Explicit
  // external reservations below still exercise the global capacity guard.
  f.state.sessions={[f.sid]:f.state.sessions[f.sid]};
  t.state='running';
  const before=dir.inspect(f.project),nativeSessionId=crypto.randomUUID();
  const worker={role,name:require('../src/session-identity.cjs').agentName(f.state.sessions[f.sid],role),paneId:'reader-pane',workspaceId:'workspace',allocationTerminalId:'reader-terminal',nativeSessionId,codexSessionId:nativeSessionId,initializationToken:'ROLE_READY_'+id().slice(0,12),cwd:f.project,agentId,harness:'codex',runtimeContractVersion:1,initialized:true,phase:'ready',projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,permissionProfileIdentity:t.permissionProfilePlan[role],sandboxMode:'read-only',model};
  const firstStep=t.workflow.ledger.plan.steps.find(s=>s.id==='read'),prompt=require('../src/assignments/worker-turn-instruction.cjs').parallelRead(t,role,worker,firstStep,assignmentId),initialRegistry=c.readState().sessions,parallel=require('../src/tasks/workflow-parallel-intent.cjs');
  try{
   await c.withState(st=>{st.sessions=structuredClone(f.state.sessions);});
   const bind=state=>({state,sessionId:f.sid,taskId:t.id,config,owner});
   attemptId=(await c.withState(st=>parallel.reserve(bind(st),{kind:'reserve',requestId:'first-'+id(),stepId:'read',agentId},now()))).receipt.attemptId;
   peerAttempt=(await c.withState(st=>parallel.reserve(bind(st),{kind:'reserve',requestId:'peer-'+id(),stepId:'other',agentId:other},now()))).receipt.attemptId;
   const selected={stepId:'read',agentId,attemptId},request={sessionId:f.sid,taskId:t.id,selected};
   const allocate=require('../src/tasks/workflow-parallel-allocation.cjs').createMockAllocator({withState:c.withState,readConfig:()=>config,owner:()=>owner,now,startMock:async()=>{await c.withState(st=>{st.sessions[f.sid].workers[role]=worker;});return worker;}});
   assert.equal((await allocate(request)).status,'ready');
   const dispatcher=require('../src/tasks/workflow-parallel-dispatch.cjs').createMockDispatcher({withState:c.withState,readConfig:()=>config,owner:()=>owner,now,sendMock:payload=>{assert.equal(payload.prompt,prompt);return {result:{type:'agent_prompted',agent:{name:worker.name,agent:'codex',pane_id:worker.paneId,workspace_id:worker.workspaceId,terminal_id:worker.allocationTerminalId,agent_session:{kind:'id',value:nativeSessionId},cwd:f.project,agent_status:'idle',interactive_ready:true}}};}});
   assert.equal((await dispatcher({...request,selected:{...selected,assignmentId}})).status,'transport_accepted');
   const stored=c.readState().sessions[f.sid];Object.assign(t,stored.tasks[0]);f.state.sessions[f.sid].workers=stored.workers;
  }finally{await c.withState(st=>{st.sessions=initialRegistry;});}
  assert.throws(()=>change(t,{kind:'dispatch',stepId:'other',agentId:other,attemptId:peerAttempt,assignmentId:id()},true),/native.*start/i);
  const start=require('../src/tasks/workflow-native-start.cjs'),submit=(w=worker)=>start.record(t,t.workflow.authority,role,w,assignmentId,now(),process.env.CODEX_HOME),saved=structuredClone(t);
  assert.throws(()=>submit(),/start.*unverified|transcript/i);assert.deepEqual(t,saved);
  const turn='exact-native-turn',when=now(),rows=[...F.initial(worker),{...F.event('task_started',{turn_id:turn}),timestamp:when},{type:'turn_context',payload:{turn_id:turn,cwd:f.project,model}},F.message('user',prompt)];
  for(const mutate of [
   a=>{a[3].payload.model='wrong-model';},a=>{a[4].payload.content[0].text+=' wrong';},
   a=>{a[2].timestamp='2000-01-01T00:00:00.000Z';},a=>a.push(F.message('user',prompt)),
   a=>a.push(F.event('turn_aborted',{turn_id:turn}))
  ]){const bad=structuredClone(rows);mutate(bad);F.write(process.env.CODEX_HOME,worker,bad);assert.throws(()=>submit(),/start.*unverified|transcript/i);assert.deepEqual(t,saved);}
  F.write(process.env.CODEX_HOME,worker,rows);
  assert.throws(()=>submit({...worker,allocationTerminalId:'foreign'}),/worker|identity|receipt/i);assert.deepEqual(t,saved);
  const started=submit();assert.equal(started.receipt.status,'native_started');assert.equal(started.effect,null);
  assert.equal(t.workflow.nativeStartReceipts.length,1);assert.equal(t.workflow.nativeStartReceipts[0].turnId,turn);
  assert.equal(JSON.stringify(t.workflow.nativeStartReceipts).includes(prompt),false);
  assert.equal(ledger.view(t.workflow.ledger,t.workflow.authority).activeCount,2);
  assert.equal(receipts.verify(t,t.workflow.authority,before).complete,false);
  const after=structuredClone(t);assert.equal(submit().replayed,true);assert.deepEqual(t,after);
  const damaged=structuredClone(t);damaged.workflow.nativeStartReceipts[0].turnId='different-turn';
  assert.throws(()=>receipts.verify(damaged,damaged.workflow.authority,before),/start.*proof|start.*receipt/i);
  assert.deepEqual(require('../src/tasks/task-reservations.cjs').capacityView({sessions:{one:{workers:{},tasks:[damaged]}}},2),{reserved:null,limit:2,status:'unverified'});
  const parallelCapacity=require('../src/tasks/workflow-parallel-capacity.cjs'),baseCtx={state:f.state,sessionId:f.sid,taskId:t.id,config,authority:t.workflow.authority};
  const ownCapacity=parallelCapacity.context(baseCtx,now());
  assert.equal(ownCapacity.capacity.externalActive,0);assert.equal(ownCapacity.capacity.limit,2);assert.equal(ownCapacity.capacity.writerBusy,false);
  const separate=structuredClone(f.state);separate.sessions.otherPhysical={workers:{qa:{phase:'ready'}},tasks:[]};
  const occupiedCapacity=parallelCapacity.context({...baseCtx,state:separate},now());assert.equal(occupiedCapacity.capacity.externalActive,1);
  for(const [retainedRole,retained] of [['engineer',{role:'engineer',agentId:t.directoryAgentPlan.engineer.id,sandboxMode:'workspace-write',phase:'ready'}],['qa',{role:'qa',agentId:t.directoryAgentPlan.qa.id,sandboxMode:'read-only',phase:'ready'}],['unknown',{phase:'ready'}]]){
   const retainedState=structuredClone(f.state);retainedState.sessions[f.sid].workers[retainedRole]=retained;
   assert.equal(parallelCapacity.context({...baseCtx,state:retainedState},now()).capacity.writerBusy,true,'retained writer/check/unknown resource blocks new reads');
  }
  assert.throws(()=>ledger.apply(t.workflow.ledger,t.workflow.authority,{kind:'dispatch',requestId:id(),expectedRevision:t.workflow.ledger.events.length,stepId:'other',agentId:other,attemptId:peerAttempt,assignmentId:id()},occupiedCapacity),/capacity/i);
  const overlapping=structuredClone(f.state);overlapping.sessions.unrelated={workers:{},tasks:[{id:'fresh-overlap',state:'running',checkoutIdentity:t.checkoutIdentity,specialists:[]}]};
  assert.equal(parallelCapacity.context({...baseCtx,state:overlapping},now()).capacity.writerBusy,true);
  const terminalOverlap=structuredClone(f.state);terminalOverlap.sessions.previous={workers:{engineer:{phase:'ready',checkoutIdentity:t.checkoutIdentity,sandboxMode:'workspace-write'}},tasks:[{id:'past',state:'completed',checkoutIdentity:t.checkoutIdentity,specialists:[]}]};
  assert.equal(parallelCapacity.context({...baseCtx,state:terminalOverlap},now()).capacity.writerBusy,true);
  terminalOverlap.sessions.previous.workers.engineer.phase='exited';assert.equal(parallelCapacity.context({...baseCtx,state:terminalOverlap},now()).capacity.writerBusy,false);
  assert.equal(occupiedCapacity.capacity.writerBusy,false,'unrelated physical slot does not fabricate checkout overlap');
  const low=parallelCapacity.context({...baseCtx,config:{...config,maxActiveSpecialists:1}},now());assert.equal(low.capacity.limit,1);
  assert.throws(()=>ledger.apply(t.workflow.ledger,t.workflow.authority,{kind:'dispatch',requestId:id(),expectedRevision:t.workflow.ledger.events.length,stepId:'other',agentId:other,attemptId:peerAttempt,assignmentId:id()},low),/capacity/i);
  const peerAssignment=id(),beforeSerial=structuredClone(t);
  // The real assignment adapter is intentionally still serial. This is the
  // next integration gate, not native parallel acceptance: do not bypass it.
  assert.throws(()=>A.start(t,'analyst',peerAssignment,before,now()),/Another specialist assignment is not settled/i);
  assert.deepEqual(t,beforeSerial);
  assert.throws(()=>A.start(t,'analyst',peerAssignment,before,now(),{parallelReadGrant:{}}),/grant|unverified|not settled/i);
  assert.deepEqual(t,beforeSerial);
  const peerRole='analyst',peerSession=crypto.randomUUID(),peerGoal='Inspect the independent requirements';

  const peer={...worker,role:peerRole,name:require('../src/session-identity.cjs').agentName(f.state.sessions[f.sid],peerRole),initialized:true,runtimeContractVersion:1,paneId:'peer-pane',allocationTerminalId:'peer-terminal',nativeSessionId:peerSession,codexSessionId:peerSession,initializationToken:'ROLE_READY_'+id().slice(0,12),agentId:other,permissionProfileIdentity:t.permissionProfilePlan[peerRole]};
  const peerPrompt=require('../src/assignments/worker-turn-instruction.cjs').parallelRead(t,peerRole,peer,t.workflow.ledger.plan.steps.find(s=>s.id==='other'),peerAssignment);
  assert.throws(()=>require('../src/assignments/worker-turn-instruction.cjs').parallelRead(t,peerRole,peer,{...t.workflow.ledger.plan.steps.find(s=>s.id==='other'),goal:'Unreviewed arbitrary objective'},peerAssignment),/reviewed.*goal/i);
  assert.ok(peerPrompt.includes('No file edits authorized for this role'));
  assert.ok(peerPrompt.includes('Never auto-approve, launch subagents, or use hosted connectors.'));
  assert.ok(peerPrompt.includes('CURRENT ASSIGNMENT ID: '+peerAssignment+'.'));

  // Allocate the selected reader through the same lock-backed mock service
  // before delegation. The first reader is an independent transcript fixture.
  f.state.sessions[f.sid].workers={[role]:worker};
  const transaction=require('../src/tasks/workflow-parallel-intent.cjs'),selected={stepId:'other',agentId:other,attemptId:peerAttempt,assignmentId:peerAssignment};
  const txCtx={state:f.state,sessionId:f.sid,taskId:t.id,config,owner};
  // Red: inserting a worker record + specialist role without exact completed
  // allocation evidence must not be enough to delegate.
  const forged=structuredClone(f.state);forged.sessions[f.sid].workers[peerRole]=peer;forged.sessions[f.sid].tasks[0].specialists.push(peerRole);
  assert.throws(()=>transaction.begin({...txCtx,state:forged},selected,peerGoal,before,peerPrompt,now()),/allocation.*proof|allocation.*receipt/i);
  const originalAllocationRegistry=c.readState().sessions;
  try{
   await c.withState(st=>{st.sessions=structuredClone(f.state.sessions);});
   const allocation=require('../src/tasks/workflow-parallel-allocation.cjs').createMockAllocator({withState:c.withState,readConfig:()=>config,owner:()=>owner,now,startMock:async()=>{await c.withState(st=>{st.sessions[f.sid].workers[peerRole]=peer;});return peer;}});
   assert.equal((await allocation({sessionId:f.sid,taskId:t.id,selected:{stepId:selected.stepId,agentId:selected.agentId,attemptId:selected.attemptId}})).status,'ready');
   const stored=c.readState().sessions[f.sid];f.state.sessions[f.sid].workers=stored.workers;t.specialists=stored.tasks[0].specialists;t.workflow=stored.tasks[0].workflow;
  }finally{await c.withState(st=>{st.sessions=originalAllocationRegistry;});}
  const snapshot=structuredClone(f.state);
  assert.equal(t.workflow.mockAllocationReceipts.length,2);
  for(const mutate of [s=>{delete s.sessions[f.sid].tasks[0].workflow.mockAllocationReceipts;},s=>{s.sessions[f.sid].tasks[0].workflow.mockAllocationReceipts.find(rec=>rec.attemptId===peerAttempt).workerSha256='0'.repeat(64);},s=>{s.sessions[f.sid].workers[peerRole].allocationTerminalId='replacement';},s=>{const rec=s.sessions[f.sid].tasks[0].workflow.mockAllocationReceipts.find(rec=>rec.attemptId===peerAttempt);rec.allocatedAt='2000-01-01T00:00:00.000Z';const {fingerprint,...body}=rec;assert.ok(fingerprint);rec.fingerprint=crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');}]){const state=structuredClone(snapshot);mutate(state);const untouched=structuredClone(state);assert.throws(()=>transaction.begin({...txCtx,state},selected,peerGoal,before,peerPrompt,now()),/allocation.*proof|allocation.*receipt/i);assert.deepEqual(state,untouched);}
  for(const mutate of [
   c=>({...c,owner:'f'.repeat(64)}),
   c=>({...c,config:{...c.config,maxActiveSpecialists:1}}),
   c=>{const x=structuredClone(c);x.state.sessions[f.sid].workers[peerRole].permissionProfileIdentity='0'.repeat(64);return x;},
   c=>{const x=structuredClone(c);x.state.sessions[f.sid].workers[role].allocationTerminalId='foreign-terminal';return x;},
   c=>{const x=structuredClone(c);const q=x.state.sessions[f.sid];q.workers[role].allocationTerminalId='foreign-terminal';q.tasks.find(y=>y.id===t.id).assignmentWorkers[role].allocationTerminalId='foreign-terminal';return x;},
   c=>{const x=structuredClone(c);x.state.sessions[f.sid].workers[role].model='different-model';return x;},
   c=>{const x=structuredClone(c);x.state.sessions[f.sid].workers[role].codexSessionId=crypto.randomUUID();return x;},
   c=>{const x=structuredClone(c);x.state.sessions[f.sid].tasks.find(y=>y.id===t.id).workflow.nativeStartReceipts[0].turnId='foreign';return x;}
  ]){const invalid=mutate(txCtx),savedInvalid=structuredClone(invalid.state);assert.throws(()=>transaction.begin(invalid,selected,peerGoal,before,peerPrompt,now()),/owner|capacity|worker|start|proof|authority/i);assert.deepEqual(invalid.state,savedInvalid);}
  assert.throws(()=>transaction.begin(txCtx,selected,'Changed goal',before,peerPrompt,now()),/goal|review/i);
  assert.throws(()=>transaction.begin(txCtx,selected,peerGoal,before,peerPrompt+'\nUnreviewed instruction: change the sample file.',now()),/prompt|review/i);

  assert.deepEqual(f.state,snapshot);
  // Each invalid attempt starts from an isolated copy of the exact reviewed registry.
  // A failed pre-effect verification consumes that in-memory authorization.
  for(const mutate of [
   x=>{x.ctx.owner='f'.repeat(64);},
   x=>{x.ctx.config={...config,maxActiveSpecialists:1};},
   x=>{x.ctx.state.sessions.external={workers:{qa:{phase:'ready'}},tasks:[]};},
   x=>{x.ctx.state.sessions[f.sid].workers[role].allocationTerminalId='replaced';},
   x=>{x.ctx.state.sessions[f.sid].workers[peerRole].allocationTerminalId='replaced';},
   x=>{const y=x.ctx.state.sessions[f.sid];y.workers[peerRole].allocationTerminalId='replaced';y.tasks.find(z=>z.id===t.id).assignmentWorkers[peerRole].allocationTerminalId='replaced';},
   x=>{x.ctx.state.sessions[f.sid].tasks.find(z=>z.id===t.id).cancelRequestedAt=now();},
   x=>{x.ctx.state.sessions[f.sid].tasks.find(z=>z.id===t.id).workflow.ledger.events.at(-1).fingerprint='0'.repeat(64);},
   x=>{x.ctx.state.sessions[f.sid].tasks.find(z=>z.id===t.id).deadlineAt='2000-01-01T00:00:00.000Z';},
   x=>{x.ctx.state.sessions[f.sid].tasks.find(z=>z.id===t.id).workflow.nativeStartReceipts[0].terminalId='foreign';},
   x=>{delete x.ctx.state.sessions[f.sid].tasks.find(z=>z.id===t.id).workflow.mockAllocationReceipts;},
   x=>{x.prompt+=' changed';},
   x=>{x.ctx.state.sessions[f.sid].workers[peerRole].reportTool=true;},
   x=>{x.effect={...x.effect};},
  ]){const ctx={...txCtx,state:structuredClone(snapshot)},commit=transaction.begin(ctx,selected,peerGoal,before,peerPrompt,now()),x={ctx,effect:commit.effect,prompt:peerPrompt};mutate(x);const savedState=structuredClone(ctx.state);assert.throws(()=>transaction.verifyBeforeEffect(x.ctx,x.effect,x.prompt,now()),/parallel|workflow|owner|capacity|worker|proof|intent/i);assert.deepEqual(ctx.state,savedState);if(x.effect===commit.effect)assert.throws(()=>transaction.verifyBeforeEffect({...txCtx,state:ctx.state},commit.effect,peerPrompt,now()),/single-use intent/i);}
  {const ctx={...txCtx,state:structuredClone(snapshot)},commit=transaction.begin(ctx,selected,peerGoal,before,peerPrompt,now()),untouched=structuredClone(ctx.state);fs.writeFileSync(path.join(f.project,'sample.txt'),'unexpected change');try{assert.throws(()=>transaction.verifyBeforeEffect(ctx,commit.effect,peerPrompt,now()),/checkout|checkpoint|scope|change/i);assert.deepEqual(ctx.state,untouched);}finally{fs.writeFileSync(path.join(f.project,'sample.txt'),'before');}}
  // Exercise the durable state transaction with a mock-only transport. All
  // registry writes here are to this test file's disposable HSO_DATA_DIR.
  const D=require('../src/tasks/workflow-parallel-dispatch.cjs');
  const request={sessionId:f.sid,taskId:t.id,selected};
  const originalRegistry=c.readState().sessions;
  const reset=()=>c.withState(st=>{st.sessions=structuredClone(snapshot.sessions);});
  const savedTask=()=>c.readState().sessions[f.sid].tasks.find(y=>y.id===t.id);
  const observedAttempt=()=>ledger.view(savedTask().workflow.ledger,savedTask().workflow.authority).attempts.find(a=>a.attemptId===peerAttempt);
  const ack={result:{type:'agent_prompted',agent:{name:peer.name,agent:'codex',pane_id:peer.paneId,workspace_id:peer.workspaceId,terminal_id:peer.allocationTerminalId,agent_session:{kind:'id',value:peerSession},cwd:f.project,agent_status:'working',interactive_ready:false}}};
  const factory=(sendMock,withState=c.withState)=>D.createMockDispatcher({withState,readConfig:()=>config,owner:()=>owner,now,sendMock});
  try{
   await reset();let calls=0;
   const runner=factory(({effect,prompt,worker:destination})=>{calls++;assert.equal(observedAttempt().status,'dispatch_pending');assert.equal(effect.assignmentId,peerAssignment);assert.equal(prompt,peerPrompt);assert.equal(destination.allocationTerminalId,peer.allocationTerminalId);return ack;});
   const outcomes=await Promise.allSettled([runner(request),runner(request)]);
   assert.equal(calls,1);assert.equal(outcomes.filter(o=>o.status==='fulfilled'&&o.value.status==='transport_accepted').length,1);
   assert.equal(observedAttempt().status,'transport_accepted');assert.equal(savedTask().workflow.transportReceipts.length,2);assert.equal(savedTask().workflow.nativeStartReceipts.length,1);
   assert.equal(ledger.view(savedTask().workflow.ledger,savedTask().workflow.authority).activeCount,2);
   await assert.rejects(factory(()=>{calls++;})(request),/reservation|already|attempt/i);assert.equal(calls,1);
   await reset();calls=0;let locks=0;
   const staleLock=async fn=>{if(++locks===2)await c.withState(st=>{st.sessions[f.sid].workers[peerRole].allocationTerminalId='changed';});return c.withState(fn);};
   await assert.rejects(factory(()=>{calls++;return ack;},staleLock)(request),/worker|intent|prompt/i);assert.equal(calls,0);assert.equal(observedAttempt().status,'dispatch_pending');
   await reset();calls=0;const lost=await factory(()=>{calls++;throw Error('mock response lost');})(request);assert.equal(lost.status,'uncertain');assert.equal(calls,1);assert.equal(observedAttempt().status,'uncertain');assert.equal(savedTask().delegations[peerRole],'dispatch_uncertain');assert.equal(savedTask().workflow.transportReceipts.length,1);
   assert.equal(ledger.view(savedTask().workflow.ledger,savedTask().workflow.authority).activeCount,2);await assert.rejects(factory(()=>{calls++;})(request),/reservation|already|attempt/i);assert.equal(calls,1);
   await reset();calls=0;const bad=await factory(()=>{calls++;return {...ack,result:{...ack.result,agent:{...ack.result.agent,terminal_id:'foreign'}}};})(request);assert.equal(bad.status,'uncertain');assert.equal(calls,1);assert.equal(savedTask().workflow.transportReceipts.length,1);assert.equal(observedAttempt().status,'uncertain');
   await reset();calls=0;const rejected=await factory(()=>{calls++;return Promise.reject(Error('mock transport rejected'));})(request);assert.equal(rejected.status,'uncertain');assert.equal(calls,1);assert.equal(observedAttempt().status,'uncertain');
   await reset();calls=0;let crashLocks=0;
   await assert.rejects(factory(()=>{calls++;return ack;},fn=>{if(++crashLocks===2)throw Error('synthetic process exited before effect');return c.withState(fn);})(request),/process exited/);assert.equal(calls,0);assert.equal(observedAttempt().status,'dispatch_pending');await assert.rejects(factory(()=>{calls++;})(request),/reservation|already|attempt/i);assert.equal(calls,0);
   await reset();calls=0;let diskLocks=0;
   const diskChangeLock=async fn=>{if(++diskLocks===2)fs.writeFileSync(path.join(f.project,'sample.txt'),'unexpected');return c.withState(fn);};
   try{await assert.rejects(factory(()=>{calls++;return ack;},diskChangeLock)(request),/checkout|checkpoint|change/i);assert.equal(calls,0);assert.equal(observedAttempt().status,'dispatch_pending');}finally{fs.writeFileSync(path.join(f.project,'sample.txt'),'before');}
   await reset();calls=0;let finishChanged,enteredChanged;const startedChanged=new Promise(resolve=>{enteredChanged=resolve;});const staleResponse=factory(()=>{calls++;enteredChanged();return new Promise(resolve=>{finishChanged=resolve;});})(request);
   await startedChanged;await c.withState(st=>{const ss=st.sessions[f.sid];ss.workers[peerRole].allocationTerminalId='foreign';ss.tasks.find(y=>y.id===t.id).assignmentWorkers[peerRole].allocationTerminalId='foreign';});finishChanged(ack);const changed=await staleResponse;assert.equal(changed.status,'dispatch_pending_owner_review');assert.equal(calls,1);assert.equal(observedAttempt().status,'dispatch_pending');assert.equal(savedTask().workflow.transportReceipts.length,1);
   const testMode=process.env.HSO_TEST_MODE;try{delete process.env.HSO_TEST_MODE;assert.throws(()=>factory(()=>{throw Error('must not run');}),/test-only/);}finally{process.env.HSO_TEST_MODE=testMode;}
   await reset();let unblock,entered;const startedMock=new Promise(resolve=>{entered=resolve;}),pending=factory(()=>{entered();return new Promise(resolve=>{unblock=resolve;});})(request);
   await startedMock;await c.withState(st=>{const current=st.sessions[f.sid].tasks.find(y=>y.id===t.id);current.cancelRequestedAt=now();change(current,{kind:'cancel'});});unblock(ack);const cancelled=await pending;assert.equal(cancelled.status,'uncertain');assert.equal(savedTask().workflow.transportReceipts.length,1);assert.equal(observedAttempt().status,'uncertain');
   const terminal=c.readState(),ss=terminal.sessions[f.sid],tt=ss.tasks.find(y=>y.id===t.id),reservation=require('../src/tasks/task-reservations.cjs');
   tt.state='cancelled';ss.workers={};
   assert.deepEqual(reservation.capacityView(terminal,2),{reserved:2,limit:2},'terminal status and missing worker registry cannot release two unresolved native assignments');
   assert.equal(reservation.reservesCheckout(tt),true);
  }finally{await c.withState(st=>{st.sessions=originalRegistry;});}
  const committed=transaction.begin(txCtx,selected,peerGoal,before,peerPrompt,now());
  assert.equal(committed.effect.kind,'native_dispatch_pending');assert.equal(committed.effect.assignmentId,peerAssignment);
  const beforeEffect=structuredClone(f.state),persisted={...txCtx,state:structuredClone(f.state)};assert.equal(transaction.verifyBeforeEffect(persisted,committed.effect,peerPrompt,now()),true);assert.deepEqual(persisted.state,beforeEffect);assert.deepEqual(f.state,beforeEffect);assert.throws(()=>transaction.verifyBeforeEffect(txCtx,committed.effect,peerPrompt,now()),/intent|once|parallel/i);

  const active=f.state.sessions[f.sid].tasks.find(y=>y.id===t.id);assert.notEqual(active,t);assert.equal(active.assignmentIds[peerRole],peerAssignment);
  assert.equal(active.assignmentWorkers[peerRole].allocationTerminalId,peer.allocationTerminalId);
  assert.equal(active.assignmentWorkers[peerRole].promptHash,V.digest(peerPrompt));assert.equal(ledger.view(active.workflow.ledger,active.workflow.authority).activeCount,2);
  assert.equal(active.delegations[role],'running');assert.equal(active.delegations[peerRole],'running');
  const afterTx=structuredClone(f.state);assert.throws(()=>transaction.begin(txCtx,selected,peerGoal,before,peerPrompt,now()),/reservation|already|attempt/i);assert.deepEqual(f.state,afterTx);
  // Continue only inside the mock fixture, using the committed copied task.
  f.task=active;
  const peerResponse={result:{type:'agent_prompted',agent:{name:peer.name,agent:'codex',pane_id:peer.paneId,workspace_id:peer.workspaceId,terminal_id:peer.allocationTerminalId,agent_session:{kind:'id',value:peerSession},cwd:f.project,agent_status:'working',interactive_ready:false}}};
  require('../src/tasks/workflow-transport-receipt.cjs').record(active,active.workflow.authority,peerRole,peer,committed.effect,peerPrompt,peerResponse,now());
  const peerTurn='second-native-turn',peerRows=[...F.initial(peer),{...F.event('task_started',{turn_id:peerTurn}),timestamp:now()},{type:'turn_context',payload:{turn_id:peerTurn,cwd:f.project,model}},F.message('user',peerPrompt)];
  F.write(process.env.CODEX_HOME,peer,peerRows);assert.equal(start.record(active,active.workflow.authority,peerRole,peer,peerAssignment,now(),process.env.CODEX_HOME).receipt.status,'native_started');
  assert.equal(active.workflow.nativeStartReceipts.length,2);
  function finishRead(w,role,assignmentId,prefix,nativeTurn){
   const text='Synthetic read complete\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':'+JSON.stringify({outcome:'completed',requests:[]});
   F.write(process.env.CODEX_HOME,w,[...prefix,F.message('assistant',text,'final_answer'),F.event('task_complete',{turn_id:nativeTurn})]);
   const final=require('../src/evidence/qa-transcript.cjs').assignmentFinal(w,active,role,process.env.CODEX_HOME);assert.equal(final,text);
   const check=dir.inspect(f.project),parsed=A.parseCapturedReport(active,role,final,check,final),file=R.workerCapture(active,role,final);
   active.workerReports??={};active.workerReports[role]=file;active.reportsRead??={};active.reportsRead[role]=now();active.delegations[role]='done';A.record(active,role,parsed,check,now());T.record(active,role,parsed,final,file,null,now());
   assert.equal(receipts.record(active,active.workflow.authority,role,w,final,check,now()).settlement.outcome,'succeeded');
  }
  // Final reports arrive in reverse order. Both reads still hold the epoch.
  finishRead(peer,peerRole,peerAssignment,peerRows,peerTurn);finishRead(worker,role,assignmentId,rows,turn);
  assert.equal(ledger.view(active.workflow.ledger,active.workflow.authority).activeCount,2);
  const writerReserve=()=>change(active,{kind:'reserve',stepId:'edit',agentId:active.directoryAgentPlan.engineer.id,attemptId:id()},true);
  assert.throws(writerReserve,/release|capacity|parallel/i);
  function retire(w,role,assignmentId){
   const resource=require('../src/lifecycle/resource-evidence.cjs'),releaseId=id(),report=resource.archiveReport(active,role,releaseId);
   const receipt={id:releaseId,role,name:w.name,paneId:w.paneId,workspaceId:w.workspaceId,initializationToken:w.initializationToken,harness:'codex',projectIdentity:active.projectIdentity,checkoutIdentity:active.checkoutIdentity,nativeSessionId:w.nativeSessionId,assignmentId,requestedAt:now(),status:'prepared',report};
   active.resourceReleases??=[];active.resourceReleases.push(receipt);active.lifecycleRequest={action:'release',role,receiptId:releaseId,at:now()};
   const exited={...w,phase:'exited',exitRequestedAt:now(),exitedAt:now(),exitShellPid:role===peerRole?4322:4321,exitShellOutputHash:'d'.repeat(64),agentStartedAt:now()};
   f.state.sessions[f.sid].workers[role]=exited;
   resource.finalize(active,exited,receipt,now());
   const release=require('../src/tasks/workflow-reader-release.cjs').record(active,active.workflow.authority,assignmentId,now());assert.equal(release.receipt.status,'released');
  }
  retire(worker,role,assignmentId);assert.equal(ledger.view(active.workflow.ledger,active.workflow.authority).activeCount,1);assert.throws(writerReserve,/parallel|release|overlap/i);
  retire(peer,peerRole,peerAssignment);assert.equal(ledger.view(active.workflow.ledger,active.workflow.authority).activeCount,0);
  assert.equal(require('../src/tasks/task-reservations.cjs').capacityView(f.state,2).reserved,0);
  assert.doesNotThrow(()=>receipts.verify(active,active.workflow.authority,before));
  const edit=settled(f,'engineer','edit',{edit:true});assert.equal(finish(f,edit).settlement.outcome,'succeeded');
  const qa=settled(f,'qa','test',{qa:{passed:true,commands:['node --test'],exitCodes:[0]},checks:[{command:'node --test',argv:['node','--test'],exitCode:0}]});assert.equal(finish(f,qa).settlement.evidenceKind,'verified_test_pass');
  assert.deepEqual(receipts.verify(active,active.workflow.authority,qa.after),{complete:true,status:'completed',verifiedReceipts:4});
  const completion=require('../src/tasks/workflow-completion.cjs'),resource=require('../src/lifecycle/resource-evidence.cjs');
  // Finish the existing synthetic writer and QA resource receipts. Even a
  // completely corroborated offline graph must never become a live seal.
  for(const result of [edit,qa]){
   const w=result.worker,role=result.role,releaseId=id(),report=resource.archiveReport(active,role,releaseId),receipt={id:releaseId,role,name:w.name,paneId:w.paneId,workspaceId:w.workspaceId,initializationToken:w.initializationToken,harness:'codex',projectIdentity:active.projectIdentity,checkoutIdentity:active.checkoutIdentity,assignmentId:result.assignmentId,requestedAt:now(),status:'prepared',report};
   active.resourceReleases.push(receipt);active.lifecycleRequest={action:'release',role,receiptId:releaseId,at:now()};
   const exited={...w,phase:'exited',exitRequestedAt:now(),exitedAt:now(),exitShellPid:4333};f.state.sessions[f.sid].workers[role]=exited;resource.finalize(active,exited,receipt,now());
  }
  assert.deepEqual(active.specialists,[]);assert.equal(completion.valid(active),false);
  const finalSnapshot=structuredClone(active);
  assert.throws(()=>completion.certify(f.state.sessions[f.sid],active,active.workflow.authority,qa.after,now(),resource.readArchive),/parallel.*offline|native.*not.*enabled/i);
  assert.deepEqual(active,finalSnapshot);assert.equal(completion.valid(active),false);
  assert.equal(require('../src/tasks/workflow-status.cjs').view(active).completion_verified,false);
   }finally{fs.writeFileSync(process.env.HSO_CONFIG,original);}
});

test('parallel read reservations share actual locked capacity without allocating a worker',async()=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),config=JSON.parse(original),model='gpt-6-luna';
 config.useModelOverrides=true;for(const a of config.agents)a.model=model;
 config.agents.push({role:'analyst',model,effort:'low',instructions:'analyst.md'});
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
 try{
  const a=await fixture([model],true),b=await fixture([model],true),fixtures=[a,b],parallel=require('../src/tasks/workflow-parallel-intent.cjs'),savedRegistry=c.readState();
  const prepare=f=>{const t=f.task;t.state='running';return {...f.state.sessions[f.sid],workers:{},tasks:[t]};};
  const sessions=Object.fromEntries(fixtures.map(f=>[f.sid,prepare(f)]));
  const ctx=(state,f,cfg=config,who=owner)=>({state,sessionId:f.sid,taskId:f.task.id,config:cfg,owner:who});
  const req=(f,role='notetaker')=>({kind:'reserve',requestId:'reserve-'+f.sid+'-'+role,stepId:role==='analyst'?'other':'read',agentId:f.task.directoryAgentPlan[role].id});
  const invoke=(state,f,request=req(f),cfg=config,who=owner)=>parallel.reserve(ctx(state,f,cfg,who),request,now());
  const reset=()=>c.withState(state=>{state.sessions=structuredClone(sessions);});
  try{
   const unreviewed=structuredClone(sessions);delete unreviewed[a.sid].tasks[0].workflow.offlineParallel;
   assert.throws(()=>invoke({...c.readState(),sessions:unreviewed},a),/review|offline|policy/i);
   await reset();const low={...config,maxActiveSpecialists:1};
   const results=await Promise.allSettled(fixtures.map(f=>c.withState(state=>invoke(state,f,req(f),low))));
   assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.match(results.find(x=>x.status==='rejected').reason.message,/capacity/i);
   const winner=fixtures[results.findIndex(x=>x.status==='fulfilled')],loser=fixtures.find(f=>f!==winner),committed=c.readState();
   assert.equal(committed.sessions[winner.sid].tasks[0].workflow.ledger.events.length,1);assert.equal(committed.sessions[loser.sid].tasks[0].workflow.ledger.events.length,0);
   assert.deepEqual(committed.sessions[winner.sid].workers,{});assert.deepEqual(committed.sessions[winner.sid].tasks[0].specialists,[]);
   const replay=await c.withState(state=>invoke(state,winner,req(winner),low));assert.equal(replay.replayed,true);assert.equal(replay.effect,null);assert.deepEqual(replay.receipt,results.find(x=>x.status==='fulfilled').value.receipt);
   await assert.rejects(c.withState(state=>invoke(state,winner,{...req(winner,'analyst'),requestId:req(winner).requestId},low)),/reused.*changed/i);
   await assert.rejects(c.withState(state=>invoke(state,winner,req(winner,'analyst'),low)),/capacity/i);
   await reset();await c.withState(state=>invoke(state,a));await c.withState(state=>invoke(state,a,req(a,'analyst')));
   const full=c.readState();assert.equal(ledger.view(full.sessions[a.sid].tasks[0].workflow.ledger,a.task.workflow.authority).activeCount,2);assert.deepEqual(full.sessions[a.sid].workers,{});
   await assert.rejects(c.withState(state=>invoke(state,b)),/capacity/i);
   const selected=ledger.view(full.sessions[a.sid].tasks[0].workflow.ledger,a.task.workflow.authority).attempts.find(x=>x.stepId==='read');
   const target={stepId:selected.stepId,agentId:selected.agentId,attemptId:selected.attemptId};
   const stage=(state,cfg=config,sel=target)=>parallel.stageAllocation(ctx(state,a,cfg),sel,now());
   await assert.rejects(c.withState(state=>stage(state,low)),/capacity/i);
   await assert.rejects(c.withState(state=>stage(state,config,{...target,agentId:a.task.directoryAgentPlan.engineer.id})),/read|reservation/i);
   const staged=await c.withState(state=>stage(state)),durable=c.readState(),taskAfter=durable.sessions[a.sid].tasks[0];
   assert.equal(staged.effect.kind,'native_reader_allocation_pending');assert.equal(taskAfter.lifecycleRequest.workflowAttemptId,target.attemptId);assert.deepEqual(taskAfter.specialists,['notetaker']);assert.deepEqual(durable.sessions[a.sid].workers,{});
   assert.equal(require('../src/tasks/task-reservations.cjs').occupiedKeys(durable).size,2,'physical and logical role count once');
   // A canceled task may have started the physical worker but lost its
   // response before recording it. Terminal task state cannot prove exit.
   const uncertain=structuredClone(durable),ut=uncertain.sessions[a.sid].tasks[0],reservations=require('../src/tasks/task-reservations.cjs');
   ut.cancelRequestedAt=now();require('../src/tasks/workflow-status.cjs').reconcileCancellation(ut,now());ut.state='cancelled';
   assert.equal(ledger.view(ut.workflow.ledger,ut.workflow.authority).activeCount,0);
   assert.deepEqual(reservations.capacityView(uncertain,2),{reserved:1,limit:2},'unverified pending startup still occupies a slot after logical cancellation');
   assert.equal(reservations.reservesCheckout(ut),true);
   const damaged=structuredClone(uncertain);damaged.sessions[a.sid].tasks[0].lifecycleRequest.workflowReservationFingerprint='0'.repeat(64);
   assert.deepEqual(reservations.capacityView(damaged,2),{reserved:null,limit:2,status:'unverified'});
   await assert.rejects(c.withState(state=>stage(state)),/lifecycle|allocation|reservation/i);
   assert.throws(()=>parallel.verifyAllocationBeforeEffect(ctx(durable,a),structuredClone(staged.effect),now()),/original|allocation/i);
   assert.equal(await c.withState(state=>parallel.verifyAllocationBeforeEffect(ctx(state,a),staged.effect,now())),true);
   assert.throws(()=>parallel.verifyAllocationBeforeEffect(ctx(durable,a),staged.effect,now()),/original|allocation/i);
   // A changed authority before effect consumes the grant without a launch.
   for(const [mutate,cfg] of [
    [()=>{},low],
    [s=>{s.sessions[a.sid].tasks[0].cancelRequestedAt=now();},config],
    [s=>{s.sessions[a.sid].tasks[0].lifecycleRequest.workflowAttemptId=id();},config],
    [s=>{s.sessions[a.sid].workers.notetaker={phase:'ready'};},config]
   ]){
    const fresh=structuredClone(full),intent=stage(fresh);mutate(fresh);const snapshot=structuredClone(fresh);
    assert.throws(()=>parallel.verifyAllocationBeforeEffect(ctx(fresh,a,cfg),intent.effect,now()),/allocation|capacity|owner|checkout|reservation/i);assert.deepEqual(fresh,snapshot);
    assert.throws(()=>parallel.verifyAllocationBeforeEffect(ctx(fresh,a),intent.effect,now()),/original|allocation/i);
   }
   // The consumer uses only an injected mock startup, not a Herdr adapter.
   const {createMockAllocator}=require('../src/tasks/workflow-parallel-allocation.cjs');
   const resetFull=()=>c.withState(state=>{state.sessions=structuredClone(full.sessions);});
   const allocationRequest={sessionId:a.sid,taskId:a.task.id,selected:target};
   const readyWorker=()=>{const t=full.sessions[a.sid].tasks[0],nativeSessionId=crypto.randomUUID();return {role:'notetaker',name:require('../src/session-identity.cjs').agentName(full.sessions[a.sid],'notetaker'),paneId:'alloc-pane-'+id(),workspaceId:'owned-workspace',allocationTerminalId:'alloc-terminal-'+id(),nativeSessionId,codexSessionId:nativeSessionId,initializationToken:'ROLE_READY_'+id().slice(0,12),cwd:a.project,agentId:target.agentId,harness:'codex',runtimeContractVersion:1,phase:'ready',initialized:true,projectIdentity:t.projectIdentity,checkoutIdentity:t.checkoutIdentity,permissionProfileIdentity:t.permissionProfilePlan.notetaker,sandboxMode:'read-only',model};};
   const build=startMock=>createMockAllocator({withState:c.withState,readConfig:()=>config,owner:()=>owner,now,startMock});
   const storeWorker=async worker=>c.withState(state=>{state.sessions[a.sid].workers.notetaker=worker;});
   const testMode=process.env.HSO_TEST_MODE;delete process.env.HSO_TEST_MODE;try{assert.throws(()=>build(async()=>null),/test-only/i);}finally{process.env.HSO_TEST_MODE=testMode;}
   await resetFull();let starts=0;
   const allocate=build(async request=>{starts++;assert.equal(request.role,'notetaker');assert.equal(c.readState().sessions[a.sid].tasks[0].lifecycleRequest.workflowAttemptId,target.attemptId);const worker=readyWorker();await storeWorker(worker);return worker;});
   const arrivals=await Promise.allSettled([allocate(allocationRequest),allocate(allocationRequest)]);assert.equal(starts,1);assert.equal(arrivals.filter(x=>x.status==='fulfilled'&&x.value.status==='ready').length,1);
   let saved=c.readState().sessions[a.sid];assert.equal(saved.tasks[0].lifecycleRequest,undefined);assert.equal(saved.workers.notetaker.phase,'ready');assert.equal(ledger.view(saved.tasks[0].workflow.ledger,a.task.workflow.authority).attempts.find(x=>x.attemptId===target.attemptId).status,'reserved');assert.deepEqual(saved.tasks[0].assignmentIds,full.sessions[a.sid].tasks[0].assignmentIds);
   await assert.rejects(allocate(allocationRequest),/allocation|reservation|lifecycle/i);assert.equal(starts,1);
   for(const mode of ['lost','wrong-response','wrong-sandbox','foreign-terminal','cancelled','missing-record','not-initialized','collision']){
    await resetFull();let count=0;
    const mock=build(async()=>{count++;const worker=readyWorker();if(mode==='wrong-sandbox')worker.sandboxMode='workspace-write';if(mode==='not-initialized')worker.initialized=false;if(mode==='collision')await c.withState(state=>{state.sessions[b.sid].workers={ceo:{...worker,role:'ceo'}};});if(mode!=='missing-record')await storeWorker(worker);if(mode==='lost')throw Error('simulated response lost');if(mode==='cancelled')await c.withState(state=>{state.sessions[a.sid].tasks[0].cancelRequestedAt=now();});if(mode==='wrong-response')return {...worker,model:'wrong-model'};if(mode==='foreign-terminal')return {...worker,allocationTerminalId:'different-terminal'};return worker;});
    assert.equal((await mock(allocationRequest)).status,'allocation_pending_owner_review');assert.equal(count,1);saved=c.readState().sessions[a.sid];assert.equal(saved.tasks[0].lifecycleRequest.workflowAttemptId,target.attemptId);assert.deepEqual(saved.tasks[0].specialists,['notetaker']);assert.deepEqual(saved.tasks[0].assignmentIds,full.sessions[a.sid].tasks[0].assignmentIds);
    await assert.rejects(mock(allocationRequest),/allocation|lifecycle|owner|checkout/i);assert.equal(count,1);
   }
   await reset();const detached=c.readState();
   for(const [mutation,request,cfg,who,pattern] of [
    [()=>{}, {...req(a),kind:'retry'},config,owner,/reserve/i],
    [()=>{}, {...req(a),goal:'unreviewed'},config,owner,/reserve|malformed/i],
    [()=>{}, {...req(a),agentId:a.task.directoryAgentPlan.engineer.id,stepId:'edit'},config,owner,/read|specialist/i],
    [()=>{},req(a),config,'0'.repeat(64),/owner/i],
    [()=>{},req(a),{...config,agents:config.agents.map(agent=>agent.role==='notetaker'?{...agent,model:'foreign-model'}:agent)},owner,/model|capability|authority/i],
    [s=>{s.sessions[a.sid].tasks[0].cancelRequestedAt=now();},req(a),config,owner,/owner|checkout/i],
    [s=>{s.sessions[a.sid].workers.engineer={phase:'ready',agentId:a.task.directoryAgentPlan.engineer.id,sandboxMode:'workspace-write'};},req(a),config,owner,/writer/i],
    [s=>{s.sessions[b.sid].tasks[0].checkoutIdentity=a.task.checkoutIdentity;},req(a),config,owner,/writer/i]
   ]){const bad=structuredClone(detached);mutation(bad);const snapshot=structuredClone(bad);assert.throws(()=>invoke(bad,a,request,cfg,who),pattern);assert.deepEqual(bad,snapshot);}
   const sample=path.join(a.project,'sample.txt');fs.writeFileSync(sample,'unreviewed');try{assert.throws(()=>invoke(detached,a),/checkout|continuity/i);}finally{fs.writeFileSync(sample,'before');}
  }finally{await c.withState(state=>{state.sessions=savedRegistry.sessions;});}
 }finally{fs.writeFileSync(process.env.HSO_CONFIG,original);}
});
