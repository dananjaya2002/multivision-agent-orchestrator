'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const temp=fs.realpathSync.native(os.tmpdir()),root=fs.realpathSync.native(fs.mkdtempSync(path.join(temp,'mv-workflow-native-')));
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(root,'data');process.env.HSO_CONFIG=path.join(root,'organization.json');process.env.CODEX_HOME=path.join(root,'synthetic-codex');process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(root,'mock.json');fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,workspaces:[],panes:[],agents:[],calls:[],fixtureEndpointReady:true}));
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,agents:['ceo','engineer','qa','notetaker'].map(role=>({role,model:'choose-with-codex',effort:'low',instructions:role+'.md'})),projects:[]}));
const c=require('../src/common.cjs'),manager=require('../src/manager.cjs'),here=require('../src/tasks/current-folder-task.cjs'),attachment=require('../src/tasks/workflow-attachment.cjs'),ledger=require('../src/tasks/workflow-ledger.cjs'),native=require('../src/tasks/workflow-native-report.cjs'),receipts=require('../src/tasks/workflow-receipts.cjs'),intent=require('../src/tasks/workflow-native-intent.cjs'),{createWorkflowRoute}=require('../src/tasks/workflow-native-route.cjs');
const A=require('../src/assignments/assignment-evidence.cjs'),T=require('../src/assignments/assignment-attempts.cjs'),V=require('../src/evidence/execution-verification.cjs'),F=require('./execution-fixture.cjs'),R=require('../src/tasks/report-files.cjs'),dir=require('../src/tasks/directory-checkpoint.cjs');
const owner=c.localOwnerId(),now=()=>new Date().toISOString(),id=()=>crypto.randomBytes(12).toString('hex');let count=0;
after(()=>{assert.equal(path.dirname(root),temp);assert.ok(path.basename(root).startsWith('mv-workflow-native-'));fs.rmSync(root,{recursive:true,force:true});});
async function fixture(){const n=++count,project=path.join(root,'project-'+n),sid='workflow_native_fixture_'+n;fs.mkdirSync(project);fs.writeFileSync(path.join(project,'sample.txt'),'before');await manager.registerSession({session_id:sid,cwd:project});const accepted=await here.workHere(sid,'Implement a bounded synthetic sample and check it.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer','qa']),get=()=>c.readState().sessions[sid].tasks.find(t=>t.id===accepted.task_id),task=get(),proposal={schema:1,steps:[{id:'read',goal:'Read requirements',capability:'read',agentId:task.directoryAgentPlan.notetaker.id,dependsOn:[]},{id:'edit',goal:'Edit sample',capability:'edit',agentId:task.directoryAgentPlan.engineer.id,dependsOn:['read']},{id:'test',goal:'Run checks',capability:'test',agentId:task.directoryAgentPlan.qa.id,dependsOn:['edit']}]};await attachment.apply(attachment.review(sid,task.id,proposal,owner).grant,owner);const state=c.readState();return {task:state.sessions[sid].tasks.find(t=>t.id===accepted.task_id),state,sid,project};}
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
 const originalConfig=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(originalConfig);cfg.maxActiveSpecialists=8;fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));t.after(()=>fs.writeFileSync(process.env.HSO_CONFIG,originalConfig));
 const f=await fixture(),rpc=require('../src/ceo-broker-mcp.cjs'),broker=require('../src/worker-bridge.cjs'),runner=require('../src/runner.cjs'),grant='mvceo_'+crypto.randomBytes(32).toString('hex'),session=f.state.sessions[f.sid],task=f.task,workspace='workflow-mock-workspace',tab='workflow-mock-tab';
 const roles=['ceo','notetaker','engineer','qa'],records=Object.fromEntries(roles.map(role=>[role,{role,name:runner.agentName(session,role),paneId:'workflow-pane-'+role,workspaceId:workspace,tabId:tab,allocationTerminalId:'terminal-'+role,initializationToken:'ROLE_READY_'+id().slice(0,12),codexSessionId:crypto.randomUUID(),cwd:f.project,agentId:task.directoryAgentPlan[role].id,harness:'codex',phase:'ready',initialized:true,model:task.directoryAgentPlan[role].model,projectIdentity:task.projectIdentity,checkoutIdentity:task.checkoutIdentity,permissionProfileIdentity:task.permissionProfilePlan[role],sandboxMode:role==='engineer'?'workspace-write':'read-only'}]));
 records.ceo.brokerMcp={taskId:task.id,digest:rpc.digest(grant)};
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
 const caller={HERDR_ENV:'1',HERDR_PANE_ID:records.ceo.paneId,HERDR_WORKSPACE_ID:workspace},handle=rpc.createSession(caller,grant);t.after(()=>handle.close());assert.ok((await handle({id:1,method:'initialize'})).result);const list=(await handle({id:2,method:'tools/list'})).result.tools.map(x=>x.name);assert.ok(list.includes('workflow_summary'));assert.ok(!list.includes('delegate_worker'));let seq=2;
 const call=(name,args={})=>handle({id:++seq,method:'tools/call',params:{name,arguments:args}}),ok=async(name,args={})=>{const r=await call(name,args);assert.equal(r.result?.isError,undefined,JSON.stringify(r));return r.result.content[0].text;};
 assert.equal((await call('delegate_worker',{role:'engineer',detail:'unreviewed'})).result.isError,true);await assert.rejects(broker.command(['catalog'],caller),/workflow|scoped CEO/i);assert.equal((await call('workflow_reserve_step',{kind:'reserve',request_id:'premature',step_id:'read',agent_id:records.notetaker.agentId})).result.isError,true);await ok('workflow_summary');
 assert.equal((await call('workflow_reserve_step',{kind:'reserve',request_id:'wrong-step',step_id:'edit',agent_id:records.engineer.agentId})).result.isError,true);
 for(const [step_id,role] of [['read','notetaker'],['edit','engineer'],['test','qa']]){
  const args={kind:'reserve',request_id:'native-'+step_id+'-request',step_id,agent_id:records[role].agentId},reserved=JSON.parse(await ok('workflow_reserve_step',args)),attempt_id=reserved.receipt.attemptId;
  assert.equal(JSON.parse(await ok('workflow_reserve_step',args)).replayed,true);await ok('workflow_request_worker',{attempt_id});const result=JSON.parse(await ok('workflow_dispatch_step',{attempt_id}));assert.equal(result.assignment_state,'report_ready');assert.equal((await call('workflow_dispatch_step',{attempt_id})).result.isError,true);assert.match(await ok('workflow_collect_step',{attempt_id}),/"outcome":"succeeded"/);assert.equal((await call('workflow_collect_step',{attempt_id})).result.isError,true);
  const released=JSON.parse(await ok('workflow_release_worker',{attempt_id}));assert.equal(released.released,true);assert.equal(released.receipt.status,'verified');
  if(role==='notetaker')await c.withState(state=>{const s=state.sessions[f.sid];s.parentEndedAt=now();s.detachedAt=now();});
 }
 assert.equal(submissions.length,3);assert.deepEqual(submissions.map(s=>s.role),['notetaker','engineer','qa']);const final=c.readState().sessions[f.sid].tasks[0];assert.equal(ledger.view(final.workflow.ledger,final.workflow.authority).status,'completed');assert.equal(receipts.verify(final,final.workflow.authority,dir.inspect(f.project)).complete,true);assert.equal(final.workflow.proofs.length,3);const completion=require('../src/tasks/workflow-completion.cjs'),milestones=require('../src/tasks/task-milestones.cjs'),readArchive=require('../src/lifecycle/resource-evidence.cjs').readArchive,sessionFinal=c.readState().sessions[f.sid],cp=dir.inspect(f.project);
 assert.equal(completion.valid(final),false);assert.ok(milestones.completionGaps(final).some(gap=>/workflow/i.test(gap)));
 const unreleased=structuredClone(final);unreleased.resourceReleases.find(r=>r.role==='notetaker').status='exit_pending';assert.throws(()=>completion.certify(sessionFinal,unreleased,unreleased.workflow.authority,cp,now(),readArchive),/release|exit/i);assert.equal(completion.valid(unreleased),false);
 fs.writeFileSync(path.join(f.project,'sample.txt'),'late owner edit');assert.throws(()=>completion.certify(sessionFinal,final,final.workflow.authority,dir.inspect(f.project),now(),readArchive),/continuity/i);assert.equal(completion.valid(final),false);fs.writeFileSync(path.join(f.project,'sample.txt'),'after');
 completion.certify(sessionFinal,final,final.workflow.authority,dir.inspect(f.project),now(),readArchive);assert.equal(completion.valid(final),true);assert.equal(milestones.completionGaps(final).some(gap=>/workflow/i.test(gap)),false);
 const altered=structuredClone(final);altered.workflow.proofs[0].observation.changedCount=99;assert.equal(completion.valid(altered),false);const changedRelease=structuredClone(final);changedRelease.resourceReleases[0].report.sha256='f'.repeat(64);assert.equal(completion.valid(changedRelease),false);
 const changedAssignment=structuredClone(final);changedAssignment.assignmentAttempts[0].reportSha256='f'.repeat(64);assert.equal(completion.valid(changedAssignment),false);
 const reportPath=R.writeOwned(final,'REPORT.md','Synthetic scope-approved final report');await runner.settleTask(f.sid,final.id,sessionFinal,reportPath,'done');const persisted=c.readState().sessions[f.sid].tasks[0];assert.equal(persisted.state,'completed');assert.equal(completion.valid(persisted),true);assert.deepEqual(milestones.completionGaps(persisted),[]);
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
 assert.match(reviewed,/reviewed workflow|workflow review/i);assert.ok(reviewed.includes(originalGoal));assert.ok(reviewed.includes('Run independent checks'));assert.ok(reviewed.includes(editor));assert.ok(reviewed.includes('depends on: read'));assert.ok(reviewed.includes(a.project));
 const state=c.readState(),t=state.sessions[a.sid].tasks[0];assert.equal(result.task_id,t.id);assert.equal(t.state,'queued');assert.equal(t.admission.phase,'ready');assert.equal(t.workflow.ledger.plan.steps.find(s=>s.id==='edit').goal,originalGoal);assert.equal(t.workflow.ledger.events.length,0);assert.equal(state.sessions[a.sid].runnerPid,null);assert.equal(result.workflow.plan_fingerprint,t.workflow.ledger.plan.fingerprint);
 const b=await setup();let calls=0;const no=await invoke(b,async()=>{calls++;return false;},proposal());assert.equal(calls,1);assert.equal(no.state,'not_submitted');assert.equal(c.readState().sessions[b.sid].tasks.length,0);
 const bad=await setup(),invalid=proposal();invalid.steps.pop();await assert.rejects(invoke(bad,async()=>{calls++;return true;},invalid),/required capability|specialist/i);assert.equal(calls,1);assert.equal(c.readState().sessions[bad.sid].tasks.length,0);
 const race=await setup(),cfg=fs.readFileSync(process.env.HSO_CONFIG,'utf8');try{await assert.rejects(invoke(race,async()=>{const altered=JSON.parse(cfg);altered.agents.find(x=>x.role==='engineer').model='changed-during-review';fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(altered));return true;},proposal()),/changed|review/i);}finally{fs.writeFileSync(process.env.HSO_CONFIG,cfg);}assert.equal(c.readState().sessions[race.sid].tasks.length,0);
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
