'use strict';
// End-to-end through the actual broker, manager, state lock, report storage,
// runner and mock CLI. No real agents or installed configuration are touched.
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),fixture=require('./execution-fixture.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-resource-broker-'));
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const repo=path.join(tmp,'checkout');fs.mkdirSync(repo);
const git=(...args)=>cp.execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
git('init');git('config','user.name','Herdr test');git('config','user.email','test@example.invalid');
fs.writeFileSync(path.join(repo,'app.cjs'),'module.exports = 1;\n');fs.writeFileSync(path.join(repo,'.gitignore'),'/.multivision-artifacts/\n');git('add','.gitignore');git('add','app.cjs');git('commit','-m','fixture');
const isolated=path.join(tmp,'isolated');git('worktree','add','-b','task',isolated);
const approval={path:isolated,baseline:git('rev-parse','HEAD')};
const roles=['cto','engineer','qa','security','devops','notetaker'];
const config={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,
 agents:['ceo',...roles].map(role=>({role,model:'gpt-6.1-sol',effort:'low',instructions:role+'.md',appsEnabled:false,mcpServers:{playwright:false,'chrome-devtools':false}})),
 projects:[{key:'test',label:'Test',path:repo}]};
process.env.HSO_CONFIG=path.join(tmp,'config.json');fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.HSO_TEST_MODE='1';
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
process.env.CODEX_HOME=path.join(tmp,'codex');fs.mkdirSync(process.env.CODEX_HOME);
const c=require('../src/common.cjs'),m=require('../src/manager.cjs'),runner=require('../src/runner.cjs'),b=require('../src/worker-bridge.cjs'),R=require('../src/lifecycle/resource-lifecycle.cjs'),M=require('../src/tasks/task-milestones.cjs'),store=require('../src/tasks/report-store.cjs');
const V=require('../src/evidence/execution-verification.cjs'),Attempts=require('../src/assignments/assignment-attempts.cjs');
const sid='resource_broker_owner_123456';let owner,tid;
const session=()=>c.readState().sessions[sid],task=()=>session().tasks.find(x=>x.id===tid);
const mock=()=>JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));
const changeMock=fn=>{const s=mock();fn(s);fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(s));};
const run=(args,env=owner)=>b.command(args,env);
const request=async(role,replacement)=>JSON.parse(await run(['request',role,'Perform the authorized bounded role task',...(replacement?[replacement]:[])]));
const release=async role=>JSON.parse(await run(['release',role,'Current assignment complete; no further work expected']));
const exits=()=>mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[3]==='/exit').length;
function capacity(n){assert.equal(m.occupiedKeys(c.readState()).size,n);assert.equal(mock().agents.filter(x=>x.name!==session().ceo.name).length,n);assert(n<=2);}
async function delegateAndRead(role,{action='delegate',observed=true,exitCode=0,format='legacy'}={}){
 assert.deepEqual(session().workers[role].checkoutIdentity,task().checkoutIdentity);
 assert.equal(session().workers[role].cwd,task().worktreePath);
 await run([action,role,'Perform the authorized bounded fixture assignment']);
 const t=task(),id=t.assignmentIds[role],name=session().workers[role].name;
 const result={outcome:exitCode===0?'completed':'failed',requests:[]};
 if(role==='qa')result.qa={passed:exitCode===0,commands:['node --test fixture.test.cjs'],exitCodes:[exitCode]};
 const report='Mock '+role+' assignment report\nHERDR_ASSIGNMENT_RESULT '+id+': '+JSON.stringify(result);
 changeMock(s=>{s[name+'_output']=report;});
 if(role==='qa'&&observed){
  if(!session().workers.qa.codexSessionId)await c.withState(st=>{st.sessions[sid].workers.qa.codexSessionId=crypto.randomUUID();});
  const record=session().workers.qa,prompt=mock().calls.findLast(x=>x[0]==='agent'&&x[1]==='prompt'&&x[2]===name&&x[3].includes('CURRENT ASSIGNMENT ID: '+id+'.'))[3];
  fixture.append(process.env.CODEX_HOME,record,t,id,prompt,report,[{command:result.qa.commands[0],argv:['node','--test','fixture.test.cjs'],exitCode}],{format});
 }
 await run(['read',role]);assert.equal(task().assignmentResults[role].assignmentId,id);
 assert.equal(task().assignmentWorkers[role].harness,'codex');
 return report;
}
test('six roles run within capacity; unverified and failed QA retry on the same worker, with archived evidence and final settlement',async()=>{
 await m.registerSession({session_id:sid});
 const accepted=await m.requestTask({session_id:sid,project_key:'test',goal:'Coordinate six bounded mocked specialists and record their results',allow_file_edits:true,task_workspace:approval,
  task_scope:{implementation:true,testing:true,required_roles:['cto','security','devops','notetaker']}});
 tid=accepted.task_id;
 assert.equal(task().evidenceSchema,1);
 await runner.runSession(sid);
 // The mock CEO does not execute tool calls by itself. Drive its next turn via
 // the real broker, then let the actual runner settle the resulting task.
 assert.equal(task().state,'incomplete');
 await c.withState(st=>{const t=st.sessions[sid].tasks.find(x=>x.id===tid);t.state='running';});
 owner={HERDR_ENV:'1',HERDR_PANE_ID:session().ceo.paneId,HERDR_WORKSPACE_ID:session().ceo.workspaceId};
 capacity(0);
 await request('cto');capacity(1);
 assert.equal(session().ceo.harness,'codex');
 assert.equal(session().workers.cto.harness,'codex');
 const inventory=JSON.parse(await run(['list']));
 assert.equal(inventory.agent_adapters[0].harness,'codex');
 assert.equal(inventory.workers[0].harness,'codex');
 const worker=session().workers.cto,callCount=mock().calls.filter(x=>x[1]==='prompt').length;
 changeMock(s=>{s.agents.find(a=>a.name===worker.name).agent='other-harness';});
 // Check dispatch identity before any assignment has been authorized.
 await assert.rejects(run(['delegate','cto','Do not dispatch into a mismatched harness']),/harness differs/);
 assert.equal(mock().calls.filter(x=>x[1]==='prompt').length,callCount);
 assert.equal(task().assignmentIds?.cto,undefined);
 changeMock(s=>{s.agents.find(a=>a.name===worker.name).agent='codex';});
 // Independently verify the completed-report requirement on a valid worker.
 await assert.rejects(release('cto'),/completed specialist report/);
 const first=await delegateAndRead('cto');
 const oldPane=session().workers.cto.paneId,before=exits();
 // A release can reach its harness identity check only after the current
 // completed report has been captured. Keep that report valid while
 // simulating a mismatched live harness; neither exit nor reservation
 // changes are permitted.
 const settledPrompts=mock().calls.filter(x=>x[1]==='prompt').length;
 const completedId=task().assignmentIds.cto;
 const releaseCount=(task().resourceReleases||[]).length;
 changeMock(s=>{s.agents.find(a=>a.name===worker.name).agent='other-harness';});
 await assert.rejects(release('cto'),/harness differs/);
 assert.equal(mock().calls.filter(x=>x[1]==='prompt').length,settledPrompts);
 assert.equal(exits(),before);capacity(1);
 assert.equal(task().lifecycleRequest,undefined);
 assert.equal((task().resourceReleases||[]).length,releaseCount);
 assert.equal(session().workers.cto.exitRequestedAt,undefined);
 assert.equal(task().assignmentIds.cto,completedId);
 changeMock(s=>{s.agents.find(a=>a.name===worker.name).agent='codex';});
 await assert.rejects(run(['release','cto','Attempt unauthorized specialist release'],{...owner,HERDR_PANE_ID:oldPane}),/CEO pane/);
 changeMock(s=>{s.agents.find(a=>a.name===session().workers.cto.name).agent_status='blocked';});
 await assert.rejects(release('cto'),/busy, blocked/);capacity(1);assert.equal(exits(),before);
 changeMock(s=>{s.agents.find(a=>a.name===session().workers.cto.name).agent_status='done';});
 const receipt=await release('cto');
 assert.equal(receipt.released,true);assert.equal(receipt.receipt.status,'verified');assert.equal(receipt.metadata_updated,true);
 assert.equal(exits(),before+1);capacity(0);
 assert.equal(await run(['read','cto']),first);
 assert.equal(R.readArchive(task(),task().resourceReleases[0]),first);
 const meta=JSON.parse(fs.readFileSync(path.join(store.directory(task()),'metadata.json'),'utf8'));
 assert.equal(meta.resources.releases[0].report_sha256,receipt.receipt.report_sha256);
 await request('cto');capacity(1);
 assert.notEqual(session().workers.cto.paneId,oldPane);
 await assert.rejects(release('cto'),/fresh assignment/);
 await assert.rejects(run(['read','cto']),/fresh bounded task/);
 await delegateAndRead('cto');
 // Inject an error AFTER /exit was sent, before the owned shell can be verified.
 const pane=session().workers.cto.paneId,exitBefore=exits();
 changeMock(s=>{s.failProcessInfoPanes=[pane];});
 await assert.rejects(release('cto'),/exit not verified/i);
 assert.equal(exits(),exitBefore+1);assert.equal(m.occupiedKeys(c.readState()).size,1);
 assert.equal(task().lifecycleRequest.action,'release');
 assert.equal(task().resourceReleases.at(-1).status,'exit_pending');
 await assert.rejects(request('engineer'),/lifecycle request/);
 changeMock(s=>{s.failProcessInfoPanes=[];});
 const recovered=await release('cto');assert.equal(recovered.released,true);
 assert.equal(exits(),exitBefore+1);capacity(0);
 await request('engineer');await delegateAndRead('engineer');capacity(1);
 await request('security');await delegateAndRead('security');capacity(2);
 await assert.rejects(request('devops'),/capacity full/i);
 const replaced=await request('devops','security');
 assert.equal(replaced.replacement.role,'security');assert.equal(replaced.replacement.receipt.status,'verified');capacity(2);
 await delegateAndRead('devops');await release('devops');capacity(1);
 await request('qa');await delegateAndRead('qa',{observed:false});capacity(2);
 const qaPane=session().workers.qa.paneId,engineerId=task().assignmentIds.engineer;
 const firstQa=task().assignmentIds.qa;
 assert(M.completionGaps(task()).includes('corroborated current QA execution evidence'));
 assert.equal(V.passed(task()),false);
 assert.equal(M.view(task()).rows.find(x=>x.id==='qa_execution').status,'blocked');
 await assert.rejects(release('qa'),/failed or unverified/);
 await assert.rejects(run(['delegate','qa','Do not bypass the required retry path']),/explicit retry/);
 await assert.rejects(run(['retry','qa','Attempt unauthorized retry'],{...owner,HERDR_PANE_ID:qaPane}),/CEO pane/);
 await delegateAndRead('qa',{action:'retry',exitCode:1,format:'both'});
 const failedQa=task().assignmentIds.qa;
 assert.notEqual(failedQa,firstQa);assert.equal(V.verified(task()),true);assert.equal(V.passed(task()),false);
 assert.equal(M.view(task()).rows.find(x=>x.id==='qa_execution').status,'failed');
 await assert.rejects(release('qa'),/completed specialist report|failed or unverified/);
 await delegateAndRead('qa',{action:'retry',format:'item'});
 assert.notEqual(task().assignmentIds.qa,failedQa);
 assert.equal(V.passed(task()),true);assert.equal(session().workers.qa.paneId,qaPane);
 assert.equal(task().assignmentIds.engineer,engineerId);capacity(2);
 const qaAttempts=Attempts.view(task()).attempts.filter(x=>x.role==='qa');
 assert.deepEqual(qaAttempts.map(x=>x.kind),['initial','retry','retry']);
 assert.equal(new Set(qaAttempts.map(x=>x.report_file)).size,3);
 assert.deepEqual(qaAttempts.map(x=>x.status),['completed','failed','completed']);
 assert.equal(qaAttempts[2].previous_assignment_id,failedQa);
 Attempts.assertReports(task());
 await assert.rejects(run(['retry','qa','Retry an already verified passing assignment']),/settled current failed or unverified/);
 await release('engineer');capacity(1);
 await release('qa');capacity(0);
 await request('notetaker');await delegateAndRead('notetaker');await release('notetaker');capacity(0);
 assert.deepEqual(M.completionGaps(task()),[]);
 assert.equal(task().resourceReleases.filter(x=>x.status==='verified').length,7);
 assert.equal(R.view(task()).memory_bytes,null);
 const status=await m.getStatus(sid);assert.deepEqual(status.specialist_capacity,{reserved:0,limit:2});
 assert.equal(status.workers.qa.harness,'codex');assert.equal(status.workers.qa.usage.available,false);
 assert.equal(status.workers.qa.usage.input_tokens,null);
 assert.equal(git('status','--porcelain'),'');
 await c.withState(st=>{const t=st.sessions[sid].tasks.find(x=>x.id===tid);t.state='starting';t.resumePending=true;});
 await runner.runTask(sid,tid);
 assert.equal(task().state,'completed');
 const history=require('../src/tasks/task-history.cjs');
 assert.equal(history.status(sid,tid).state,'completed');
 assert.equal(history.report(sid,tid).state,'completed');
 assert.equal(history.list(sid,{status:'completed'}).tasks.find(t=>t.task_id===tid).status,'completed');
 assert.equal(JSON.parse(fs.readFileSync(path.join(path.dirname(task().reportPath),'metadata.json'),'utf8')).status,'completed');
 const final=fs.readFileSync(task().reportPath,'utf8');
 assert.match(final,/Released specialist: cto/);assert.match(final,/Released specialist: qa/);
 assert.match(final,/Assignment attempt history/);
 assert.equal(M.view(task()).execution_verification.status,'passed');
 assert.equal((final.match(/## Released specialist:/g)||[]).length,7);
 assert.equal(m.getReport(sid,tid).resources.releases.filter(x=>x.status==='verified').length,7);
 assert.equal(require('../src/tasks/task-history.cjs').status(sid,tid).resources.reserved_roles.length,0);
 capacity(0);
});

test('an edit during final report capture invalidates otherwise passing QA evidence',async()=>{
 assert.equal(task().state,'completed');
 await c.withState(st=>{const t=st.sessions[sid].tasks.find(x=>x.id===tid);t.state='starting';t.resumePending=true;});
 const read=c.readHerdrAgent;
 let edited=false;
 c.readHerdrAgent=async(name,...args)=>{
  if(name===session().ceo.name&&!edited){
   fs.writeFileSync(path.join(isolated,'app.cjs'),'module.exports = 2;');
   edited=true;
  }
  return read(name,...args);
 };
 try{await runner.runTask(sid,tid);}finally{c.readHerdrAgent=read;}
 assert.equal(edited,true);
 assert.equal(task().state,'incomplete');
 assert.equal(task().scopeViolation,true);
 assert.match(task().error,/unexpected checkout changes/);
});
