'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const c=require('../src/common.cjs');
const {agentName}=require('../src/runner.cjs');
const {createSessionFinder}=require('../dashboard/herdr-sessions.cjs');
const {createResourceInventoryReader,projectResourceInventory}=require('../dashboard/resource-inventory.cjs');
const owner='fixture-owner',root='C:\\Users\\Fixture\\AppData\\Roaming\\herdr',now=()=> '2026-12-28T00:00:00.000Z';
function makeState(){
 const sid='synthetic-owner-session',other='synthetic-other-session',absent='synthetic-absent-session';
 const session={id:sid,tag:c.sessionTag(sid),ownerId:owner,cwd:'C:\\Fixture\\Owner',projectKey:'Owner project',status:'active',
  tasks:[{id:'task-own',state:'completed',reportPath:'saved/report.md'}],workers:{}};
 const role='ceo',terminal='managed-terminal';
 session.ceo={role,name:agentName(session,role),phase:'ready',workspaceId:'w1',paneId:'w1:p1',allocationTerminalId:terminal};
 session.ownedLayouts={w1:{ownerId:sid,workspaceId:'w1',cwd:session.cwd,panes:[{paneId:'w1:p1',terminalId:terminal}]}};
 const old={id:absent,tag:c.sessionTag(absent),ownerId:owner,projectKey:'Old project',status:'closed',endRequestedAt:'ended',
  tasks:[{id:'task-old',state:'completed',reportPath:'saved/report.md'}],workers:{},ownedLayouts:{w9:{ownerId:absent,workspaceId:'w9',retiredAt:'old',panes:[{paneId:'w9:p1'}]}}};
 const foreign={id:other,tag:c.sessionTag(other),ownerId:'other-owner',projectKey:'Private foreign project',status:'closed',endRequestedAt:'ended',
  tasks:[{id:'foreign-task',state:'completed',reportPath:'private/report.md'}],workers:{},ownedLayouts:{w3:{ownerId:other,workspaceId:'w3',panes:[{paneId:'w3:p1'}]}}};
 return {state:{sessions:{[sid]:session,[other]:foreign,[absent]:old}},session,foreign,old};
}
function fixture(session,{agentFailure=false,workspaceFailure=false,race=null,duplicateAgent=false,badOwnerPin=false,invalidDiscovery=false}={}){
 const env={APPDATA:'C:\\Users\\Fixture\\AppData\\Roaming',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe'};
 const rows=['default','named','saved'].map(name=>{const dir=name==='default'?root:root+'\\sessions\\'+name;return {name,default:name==='default',running:name!=='saved',session_dir:dir,socket_path:dir+'\\herdr.sock'};});
 const calls=[],f={rows,calls,agentFailure,workspaceFailure,race,duplicateAgent,badOwnerPin,invalidDiscovery,defaultWorkspaceReads:0};
 const run=async(_bin,args)=>{
  calls.push(args);
  if(args.join(' ')==='session list --json')return JSON.stringify({sessions:f.invalidDiscovery?[...rows,{}]:rows});
  const named=args[0]==='--session',name=named?args[1]:'default',cmd=args.slice(named?2:0),row=rows.find(x=>x.name===name);
  if(cmd.join(' ')==='status server --json'){
   if(!named&&f.race==='unknown'&&f.defaultWorkspaceReads)throw Error('Timed out');
   return JSON.stringify({running:row.running,compatible:true,endpoint_compatible:true,socket:row.socket_path});
  }
  if(cmd.join(' ')==='workspace list'){
   if(!named){f.defaultWorkspaceReads++;if(f.race==='stopped')row.running=false;if(f.workspaceFailure)throw Error('No workspace roster');}
   return JSON.stringify({result:{workspaces:named?[{workspace_id:'w1',label:'Named native',pane_count:1}]:
    [{workspace_id:'w1',label:'Managed',pane_count:1},{workspace_id:'w2',label:'Native',pane_count:1},{workspace_id:'w3',label:'Foreign retained',pane_count:1}]}});
  }
  if(cmd.join(' ')==='agent list'){
   if(!named&&f.agentFailure)throw Error('No native agent roster');
   const managed={workspace_id:'w1',pane_id:'w1:p1',agent_status:'idle',agent:'codex',name:session.ceo.name,terminal_id:session.ceo.allocationTerminalId};
   const independent={workspace_id:'w1',pane_id:'w1:p1',agent_status:'working',agent:'codex',name:'native-agent',terminal_id:'native-terminal'};
   return JSON.stringify({result:{agents:named?[independent]:[managed,...(f.duplicateAgent?[{...managed}]:[])]}});
  }
  if(cmd[0]==='pane'&&cmd[1]==='list'){
   const wid=cmd[3];return JSON.stringify({result:{panes:[{workspace_id:wid,pane_id:wid+':p1',terminal_id:wid==='w1'&&!f.badOwnerPin?session.ceo.allocationTerminalId:'foreign-or-changed'}]}});
  }
  if(cmd[0]==='pane'&&cmd[1]==='process-info')return JSON.stringify({result:{process_info:{pane_id:cmd[3],shell_pid:10,foreground_process_group_id:11,foreground_processes:[{pid:11,name:'codex.exe'}]}}});
  throw Error('Unexpected command '+cmd.join(' '));
 };
 return {f,finder:createSessionFinder({env,platform:'win32',run,exists:()=>true})};
}
async function snapshot(state,session,options={}){
 const {f,finder}=fixture(session,options);
 const reader=createResourceInventoryReader({readState:()=>state,find:ids=>finder.list({resourceInventory:true,managedWorkspaceIds:ids}),now});
 return {f,data:await reader.refresh(owner,'owner-dashboard'),reader};
}
test('one resource refresh verifies each running endpoint once, scopes namespaced IDs, and attaches only exact managed dependencies',async()=>{
 const {state,session}=makeState(),before=structuredClone(state),{f,data}=await snapshot(state,session);
 const normal=data.sessions.find(s=>s.name==='default'),named=data.sessions.find(s=>s.name==='named'),saved=data.sessions.find(s=>s.name==='saved');
 assert.equal(data.partial,false);assert.equal(data.verifiedAt,now());
 assert.equal(data.hiddenAbsent,1);assert.equal(data.review.workspaces[0].presence,'absent');
 const owned=normal.workspaces[0],unrelated=named.workspaces[0];
 assert.equal(owned.origin,'managed');assert.equal(owned.managed.project,'Owner project');assert.equal(owned.teams[0].team,session.tag);
 assert.equal(owned.agents[0].origin,'managed');assert.equal(owned.agents[0].team,session.tag);
 assert.equal(unrelated.origin,'native');assert.equal(unrelated.agents[0].origin,'native');assert.notEqual(owned.key,unrelated.key);
 assert.notEqual(owned.agents[0].key,unrelated.agents[0].key);
 assert.equal(normal.workspaces[1].origin,'native');assert.equal(normal.workspaces[2].origin,'unverified');
 assert.equal(saved.inspection,'saved');assert.deepEqual(saved.workspaces,[]);
 assert.deepEqual(data.review.teams,[]);
 assert.equal(f.calls.filter(a=>a.join(' ')==='workspace list').length,1);
 assert.equal(f.calls.filter(a=>a.join(' ')==='agent list').length,1);
 assert.equal(f.calls.filter(a=>a.join(' ')==='--session named workspace list').length,1);
 assert.equal(f.calls.filter(a=>a.join(' ')==='--session named agent list').length,1);
 assert.ok(f.calls.every(a=>!a.includes('close')&&!a.includes('stop')&&!a.includes('send-keys')));
 const json=JSON.stringify(data); assert.ok(!json.includes('Private foreign project')&&!json.includes('foreign-task')&&!json.includes('managed-terminal')&&!json.includes(session.ceo.name));
 assert.deepEqual(state,before);
});
test('same bare workspace ID in another endpoint and changed pane pins never attach the wrong managed team',async()=>{
 const {state,session}=makeState(),{data}=await snapshot(state,session,{badOwnerPin:true});
 const normal=data.sessions.find(s=>s.name==='default'),named=data.sessions.find(s=>s.name==='named');
 assert.equal(normal.workspaces[0].origin,'unverified');assert.equal(normal.workspaces[0].teams.length,0);
 assert.equal(normal.workspaces[0].agents[0].origin,'unverified');assert.equal(named.workspaces[0].origin,'native');
 assert.ok(data.review.workspaces.some(w=>w.id==='w1'&&w.presence==='unverified'&&!w.previewAvailable));
 assert.equal(data.review.teams[0].team,session.tag);assert.equal(data.partial,true);assert.equal(data.verifiedAt,null);
});
test('an overlapping ownership claim or a closed historical ID does not turn a native-looking current pane into an owned target',async()=>{
 const {state,session,foreign}=makeState();foreign.ownedLayouts.w1={ownerId:foreign.id,workspaceId:'w1',closedAt:'prior',panes:[]};
 const {data}=await snapshot(state,session);
 assert.equal(data.sessions[0].workspaces[0].origin,'unverified');
 assert.ok(data.review.workspaces.some(w=>w.id==='w1'&&!w.previewAvailable));
 assert.equal(data.review.teams[0].team,session.tag);
});
test('unknown duplicate native agent rows are separate review records, never duplicate actionable keys',async()=>{
 const {state,session}=makeState(),{data}=await snapshot(state,session,{duplicateAgent:true});
 const row=data.sessions.find(s=>s.name==='default');
 assert.equal(row.workspaces[0].agents.length,0);assert.equal(row.unassignedAgents.length,2);
 assert.ok(row.unassignedAgents.every(a=>a.origin==='unverified'));
 assert.notEqual(row.unassignedAgents[0].key,row.unassignedAgents[1].key);
 assert.equal(data.review.teams[0].team,session.tag);assert.equal(data.verifiedAt,null);
});
for(const kind of ['agentFailure','workspaceFailure'])test(kind+' preserves independent verified sibling roster and named endpoint',async()=>{
 const {state,session}=makeState(),{data}=await snapshot(state,session,{[kind]:true});
 const row=data.sessions.find(s=>s.name==='default'),other=data.sessions.find(s=>s.name==='named');
 assert.equal(row.inspection,'unavailable');assert.equal(other.inspection,'verified');assert.equal(data.partial,true);assert.equal(data.verifiedAt,null);
 if(kind==='agentFailure'){assert.equal(row.workspaceInspection,'verified');assert.equal(row.agentInspection,'unavailable');assert.equal(row.workspaces.length,3);}
 else{assert.equal(row.workspaceInspection,'unavailable');assert.equal(row.agentInspection,'verified');assert.equal(row.workspaces.length,0);assert.equal(row.unassignedAgents.length,1);assert.equal(data.hiddenAbsent,0);}
 assert.equal(data.review.teams[0].team,session.tag);
});
for(const race of ['stopped','unknown'])test('mid-refresh endpoint '+race+' discards observations and does not prove managed absence',async()=>{
 const {state,session}=makeState(),{data}=await snapshot(state,session,{race});
 const normal=data.sessions.find(s=>s.name==='default'),other=data.sessions.find(s=>s.name==='named');
 assert.deepEqual(normal.workspaces,[]);assert.deepEqual(normal.unassignedAgents,[]);assert.equal(other.inspection,'verified');
 assert.equal(data.hiddenAbsent,0);assert.ok(data.review.workspaces.every(w=>w.presence==='unverified'));assert.equal(data.partial,true);
});
test('malformed discovery cannot establish absent managed ownership even when another roster is visible',async()=>{
 const {state,session}=makeState(),{data}=await snapshot(state,session,{invalidDiscovery:true});
 assert.equal(data.hiddenAbsent,0);assert.equal(data.partial,true);
 assert.equal(data.sessions[0].workspaces[0].origin,'unverified');
});
test('complete native discovery failure preserves managed records without inventing running resources',async()=>{
 const {state}=makeState();
 const reader=createResourceInventoryReader({readState:()=>state,find:async()=>{throw Error('Unavailable');},now});
 const data=await reader.refresh(owner,'unbound');
 assert.equal(data.partial,true);assert.deepEqual(data.sessions,[]);assert.equal(data.hiddenAbsent,0);
 assert.ok(data.review.workspaces.every(w=>w.presence==='unverified'&&!w.previewAvailable));
 assert.equal(data.review.teams.length,1);assert.equal(data.verifiedAt,null);
});
test('coalesce only in-flight refreshes in the same owner and scope; unrelated owners cannot see private managed metadata',async()=>{
 const {state,session}=makeState();let reads=0,scans=0,unblock=[];
 const {finder}=fixture(session);
 const reader=createResourceInventoryReader({readState:()=>{reads++;return state;},find:async ids=>{
  scans++;await new Promise(resolve=>unblock.push(resolve));return finder.list({resourceInventory:true,managedWorkspaceIds:ids});
 },now});
 const one=reader.refresh(owner,'scope-a'),same=reader.refresh(owner,'scope-a'),other=reader.refresh('other-owner','scope-a'),otherScope=reader.refresh(owner,'scope-b');
 assert.equal(one,same);assert.notEqual(one,other);assert.notEqual(one,otherScope);
 await Promise.resolve();assert.equal(reads,3);assert.equal(scans,3);unblock.splice(0).forEach(fn=>fn());
 const [a,b,foreign]=await Promise.all([one,same,other,otherScope]);
 assert.equal(a,b);assert.ok(JSON.stringify(a).includes('Owner project'));assert.ok(!JSON.stringify(foreign).includes('Owner project'));
 const next=reader.refresh(owner,'scope-a');assert.notEqual(one,next);await Promise.resolve();assert.equal(scans,4);
 unblock.splice(0).forEach(fn=>fn());await next;
});

test('historical workspace with missing terminal pin stays unverified but can request individual saved owner review',()=>{
 const {state,session}=makeState();
 session.status='closed';session.endRequestedAt='ended';session.ceo.phase='exited';
 session.ownedLayouts.w1.retiredAt='ended';
 session.ownedLayouts.w1.panes.push({paneId:'w1:p2'});
 const row={name:'default',default:true,running:true,managedDefault:true,workspaceInspection:'verified',agentInspection:'verified',inspection:'verified',agents:[],
  workspaces:[{id:'w1',label:'Historical managed',paneCount:2,paneIdentity:[
   {pane:'w1:p1',terminal:'managed-terminal'},{pane:'w1:p2',terminal:'unpinned-terminal'}]}]};
 const project=()=>projectResourceInventory(state,owner,{sessions:[row],invalid:0},{now}).sessions[0].workspaces[0];
 assert.equal(project().origin,'unverified');assert.equal(project().savedReviewAvailable,true);
 row.workspaces[0].paneIdentity[0].terminal='wrong';
 assert.equal(project().origin,'unverified');assert.equal(project().savedReviewAvailable,true);
 delete session.ownedLayouts.w1.retiredAt;assert.equal(project().savedReviewAvailable,undefined);session.ownedLayouts.w1.retiredAt='ended';
 row.workspaces[0].paneIdentity[0].terminal='managed-terminal';
 row.agents=[{pane:'w1:p2',workspaceId:'w1',runtime:'codex',status:'idle',terminal:'unpinned-terminal'}];
 assert.equal(project().savedReviewAvailable,undefined);
 row.agents=[];session.status='active';
 assert.equal(project().savedReviewAvailable,undefined);
});
test('partial inventory offers only individual review for anchored historical pane drift',()=>{
 const {state,session}=makeState();
 session.status='closed';session.endRequestedAt='ended';session.ceo.phase='exited';session.ownedLayouts.w1.retiredAt='ended';
 const row={name:'default',default:true,running:true,managedDefault:true,workspaceInspection:'verified',agentInspection:'verified',inspection:'verified',agents:[],
  workspaces:[{id:'w1',label:'Historical',paneCount:3,paneIdentity:[{pane:'w1:p1',terminal:'managed-terminal'},{pane:'w1:p2',terminal:'new-2'},{pane:'w1:p3',terminal:'new-3'}]}]};
 const project=()=>projectResourceInventory(state,owner,{sessions:[row],invalid:0},{now});
 let data=project();assert.equal(data.partial,true);assert.equal(data.sessions[0].workspaces[0].origin,'unverified');assert.equal(data.sessions[0].workspaces[0].savedReviewAvailable,true);
 row.workspaces[0].paneIdentity[0].terminal='different';assert.equal(project().sessions[0].workspaces[0].savedReviewAvailable,undefined);
 row.workspaces[0].paneIdentity[0].terminal='managed-terminal';row.agents=[{pane:'w1:p2',workspaceId:'w1',runtime:'codex',status:'idle',terminal:'new-2'}];
 assert.equal(project().sessions[0].workspaces[0].savedReviewAvailable,undefined);
});

// The roster is synthetic and deliberately large. Count claim reads rather
// than imposing wall-clock assertions that are unstable on busy machines.
test('claim lookup work grows with records, not each native agent times every saved claim',()=>{
 const size=240,records={},agents=[],workspaces=[];let nameReads=0;
 for(let i=0;i<size;i++){
  const workspaceId='w'+i,pane=workspaceId+':p1',name='saved-'+i,terminal='saved-terminal-'+i;
  const record={role:'ceo',phase:'ready',workspaceId,paneId:pane,allocationTerminalId:terminal};
  Object.defineProperty(record,'name',{enumerable:true,get(){nameReads++;return name;}});
  records['foreign-'+i]={id:'foreign-'+i,ownerId:'foreign-owner',workers:{},ceo:record};
  workspaces.push({id:workspaceId,label:'Native '+i,paneCount:1});
  agents.push({workspaceId,pane,runtime:'codex',status:'idle',nativeName:i%4===0?name:'native-'+i,
   terminal:i%4===0||i%4===1?terminal:'native-terminal-'+i});
 }
 const named={name:'named',default:false,running:true,inspection:'verified',workspaceInspection:'verified',agentInspection:'verified',workspaces,agents};
 const result=projectResourceInventory({sessions:records},owner,{sessions:[named],invalid:0},{now});
 assert.equal(result.partial,false);assert.equal(result.sessions[0].workspaces.length,size);
 for(const [i,w] of result.sessions[0].workspaces.entries()){
  assert.equal(w.origin,'native');assert.equal(w.agents.length,1);
  assert.equal(w.agents[0].origin,i%4<2?'unverified':'native'); // bare pane is not global
 }
 assert.ok(nameReads<=size*5,`Expected bounded claim lookups, observed ${nameReads} name reads for ${size} records`);
});

test('multiple matching keys identify one claim, but a distinct conflicting claim remains unverified',()=>{
 const {state,session,foreign}=makeState();
 const row={name:'default',default:true,running:true,managedDefault:true,workspaceInspection:'verified',agentInspection:'verified',inspection:'verified',
  workspaces:[{id:'w1',label:'Managed',paneCount:1,paneIdentity:[{pane:'w1:p1',terminal:'managed-terminal'}]}],
  agents:[{workspaceId:'w1',pane:'w1:p1',nativeName:session.ceo.name,terminal:'managed-terminal',runtime:'codex',status:'idle'}]};
 const project=()=>projectResourceInventory(state,owner,{sessions:[row],invalid:0},{now}).sessions[0].workspaces[0].agents[0];
 assert.equal(project().origin,'managed'); // one record matches name, terminal and pane
 foreign.ceo={role:'ceo',phase:'ready',name:'other-name',allocationTerminalId:'managed-terminal',workspaceId:'different',paneId:'different:p1'};
 assert.equal(project().origin,'unverified'); // second distinct terminal claimant
 foreign.ceo.phase='exited';assert.equal(project().origin,'managed'); // retired claim is excluded
});
test('default workspace claimant lookup is bounded and retains foreign-only conflicts',()=>{
 const size=240,sessions={},workspaces=[];let workspaceReads=0;
 for(let i=0;i<size;i++){
  const id='w'+i,record={role:'ceo',phase:'ready',name:'foreign-'+i,paneId:id+':p1',allocationTerminalId:'terminal-'+i};
  Object.defineProperty(record,'workspaceId',{enumerable:true,get(){workspaceReads++;return id;}});
  sessions['foreign-'+i]={ownerId:'foreign',workers:{},ceo:record};
  workspaces.push({id,label:'Synthetic '+i,paneCount:1});
 }
 const row={name:'default',default:true,running:true,managedDefault:true,inspection:'verified',workspaceInspection:'verified',agentInspection:'verified',workspaces,agents:[]};
 const view=projectResourceInventory({sessions},owner,{sessions:[row],invalid:0},{now});
 assert.equal(view.sessions[0].workspaces.length,size);
 assert.ok(view.sessions[0].workspaces.every(w=>w.origin==='unverified'&&!w.managed));
 assert.ok(workspaceReads<=size*5,`Expected bounded workspace claimant lookups, observed ${workspaceReads} reads for ${size} records`);
});
function reusedClosedWorkspace(){
 const {state,session,old}=makeState();
 const id='w1',pane='w1:p1',terminal='historical-terminal';
 old.runnerPid=null;old.endRequestedAt='2026-12-27T00:01:00.000Z';old.closedAt='2026-12-27T00:03:00.000Z';
 old.ownedLayouts[id]={ownerId:old.id,workspaceId:id,createdAt:'2026-12-27T00:00:00.000Z',closedAt:'2026-12-27T00:02:00.000Z',panes:[{paneId:pane,terminalId:terminal}]};
 old.ceo={role:'ceo',phase:'exited',exitedAt:'2026-12-27T00:01:00.000Z',workspaceId:id,paneId:pane,allocationTerminalId:terminal};
 session.ownedLayouts[id].createdAt='2026-12-28T00:00:00.000Z';
 return {state,session,old};
}
test('a new exact managed workspace can reuse a previously verified closed workspace ID',async()=>{
 const {state,session,old}=reusedClosedWorkspace(),before=structuredClone(state),{data}=await snapshot(state,session);
 const current=data.sessions.find(s=>s.name==='default').workspaces.find(w=>w.id==='w1');
 assert.equal(current.origin,'managed');
 assert.equal(current.agents[0].origin,'managed');
 assert.equal(current.teams[0].team,session.tag);
 assert.deepEqual(data.review.teams,[]);
 assert.ok(!data.review.workspaces.some(w=>w.id==='w1'));
 assert.equal(old.ownedLayouts.w1.closedAt,'2026-12-27T00:02:00.000Z');
 assert.deepEqual(state,before);
});
for(const ambiguous of ['foreign owner','missing old terminal','same terminal','unordered close','still-live role','unfinished task'])test('reused managed ID is protected when historical proof is ambiguous: '+ambiguous,async()=>{
 const {state,session,old}=reusedClosedWorkspace();
 if(ambiguous==='foreign owner')old.ownerId='different-owner';
 if(ambiguous==='missing old terminal')delete old.ownedLayouts.w1.panes[0].terminalId;
 if(ambiguous==='same terminal')old.ownedLayouts.w1.panes[0].terminalId=session.ceo.allocationTerminalId;
 if(ambiguous==='unordered close')old.ownedLayouts.w1.closedAt=session.ownedLayouts.w1.createdAt;
 if(ambiguous==='still-live role')old.ceo.phase='ready';
 if(ambiguous==='unfinished task')old.tasks[0].state='awaiting_report';
 const {data}=await snapshot(state,session);
 assert.equal(data.sessions.find(s=>s.name==='default').workspaces.find(w=>w.id==='w1').origin,'unverified');
 assert.ok(data.review.teams.some(t=>t.team===session.tag));
});