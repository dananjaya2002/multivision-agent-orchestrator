'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mv-ceo-profile-'));
require('node:test').after(()=>{if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('mv-ceo-profile-'))fs.rmSync(tmp,{recursive:true,force:true});});
const file=path.join(tmp,'organization.json');
process.env.HSO_CONFIG=file;
process.env.HSO_DATA_DIR=path.join(tmp,'data');
process.env.HERDR_SESSION='fixture-session';
const c=require('../src/common.cjs'),codex=require('../src/runtimes/codex.cjs');
const broker=require('../src/ceo-broker-mcp.cjs'),profiles=require('../src/config/permission-profiles.cjs');
const ceo={role:'ceo',harness:'codex',model:'fixture',effort:'low',ceoBrokerMcp:true};
const qa={role:'qa',harness:'codex',model:'fixture',effort:'low'};
const write=(agent=ceo,other=qa)=>fs.writeFileSync(file,JSON.stringify({projects:[{key:'test',path:tmp}],
 maxActiveSpecialists:2,idleWorkerMinutes:30,agents:[agent,other]}));
const grant='mvceo_'+'f'.repeat(64),task={id:'9876543210'};
const record={role:'ceo',name:'fixture-ceo',paneId:'fixture-pane',workspaceId:'fixture-workspace',
 cwd:tmp,sandboxMode:'read-only',brokerMcp:{taskId:task.id,digest:broker.digest(grant)}};
const approval=args=>args.filter(a=>a.includes('approval_mode'));
const brokerInventory=async(_cwd,{launchFlags})=>launchFlags.includes('mcp_servers.multivision_ceo.enabled=true')?[{name:'multivision_ceo',enabled:true}]:[];

test('routine prompt reduction is opt-in and valid only on a Codex CEO',()=>{
 try{
  write({...ceo,ceoBrokerRoutineApprovals:true});
  assert.equal(c.roleForName('ceo').ceoBrokerRoutineApprovals,true);
  for(const invalid of ['true',null,{all:true}]){
   write({...ceo,ceoBrokerRoutineApprovals:invalid});
   assert.throws(()=>c.config(),/ceoBrokerRoutineApprovals/);
  }
  write(ceo,{...qa,ceoBrokerRoutineApprovals:true});
  assert.throws(()=>c.config(),/ceoBrokerRoutineApprovals/);
  write({...ceo,harness:'opencode',ceoBrokerMcp:false,ceoBrokerRoutineApprovals:true});
  assert.throws(()=>c.config(),/ceoBrokerRoutineApprovals/);
  assert.equal(profiles.identity(ceo),profiles.identity({...ceo,ceoBrokerRoutineApprovals:false}));
  assert.notEqual(profiles.identity(ceo),profiles.identity({...ceo,ceoBrokerRoutineApprovals:true}));
 }finally{write();}
});

test('legacy scoped CEO launch approves exactly seven tools, prompts on retry, and rejects stale grants or policies',async()=>{
 const calls=[],original=c.herdr;
 c.herdr=async args=>{calls.push(args);return {result:{}};};
 const opts={brokerGrant:grant,task,inventory:brokerInventory};
 const enabled={...ceo,ceoBrokerRoutineApprovals:true};
 try{
  write();
  await codex.start(record,30000,opts);
  assert.deepEqual(approval(calls[0]),[]);
  write(enabled);
  const scoped={...record,brokerMcp:{...record.brokerMcp,routineApprovals:true}};
  await codex.start(scoped,30000,opts);
  const prefix='mcp_servers.multivision_ceo.tools.';
  assert.deepEqual(approval(calls[1]),[
   ...['list_workers','request_worker','worker_status','release_worker','delegate_worker','read_worker_report','decide_handover']
    .map(tool=>prefix+tool+'.approval_mode="approve"'),
   prefix+'retry_worker.approval_mode="prompt"'
  ]);
  for(const arg of ['--sandbox','read-only','check_for_update_on_startup=false'])
   assert.ok(calls[1].includes(arg));
  assert.ok(!calls[1].includes('--dangerously-bypass-approvals-and-sandbox'));
  const strip=args=>args.filter((a,i)=>!a.includes('approval_mode')&&!(a==='-c'&&args[i+1]?.includes('approval_mode')));
  assert.deepEqual(strip(calls[1]),calls[0]);
  await assert.rejects(codex.start(record,30000,opts),/approval profile changed/i);
  await assert.rejects(codex.start(scoped,30000,{...opts,task:{id:'0000000000'}}),/broker selection changed/i);
  await assert.rejects(codex.start(scoped,30000,{...opts,brokerGrant:'mvceo_'+'a'.repeat(64)}),/broker launch is not authorized/i);
  await assert.rejects(codex.start(scoped,30000,{...opts,task:undefined}),/scoped.*task/i);
  const specialist={...record,role:'qa',brokerMcp:undefined};
  await codex.start(specialist,30000,opts);
  assert.deepEqual(approval(calls[2]),[]);
  write({...enabled,ceoBrokerMcp:false});
  await assert.rejects(codex.start({...record,brokerMcp:undefined},30000,opts),/selection changed/);
  await codex.start(scoped,30000,opts);
  assert.deepEqual(approval(calls[3]),approval(calls[1]));
  write();
  await assert.rejects(codex.start(scoped,30000,opts),/approval profile changed/i);
  assert.equal(calls.length,4);
 }finally{c.herdr=original;write();}
});
test('broker launch passes only scoped environment and refuses a missing pinned endpoint',async()=>{
 const original=c.herdr,keys=['HERDR_SESSION','HERDR_SOCKET_PATH','HSO_FIXTURE_SECRET','CODEX_HOME'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const calls=[];c.herdr=async args=>{calls.push(args);return {result:{}};};
 try{
  write();process.env.HERDR_SESSION='fixture-session';delete process.env.HERDR_SOCKET_PATH;
  process.env.HSO_FIXTURE_SECRET='fixture-private-value'; process.env.CODEX_HOME=path.join(tmp,'isolated-codex-home');
  await codex.start(record,30000,{brokerGrant:grant,task,inventory:brokerInventory});
  const text=JSON.stringify(calls[0]);
  assert.match(text,/HERDR_SESSION/);
  assert.match(text,/HERDR_PANE_ID/);
  assert.match(text,/HERDR_WORKSPACE_ID/);
  assert.match(text,/CODEX_HOME/); assert.ok(text.includes('isolated-codex-home'));
  assert(!text.includes('fixture-private-value'));
  delete process.env.HERDR_SESSION;
  await assert.rejects(codex.start(record,30000,{brokerGrant:grant,task,inventory:brokerInventory}),/pinned Herdr session or endpoint/);
  assert.equal(calls.length,1);
 }finally{
  c.herdr=original;write();
  for(const k of keys)if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];
 }
});

test('Codex existing-file edits use a scoped broker even with global broker settings off',async t=>{
 write({...ceo,ceoBrokerMcp:false});
 const calls=[];
 t.mock.method(c,'herdr',async args=>{calls.push(args);return {result:{}};});
 const editTask={...task,codexFolderEdit:true,checkoutMode:'plain_folder'};
 const opts={brokerGrant:grant,task:editTask,inventory:brokerInventory};
 try{
  await assert.rejects(codex.start({...record,brokerMcp:undefined},30000,opts),/broker selection changed/);
  await codex.start(record,30000,opts);
  assert.equal(calls.length,1);
  assert.ok(calls[0].includes('mcp_servers.multivision_ceo.required=true'));
  assert.deepEqual(approval(calls[0]),[]);
  assert.equal(codex.needsBroker({role:'ceo'},task),false);
 }finally{write();}
});

test('broker-only readiness acknowledges receipt without expanding native permissions or asserting checks',()=>{
 const {roleAcknowledgment}=require('../src/runner.cjs'),token='ROLE_READY_example';
 const bounded=roleAcknowledgment({...record,harness:'codex'},token);
 assert.match(bounded,/receipt.*only/);assert.match(bounded,/Do not use tools/);assert.match(bounded,/Do not claim.*HERDR_ENV/);assert.match(bounded,/report a blocker/);assert.ok(bounded.includes(token));
 assert.match(roleAcknowledgment({...record,harness:'codex',brokerMcp:undefined},token),/After reading the required instructions/);
 assert.match(roleAcknowledgment({...record,harness:'opencode'},token),/After reading the required instructions/);
});

test('new capability Routine settings pin exact coordinator tool approvals without mutating or trusting live settings',async()=>{
 const original=c.herdr,calls=[];c.herdr=async args=>{calls.push(args);return {result:{}};};
 try{
  const routine={schema:1,profiles:{read:false,edit:false,test:true,delegate:true},enabledChecks:['npm-test']};
  write(ceo);const pinnedTask={...task,routineApprovalPlan:routine};
  const scoped={...record,brokerMcp:{...record.brokerMcp,routineApprovals:true}};
  await codex.start(scoped,30000,{task:pinnedTask,brokerGrant:grant,inventory:brokerInventory});
  assert.equal(approval(calls[0]).length,8);
  const trackedTask={...pinnedTask,evidenceSchema:1,taskScope:{implementation:false,testing:true}};
  await codex.start(scoped,30000,{task:trackedTask,brokerGrant:grant,inventory:brokerInventory});
  assert.ok(approval(calls[1]).includes('mcp_servers.multivision_ceo.tools.retry_worker.approval_mode="approve"'));
  assert.ok(calls[0].includes('--sandbox')&&calls[0].includes('read-only'));
  assert.ok(!JSON.stringify(calls[0]).includes('npm test'),'Check preference must never become a native shell rule');
  const standard={...task,routineApprovalPlan:{...routine,profiles:{...routine.profiles,delegate:false}}};
  write({...ceo,ceoBrokerRoutineApprovals:true});
  await codex.start(record,30000,{task:standard,brokerGrant:grant,inventory:brokerInventory});
  assert.deepEqual(approval(calls[2]),[]);
  await assert.rejects(codex.start(scoped,30000,{task:standard,brokerGrant:grant,inventory:brokerInventory}),/approval profile changed/);
 }finally{c.herdr=original;write();}
});

test('new reviewed workflow tools remain exact scoped names and never inherit the legacy Routine auto-approval list',async t=>{
 write({...ceo,ceoBrokerRoutineApprovals:true});t.after(()=>write());const calls=[];t.mock.method(c,'herdr',async args=>{calls.push(args);return {result:{}};});
 const workflowTask={...task,directoryWork:true,workflow:{schema:1,ledger:{plan:{taskId:task.id,fingerprint:'a'.repeat(64)}}}},scoped={...record,brokerMcp:{...record.brokerMcp,routineApprovals:true}};
 await codex.start(scoped,30000,{brokerGrant:grant,task:workflowTask,inventory:brokerInventory});
 const prefix='mcp_servers.multivision_ceo.enabled_tools=',arg=calls[0].find(x=>x.startsWith(prefix));assert.ok(arg);assert.deepEqual(JSON.parse(arg.slice(prefix.length)),['workflow_summary','workflow_reserve_step','workflow_request_worker','workflow_dispatch_step','workflow_native_status','workflow_collect_step','workflow_release_worker']);
 assert.deepEqual(approval(calls[0]),[]);assert.ok(calls[0].includes('read-only'));assert.ok(!calls[0].includes('--dangerously-bypass-approvals-and-sandbox'));
});

test('new owner-approved workflow routine policy autoapproves only exact initial coordination, not retries, and preserves old pins',async t=>{
 write(ceo);t.after(()=>write());const calls=[];t.mock.method(c,'herdr',async args=>{calls.push(args);return {result:{}};});
 const policy=require('../src/config/capability-approvals.cjs');
 const wf={...task,directoryWork:true,workflow:{schema:1,ledger:{plan:{taskId:task.id,fingerprint:'a'.repeat(64)}}},routineApprovalPlan:policy.initialPolicy(true)};
 const scoped={...record,brokerMcp:{...record.brokerMcp,routineApprovals:true}};
 await codex.start(scoped,30000,{brokerGrant:grant,task:wf,inventory:brokerInventory});
 const approved=approval(calls[0]).filter(x=>x.endsWith('approval_mode="approve"'));assert.deepEqual(approved,[
  'workflow_summary','workflow_reserve_initial_step','workflow_request_worker','workflow_dispatch_step','workflow_native_status','workflow_collect_step','workflow_release_worker'
 ].map(name=>'mcp_servers.multivision_ceo.tools.'+name+'.approval_mode="approve"'));
 assert.ok(!JSON.stringify(calls[0]).includes('approvals_reviewer'));
 assert.ok(!approved.some(x=>x.includes('workflow_reserve_step')));assert.ok(approval(calls[0]).includes('mcp_servers.multivision_ceo.tools.workflow_reserve_step.approval_mode="prompt"'));
 assert.ok(calls[0].includes('read-only'));
 const previous={...wf,routineApprovalPlan:{...wf.routineApprovalPlan,schema:1}};
 await codex.start(scoped,30000,{brokerGrant:grant,task:previous,inventory:brokerInventory});
 assert.deepEqual(approval(calls[1]),[]);
});

test('managed launch rejects inherited injected report and broker names before running an agent',async t=>{
 write(ceo,{...qa,mcpSelectionOnly:true,mcpServers:{playwright:true}});t.after(()=>write());
 const calls=[];t.mock.method(c,'herdr',async args=>{calls.push(args);return {result:{}};});
 const specialist={...record,role:'qa',brokerMcp:undefined,reportTool:true},directoryTask={...task,directoryWork:true};
 await assert.rejects(codex.start(specialist,30000,{task:directoryTask,inventory:async()=>[{name:'multivision_report',enabled:false},{name:'playwright',enabled:true}]}),/reserved|collision|inherited/i);
 await assert.rejects(codex.start(record,30000,{brokerGrant:grant,task,inventory:async()=>[{name:'multivision_ceo',enabled:true}]}),/reserved|collision|inherited/i);
 assert.equal(calls.length,0);
 const probe=async(_cwd,{launchFlags})=>[{name:'playwright',enabled:true},...(launchFlags.includes('mcp_servers.multivision_report.enabled=true')?[{name:'multivision_report',enabled:true}]:[])];
 await codex.start(specialist,30000,{task:directoryTask,inventory:probe});
 assert.ok(calls[0].includes('mcp_servers.multivision_report.enabled_tools=["record_result"]'));
 assert.ok(!calls[0].some(x=>x.startsWith('mcp_servers.multivision_ceo.command=')));
 await assert.rejects(codex.start(specialist,30000,{task:directoryTask,inventory:async()=>[{name:'playwright',enabled:true}]}),/verify|inventory|injection/i);
 assert.equal(calls.length,1);
});

test('receipt-only report injection refuses missing, non-directory or coordinating task context',async t=>{
 write(ceo,qa);t.after(()=>write());
 const starts=[];t.mock.method(c,'herdr',async args=>{starts.push(args);return {result:{}};});
 const specialist={...record,role:'qa',brokerMcp:undefined,reportTool:true};
 for(const taskBinding of [undefined,{...task,directoryWork:false}]){
  await assert.rejects(codex.start(specialist,30000,{task:taskBinding,inventory:brokerInventory}),/exact non-delegating directory assignment/);
 }
 await assert.rejects(codex.start({...record,reportTool:true},30000,{task:{...task,directoryWork:true},brokerGrant:grant,inventory:brokerInventory}),/exact non-delegating directory assignment/);
 assert.deepEqual(starts,[]);
});
