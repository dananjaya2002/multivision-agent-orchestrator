'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const home=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-delayed-worker-'));
require('node:test').after(()=>fs.rmSync(home,{recursive:true,force:true}));
const project=path.join(home,'project'),data=path.join(home,'state'),codexHome=path.join(home,'codex');
fs.mkdirSync(project);fs.mkdirSync(data);fs.mkdirSync(path.join(codexHome,'sessions'),{recursive:true});
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=data;process.env.CODEX_HOME=codexHome;
process.env.HSO_CONFIG=path.join(home,'organization.json');
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,
 agents:['ceo','engineer','qa','notetaker'].map(role=>({role,model:'fixture',effort:'low'})),projects:[]}));
const c=require('../src/common.cjs'),projects=require('../src/project-identity.cjs'),scope=require('../src/tasks/task-scope.cjs'),
 workspace=require('../src/tasks/task-workspace.cjs'),checkpoint=require('../src/tasks/directory-checkpoint.cjs'),
 broker=require('../src/worker-bridge.cjs'),evidence=require('../src/assignments/assignment-evidence.cjs');
const owner='delayed-worker-fixture',id='aaaabbcc12',role='engineer',native='1234abcd-5678-4abc-9123-000000000002';
const env={HERDR_ENV:'1',HERDR_PANE_ID:'ceo-pane',HERDR_WORKSPACE_ID:'w1'};
for(const scenario of ['late','never','blocked','invalid','cancelled','replaced'])test('Codex directory dispatch recovery: '+scenario,async t=>{
 const file=path.join(project,'index.html');fs.writeFileSync(file,'before');
 const identity=projects.directory(project),taskScope=scope.normalize(scenario==='late'?{implementation:true,testing:true,testing_optional:true,directory_work:true,testing_role:'qa',required_roles:['engineer']}:{implementation:true,testing:false,directory_work:true},true);
 const cp=checkpoint.inspect(project);
 const binding=await workspace.bind({path:project,identity},id,true,{path:project,plain_folder:true,directory_work:true,folder_fingerprint:cp.fingerprint},true,taskScope,{ownerCwd:project});
 const task={...binding,id,ownerId:c.localOwnerId(),oneTimeFolder:true,folderProjectId:id,projectKey:'folder-'+id,
  projectIdentity:identity,mode:'implementation',allowFileEdits:true,approvedAt:c.ISO(),createdAt:c.ISO(),
  state:'running',directoryWork:true,directoryTeamId:'a'.repeat(16),directoryCapabilityPlan:{ceo:['delegate'],engineer:['edit','read'],notetaker:['read','edit'],qa:['test']},taskScope,
  specialists:[role],delegations:{},reportsRead:{},evidenceSchema:1};
 const record=(role,pane)=>({role,name:role+'-agent',harness:'codex',model:'fixture',phase:'ready',initialized:true,
  cwd:project,projectIdentity:identity,checkoutIdentity:identity,paneId:pane,workspaceId:'w1'});
 const rec={...record(role,'worker-pane'),initializationToken:'ROLE_READY_fixture',codexSessionId:native};
 await c.withState(st=>{st.sessions[owner]={id:owner,tag:c.sessionTag(owner),status:'active',ownerId:c.localOwnerId(),cwd:project,ceo:record('ceo','ceo-pane'),workers:{[role]:rec},tasks:[task]};});
 const saved=()=>c.readState().sessions[owner].tasks[0];
 let status='idle',dispatches=0,prompt,elapsed=0,delivered=false,finished=false;
 const transcript=path.join(codexHome,'sessions','rollout-'+native+'.jsonl');
 const msg=(role,text,phase)=>({type:'response_item',payload:{type:'message',role,phase,content:[{type:role==='user'?'input_text':'output_text',text}]}});
 const write=rows=>fs.appendFileSync(transcript,rows.map(JSON.stringify).join('\n')+'\n');
 fs.writeFileSync(transcript,'');write([{type:'session_meta',payload:{id:native,cwd:project}},msg('assistant',rec.initializationToken,'final_answer')]);
 const roster=()=>[record('ceo','ceo-pane'),rec].map(r=>({name:r.name,agent:'codex',pane_id:r.paneId,workspace_id:r.workspaceId,cwd:r.cwd,agent_status:r.role===role?status:'working',interactive_ready:true,...(r.role===role?{agent_session:{kind:'id',value:native}}:{})}));
 t.mock.method(c,'herdr',async args=>{
  if(args[1]==='list')return {result:{agents:roster()}};
  if(args[1]==='get')return {result:{agent:roster().find(r=>r.name===args[2])}};
  if(args[1]==='prompt'){dispatches++;prompt=args[3];throw Error('agent_prompt_stalled');}
  throw Error('Unexpected native command '+args.join(' '));
 });
 t.mock.method(c,'readHerdrAgent',async()=>rec.initializationToken);
 t.mock.method(c,'sleep',async ms=>{
  elapsed+=ms;
  if(elapsed>=18000&&!delivered&&scenario!=='never'){
   delivered=true;status=scenario==='blocked'?'blocked':'working';write([msg('user',prompt)]);
   if(scenario==='cancelled')await c.withState(st=>{st.sessions[owner].tasks[0].cancelRequestedAt=c.ISO();});
   if(scenario==='replaced')await c.withState(st=>{st.sessions[owner].workers[role].name='other-worker';});
  }
  if(scenario==='invalid'&&elapsed>=55000&&!finished){finished=true;status='done';write([msg('assistant','unstructured stale report','final_answer')]);}
  if(scenario==='late'&&elapsed>=55000&&!finished){finished=true;fs.writeFileSync(file,'after');
   write([msg('assistant','Edited the website.\nHERDR_ASSIGNMENT_RESULT '+saved().assignmentIds.engineer+':{"outcome":"completed","requests":[]}','final_answer')]);status='done';}
 });
 const dispatch=()=>broker.command(['delegate',role,'Improve the approved fixture site.'],env);
 if(['cancelled','replaced'].includes(scenario)){
  await assert.rejects(dispatch(),/Current worker\/assignment changed|identity/);
  assert.equal(dispatches,1);assert.equal(saved().reportsRead?.engineer,undefined);assert.equal(fs.readFileSync(file,'utf8'),'before');return;
 }
 const delegated=JSON.parse(await dispatch());
 assert.equal(dispatches,1);
 if(scenario!=='late'){
  assert.equal(delegated.report_ready,false);assert.equal(delegated.assignment_state,scenario==='blocked'?'blocked':scenario==='invalid'?'report_invalid':'report_pending');
  const observed=JSON.parse(await broker.command(['status',role],env));
  assert.equal(observed.assignment_state,scenario==='blocked'?'blocked':scenario==='invalid'?'report_invalid':'waiting_for_dispatch');
  assert.equal(observed.report_ready,false);
  if(scenario==='invalid')await assert.rejects(broker.command(['read',role],env),/no valid structured assignment report/);
  if(scenario==='never')await assert.rejects(broker.command(['read',role],env),/native assignment final is not ready/);
  await assert.rejects(broker.command(['retry',role,'Do not duplicate work.'],env));
  assert.equal(dispatches,1);assert.equal(saved().reportsRead?.engineer,undefined);
  assert.equal(saved().assignmentResults?.engineer,undefined);assert.equal(fs.readFileSync(file,'utf8'),'before');return;
 }
 assert.equal(delegated.report_ready,true);assert.equal(delivered,true);assert.equal(finished,true);
 const assignment=saved().assignmentIds.engineer;
 const observed=JSON.parse(await broker.command(['status',role],env));assert.equal(observed.assignment_state,'report_ready');assert.equal(observed.report_state,'ready');
 await assert.rejects(broker.command(['retry',role,'Do not duplicate work.'],env));
 assert.equal(dispatches,1);
 const report=await broker.command(['read',role],env);assert.match(report,/Edited the website/);
 assert.equal(saved().assignmentIds.engineer,assignment);assert.equal(evidence.completed(saved(),role),true);
 assert.equal(saved().assignmentResults.engineer.outcome,'completed');
 assert.notEqual(saved().engineerHandoff.fingerprint,cp.fingerprint);
 assert.equal(saved().assignmentAttempts.length,1);
 assert.equal(dispatches,1);
 // The same directory report path must retain independent QA execution evidence.
 const qa={...record('qa','qa-pane'),initializationToken:'ROLE_READY_check',codexSessionId:'1234abcd-5678-4abc-9123-000000000006'};
 const trace=require('./execution-fixture.cjs');trace.write(codexHome,qa,trace.initial(qa));
 await c.withState(st=>{const session=st.sessions[owner];session.workers.qa=qa;session.tasks[0].specialists.push('qa');});
 const qaLive={name:qa.name,agent:'codex',pane_id:qa.paneId,workspace_id:qa.workspaceId,cwd:qa.cwd,agent_status:'idle',interactive_ready:true,agent_session:{kind:'id',value:qa.codexSessionId}};
 c.herdr.mock.restore();
 t.mock.method(c,'herdr',async args=>{
  if(args[1]==='list')return {result:{agents:[...roster(),qaLive]}};
  if(args[1]==='get')return {result:{agent:[...roster(),qaLive].find(a=>a.name===args[2])}};
  if(args[1]==='prompt'&&args[2]===qa.name){
   dispatches++;
   const id=saved().assignmentIds.qa;
   const result='Checks passed.\nHERDR_ASSIGNMENT_RESULT '+id+':'+JSON.stringify({outcome:'completed',requests:[],qa:{passed:true,commands:['npm.cmd test'],exitCodes:[0]}});
   trace.append(codexHome,qa,saved(),id,args[3],result,[{command:'npm.cmd test',exitCode:0}]);
   qaLive.agent_status='done';return {result:{agent:qaLive}};
  }
  throw Error('Unexpected native request');
 });
 const check=JSON.parse(await broker.command(['delegate','qa','Run the fixed authorized npm.cmd test and report the real outcome.'],env));
 assert.equal(check.report_ready,true);
 await broker.command(['read','qa'],env);
 assert.equal(require('../src/evidence/execution-verification.cjs').passed(saved()),true);
 assert.equal(saved().qaEvidence.passed,true);
 assert.equal(dispatches,2);
});
