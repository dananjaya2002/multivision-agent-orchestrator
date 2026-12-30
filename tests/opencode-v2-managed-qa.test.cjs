'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const mod=require('../src/runtimes/opencode-v2-managed-qa.cjs');
const canonical=require('../src/project-identity.cjs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const json=JSON.stringify;
function setup(t,status='edited'){
 const temp=fs.realpathSync.native(os.tmpdir()),data=fs.mkdtempSync(path.join(temp,'mv-fixed-qa-test-'));
 t.after(()=>{
  const actual=fs.realpathSync.native(data);
  if(canonical.samePath(path.dirname(actual),temp)&&/^mv-fixed-qa-test-[A-Za-z0-9]{6}$/.test(path.basename(actual)))
   fs.rmSync(actual,{recursive:true,force:true});
 });
 const id='0123456789',model='localtrial/qwen3-instruct-4b',ownerId='c'.repeat(64),sid='reviewed-synthetic-session',aid='a'.repeat(24);
 const at=1700000000000,session='ses_fixed_qa_probe',ref={providerID:'localtrial',id:'qwen3-instruct-4b'};
 const info={id:session,location:{directory:path.join(data,'capability-test-workspace','workspace')},agent:'build',model:ref,outcome:'succeeded'};
 fs.mkdirSync(info.location.directory,{recursive:true});
 fs.writeFileSync(path.join(info.location.directory,'probe.txt'),status==='edited'?'Feature status: ready\n':'Feature status: draft\n');
 fs.writeFileSync(path.join(info.location.directory,'check-fixture.cjs'),'fixture only');
 const appData=path.join(data,'capability-qa-'+id,'state'),profileRoot=path.join(appData,'opencode-v2-pilot','reader-AbC123');
 fs.mkdirSync(profileRoot,{recursive:true});
 const ws=canonical.directory(info.location.directory),revision='b'.repeat(64);
 const grant={contract:mod.CONTRACT,taskId:id,ownerId,model,revision,workspace:ws};
 const w={role:'qa',harness:'opencode',model,checkoutIdentity:ws,opencodeV2:{qa:true,taskId:id,shellPid:20},
  opencodeSessionId:session,phase:'ready',name:'qa-worker',paneId:'wA:p1',workspaceId:'wA',initializationToken:'role-ready'};
 const a={assignmentId:aid,harness:'opencode',checkoutIdentity:ws,promptHash:hash(mod.instruction(aid)),opencodeSessionId:session,
  dispatchedNotBefore:at,name:w.name,paneId:w.paneId,workspaceId:w.workspaceId,initializationToken:w.initializationToken};
 const task={id,ownerId,capabilityQa:grant,mode:'read_only',allowFileEdits:false,checkoutMode:'direct',artifactStorage:'private_read_only',projectIdentity:ws,checkoutIdentity:ws,
  state:'running',deadlineAt:new Date(at+60000).toISOString(),assignmentIds:{qa:aid},assignmentWorkers:{qa:a},delegations:{qa:'running'}};
 const s={id:sid,ownerId,status:'active',projectIdentity:ws,tasks:[task],workers:{qa:w}};
 const storeState=()=>fs.writeFileSync(path.join(appData,'state.json'),json({sessions:{[sid]:s}}));
 let current=at, fixture={approved:true,state:status,mode:'fixture',workspacePath:ws.path,revision,fixtures:[{path:'probe.txt'},{path:'check-fixture.cjs'}]};
 const deps={now:()=>current,privacy:()=>{},mkdir:p=>fs.mkdirSync(p,{mode:0o700}),
  workspace:({data:target,ownerId:owner})=>{assert.equal(target,data);assert.equal(owner,ownerId);return fixture;}};
 storeState();
 const profile=mod.createStore({profileRoot,grant},deps),{store}=profile;
 const base={info,messages:[{id:'msg_prior_setup',type:'user',text:'Return exact readiness.'},
  {id:'msg_prior_answer',type:'assistant',content:[{type:'text',text:'Ready'}]}]};
 const arm=()=>mod.arm({store,grant,sessionId:sid,baselineRaw:json(base)},deps);
 const call=(args,handler=mod.createTool(store,deps))=>handler({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'check',arguments:args}});
 const transcript=(output,checkStatus=status==='edited'?'PASS':'FAIL')=>({...base,info:{...info,time:{idle:at+24}},
  messages:[...base.messages,{id:'msg_current_assignment',type:'user',text:mod.instruction(aid),files:[],time:{created:at+1}},
   {id:'msg_current_tools',type:'assistant',agent:'build',model:ref,finish:'tool-calls',time:{created:at+2,completed:at+18},content:[
    {id:'fixed-call-id',type:'tool',name:mod.NATIVE_TOOL,executed:false,time:{created:at+3,ran:at+4,completed:at+16},
     state:{status:'completed',input:{},content:[{type:'text',text:output}]}}
   ]},
   {id:'msg_current_final',type:'assistant',agent:'build',model:ref,finish:'stop',time:{created:at+19,completed:at+21},
    content:[{type:'text',text:mod.fixedReport(aid,checkStatus)}]},
   {id:'msg_current_idle',type:'idle',outcome:'succeeded',time:{created:at+24}}]});
 const changeFixture=change=>{fixture={...fixture,...change};};
 return {profile,store,storeState,task,s,w,a,aId:aid,at,deps,grant,arm,call,transcript,changeFixture,setTime:x=>{current=x;}};
}
test('only fixed synthetic check is exposed; arming requires exact current state and calls are once across processes',t=>{
 const f=setup(t);
 assert.deepEqual(f.profile.permissions,[{action:'*',resource:'*',effect:'deny'},{action:mod.NATIVE_TOOL,resource:'*',effect:'allow'}]);
 const server=f.profile.mcp.servers.mvmanagedqa;
 assert.equal(server.codemode,false);assert.equal(server.cwd,f.grant.workspace.path);
 assert.deepEqual(server.command,[process.execPath,require.resolve('../src/runtimes/opencode-v2-managed-qa.cjs'),'--serve',f.store]);
 assert.equal(f.call({}).error.code,-32000);
 assert.equal(f.arm(),mod.instruction(f.aId));
 assert.throws(f.arm);
 assert.equal(f.call({command:'anything'}).error.code,-32602);
 assert.equal(f.call([]).error.code,-32602);
 f.setTime(f.at+10);
 assert.match(f.call({}).result.content[0].text,/^MV_MANAGED_QA [a-f0-9]{32} PASS$/);
 assert.equal(f.call({},mod.createTool(f.store,f.deps)).error.code,-32000);
 assert.throws(()=>mod.createTool(f.grant.workspace.path,f.deps));
});
test('fixture revision, model, bound native session, cancellation and foreign owner fail closed',t=>{
 for(const change of [
  f=>f.changeFixture({revision:'e'.repeat(64)}),f=>f.changeFixture({fixtures:['extra','files'].map(path=>({path}))}),
  f=>{f.w.model='localtrial/other';f.storeState();},f=>{f.a.opencodeSessionId='ses_foreign_trial';f.storeState();},
  f=>{f.task.cancelRequestedAt='now';f.storeState();},f=>{f.s.ownerId='d'.repeat(64);f.storeState();},
  f=>{f.setTime(f.at+70000);}
 ]){
  const f=setup(t);f.arm();f.setTime(f.at+10);
  change(f);assert.equal(f.call({}).error.code,-32000);
 }
});
test('strict native evidence verifies real PASS, rejects forged prose, wrong model or any extra tool',t=>{
 const f=setup(t);f.arm();f.setTime(f.at+10);
 const out=f.call({}).result.content[0].text,original=f.transcript(out);
 const prove=raw=>mod.verifyNative({store:f.store,raw:json(raw)},f.deps),proof=prove(original);
 assert.equal(proof.outcome,'passed');assert.equal(proof.assignmentId,f.aId);assert.match(proof.receiptHash,/^[a-f0-9]{64}$/);
 assert.equal(json(proof).includes(out),false);assert.equal(proof.exitCode,undefined);
 for(const change of [
  x=>x.messages[3].content.push({type:'tool',name:'shell'}),
  x=>x.messages[3].content[0].executed=true,
  x=>x.messages[3].content[0].name='unknown_tool',
  x=>x.messages[3].content[0].time.ran=f.at+11,
  x=>x.messages[3].content[0].state.input.path='other',
  x=>x.messages[3].content[0].state.content[0].text='PASS',
  x=>x.messages[4].content[0].text=mod.fixedReport(f.aId,'FAIL'),
  x=>x.messages[4].model={providerID:'localtrial',id:'other'},
  x=>x.messages[0].text='older task changed',
  x=>x.messages[5].outcome='blocked'
 ]){
  const wrong=structuredClone(original);change(wrong);assert.equal(prove(wrong),null);
 }
 f.changeFixture({revision:'e'.repeat(64)});
 assert.equal(prove(original),null);
});
test('independent private tool receipt is required even if prose claims the right check',t=>{
 const f=setup(t);f.arm();
 assert.equal(mod.verifyNative({store:f.store,raw:json(f.transcript('MV_MANAGED_QA '+'0'.repeat(32)+' PASS'))},f.deps),null);
});
test('fixed FAIL remains a genuine failed check without claiming shell execution',t=>{
 const f=setup(t,'ready');f.arm();f.setTime(f.at+10);
 const out=f.call({}).result.content[0].text;assert.match(out,/ FAIL$/);
 assert.equal(mod.verifyNative({store:f.store,raw:json(f.transcript(out))},f.deps).outcome,'failed');
});
test('successful managed result needs same worker report, archive, and original terminal exit',t=>{
 const f=setup(t);f.arm();f.setTime(f.at+10);
 const out=f.call({}).result.content[0].text,raw=json(f.transcript(out));
 const proof=mod.verifyNative({store:f.store,raw},f.deps),report=mod.fixedReport(f.aId,'PASS');
 const options={...f.deps,readArchive:()=>report,sameWorker:(a,b)=>a.name===b.name&&a.paneId===b.paneId};
 const verify=()=>mod.verifyReleased({store:f.store,raw},options);
 assert.equal(verify(),null);
 Object.assign(f.w,{phase:'exited',exitRequestedAt:new Date(f.at+30).toISOString(),exitedAt:new Date(f.at+40).toISOString(),exitShellPid:20});
 Object.assign(f.task,{state:'reported',reportsRead:{qa:true},delegations:{qa:'idle'},
   assignmentResults:{qa:{assignmentId:f.aId,outcome:'completed',nativeQaEvidence:proof}},
   assignmentAttempts:[{role:'qa',id:f.aId,status:'completed',reportSha256:hash(report)}],
   resourceReleases:[{role:'qa',status:'verified',assignmentId:f.aId,opencodeSessionId:f.w.opencodeSessionId,
    name:f.w.name,paneId:f.w.paneId,exitVerifiedAt:f.w.exitedAt}]});
 f.storeState();assert.deepEqual(verify(),proof);
 for(const change of [
  f=>{f.task.state='incomplete';},f=>{f.w.exitShellPid=21;},f=>{f.task.resourceReleases[0].paneId='other';},
  f=>{f.task.assignmentAttempts[0].reportSha256='d'.repeat(64);},f=>{f.task.assignmentResults.qa.nativeQaEvidence=null;},
  f=>{f.w.exitedAt=new Date(f.at+5).toISOString();f.task.resourceReleases[0].exitVerifiedAt=f.w.exitedAt;}
 ]){
  const ow=structuredClone(f.w),ot=structuredClone(f.task);
  change(f);f.storeState();assert.equal(verify(),null);
  Object.assign(f.w,ow);Object.assign(f.task,ot);
 }
});


test('mocked managed task uses only the fixed QA scope, native report, attempt and same-worker release gates',t=>{
 const f=setup(t),scope=require('../src/tasks/task-scope.cjs'),a=require('../src/assignments/assignment-evidence.cjs');
 const attempts=require('../src/assignments/assignment-attempts.cjs');
 const milestones=require('../src/tasks/task-milestones.cjs'),lifecycle=require('../src/lifecycle/specialist-lifecycle.cjs');
 const source=f.a,now=new Date(f.at).toISOString();
 Object.assign(f.task,{taskScope:scope.normalize({implementation:false,testing:false},false,['ceo','qa']),createdAt:now,
  projectKey:'qa-fixture-'+f.task.id,evidenceSchema:1,specialists:['qa'],assignmentIds:{},assignmentWorkers:{},delegations:{}});
 assert.deepEqual(scope.requiredRoles(f.task),['qa']);
 assert.equal(scope.allowed(f.task,'engineer'),false);
 assert.equal(scope.needsCheckpoint(f.task),false);
 assert.equal(scope.testing(f.task),false);
 assert.doesNotThrow(()=>lifecycle.requireEngineerForReview(f.task,'qa'));
 assert.throws(()=>lifecycle.requireEngineerForReview({...f.task,capabilityQa:undefined},'qa'));
 attempts.begin(f.task,'qa',f.aId,'delegate',now);
 a.start(f.task,'qa',f.aId,null,now);
 f.task.assignmentWorkers.qa=source;
 f.storeState();f.arm();f.setTime(f.at+10);
 const output=f.call({}).result.content[0].text,raw=json(f.transcript(output));
 const proof=mod.verifyNative({store:f.store,raw},f.deps),text=mod.fixedReport(f.aId,'PASS');
 assert.equal(a.parseReport(text,f.aId,'qa'),null);
 assert.equal(a.parseCapturedReport(f.task,'qa',text,null,{text}),null);
 const report=a.parseCapturedReport(f.task,'qa',text,null,{text,evidence:proof});
 assert.ok(report);assert.equal(report.qa,null);assert.equal(report.fixedCheck,'passed');
 f.task.delegations.qa='done';f.task.reportsRead={qa:now};
 assert.equal(a.record(f.task,'qa',report,null,now,proof),true);
 attempts.record(f.task,'qa',report,text,'qa-read-1.txt',null,now);
 assert.equal(a.completed(f.task,'qa'),true);
 assert.equal(a.qaValid(f.task),false); // no shell proof or invented exit code
 assert.ok(milestones.completionGaps(f.task).some(x=>x.includes('verified OpenCode 2.5 worker exit')));
 const released=new Date(f.at+40).toISOString();
 Object.assign(f.w,{phase:'exited',exitRequestedAt:new Date(f.at+30).toISOString(),exitedAt:released,exitShellPid:20});
 f.task.resourceReleases=[{...source,role:'qa',status:'verified',exitVerifiedAt:released}];
 f.task.state='reported';f.storeState();
 assert.deepEqual(milestones.completionGaps(f.task),[]);
 assert.equal(mod.verifyReleased({store:f.store,raw},{...f.deps,readArchive:()=>text})?.outcome,'passed');
 assert.throws(()=>a.start(f.task,'qa','d'.repeat(24),null,now));
});
test('available owner review explicitly advertises a fixed check, independent of production QA assignment', {skip:process.platform!=='win32'},()=>{
 const compat=require('../dashboard/connections/capability-compatibility.cjs'),grant=require('../src/tasks/capability-qa-grant.cjs');
 const model='localtrial/qwen3-instruct-4b',runtimeFingerprint='d'.repeat(64);
 const input={runtime:'opencode',model,runtimeFingerprint,capability:'test',executionPath:'managed-worker'};
 const target=compat.targetCapability(input);
 assert.equal(target.workspacePurpose,'fixed-qa');
 assert.equal(target.requiresApprovedWorkspace,true);
 assert.match(target.version,/managed-opencode-owned-fixed-qa-v1$/);
 const row=compat.describeCapabilityCompatibility({id:'opencode',pilotModels:[{id:model}],capabilityBindings:{[model]:runtimeFingerprint}},true)
  .models[0].checks.find(r=>r.capability==='test'&&r.executionPath==='managed-worker');
 assert.equal(row.label,'Run fixed check');assert.match(row.reason,/No shell command or file edit/);
 const candidate=grant.candidate({cfg:{agents:[{role:'ceo',harness:'codex',model:'gpt-6-luna'},{role:'qa',harness:'codex',model:'gpt-6.1-sol'}]},
  model,runtimeFingerprint});
 assert.equal(candidate.model,model);
});

test('fixed QA store is independent of worker release verification and preserves the legacy CLI',()=>{
 const {spawnSync}=require('node:child_process');
 const script="const assert=require('node:assert/strict');const store=require('./src/runtimes/opencode-v2-qa-store.cjs');for(const name of ['./src/common.cjs','./src/runner.cjs','./src/manager.cjs','./src/lifecycle/resource-lifecycle.cjs','./src/runtimes/opencode-v2-managed-qa.cjs'])assert.equal(!!require.cache[require.resolve(name)],false,name);const facade=require('./src/runtimes/opencode-v2-managed-qa.cjs');for(const name of ['CONTRACT','NATIVE_TOOL','createStore','instruction','fixedReport','arm','createTool','verifyNative'])assert.equal(facade[name],store[name]);assert.equal(facade.readVerifiedReceipt,undefined);";
 const result=spawnSync(process.execPath,['-e',script],{encoding:'utf8',cwd:path.resolve(__dirname,'..')});
 assert.equal(result.status,0,result.stderr);
 const cli=spawnSync(process.execPath,[require.resolve('../src/runtimes/opencode-v2-managed-qa.cjs'),'--serve','not-an-absolute-store'],{encoding:'utf8',timeout:5000});
 assert.equal(cli.status,2);assert.equal(cli.stdout,'');
});
