'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const os=require('node:os');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-broker-'));
const proj=path.join(tmp,'project');fs.mkdirSync(proj);
const config={maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,
 agents:['ceo','cto','engineer','qa','security','devops'].map(role=>({role,model:'gpt-6.1-sol',effort:'low'})),
 projects:[{key:'test',label:'Test',path:proj}]};
const cfg=path.join(tmp,'cfg.json');fs.writeFileSync(cfg,JSON.stringify(config));
process.env.HSO_TEST_MODE='1';process.env.HSO_CONFIG=cfg;process.env.HSO_DATA_DIR=path.join(tmp,'data');fs.mkdirSync(process.env.HSO_DATA_DIR);
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
const c=require('../src/common.cjs'),broker=require('../src/worker-bridge.cjs');
const sid='thr_owner_safe_parent_999';
const owner={HERDR_ENV:'1',HERDR_PANE_ID:'w1:p1',HERDR_WORKSPACE_ID:'w1'};
async function fixture(){
 const identity=require('../src/project-identity.cjs').directory(proj);
 const id='abcde12345',workspace=await require('../src/tasks/task-workspace.cjs').bind({path:proj,identity},id,false);
 await c.withState(async st=>{st.sessions[sid]={id:sid,tag:c.sessionTag(sid),status:'active',projectKey:'test',endRequestedAt:null,
  ceo:{name:'hsoceo',role:'ceo',cwd:proj,checkoutIdentity:identity,projectIdentity:identity,paneId:'w1:p1',workspaceId:'w1',phase:'ready'},
  workers:{engineer:{name:'hsoengineer',role:'engineer',cwd:proj,checkoutIdentity:identity,projectIdentity:identity,paneId:'w2:p1',workspaceId:'w2',phase:'ready'},qa:{name:'hsoqa',role:'qa',cwd:proj,checkoutIdentity:identity,projectIdentity:identity,paneId:'w3:p1',workspaceId:'w3',phase:'ready'}},
  tasks:[{id,...workspace,state:'running',projectKey:'test',projectIdentity:identity,specialists:['engineer','qa'],mode:'read_only',allowFileEdits:false}]};});
 const live={agents:[
  {name:'hsoceo',pane_id:'w1:p1',workspace_id:'w1',agent_status:'working',interactive_ready:true},
  {name:'hsoengineer',pane_id:'w2:p1',workspace_id:'w2',agent_status:'done',interactive_ready:true},
  {name:'hsoqa',pane_id:'w3:p1',workspace_id:'w3',agent_status:'idle',interactive_ready:true},
  {name:'other-session-security',pane_id:'w4:p1',workspace_id:'w4',agent_status:'idle',interactive_ready:true}
 ],calls:[],workspaces:[],panes:[]};
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(live));
}
test.before(fixture);
test('cannot invoke from ordinary Codex outside Herdr',async()=>{
 await assert.rejects(broker.command(['list'],{}),/Herdr-managed CEO pane/);
});
test('another Herdr pane cannot impersonate via unknown pane ID',async()=>{
 await assert.rejects(broker.command(['list'],{HERDR_ENV:'1',HERDR_PANE_ID:'w4:p1'}),/CEO pane/);
});
test('CEO can list only assigned roles without other-session agents',async()=>{
 const result=JSON.parse(await broker.command(['list'],owner));
 assert.deepEqual(result.workers.map(x=>x.role),['engineer','qa']);
 assert.equal(JSON.stringify(result).includes('other-session'),false);
});
test('status and read are restricted to assigned roles',async()=>{
 const status=JSON.parse(await broker.command(['status','engineer'],owner));
 assert.equal(status.status,'done');
 await assert.rejects(broker.command(['read','security'],owner),/not assigned/);
 await assert.rejects(broker.command(['status','other-session-security'],owner),/Invalid specialist role/);
});
test('broker delegates only to assigned worker and scopes the prompt read-only',async()=>{
 const result=JSON.parse(await broker.command(['delegate','qa','Review the existing unit test coverage only'],owner));
 assert.equal(result.status,'done');
 const s=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));
 const prompt=s.calls.find(x=>x[0]==='agent'&&x[1]==='prompt');
 assert.equal(prompt[2],'hsoqa');
 assert.match(prompt[3],/STRICT READ-ONLY/);
 assert.match(prompt[3],/Review the existing unit test coverage only/);
 assert.ok(prompt.includes('--wait'),'Broker must await the specialist turn before recording completion');
 assert.equal(prompt[prompt.indexOf('--timeout')+1],'240000');
 assert.equal(s.calls.some(x=>x[2]==='other-session-security'),false);
});
test('cannot delegate to a blocked worker',async()=>{
 const s=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));
 s.agents.find(a=>a.name==='hsoengineer').agent_status='blocked';
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(s));
 await assert.rejects(broker.command(['delegate','engineer','Review these open issues and summarize evidence'],owner),/busy, blocked/);
});
test('model-choice text prevents delegation even when Herdr reports idle',async()=>{
 const file=process.env.HSO_MOCK_HERDR_STATE,s=JSON.parse(fs.readFileSync(file));
 s.agents.find(a=>a.name==='hsoengineer').agent_status='idle';
 s.hsoengineer_output='Approaching\n rate limits\n Switch to\n gpt-6-luna\n Keep current model';
 const prompts=s.calls.filter(x=>x[1]==='prompt').length;fs.writeFileSync(file,JSON.stringify(s));
 await assert.rejects(broker.command(['delegate','engineer','Return readiness only'],owner),/interactive model\/approval choice/);
 assert.equal(JSON.parse(fs.readFileSync(file)).calls.filter(x=>x[1]==='prompt').length,prompts);
});
test('identity mismatch is rejected even for a named allowed role',async()=>{
 const s=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));
 s.agents.find(a=>a.name==='hsoengineer').pane_id='w9:p1';
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(s));
 await assert.rejects(broker.command(['status','engineer'],owner),/identity differs/);
});
test('approval rules installer only targets broker; no wildcard herdr prompt',()=>{
 const body=fs.readFileSync(path.join(__dirname,'../windows/Install-ApprovalRules.ps1'),'utf8');
 assert.match(body,/worker-bridge\.cjs/);
 assert.match(body,/\["list", "status", "read", "delegate", "catalog", "request"\]/);
 assert.doesNotMatch(body,/pattern\s*=\s*\["herdr",\s*"agent",\s*"prompt"\]/);
});

test('broker retains only dispatched approval-paused task authority and rejects ambiguity',()=>{
 const state=c.readState(),s=state.sessions[sid],task=s.tasks[0];
 task.state='awaiting_report';task.ceoDispatched=true;
 assert.equal(broker.assertCeoCaller(state,owner).task.id,task.id);
 delete task.ceoDispatched;
 assert.throws(()=>broker.assertCeoCaller(state,owner),/single active/);
 task.ceoDispatched=true;s.tasks.push({...task,id:'another-task',state:'running'});
 assert.throws(()=>broker.assertCeoCaller(state,owner),/single active/);
});
test('reading a completed report reconciles a saved approval-blocked delegation',async()=>{
 await fixture();
 await c.withState(st=>{st.sessions[sid].tasks[0].delegations={engineer:'blocked'};});
 await broker.command(['read','engineer'],owner);
 const task=c.readState().sessions[sid].tasks[0];
 assert.equal(task.delegations.engineer,'done');assert.ok(task.reportsRead.engineer);
});
test('reading partial output never marks a busy or blocked worker report completed',async()=>{
 for(const status of ['working','blocked']){
  await fixture();await c.withState(st=>{st.sessions[sid].tasks[0].delegations={engineer:'blocked'};});
  const file=process.env.HSO_MOCK_HERDR_STATE,mock=JSON.parse(fs.readFileSync(file));mock.agents.find(a=>a.name==='hsoengineer').agent_status=status;fs.writeFileSync(file,JSON.stringify(mock));
  await broker.command(['read','engineer'],owner);
  const task=c.readState().sessions[sid].tasks[0];assert.equal(task.delegations.engineer,'blocked');assert.equal(task.reportsRead?.engineer,undefined);
 }
});
test('report read does not complete a worker with a visible approval dialog',async()=>{
 await fixture();await c.withState(st=>{st.sessions[sid].tasks[0].delegations={engineer:'blocked'};});
 const file=process.env.HSO_MOCK_HERDR_STATE,mock=JSON.parse(fs.readFileSync(file));
 mock.hsoengineer_output='Would you like to run the following command';fs.writeFileSync(file,JSON.stringify(mock));
 await broker.command(['read','engineer'],owner);
 const task=c.readState().sessions[sid].tasks[0];assert.equal(task.delegations.engineer,'blocked');assert.equal(task.reportsRead?.engineer,undefined);
});
test('report read rejects a worker identity change during capture',async()=>{
 await fixture();const original=c.readHerdrAgent;
 try{
  c.readHerdrAgent=async(...args)=>{
   const output=await original(...args),file=process.env.HSO_MOCK_HERDR_STATE,mock=JSON.parse(fs.readFileSync(file));
   mock.agents.find(a=>a.name==='hsoengineer').pane_id='moved:p1';fs.writeFileSync(file,JSON.stringify(mock));return output;
  };
  await assert.rejects(broker.command(['read','engineer'],owner),/identity differs/);
  assert.equal(c.readState().sessions[sid].tasks[0].reportsRead?.engineer,undefined);
 }finally{c.readHerdrAgent=original;}
});
test('CEO stdio list fails closed for a wrong pane and replay before contacting Herdr',async()=>{
 await fixture();
 const rpc=require('../src/ceo-broker-mcp.cjs');
 const crypto=require('node:crypto'),grant='mvceo_'+crypto.randomBytes(32).toString('hex');
 const id='abcde12345';
 await c.withState(st=>Object.assign(st.sessions[sid].ceo,{
  harness:'codex',allocationTerminalId:'test-terminal',
  brokerMcp:{taskId:id,digest:crypto.createHash('sha256').update(grant).digest('hex'),claimed:false}
 }));
 const stateFile=process.env.HSO_MOCK_HERDR_STATE;
 const state=JSON.parse(fs.readFileSync(stateFile));
 Object.assign(state.agents[0],{agent:'codex',terminal_id:'test-terminal'});
 fs.writeFileSync(stateFile,JSON.stringify(state));
 const count=()=>JSON.parse(fs.readFileSync(stateFile)).calls.length;
 const start=count(),call={id:2,method:'tools/call',params:{name:'list_workers',arguments:{}}};
 const before=JSON.stringify(c.readState());
 for(const [caller,credential] of [[owner,null],[{...owner,HERDR_ENV:'0'},grant],[{...owner,HERDR_WORKSPACE_ID:'other'},grant]]){
  const denied=rpc.createSession(caller,credential);
  assert((await denied({id:'denied',method:'initialize'})).error);
  assert.equal(JSON.stringify(c.readState()),before);
 }
 const wrong=rpc.createSession({...owner,HERDR_PANE_ID:'w2:p1'},grant);
 assert((await wrong({id:1,method:'initialize'})).error);
 assert.equal(count(),start);
 const good=rpc.createSession(owner,grant);
 const initialized=await good({id:1,method:'initialize',params:{protocolVersion:'2099-01-01'}});
 assert.equal(initialized.result.serverInfo.name,'multivision-ceo-broker');
 assert.equal(initialized.result.protocolVersion,'2025-06-18');
 const replay=rpc.createSession(owner,grant);
 assert((await replay({id:1,method:'initialize'})).error);
 assert.equal(count(),start);
 const invalid=await good({id:2,method:'tools/call',params:{name:'list_workers',arguments:{pane:'w4:p1'}}});
 assert.equal(invalid.result.isError,true);
 assert.equal(count(),start);
 const listed=await good(call);
 assert.equal(listed.result.isError,undefined);
 assert.deepEqual(JSON.parse(listed.result.content[0].text).workers.map(w=>w.role),['engineer','qa']);
 assert.equal(JSON.stringify(listed).includes('other-session'),false);
 await assert.rejects(broker.command(['list'],owner),/stdio broker/);
 const forged={taskId:id,digest:rpc.digest(grant),terminalId:'test-terminal'};
 await assert.rejects(broker.command(['list'],{...owner,ceoMcpBinding:forged}),/stdio broker/);
 await c.withState(st=>{st.sessions[sid].tasks[0].id='fedcb12345';});
 assert.equal((await good(call)).result.isError,true);
});

test('late native turn can use its scoped broker before the next recovery poll',async t=>{
 await fixture();
 const rpc=require('../src/ceo-broker-mcp.cjs'),owned=require('../src/sessions/owned-agent.cjs');
 const grant='mvceo_'+require('node:crypto').randomBytes(32).toString('hex');
 const id='abcde12345',nativeId='1234abcd-5678-4abc-9123-000000000002',tag='HERDR CEO TURN ID: delayed-fixture';
 const home=path.join(tmp,'late-codex'),dir=path.join(home,'sessions'),file=path.join(dir,'rollout-'+nativeId+'.jsonl');
 fs.mkdirSync(dir,{recursive:true});
 const old=process.env.CODEX_HOME;process.env.CODEX_HOME=home;
 t.after(()=>{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;});
 const write=rows=>fs.appendFileSync(file,rows.map(JSON.stringify).join('\n')+'\n');
 const message=(role,text)=>({type:'response_item',payload:{type:'message',role,phase:'final_answer',
  content:[{type:role==='user'?'input_text':'output_text',text}]}});
 const event=type=>({type:'event_msg',payload:{type,turn_id:'delayed-turn'}});
 write([{type:'session_meta',payload:{id:nativeId,cwd:proj}},message('assistant','ready')]);
 await c.withState(st=>{
  const s=st.sessions[sid],task=s.tasks[0];
  Object.assign(s.ceo,{harness:'codex',allocationTerminalId:'test-terminal',initializationToken:'ready',codexSessionId:nativeId,
   brokerMcp:{taskId:id,digest:rpc.digest(grant)}});
  Object.assign(task,{ceoDispatched:true,ceoDispatchAttempt:{state:'pending',turnTag:tag}});
 });
 const record=c.readState().sessions[sid].ceo;
 const roster=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8')).agents;
 Object.assign(roster[0],{agent:'codex',terminal_id:'test-terminal',agent_status:'idle',interactive_ready:true});
 const before={...roster[0]};
 const handle=rpc.createSession(owner,grant);
 assert.equal((await handle({id:1,method:'initialize'})).result.serverInfo.name,'multivision-ceo-broker');
 const call={id:2,method:'tools/call',params:{name:'list_workers',arguments:{}}};
 const epoch=Date.now();let now=0,delivered=0,listed=false;
 t.mock.method(Date,'now',()=>epoch+now);
 t.mock.method(c,'herdr',async args=>{
  assert.deepEqual(args,['agent','list'],'recovery/list must not submit a second prompt');
  return {result:{agents:roster}};
 });
 t.mock.method(owned,'observe',async()=>({...roster[0]}));
 t.mock.method(c,'sleep',async ms=>{
  now+=ms;
  if(now>=43000&&!delivered){
   delivered++;
   write([event('task_started'),message('user',tag)]);
   roster[0].agent_status='working';
   // The native turn calls the real scoped MCP before recovery observes the tag.
   const reply=await handle(call);
   assert.equal(reply.result.isError,undefined,JSON.stringify(reply));
   assert.equal(JSON.parse(reply.result.content[0].text).task_id,id);
   listed=true;
   write([message('assistant','verified'),event('task_complete')]);
   roster[0].agent_status='done';
  }
 });
 const active=async()=>{
  const s=c.readState().sessions[sid],task=s.tasks[0];
  assert.equal(task.id,id);assert.equal(task.ceoDispatchAttempt.state,'pending');
  if(s.endRequestedAt||task.cancelRequestedAt)throw Error('cancelled');
 };
 const result=await require('../src/recovery/ceo-prompt-recovery.cjs').recover(record,before,tag,{
  deadline:epoch+120000,active,update:async status=>c.withState(st=>Object.assign(st.sessions[sid].tasks[0],{state:'awaiting_report',ceoStatus:status}))
 });
 assert.equal(result.final,'verified');assert.equal(delivered,1);assert.equal(listed,true);
 await c.withState(st=>{const task=st.sessions[sid].tasks[0];task.background=true;task.cancelRequestedAt=c.ISO();task.deadlineAt=new Date(epoch+120000).toISOString();});
 assert.equal((await handle(call)).result.isError,true);
 await c.withState(st=>{const task=st.sessions[sid].tasks[0];delete task.cancelRequestedAt;task.deadlineAt=new Date(epoch+now-1).toISOString();});
 assert.equal((await handle(call)).result.isError,true);
 await c.withState(st=>{const task=st.sessions[sid].tasks[0];task.background=false;task.id='fedcb12345';});
 assert.equal((await handle(call)).result.isError,true);
});

test('broker roster reads the current specialist capacity on every list call',async()=>{
 await fixture();
 const previous=fs.readFileSync(cfg,'utf8');
 try{
  const first=JSON.parse(await broker.command(['list'],owner));
  assert.equal(first.specialist_capacity.limit,2);
  fs.writeFileSync(cfg,JSON.stringify({...config,maxActiveSpecialists:4}));
  const second=JSON.parse(await broker.command(['list'],owner));
  assert.equal(second.specialist_capacity.limit,4);
  assert.deepEqual(second.workers,first.workers);
 }finally{fs.writeFileSync(cfg,previous);}
});
test('scoped worker wait observes changes without blocking another broker operation or replaying dispatch',async t=>{
 await fixture();
 const rpc=require('../src/ceo-broker-mcp.cjs'),grant='mvceo_'+'e'.repeat(64),id='abcde12345',assignment='a'.repeat(24);
 await c.withState(st=>{
   const s=st.sessions[sid],task=s.tasks[0],worker=s.workers.engineer;
   Object.assign(s.ceo,{harness:'codex',allocationTerminalId:'test-terminal',brokerMcp:{taskId:id,digest:rpc.digest(grant)}});
   Object.assign(worker,{harness:'codex',initializationToken:'worker-token'});
   Object.assign(task,{directoryWork:true,directoryReportPolicy:'coordinator-v1',taskScope:{directory_work:true},assignmentIds:{engineer:assignment},assignmentWorkers:{engineer:{...worker,assignmentId:assignment}}});
 });
 assert.ok((await rpc.createSession(owner,null)({id:1,method:'initialize'})).error);
 const calls=[],pending={status:'working',assignment_state:'working',report_ready:false,interactive_ready:true};
 let state=pending,observed=0,budgetMs=2000;
 t.mock.method(broker,'command',async argv=>{calls.push(argv);return JSON.stringify({workers:[]});});
 const original=broker.waitForWorker;
 t.mock.method(broker,'waitForWorker',(...args)=>original(...args.slice(0,4),{...args[4],budgetMs,pauseMs:5,observe:async()=>{observed++;return state;}}));
 const handle=rpc.createSession(owner,grant);
 assert.ok((await handle({id:1,method:'initialize'})).result);
 const call=(id,name,args={})=>handle({id,method:'tools/call',params:{name,arguments:args}});
 assert.ok((await call(2,'list_workers')).result);
 const args={role:'engineer',assignment_id:assignment};
 const payload=reply=>{assert.equal(reply.result.isError,undefined,JSON.stringify(reply));return JSON.parse(reply.result.content[0].text);};
 const wait=call(3,'wait_for_worker',args);
 assert.ok((await call(4,'list_workers')).result);
 assert.equal((await call(5,'wait_for_worker',args)).result.isError,true);
 state={...pending,status:'done',assignment_state:'report_ready',report_ready:true};
 const changed=payload(await wait);
 assert.equal(changed.wait_outcome,'changed');assert.equal(changed.report_ready,true);
 assert.equal(payload(await call(6,'wait_for_worker',args)).report_ready,true);
 state=pending;budgetMs=250;
 const timeout=payload(await call(7,'wait_for_worker',args));
 assert.equal(timeout.wait_outcome,'unchanged');
 assert.equal(payload(await call(8,'wait_for_worker',{...args,revision:timeout.revision})).revision,timeout.revision);
 budgetMs=2000;const cancel=call(9,'wait_for_worker',args);
 await handle({method:'notifications/cancelled',params:{requestId:9}});
 assert.equal((await cancel).result.isError,true);
 // Concurrent authorized collection becomes the new state; wait must not ask for a reread.
 const collecting=call(10,'wait_for_worker',args);
 await c.withState(st=>{const task=st.sessions[sid].tasks[0];task.assignmentResults={engineer:{assignmentId:assignment,outcome:'completed'}};task.reportsRead={engineer:c.ISO()};});
 assert.equal(payload(await collecting).report_state,'collected');
 await c.withState(st=>{const task=st.sessions[sid].tasks[0];delete task.assignmentResults;delete task.reportsRead;});
 const replace=call(11,'wait_for_worker',args);
 await c.withState(st=>{st.sessions[sid].tasks[0].assignmentIds.engineer='b'.repeat(24);});
 assert.equal((await replace).result.isError,true);
 assert.deepEqual(calls,[['list'],['list']]);assert.ok(observed>=4);
});
