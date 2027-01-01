'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const fs=require('node:fs'),os=require('node:os');
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'mv-owner-management-fixture-'));
const c=require('../src/common.cjs'),history=require('../src/tasks/task-history.cjs'),layout=require('../src/lifecycle/workspace-lifecycle.cjs');
const owner=c.localOwnerId(),sid='synthetic-104-owner',id='w104',paneId=id+':p1';
function task(id,ownerId=owner,state='reported'){return {id,ownerId,state,projectKey:'demo',createdAt:'2026-01-01T00:00:00Z',reportPath:'saved-report.md'};}
test('reviewed archive excludes active and other-owner tasks and preserves underlying evidence',()=>{
 const a=task('aaaaaaaaaa'),b=task('bbbbbbbbbb',owner,'running'),foreign=task('cccccccccc','other');
 const s={sessions:{one:{tasks:[a,b,foreign]}}};
 const plan=history.ownerArchivePlan(s,owner,{all:true});
 assert.deepEqual(plan.records.map(x=>x.id),[a.id]);
 assert.equal(plan.blocked,1);assert.equal(a.dashboardArchivedAt,undefined);
 const saved=structuredClone(a);a.state='running';
 assert.throws(()=>history.ownerArchiveApply(s,owner,plan),/changed/);
 a.state='reported';
 assert.deepEqual(history.ownerArchiveApply(s,owner,plan),{archived:1});
 const {dashboardArchivedAt,...rest}=a;assert.ok(dashboardArchivedAt);assert.deepEqual(rest,saved);
 assert.equal(b.dashboardArchivedAt,undefined);assert.equal(foreign.dashboardArchivedAt,undefined);
 assert.throws(()=>history.ownerArchiveApply(s,owner,plan),/changed/);
 assert.deepEqual(history.ownerRestore(s,owner,a.id),{task_id:a.id,archived:false});
});
function workspaceFixture(t){
 const cwd=process.cwd(),old={paneId,name:'owned',terminalId:'old-terminal',shellPid:41,shellOutputHash:'old-proof'};
 const session={id:sid,tag:c.sessionTag(sid),ownerId:owner,status:'closed',endRequestedAt:'earlier',projectKey:'demo',
  tasks:[task('aaaaaaaaaa')],ceo:{phase:'exited',workspaceId:id,paneId,cwd},workers:{},ownedLayouts:{[id]:{ownerId:sid,workspaceId:id,cwd,panes:[old]}}};
 const state={sessions:{[sid]:session}},f={state,session,pid:42,terminal:'current-terminal',output:'stable idle shell',open:true,agents:[],extra:false,busy:false,closeCalls:0,old};
 t.mock.method(c,'readState',()=>state);t.mock.method(c,'withState',async fn=>fn(state));
 t.mock.method(c,'readHerdrPane',async()=>f.output);
 t.mock.method(c,'herdr',async args=>{
  if(args[0]==='workspace'&&args[1]==='list')return {result:{workspaces:f.open?[{workspace_id:id}]:[]}};
  if(args[0]==='workspace'&&args[1]==='close'){f.closeCalls++;f.open=false;return {result:{}};}
  if(args[0]==='agent')return {result:{agents:f.agents}};
  const pane={pane_id:paneId,workspace_id:id,terminal_id:f.terminal,cwd};
  if(args[1]==='list')return {result:{panes:f.extra?[pane,{pane_id:id+':extra',workspace_id:id}]:[pane]}};
  if(args[1]==='get')return {result:{pane}};
  return {result:{process_info:{pane_id:paneId,shell_pid:f.pid,foreground_process_group_id:f.busy?99:f.pid,foreground_processes:[{pid:f.pid,name:'pwsh.exe'}]}}};
 });
 return f;
}
test('historical idle shell review does not fake old exit receipts, and bulk reports blocked IDs',async t=>{
 const f=workspaceFixture(t),saved=structuredClone(f.old);
 const plan=await layout.previewBulkClose(owner,[id,'foreign']);
 assert.equal(plan.eligible.length,1);assert.equal(plan.blocked.length,1);assert.equal(f.closeCalls,0);
 assert.deepEqual(f.old,saved);
 f.terminal='new-terminal';
 assert.equal((await layout.closeBulk(owner,plan.eligible,()=>{}))[0].state,'retained');assert.equal(f.closeCalls,0);
 f.terminal='current-terminal';
 const current=await layout.previewBulkClose(owner,[id]);
 assert.equal((await layout.closeBulk(owner,current.eligible,()=>{}))[0].state,'closed');assert.equal(f.closeCalls,1);
 assert.deepEqual(f.old,saved);assert.ok(f.session.ownedLayouts[id].ownerReviewedCurrentTopology.digest);
 assert.equal(f.session.tasks[0].reportPath,'saved-report.md');
});
for(const kind of ['active','agent','busy','extra','other-owner','changed-output','changed-owner']){
 test('historical workspace retains '+kind,async t=>{
  const f=workspaceFixture(t);
  const plan=await layout.previewOwnerClose(owner,id);
  if(kind==='active')f.session.tasks.push(task('bbbbbbbbbb',owner,'running'));
  if(kind==='agent')f.agents=[{workspace_id:id,pane_id:paneId,name:'new'}];
  if(kind==='busy')f.busy=true;
  if(kind==='extra')f.extra=true;
  if(kind==='other-owner')f.state.sessions.other={id:'foreign',ownerId:'other',ownedLayouts:{[id]:{workspaceId:id}}};
  if(kind==='changed-output')f.output='changed after review';
  if(kind==='changed-owner')f.session.ownerId='other';
  await assert.rejects(layout.closeOwnerWorkspace(owner,id,plan.proof,()=>{}));
  assert.equal(f.closeCalls,0);
 });
}
test('local native session stop only follows repeated exact idle endpoint and process proof',async()=>{
 const finder=require('../dashboard/herdr-sessions.cjs');
 const env={APPDATA:'C:\\Users\\Fixture\\AppData\\Roaming',SystemRoot:'C:\\Windows',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe'};
 const socket=env.APPDATA+'\\herdr\\sessions\\demo\\herdr.sock',dir=path.win32.dirname(socket);
 let stamp='123:1790000000000',running=true,agents=[],workspaces=[],stop=0;
 const run=async(_bin,args)=>{
  if(args.includes('-EncodedCommand'))return stamp;
  if(args.join(' ')==='session list --json')return JSON.stringify({sessions:[{name:'demo',running,default:false,socket_path:socket,session_dir:dir}]});
  assert.deepEqual(args.slice(0,2),['--session','demo']);
  if(args.includes('status'))return JSON.stringify({running,compatible:true,endpoint_compatible:true,socket});
  if(args.includes('workspace'))return JSON.stringify({result:{workspaces}});
  if(args.includes('agent'))return JSON.stringify({result:{agents}});
  assert.deepEqual(args.slice(2),['server','stop']);running=false;stop++;return '';
 };
 const api=finder.createSessionFinder({env,platform:'win32',run,exists:()=>true});
 const state={sessions:{}},p=await api.review('demo',state);
 assert.equal(stop,0);assert.deepEqual(await api.list(),{sessions:[{name:'demo',running:true,default:false,workspaces:[],agents:[],inspection:'verified'}]});
 stamp='client';await assert.rejects(api.apply(p,state),/client/);assert.equal(stop,0);
 stamp='124:1790000000000';await assert.rejects(api.apply(p,state),/changed/);assert.equal(stop,0);
 stamp='123:1790000000000';agents=[{}];await assert.rejects(api.apply(p,state),/workspaces or agents/);agents=[];
 workspaces=[{}];await assert.rejects(api.apply(p,state),/inventory is unavailable/);assert.equal(stop,0);workspaces=[];
 await assert.rejects(api.apply(p,{sessions:{one:{tasks:[task('bbbbbbbbbb',owner,'running')]}}}),/changed/);assert.equal(stop,0);
 assert.deepEqual(await api.apply(p,state),{name:'demo',state:'stopped'});assert.equal(stop,1);
});
test.after(()=>fs.rmSync(process.env.HSO_DATA_DIR,{recursive:true,force:true}));

test('reviewed live managed stop revalidates exact idle native process and never force-closes a workspace',async t=>{
 const recovery=require('../src/team-recovery.cjs'),runner=require('../src/runner.cjs'),adapters=require('../src/agent-adapters.cjs');
 const sid='synthetic-team-stop-104',s={id:sid,tag:c.sessionTag(sid),ownerId:owner,status:'active',tasks:[task('dddddddddd',owner,'failed')],workers:{}};
 const rec={role:'ceo',name:runner.agentName(s,'ceo'),workspaceId:'w99',paneId:'w99:p1',phase:'ready'};
 s.ceo=rec;const state={sessions:{[sid]:s}},calls=[];
 let pid=43,working=false,output='idle report',terminal='bound-terminal';
 const deps={withState:async fn=>fn(state),readState:()=>state,readHerdrPane:async()=>output,herdr:async args=>{
  calls.push(args);
  if(args[0]==='agent')return {result:{agents:[{name:rec.name,pane_id:rec.paneId,workspace_id:rec.workspaceId,agent_status:working?'working':'idle',interactive_ready:true}]}};
  if(args[1]==='get')return {result:{pane:{pane_id:rec.paneId,workspace_id:rec.workspaceId,terminal_id:terminal}}};
  return {result:{process_info:{pane_id:rec.paneId,shell_pid:pid,foreground_process_group_id:44,foreground_processes:[{pid:44,name:'codex.exe'}]}}};
 }};
 t.mock.method(adapters,'assertLive',()=>{});
 let stopCalls=0;t.mock.method(runner,'tryRetire',async(id,role,session)=>{
  assert.equal(id,sid);assert.equal(role,'ceo');assert.equal(session,s);
  stopCalls++;rec.phase='exited';rec.exitVerification='synthetic-normal-runner-stop';return true;
 });
 const plan=await recovery.reviewOwnerTeam(owner,s.tag,()=>{},deps);
 assert.equal(plan.action,'stop');assert.equal(stopCalls,0);assert.equal(s.endRequestedAt,undefined);
 terminal='moved';await assert.rejects(recovery.applyOwnerTeam(owner,plan,()=>{},deps),/changed/);terminal='bound-terminal';
 output='changed';await assert.rejects(recovery.applyOwnerTeam(owner,plan,()=>{},deps),/changed/);output='idle report';
 working=true;await assert.rejects(recovery.applyOwnerTeam(owner,plan,()=>{},deps),/not ready/);working=false;
 s.tasks.push(task('eeeeeeeeee',owner,'running'));await assert.rejects(recovery.applyOwnerTeam(owner,plan,()=>{},deps),/pending/);s.tasks.pop();
 s.ownerId='other';await assert.rejects(recovery.applyOwnerTeam(owner,plan,()=>{},deps),/ownership/);s.ownerId=owner;
 assert.equal(stopCalls,0);assert.equal(s.endRequestedAt,undefined);
 assert.deepEqual(await recovery.applyOwnerTeam(owner,plan,()=>{},deps),{team:s.tag,state:'closed'});
 assert.equal(stopCalls,1);assert.equal(rec.exitVerification,'synthetic-normal-runner-stop');
 assert.ok(calls.every(x=>x[1]!=='close'&&x[1]!=='stop'));
});

test('session inventory and view keep native endpoints distinct and registered agents blocked',async()=>{
 const finder=require('../dashboard/herdr-sessions.cjs');
 const env={APPDATA:'C:\\Users\\Fixture\\AppData\\Roaming',SystemRoot:'C:\\Windows',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe'};
 const root=env.APPDATA+'\\herdr', rows=[
  {name:'default',running:true,default:true,session_dir:root,socket_path:root+'\\herdr.sock'},
  {name:'demo',running:true,default:false,session_dir:root+'\\sessions\\demo',socket_path:root+'\\sessions\\demo\\herdr.sock'}];
 let ambiguous=false,agents=[{pane_id:'w1:p1',agent_status:'idle'},{pane_id:'w1:p2',agent_status:'done'}],calls=[];
 const run=async(_bin,args)=>{
  calls.push(args);
  if(args.join(' ')==='session list --json')return JSON.stringify({sessions:ambiguous?[...rows,rows[1]]:rows});
  const named=args[0]==='--session',name=named?args[1]:'default',cmd=args.slice(named?2:0);
  if(cmd[0]==='status')return JSON.stringify({running:true,compatible:true,endpoint_compatible:true,socket:rows.find(x=>x.name===name).socket_path});
  if(cmd[0]==='agent')return JSON.stringify({result:{agents:name==='demo'?agents:[]}});
  if(cmd[0]==='workspace')return JSON.stringify({result:{workspaces:[{workspace_id:'w1',label:name==='demo'?'Independent native':'Default native',pane_count:2}]}});
  if(cmd[0]==='pane')return JSON.stringify({result:{process_info:{pane_id:cmd[3],shell_pid:10,foreground_process_group_id:11,foreground_processes:[{pid:11,name:'codex.exe'}]}}});
  throw Error('Unexpected command');
 };
 const api=finder.createSessionFinder({env,platform:'win32',run,exists:()=>true});
 assert.equal((await api.view('default')).socket,rows[0].socket_path.toLowerCase());
 assert.equal((await api.view('demo')).socket,rows[1].socket_path.toLowerCase());
 const list=await api.list();assert.equal(list.sessions[1].agents.length,2);
 assert.deepEqual(list.sessions.map(x=>[x.name,x.workspaces]),[['default',[{id:'w1',label:'Default native',paneCount:2}]],['demo',[{id:'w1',label:'Independent native',paneCount:2}]]]);
 assert.equal(list.sessions[1].agents[0].process,'foreground process active');
 await assert.rejects(api.review('demo',{sessions:{}}),/2 registered agent/);
 ambiguous=true;await assert.rejects(api.view('demo'),/unique running/);
 assert.equal(calls.some(args=>args.includes('stop')),false);
});

test('registered agents remain blocked and absent roster needs a verified original idle shell',async()=>{
 const finder=require('../dashboard/herdr-sessions.cjs');
 const env={APPDATA:'C:\\Users\\Fixture\\AppData\\Roaming',SystemRoot:'C:\\Windows',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe'};
 const dir=env.APPDATA+'\\herdr\\sessions\\demo',socket=dir+'\\herdr.sock';
 let agents=[{pane_id:'w1:p1',agent_status:'done'}],changed=false,stop=0;
 const run=async(bin,args)=>{
  if(bin.toLowerCase().endsWith('powershell.exe'))return '123:1790000000000|42:1790000000001';
  if(args.join(' ')==='session list --json')return JSON.stringify({sessions:[{name:'demo',running:true,default:false,socket_path:socket,session_dir:dir}]});
  const cmd=args.slice(2);
  if(cmd[0]==='status')return JSON.stringify({running:true,compatible:true,endpoint_compatible:true,socket});
  if(cmd[0]==='agent')return JSON.stringify({result:{agents}});
  if(cmd[0]==='workspace')return JSON.stringify({result:{workspaces:[{workspace_id:'w1',pane_count:1}]}});
  if(cmd[0]==='pane'&&cmd[1]==='list')return JSON.stringify({result:{panes:[{workspace_id:'w1',pane_id:'w1:p1'}]}});
  if(cmd[0]==='pane'&&cmd[1]==='get')return JSON.stringify({result:{pane:{pane_id:'w1:p1',workspace_id:'w1',agent_status:'unknown',terminal_id:'terminal',cwd:'C:\\Fixture'}}});
  if(cmd[0]==='pane'&&cmd[1]==='process-info')return JSON.stringify({result:{process_info:{pane_id:'w1:p1',shell_pid:42,foreground_process_group_id:changed?43:42,foreground_processes:[{pid:42,name:'powershell.exe'}]}}});
  if(cmd[0]==='pane'&&cmd[1]==='read')return 'synthetic shell output';
  if(cmd[0]==='server'){stop++;return '';}
  throw Error('Unexpected command');
 };
 const api=finder.createSessionFinder({env,platform:'win32',run,exists:()=>true});
 await assert.rejects(api.review('demo',{sessions:{}}),/registered agent/);
 agents=[];const proof=await api.review('demo',{sessions:{}});assert.equal(proof.idlePanes.length,1);
 changed=true;await assert.rejects(api.apply(proof,{sessions:{}}),/idle shell is unverified/);assert.equal(stop,0);
});

test('session view pins the exact endpoint and refuses a changed identity',async()=>{
 const {openSessionView}=require('../dashboard/herdr-sessions.cjs');
 let seen=[],opened=0,checks=0,changed=false;
 const finder={view:async name=>{seen.push(name);checks++;return {socket:changed&&checks%2===0?'C:\\changed.sock':'C:\\selected.sock',row:{default:name==='default'}};}};
 const terminal={prepare:async({env})=>{assert.equal(env.HERDR_SOCKET_PATH,'C:\\selected.sock');assert.equal(env.HERDR_SESSION,undefined);assert.equal(env.HERDR_CLIENT_SOCKET_PATH,undefined);return {};},open:async(_plan,opts)=>{assert.equal(opts.allowPinnedNewClient,true);opened++;return 'focused';}};
 for(const name of ['default','demo'])assert.equal(await openSessionView(name,{finder,terminal,env:{HERDR_SESSION:'other',HERDR_CLIENT_SOCKET_PATH:'other'},verify:()=>{}}),'focused');
 assert.deepEqual(seen,['default','default','demo','demo']);assert.equal(opened,2);
 changed=true;await assert.rejects(openSessionView('demo',{finder,terminal,env:{}}),/changed/);assert.equal(opened,2);
});

test('native workspace close uses exact selected workspace and leaves other native agents alone',async()=>{
 const finder=require('../dashboard/herdr-sessions.cjs');
 const env={APPDATA:'C:\\Fixture\\AppData\\Roaming',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe',SystemRoot:'C:\\Windows'};
 const root=env.APPDATA+'\\herdr',socket=root+'\\sessions\\demo\\herdr.sock',dir=path.win32.dirname(socket);
 let present=true;const calls=[];
 const run=async(bin,args,opt)=>{
  calls.push(args);
  if(args.includes('-EncodedCommand')){assert.equal(opt.env.MV_WORKSPACE_ONLY,'1');return '123:1790000000000|42:1790000000001';}
  if(args.join(' ')==='session list --json')return JSON.stringify({sessions:[{name:'demo',running:true,default:false,socket_path:socket,session_dir:dir}]});
  assert.deepEqual(args.slice(0,2),['--session','demo']);const cmd=args.slice(2);
  if(cmd[0]==='status')return JSON.stringify({running:true,compatible:true,endpoint_compatible:true,socket});
  if(cmd[0]==='workspace'&&cmd[1]==='list')return JSON.stringify({result:{workspaces:[...(present?[{workspace_id:'w1',pane_count:1}]:[]),{workspace_id:'w2',pane_count:1}]}});
  if(cmd[0]==='agent')return JSON.stringify({result:{agents:[{workspace_id:'w2',pane_id:'w2:p1'}]}});
  if(cmd[0]==='pane'&&cmd[1]==='list')return JSON.stringify({result:{panes:[{workspace_id:'w1',pane_id:'w1:p1'}]}});
  if(cmd[0]==='pane'&&cmd[1]==='get')return JSON.stringify({result:{pane:{pane_id:'w1:p1',workspace_id:'w1',agent_status:'unknown',terminal_id:'terminal',cwd:'C:\\Fixture'}}});
  if(cmd[0]==='pane'&&cmd[1]==='process-info')return JSON.stringify({result:{process_info:{pane_id:'w1:p1',shell_pid:42,foreground_process_group_id:42,foreground_processes:[{pid:42,name:'powershell.exe'}]}}});
  if(cmd[0]==='pane'&&cmd[1]==='read')return 'idle shell';
  if(cmd[0]==='workspace'&&cmd[1]==='close'){assert.equal(cmd[2],'w1');present=false;return '{}';}
  throw Error('Unexpected command');
 };
 const api=finder.createSessionFinder({env,platform:'win32',run,exists:()=>true});
 const state={sessions:{}};const proof=await api.reviewWorkspace('demo','w1',state);
 assert.equal(present,true);assert.deepEqual(await api.applyWorkspace(proof,state),{id:'w1',state:'closed'});
 assert.equal(calls.filter(a=>a.includes('close')).length,1);
});
test('owner can archive settled historical review and incomplete tasks without accepting or deleting their evidence',()=>{
 const rows=['needs_review','needs_attention','incomplete'].map((state,i)=>({...task('a'.repeat(9)+i,owner,state),settledAt:'settled'}));
 const session={status:'closed',endRequestedAt:'ended',tasks:rows,workers:{engineer:{phase:'exited'}}};
 const state={sessions:{one:session}};
 const before=structuredClone(rows);
 const plan=history.ownerArchivePlan(state,owner,{all:true});assert.equal(plan.records.length,3);
 session.workers.engineer.phase='ready';assert.throws(()=>history.ownerArchiveApply(state,owner,plan),/changed/);
 session.workers.engineer.phase='exited';assert.deepEqual(history.ownerArchiveApply(state,owner,plan),{archived:3});
 assert.deepEqual(rows.map(({dashboardArchivedAt,...rest})=>rest),before);
 for(const row of rows){history.ownerRestore(state,owner,row.id);assert.equal(row.dashboardArchivedAt,undefined);}
 session.tasks.push(task('bbbbbbbbbb',owner,'awaiting_owner_approval'));
 assert.equal(history.ownerArchivePlan(state,owner,{all:true}).records.length,0);
});

test('dashboard task summary excludes archived evidence and remains stable when browsing Archive',()=>{
 const completed={...task('aaaaaaaaaa',owner,'completed'),startedAt:'started'};
 const failed={...task('bbbbbbbbbb',owner,'failed'),startedAt:'started'};
 const past={...task('cccccccccc',owner,'failed'),startedAt:'started',dashboardArchivedAt:'archived'};
 const oldReport={...task('dddddddddd',owner,'reported'),startedAt:'started',dashboardArchivedAt:'archived'};
 const foreign={...task('eeeeeeeeee','other','failed'),startedAt:'started'};
 const state={sessions:{one:{tasks:[completed,failed,past,oldReport,foreign]}}};
 const summary={started:2,in_progress:0,queued:0,needs_attention:0,completed:1,failed:1};
 const active=history.dashboardLocalList(state,[],{archived:false});
 assert.deepEqual(active.summary,summary);
 assert.equal(active.total,2);
 const archived=history.dashboardLocalList(state,[],{archived:true});
 assert.equal(archived.total,2);
 assert.deepEqual(archived.summary,summary);
 const plan=history.ownerArchivePlan(state,owner,{ids:[failed.id]});
 assert.deepEqual(history.ownerArchiveApply(state,owner,plan),{archived:1});
 assert.deepEqual(history.dashboardLocalList(state,[],{archived:false}).summary,{...summary,started:1,failed:0});
 assert.equal(history.dashboardLocalList(state,[],{archived:true}).total,3);
 history.ownerRestore(state,owner,failed.id);
 assert.deepEqual(history.dashboardLocalList(state,[],{archived:false}).summary,summary);
});
test('history groups repeated folder paths without losing ownership, archive eligibility or deterministic order',()=>{
 const dir=path.resolve(process.env.HSO_DATA_DIR,'repeated-folder'),rawAlias=dir+path.sep+'.',other=path.resolve(process.env.HSO_DATA_DIR,'unregistered-folder'),foreign=path.resolve(process.env.HSO_DATA_DIR,'foreign-folder');
 const rows=[{...task('0000000001',owner,'needs_attention'),settledAt:'settled',projectIdentity:{path:dir}},{...task('0000000002',owner,'completed'),projectIdentity:{path:rawAlias}},{...task('0000000003',owner,'reported'),oneTimeFolder:true,folderLabel:'Current folder: Example (one-off)',projectIdentity:{path:other},dashboardArchivedAt:'archived'}, {...task('0000000004','other','failed'),oneTimeFolder:true,projectIdentity:{path:foreign}}];
 const state={sessions:{closed:{status:'closed',endRequestedAt:'ended',runnerPid:null,workers:{},tasks:[rows[0]]},active:{status:'active',runnerPid:null,workers:{},tasks:rows.slice(1)}}},projects=[{key:'demo',label:'Registered',path:dir}];
 const active=history.dashboardLocalList(state,projects,{archived:false});assert.deepEqual(active.tasks.map(t=>t.task_id),['0000000002','0000000001']);assert.equal(active.tasks[0].folder_id,active.tasks[1].folder_id);assert.equal(active.tasks[1].can_archive,true);
 assert.equal(active.folders.length,2);assert.ok(active.folders.some(f=>f.label==='Registered'&&f.directory===dir));assert.ok(active.folders.some(f=>f.label==='Example'&&f.directory===other));
 const filtered=history.dashboardLocalList(state,projects,{archived:false,folder:active.tasks[0].folder_id});assert.deepEqual(filtered,active);
 const archive=history.dashboardLocalList(state,projects,{archived:true});assert.equal(archive.total,1);assert.equal(archive.tasks[0].task_id,rows[2].id);assert.deepEqual(archive.summary,active.summary);
 assert.ok(!JSON.stringify(active).includes('foreign-folder'));assert.ok(!JSON.stringify(archive).includes('foreign-folder'));
});

test('archive review scales with the owner history snapshot and preserves exact capped results',()=>{
 const n=300,rows=Array.from({length:n},(_,i)=>({...task((i+1).toString(16).padStart(10,'0'),owner,'incomplete'),settledAt:'settled'}));
 let reads=0;const counted=new Proxy(rows,{get(target,key,receiver){if(typeof key==='string'&&/^[0-9]+$/.test(key))reads++;return Reflect.get(target,key,receiver);}});
 const s={sessions:{closed:{status:'closed',endRequestedAt:'ended',runnerPid:null,workers:{},tasks:counted}}};
 const plan=history.ownerArchivePlan(s,owner,{all:true});
 assert.equal(plan.records.length,100);assert.equal(plan.blocked,n-100);
 assert.deepEqual(plan.records.map(t=>t.id),rows.slice(0,100).map(t=>t.id));
 assert.ok(reads<=10*n,'archive review must not repeatedly scan every historical row: '+reads);
 assert.ok(rows.every(t=>!t.dashboardArchivedAt));
});
test('archive planning never resolves an ambiguous owner task or a conflicting index',()=>{
 const id='0123456789',a=task(id),b=task(id);
 const state={sessions:{one:{tasks:[a]},two:{tasks:[b]}},taskIndex:{[id]:{sessionId:'one',ownerId:owner}}};
 const before=structuredClone(state);
 assert.throws(()=>history.ownerArchivePlan(state,owner,{ids:[id]}),/not found|ambiguous/i);
 assert.throws(()=>history.ownerArchivePlan(state,owner,{all:true}),/not found|ambiguous/i);
 assert.deepEqual(state,before);
 state.sessions.two.tasks=[task('1111111111','foreign')];state.taskIndex[id].sessionId='two';
 assert.throws(()=>history.ownerArchivePlan(state,owner,{ids:[id]}),/not found|ambiguous/i);
});

test('dashboard history reuses pure recorded session checks without caching changing live runner or owner state',t=>{
 const n=300,rows=Array.from({length:n},(_,i)=>({...task((i+1).toString(16).padStart(10,'0'),owner,'incomplete'),settledAt:'settled'}));
 let reads=0;const counted=new Proxy(rows,{get(target,key,receiver){if(typeof key==='string'&&/^[0-9]+$/.test(key))reads++;return Reflect.get(target,key,receiver);}});
 const session={status:'closed',endRequestedAt:'ended',runnerPid:12345,workers:{},tasks:counted};
 const state={sessions:{closed:session}};let running=false,probes=0;
 t.mock.method(c,'runnerActive',pid=>{assert.equal(pid,12345);probes++;return running;});
 const result=history.dashboardLocalList(state,[],{archived:false});
 assert.equal(result.total,n);assert.equal(result.tasks.length,100);assert.ok(result.tasks.every(row=>row.can_archive));
 assert.ok(reads<=10*n,'dashboard repeatedly scanned same historical session: '+reads);
 assert.equal(probes,100,'live runner is rechecked for every archive eligibility observation');
 running=true;const next=history.dashboardLocalList(state,[],{archived:false});
 assert.ok(next.tasks.every(row=>!row.can_archive));assert.equal(probes,200);
 running=false;rows.push(task('abcdefabcd',owner,'awaiting_owner_approval'));
 const third=history.dashboardLocalList(state,[],{archived:false});
 assert.ok(third.tasks.every(row=>!row.can_archive));
});

test('unresolved runner fence prevents archiving an otherwise closed incomplete task',t=>{
 t.mock.method(c,'runnerActive',()=>false);
 const record={...task('abcdef1234',owner,'incomplete'),settledAt:'settled'};
 const session={status:'closed',endRequestedAt:'ended',runnerPid:null,workers:{},tasks:[record]};
 const state={sessions:{closed:session}},plan=history.ownerArchivePlan(state,owner,{ids:[record.id]});assert.equal(plan.records.length,1);
 session.runnerPid=72;session.runnerLaunch={id:'ab'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 assert.equal(history.ownerArchivePlan(state,owner,{ids:[record.id]}).records.length,0);
 assert.throws(()=>history.ownerArchiveApply(state,owner,plan),/changed/);assert.equal(record.dashboardArchivedAt,undefined);
});

function earlierClosedLayout(f){
 const oldId='verified-historical-owner',closedAt='2026-01-01T00:02:00.000Z',terminal='historical-closed-terminal';
 const old={id:oldId,tag:c.sessionTag(oldId),ownerId:owner,status:'closed',endRequestedAt:'2026-01-01T00:01:00.000Z',closedAt:'2026-01-01T00:03:00.000Z',tasks:[task('eeeeeeeeee')],workers:{},
  ceo:{phase:'exited',exitedAt:'2026-01-01T00:01:00.000Z',workspaceId:id,paneId,allocationTerminalId:terminal},
  ownedLayouts:{[id]:{ownerId:oldId,workspaceId:id,createdAt:'2026-01-01T00:00:00.000Z',closedAt,panes:[{paneId,terminalId:terminal}]}}};
 f.session.ownedLayouts[id].createdAt='2026-01-02T00:00:00.000Z';
 f.session.ownedLayouts[id].panes[0].terminalId=f.terminal;
 f.state.sessions[oldId]=old;return old;
}
test('owner close reviews the newer exact workspace when an older verified layout reused the same ID',async t=>{
 const f=workspaceFixture(t),old=earlierClosedLayout(f),previous=structuredClone(old);
 const plan=await layout.previewOwnerClose(owner,id);
 assert.equal(plan.workspace.id,id);assert.equal(f.closeCalls,0);
 assert.equal((await layout.closeOwnerWorkspace(owner,id,plan.proof,()=>{})).state,'closed');
 assert.equal(f.closeCalls,1);assert.ok(f.session.ownedLayouts[id].closedAt);assert.deepEqual(old,previous);
});
test('new workspace close rejects an old terminal reappearance after review',async t=>{
 const f=workspaceFixture(t),old=earlierClosedLayout(f),plan=await layout.previewOwnerClose(owner,id);
 old.ownedLayouts[id].panes[0].terminalId=f.terminal;
 await assert.rejects(layout.closeOwnerWorkspace(owner,id,plan.proof,()=>{}),/changed/i);assert.equal(f.closeCalls,0);
});
test('dashboard task detail carries recorded coordinator status separately from historical dispatch',()=>{
 const done={...task('aabbccddee'),ceoDispatched:true,ceoStatus:'done',harnessPlan:{ceo:'codex'}},session={id:sid,tag:c.sessionTag(sid),ownerId:owner,status:'closed',tasks:[done],workers:{}};
 const state={sessions:{[sid]:session}};
 const view=history.dashboardLocalRead(done.id,state,[]).view;
 assert.equal(view.dashboard.ceo_dispatched,true);assert.equal(view.dashboard.ceo_status,'done');assert.equal(view.monitoring.active,false);
 done.state='awaiting_report';done.ceoStatus='working';assert.equal(history.dashboardLocalRead(done.id,state,[]).view.dashboard.ceo_status,'working');
});