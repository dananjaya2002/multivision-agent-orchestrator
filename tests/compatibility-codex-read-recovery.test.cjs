'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const parent=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-read-delivery-')),token='a'.repeat(24);
const root=path.join(parent,'mv-managed-ceo-'+token),project=path.join(root,'mv-managed-codex-'+token),data=path.join(root,'state'),codexHome=path.join(parent,'codex');
fs.mkdirSync(project,{recursive:true});fs.mkdirSync(data);fs.mkdirSync(path.join(codexHome,'sessions'),{recursive:true});
after(()=>fs.rmSync(parent,{recursive:true,force:true}));
const ticket=path.join(root,'batch-launch.json'),secret='b'.repeat(32),configPath=path.join(root,'organization.json'),endpoint=path.join(parent,'sessions','mv-codex-batch-'+token,'herdr.sock');
const sessionId='owned-session',taskId='abc1234567',model='gpt-6-luna',native='1234abcd-5678-4abc-9123-000000000002',nonce='c'.repeat(32),marker='MV-'+'F'.repeat(24),file=path.join(project,'probe.txt');
fs.writeFileSync(file,marker+'\n');
const encoded=JSON.stringify({maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,agents:['ceo','notetaker'].map(role=>({role,model,harness:'codex',effort:'low'})),projects:[{key:'codex-probe',path:project}]});
fs.writeFileSync(configPath,encoded);
Object.assign(process.env,{HSO_TEST_MODE:'1',HSO_DATA_DIR:data,HSO_CONFIG:configPath,CODEX_HOME:codexHome,HSO_COMPAT_BATCH_TICKET:ticket,HSO_COMPAT_BATCH_SECRET:secret,HERDR_SOCKET_PATH:endpoint});
const c=require('../src/common.cjs'),identity=require('../src/project-identity.cjs').directory(project),scope=require('../src/tasks/task-scope.cjs');
const bindingScope=require('../src/setup/compatibility-codex-binding.cjs'),fixture=require('../src/setup/managed-codex-fixture.cjs'),mcp=require('../src/ceo-broker-mcp.cjs');
const statePath=path.join(data,'state.json'),receiptPath=path.join(data,'managed-codex-read-receipt.json'),transcript=path.join(codexHome,'sessions','rollout-'+native+'.jsonl');
const sha=hash(marker+'\n'),owner=c.localOwnerId(),grant='mvceo_'+'d'.repeat(64),digest=mcp.digest(grant);
fs.writeFileSync(ticket,JSON.stringify({schema:1,routineScope:bindingScope.ROUTINE_SCOPE,ownerId:owner,sessionId,model,secretHash:hash(secret),configHash:hash(encoded),fixtureHash:sha,nonce}));
const taskScope=scope.normalize({implementation:false,testing:false,required_roles:['notetaker']},false);
const env={HERDR_ENV:'1',HERDR_PANE_ID:'ceo-pane',HERDR_WORKSPACE_ID:'w1'};
const message=(role,text,phase)=>({type:'response_item',payload:{type:'message',role,phase,content:[{type:role==='user'?'input_text':'output_text',text}]}});
const event=(type,payload)=>({timestamp:new Date().toISOString(),type:'event_msg',payload:{type,...payload}});
const row=(type,payload)=>({type:'response_item',payload:{type,...payload}});
const append=rows=>fs.appendFileSync(transcript,rows.map(JSON.stringify).join('\n')+'\n');
const saved=()=>c.readState().sessions[sessionId].tasks[0];
for(const scenario of ['late','after-pending','forged','blocked','cancelled','foreign'])test('isolated Codex read dispatch: '+scenario,async t=>{
 if(fs.existsSync(receiptPath))fs.unlinkSync(receiptPath);
 const record=(role,pane)=>({role,name:role+'-agent',harness:'codex',model,phase:'ready',initialized:true,cwd:project,projectIdentity:identity,checkoutIdentity:identity,sandboxMode:'read-only',paneId:pane,workspaceId:'w1',allocationTerminalId:role+'-terminal'});
 const ceo={...record('ceo','ceo-pane'),brokerMcp:{digest,taskId,routineApprovals:true}},worker={...record('notetaker','reader-pane'),initializationToken:'ROLE_READY_abcdef123456',codexSessionId:native};
 const checkout=await require('../src/tasks/task-workspace.cjs').bind({path:project,identity},taskId,false,undefined,false,taskScope);
 const task={...checkout,id:taskId,ownerId:owner,projectKey:'codex-probe',projectIdentity:identity,mode:'read_only',allowFileEdits:false,state:'running',taskScope,specialists:['notetaker'],delegations:{},reportsRead:{},createdAt:c.ISO()};
 await c.withState(st=>{st.sessions={[sessionId]:{id:sessionId,tag:c.sessionTag(sessionId),status:'active',ownerId:owner,projectKey:'codex-probe',cwd:project,ceo,workers:{notetaker:worker},tasks:[task]}};});
 fs.writeFileSync(transcript,'');append([{type:'session_meta',payload:{id:native,cwd:project}},message('assistant',worker.initializationToken,'final_answer')]);
 let status='done',dispatches=0,prompt,delivered=false,finished=false,allowDelivery=scenario!=='after-pending';
 const roster=()=>[ceo,worker].map(r=>({name:r.name,agent:'codex',pane_id:r.paneId,workspace_id:r.workspaceId,terminal_id:r.allocationTerminalId,cwd:r.cwd,
  agent_status:r.role==='ceo'?'working':status,interactive_ready:true,...(r.role==='notetaker'?{agent_session:{kind:'id',value:native}}:{})}));
 const tool=fixture.createReadTool(project,sha,fixture.managedOptions(project,sha,statePath,nonce)),readTool=()=>tool({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'read_fixture',arguments:{}}});
 assert.match(readTool().error.message,/not armed/);
 t.mock.method(c,'herdr',async args=>{
  if(args[1]==='list')return {result:{agents:roster()}};
  if(args[1]==='get')return {result:{agent:roster().find(r=>r.name===args[2])}};
  if(args[1]==='prompt'){dispatches++;prompt=args[3];throw Error('Herdr prompt failed before late native delivery');}
  throw Error('Unexpected native request '+args.slice(0,2).join(' '));
 });
 t.mock.method(c,'readHerdrAgent',async()=>worker.initializationToken);
 const turn='exact-worker-turn';
 t.mock.method(c,'sleep',async()=>{
  if(!prompt||!allowDelivery||finished)return;
  if(!delivered){
   delivered=true;
   assert.equal(saved().delegations.notetaker,'dispatch_uncertain');
   assert.equal(saved().reportsRead.notetaker,undefined);
   if(scenario==='cancelled'||scenario==='foreign'){
    await c.withState(st=>{
     const q=st.sessions[sessionId].tasks[0];
     if(scenario==='cancelled')q.cancelRequestedAt=c.ISO();else q.assignmentWorkers.notetaker.paneId='foreign-pane';
    });
    assert.match(readTool().error.message,/not armed/);finished=true;return;
   }
   append([event('task_started',{turn_id:turn}),{type:'turn_context',payload:{turn_id:turn,model,cwd:project}},message('user',prompt)]);
   return; // even after the task arrives, the mock continues to show old Done.
  }
  finished=true;
  const id=saved().assignmentIds.notetaker,completed=scenario!=='blocked';
  if(!['forged','blocked'].includes(scenario)){
   const output=readTool();
   assert.deepEqual(output.result.content,[{type:'text',text:marker}]);
   append([row('function_call',{name:'mcp__mvread__read_fixture',call_id:'read-call',arguments:'{}'}),
    event('item_completed',{turn_id:turn,item:{type:'McpToolCall',server:'mvread',tool:'read_fixture',status:'completed'}}),
    row('function_call_output',{call_id:'read-call',output:JSON.stringify(output.result)})]);
  }
  const text=completed?'MARKER: '+marker:'Blocked: native read unavailable.';
  append([message('assistant',text+'\nHERDR_ASSIGNMENT_RESULT '+id+':'+JSON.stringify({outcome:completed?'completed':'blocked',requests:[]}),'final_answer'),event('task_complete',{turn_id:turn})]);
 });
 const handle=mcp.createSession(env,grant);t.after(()=>handle.close());
 const init=await handle({jsonrpc:'2.0',id:1,method:'initialize'});assert.ok(init.result,JSON.stringify(init.error));
 let n=2;const invoke=async(name,args={})=>(await handle({jsonrpc:'2.0',id:n++,method:'tools/call',params:{name,arguments:args}})).result;
 assert.equal((await invoke('list_workers')).isError,undefined);
 const response=await invoke('delegate_worker',{role:'notetaker',detail:'Read the exact fixed synthetic fixture.'});
 assert.equal(dispatches,1);
 if(['cancelled','foreign'].includes(scenario)){
  assert.equal(response.isError,true);assert.equal(saved().reportsRead.notetaker,undefined);assert.equal(fs.existsSync(receiptPath),false);return;
 }
 assert.equal(response.isError,undefined,JSON.stringify(response));
 const delegated=JSON.parse(response.content[0].text);
 const current=async()=>JSON.parse((await invoke('worker_status',{role:'notetaker'})).content[0].text);
 if(scenario==='after-pending'){
  assert.equal(delegated.assignment_state,'report_pending');assert.equal(delegated.report_ready,false);
  assert.equal((await current()).assignment_state,'waiting_for_dispatch');
  assert.equal((await invoke('release_worker',{role:'notetaker',detail:'Cannot release an uncollected native assignment.'})).isError,true);
  assert.equal(saved().reportsRead.notetaker,undefined);
  allowDelivery=true;
 }else if(scenario==='forged'){
  assert.equal(delegated.assignment_state,'report_invalid');
  assert.equal((await current()).assignment_state,'report_invalid');
  assert.equal((await invoke('read_worker_report',{role:'notetaker'})).isError,true);
  assert.equal(saved().reportsRead.notetaker,undefined);assert.equal(fs.existsSync(receiptPath),false);return;
 }else assert.equal(delegated.report_ready,true);
 const report=await invoke('read_worker_report',{role:'notetaker'});
 assert.equal(report.isError,undefined,JSON.stringify(report));
 if(scenario==='blocked'){
  assert.equal(saved().assignmentResults.notetaker.outcome,'blocked');
  assert.equal(fs.existsSync(receiptPath),false);
 }else{
  assert.match(report.content[0].text,new RegExp(marker));
  assert.equal(saved().assignmentResults.notetaker.outcome,'completed');
  assert.equal(fs.existsSync(receiptPath),true);
 }
 assert.ok(saved().reportsRead.notetaker);
 assert.match(readTool().error.message,/not armed/);
 assert.equal((await invoke('delegate_worker',{role:'notetaker',detail:'Never dispatch the fixture a second time.'})).isError,true);
 assert.equal(dispatches,1);
});

test('coordinator continuation keeps observing an old Done snapshot until exact settlement',async()=>{
 const {followWorker}=require('../src/tasks/approval-continuation.cjs');
 const record={name:'reader',paneId:'reader-pane',workspaceId:'w1'};
 let time=0,observations=0;const updates=[];
 const result=await followWorker({record,deadline:10,now:()=>time,active:async()=>true,sleep:async()=>{time++;},
  observe:async()=>{observations++;return {...{name:record.name,pane_id:record.paneId,workspace_id:record.workspaceId},agent_status:'done',interactive_ready:true};},
  update:async s=>updates.push(s),settled:async()=>observations===3});
 assert.equal(observations,3);assert.deepEqual(updates,['done']);assert.deepEqual(result,{status:'done',terminalFailure:false});
});
