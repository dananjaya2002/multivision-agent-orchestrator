'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const c=require('../src/common.cjs');
const {agentName}=require('../src/runner.cjs');
const {recover,rows,recoveryMessage}=require('../src/team-recovery.cjs');

function fixture(onRoster=()=>{}){
 const id='test-team-recovery';
 const team={id,tag:c.sessionTag(id),ownerId:'owner',cwd:process.cwd(),tasks:[],status:'active',workers:{}};
 const make=(role,pane,phase)=>({role,name:agentName(team,role),workspaceId:'w12',paneId:pane,phase});
 team.ceo=make('ceo','w12:p1','ready');
 team.workers.engineer=make('engineer','w12:p2','exiting');
 const foreign={...team,id:'foreign',tag:'abcdef1234',ownerId:'other',ceo:{...team.ceo,paneId:'w99:p1'},workers:{}};
 const state={sessions:{[id]:team,foreign}};
 const observations={roster:[],pid:44,missing:false,working:false,calls:[]};
 const deps={
  withState:fn=>fn(state),
  herdr:async args=>{
   observations.calls.push(args.slice(0,2).join(' '));
   if(args[0]==='agent'){onRoster(observations);return {result:{agents:observations.roster}};}
   const paneId=args.at(-1);
   if(args[1]==='get')return {result:{pane:observations.missing?undefined:{pane_id:paneId,workspace_id:'w12',terminal_id:paneId}}};
   return {result:{process_info:{pane_id:paneId,shell_pid:observations.pid,foreground_process_group_id:observations.pid,
    foreground_processes:[{pid:observations.pid,name:observations.working?'codex.exe':'powershell.exe'}]}}};
  }
 };
 return {team,state,foreign,observations,deps,run:(proof,owner='owner',tag=team.tag)=>recover(owner,tag,proof,undefined,deps)};
}
for(const choice of ['decline','approve','changed'])test('blocked edit release prompt: '+choice,async t=>{
 const {team,state,observations,deps}=fixture();
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-team-recovery-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'script.js'),'// fixture');
 team.cwd=dir;
 team.ceo.checkoutIdentity=require('../src/project-identity.cjs').directory(team.cwd);
 const caller=state.sessions.caller={id:'caller',ownerId:'owner',cwd:team.cwd,status:'dormant',tasks:[],workers:{}};
 for(const [key,fn] of Object.entries({...deps,readState:()=>state,localOwnerId:()=>'owner',config:()=>({agents:[{role:'ceo',harness:'codex'},{role:'engineer',harness:'codex'}]})}))t.mock.method(c,key,fn);
 const prompts=[];
 const request=require('../src/tasks/current-folder-task.cjs').editHere(caller.id,'Change the sample button label.',['script.js'],async message=>{
  prompts.push(message);
  if(choice==='changed')observations.pid++;
  return prompts.length===1&&choice!=='decline';
 },recover);
 if(choice==='changed')await assert.rejects(request,/changed after review/);
 else assert.equal((await request).state,'not_submitted');
 assert.equal(prompts.length,choice==='approve'?2:1);
 assert.match(prompts[0],/Release the previous team/);
 if(choice==='approve')assert.match(prompts[1],/Allow MultiVision/);
 assert.equal(team.status,choice==='approve'?'closed':'active');
 assert.deepEqual(caller.tasks,[]);
});
test('owner can review and reconcile only the chosen orphaned team after repeating the shell check',async()=>{
 const {team,state,foreign,observations,run}=fixture();
 const originalForeign=structuredClone(foreign);
 assert.deepEqual(rows(state,'owner').map(x=>x.team),[team.tag]);
 const {proof}=await run();
 assert.equal(team.ceo.phase,'ready');
 assert.equal(team.workers.engineer.phase,'exiting');
 assert.deepEqual(await run(proof),{team:team.tag,state:'closed'});
 assert.equal(team.ceo.phase,'exited');
 assert.equal(team.workers.engineer.phase,'exited');
 assert.deepEqual(foreign,originalForeign);
 assert.ok(observations.calls.every(x=>['agent list','pane get','pane process-info'].includes(x)));
});
test('recovery fails closed for missing panes, foreign ownership, active work, and live/occupied panes',async()=>{
 const {team,observations,run}=fixture();
 await assert.rejects(run(undefined,'other'),/ownership/);
 team.tasks.push({state:'awaiting_owner_approval'});
 await assert.rejects(run(),/pending work/);
 team.tasks=[];
 observations.missing=true;
 await assert.rejects(run(),/pane is missing/);
 observations.missing=false;
 observations.working=true;
 await assert.rejects(run(),/Foreground shell/);
 observations.working=false;
 observations.roster=[{name:'different-agent',pane_id:'w12:p1'}];
 await assert.rejects(run(),/occupies/);
 assert.equal(team.status,'active');
});
test('review identifies failed pane and process checks without exposing runtime output',async()=>{
 for(const [operation,reason] of [['get',/saved pane/],['process-info',/terminal process/]]){
  const {deps,run,team}=fixture(),original=deps.herdr;
  deps.herdr=async args=>{
   if(args[1]===operation)throw new Error('private diagnostic');
   return original(args);
  };
  await assert.rejects(run(),error=>{
   assert.match(recoveryMessage(error),reason);
   assert.doesNotMatch(recoveryMessage(error),/private diagnostic/);
   return true;
  });
  assert.equal(team.status,'active');
 }
});
function retiredServer(){
 const f=fixture(),{team,deps}=f;
 team.endRequestedAt='2026-11-12T09:00:00Z';
 team.status='ending';
 team.ceo.lastUsedAt='2026-11-12T08:00:00Z';
 team.workers={};
 deps.platform='win32';
 deps.runCommand=async()=> '35532:1797897600000';
 deps.herdr=async args=>{
  if(args[0]==='agent')return {result:{agents:f.observations.roster}};
  if(args[0]==='workspace')return {result:{workspaces:f.observations.spaces||[]}};
  throw Error('missing');
 };
 return f;
}
test('owner can reconcile a retired server only after repeated independent exit evidence',async()=>{
 const {team,run}=retiredServer();
 const {proof}=await run();
 assert.equal(team.status,'ending');
 await run(proof);
 assert.equal(team.ceo.exitVerification,'owner_verified_retired_server');
 assert.equal(team.ceo.exitShellPid,undefined);
 assert.equal(team.status,'closed');
});
test('a failed OpenCode team needs evidence for both workers and the original shell',async()=>{
 const {team,run,deps}=retiredServer();
 team.status='active';delete team.endRequestedAt;
 team.tasks=[{state:'failed',id:'task'}];
 team.workers.engineer={...fixture().team.workers.engineer,harness:'opencode',phase:'ready',
  opencodeV2:{taskId:'task',shellPid:46652},opencodeSessionId:'ses_fixture',agentStartedAt:'2026-12-10T06:35:53Z'};
 deps.runCommand=async(_exe,args)=>args.at(-1).includes('@(46652)')?'35532:1797897600000':'';
 const {proof}=await run();
 delete team.workers.engineer.opencodeV2.shellPid;
 await assert.rejects(run(proof));
 assert.equal(team.status,'active');
 team.workers.engineer.opencodeV2.shellPid=46652;
 await run(proof);
 assert.equal(team.workers.engineer.exitVerification,'owner_verified_retired_server');
});
test('a missing pane cannot release a live, ambiguous or resumed team',async()=>{
 for(const change of [
  f=>{f.observations.spaces=[{workspace_id:'w12'}];},
  f=>{f.observations.roster=[{name:f.team.ceo.name}];},
  f=>{f.deps.runCommand=async()=>'';},
  f=>{f.deps.runCommand=async()=>'35532:1000';},
  f=>{f.deps.runCommand=async()=>'35533:1797897600000';},
  f=>{f.team.tasks.push({state:'running'});}
 ]){
  const f=retiredServer(),{proof}=await f.run();
  change(f);
  await assert.rejects(f.run(proof));
  assert.equal(f.team.ceo.phase,'ready');
 }
});
test('the apply check refuses new shell identity, permission changes, and different team selection',async()=>{
 const {team,observations,run}=fixture();
 const {proof}=await run();
 observations.pid++;
 await assert.rejects(run(proof),/changed after review/);
 assert.equal(team.status,'active');
 assert.equal(team.ceo.phase,'ready');
});

test('an empty roster does not release a managed OpenCode worker whose original shell changed',async()=>{
 const {team,run}=fixture();
 team.workers.engineer.opencodeV2={shellPid:12};
 await assert.rejects(run(),/OpenCode 2.5 foreground shell changed/);
 assert.equal(team.workers.engineer.phase,'exiting');
 assert.equal(team.ceo.phase,'ready');
 assert.equal(team.status,'active');
});

function changedShell(){
 const f=fixture(),r=f.team.workers.engineer;
 f.team.tasks.push({id:'failed-task',state:'failed'});
 Object.assign(r,{harness:'opencode',opencodeV2:{shellPid:12,taskId:'failed-task'},
  opencodeSessionId:'ses_example',agentStartedAt:'2026-12-10T09:41:49Z',exitRequestedAt:'2026-12-10T20:40:19Z'});
 f.deps.platform='win32';
 f.deps.runCommand=async()=> 'verified';
 return f;
}
test('owner can release a failed managed worker after repeated independent Windows exit checks',async()=>{
 const {team,run,deps}=changedShell();
 let calls=0;
 deps.runCommand=async()=>{calls++;return 'verified';};
 const {proof}=await run();
 assert.equal(team.status,'active');
 await run(proof);
 assert.equal(calls,4);
 assert.equal(team.status,'closed');
 assert.equal(team.workers.engineer.exitVerification,'owner_reconciled_windows_process_exit');
});
test('changed shell stays reserved without a prior exit request or reliable Windows evidence',async()=>{
 const {team,run,deps}=changedShell();
 const r=team.workers.engineer,at=r.exitRequestedAt;
 delete r.exitRequestedAt;
 await assert.rejects(run(),/shell changed/);
 r.exitRequestedAt=at;
 deps.platform='linux';
 await assert.rejects(run(),/shell changed/);
 deps.platform='win32';
 deps.runCommand=async()=>{throw new Error('unavailable');};
 await assert.rejects(run(),/shell changed/);
 assert.equal(team.status,'active');
});
test('Windows detects a returning worker on the last apply observation despite an empty roster',async()=>{
 const {team,run,deps}=changedShell();
 const {proof}=await run();
 let count=0;
 deps.runCommand=async()=>++count===2?'occupied':'verified';
 await assert.rejects(run(proof),/shell changed/);
 assert.equal(team.workers.engineer.phase,'exiting');
 assert.equal(team.ceo.phase,'ready');
});
test('Windows probe rejects an original PID, any OpenCode process or a missing replacement shell',
 {skip:process.platform!=='win32'},async()=>{
 const {deps,run}=changedShell();
 let processes;
 deps.runCommand=(exe,args,options)=>{
  const script=args.at(-1);
  return c.runCommand(exe,[...args.slice(0,-1),'function Get-Process { '+processes+' }; '+script],options);
 };
 const shell="[pscustomobject]@{Id=44;ProcessName='powershell'}";
 for(const other of ["Id=12;ProcessName='cmd'","Id=33;ProcessName='OpenCode'"]){
  processes=shell+'; [pscustomobject]@{'+other+'}';
  await assert.rejects(run(),/shell changed/);
 }
 processes="[pscustomobject]@{Id=55;ProcessName='cmd'}";
 await assert.rejects(run(),/shell changed/);
 processes=shell;
 assert.ok((await run()).proof);
});
test('a delayed native resume after reconnect keeps the checkout reserved',async()=>{
 let rosterChecks=0;
 const {team,foreign,observations,run}=fixture(observation=>{
  rosterChecks++;
  // The worker resumes after the apply check observes idle shells, before it is listed.
  if(rosterChecks===4)observation.working=true;
 });
 team.workers.engineer.opencodeV2={shellPid:44};
 const originalForeign=structuredClone(foreign);
 const {proof}=await run();
 assert.equal(team.status,'active');
 await assert.rejects(run(proof));
 assert.equal(observations.working,true);
 assert.equal(team.status,'active');
 assert.equal(team.workers.engineer.phase,'exiting');
 assert.equal(team.ceo.phase,'ready');
 assert.deepEqual(foreign,originalForeign);
});

function failedAllocation(t){
 const f=fixture(),fs=require('node:fs'),path=require('node:path');
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mv-prelaunch-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'diagnostics',f.team.tag);
 fs.mkdirSync(dir,{recursive:true});
 const at=n=>new Date(1797740279000+n).toISOString();
 const record=f.team.workers.engineer;
 Object.assign(record,{phase:'workspace_created',initialized:false,initializationAttemptedAt:null,
  harness:'opencode',opencodeV2:{taskId:'failed',plainEdit:true},lastUsedAt:at(1),startupDiagnosticsDir:dir});
 f.team.tasks=[{id:'failed',state:'failed',settledAt:at(9),plainFolderEdit:true,harnessPlan:{engineer:'opencode'}}];
 const file=path.join(dir,'engineer-startup-1797740279002.jsonl');
 const samples=['before','after'].map((stage,i)=>({stage,at:at(3+i),kind:'process',shell_pid:12,
  foreground_process_group_id:12,foreground_processes:[{pid:12,name:'powershell.exe'}]}));
 samples.push({stage:'finished',at:at(5),outcome:'failed',write_failed:false});
 fs.writeFileSync(file,samples.map(x=>JSON.stringify(x)).join('\n'));
 Object.assign(f.deps,{DATA_DIR:root,platform:'win32',runCommand:async()=> 'verified'});
 return {...f,record,file};
}
test('owner can review and release a failed prelaunch allocation with verified Windows evidence',async t=>{
 const {run,team,record,deps}=failedAllocation(t);
 let checks=0;
 deps.runCommand=async(exe,args)=>{assert.match(args.at(-1),/contains 12 /);checks++;return 'verified';};
 const {proof}=await run();
 assert.equal(team.status,'active');
 await run(proof);
 assert.equal(checks,4);
 assert.equal(record.exitVerification,'owner_verified_failed_prelaunch');
 assert.equal(team.status,'closed');
});
test('approved directory prelaunch is recoverable only with exact model and checkout binding',async t=>{
 const {run,team,record,observations,deps}=failedAllocation(t),scope=require('../src/tasks/task-scope.cjs');
 const task=team.tasks[0],identity={schema:1,path:'C:\\fixture',device:'1',inode:'2'},model='localtrial/qwen3-instruct-4b';
 Object.assign(record,{model,checkoutIdentity:identity,opencodeV2:{taskId:task.id,directoryEdit:true}});
 Object.assign(task,{directoryWork:true,oneTimeFolder:true,checkoutMode:'plain_folder',allowFileEdits:true,
  approvedAt:'2026-12-20T00:00:00.000Z',opencodeDirectoryEditModel:model,checkoutIdentity:identity,
  taskScope:scope.normalize({implementation:true,testing:false,directory_work:true},true)});
 delete task.plainFolderEdit;
 const original=task.checkoutIdentity;
 task.checkoutIdentity={...identity,inode:'different'};
 await assert.rejects(run(),/startup/);
 task.checkoutIdentity=original;
 record.model='localtrial/different';
 await assert.rejects(run(),/startup/);
 record.model=model;
 observations.pid=12; // Same original powershell pinned by both failed-launch samples.
 deps.runCommand=async()=>'';
 await assert.rejects(run(),/startup/);
 deps.runCommand=async(exe,args)=>{assert.match(args.at(-1),/Id -eq 12/);assert.match(args.at(-1),/contains 'opencode'/);return 'verified';};
 const {proof}=await run();
 await run(proof);
 assert.equal(record.exitVerification,'owner_verified_failed_prelaunch');
 assert.equal(team.status,'closed');
});
test('missing startup evidence, partial launch or a delayed process prevents prelaunch release',async t=>{
 const {run,record,file,deps,team}=failedAllocation(t);
 const {proof}=await run();
 let calls=0;
 deps.runCommand=async()=>++calls===1?'verified':'';
 await assert.rejects(run(proof),/startup/);
 deps.runCommand=async()=> 'verified';
 record.opencodeSessionId='native';
 await assert.rejects(run(proof),/startup/);
 delete record.opencodeSessionId;
 require('node:fs').unlinkSync(file);
 await assert.rejects(run(proof),/startup/);
 assert.equal(team.status,'active');
 assert.equal(record.phase,'workspace_created');
});

test('prelaunch evidence must be unique, complete, and bound to the failed task',async t=>{
 const {record,team,file,run}=failedAllocation(t),fs=require('node:fs');
 const original=fs.readFileSync(file,'utf8');
 for(const bad of [original.replace('powershell.exe','opencode.exe'),original.replace('failed','started'),
    original.replace('false','true'),original.slice(1)]){
  fs.writeFileSync(file,bad);
  await assert.rejects(run(),/startup/);
 }
 fs.writeFileSync(file,original);
 record.opencodeV2.taskId='different';
 await assert.rejects(run(),/startup/);
 record.opencodeV2.taskId='failed';
 fs.copyFileSync(file,file.replace('9002.jsonl','9003.jsonl'));
 await assert.rejects(run(),/startup/);
 assert.equal(team.status,'active');
});
test('same-server vanished Codex CEO can be reconciled only with absent shell, no new native processes and repeated proof',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),projects=require('../src/project-identity.cjs');
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-vanished-ceo-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const f=fixture(),{team,deps,observations}=f,identity=projects.directory(root);
 team.cwd=root;team.projectIdentity=identity;team.registeredAt='2026-11-12T08:00:00Z';
 team.endRequestedAt='2026-11-12T09:00:00Z';team.status='ending';
 team.tasks=[{id:'fixture',state:'incomplete',createdAt:'2026-11-12T08:01:00Z'}];team.workers={};
 Object.assign(team.ceo,{harness:'codex',cwd:root,projectIdentity:identity,checkoutIdentity:identity,tabId:'tab',allocationTerminalId:'term',
  initialized:true,codexSessionId:'session-fixture',initializationTranscriptId:'transcript',agentStartedAt:'2026-11-12T08:02:00Z',
  recoveryOwnership:{schema:1,workspaceId:'w12',paneId:'w12:p1',tabId:'tab',terminalId:'term',shellPid:1234,projectIdentity:identity,checkoutIdentity:identity}});
 deps.platform='win32';
 deps.herdr=async args=>{
  if(args[0]==='agent')return {result:{agents:observations.roster}};
  if(args[0]==='workspace')return {result:{workspaces:observations.spaces||[]}};
  throw Error('missing pane');
 };
 const valid=(_exe,args)=>args.at(-1).includes('vanished:')?'vanished:35532:1797897600000:200,300':'';
 deps.runCommand=async(...args)=>valid(...args);
 const {proof}=await f.run();
 assert.equal(team.status,'ending');
 deps.runCommand=async(...args)=>valid(...args).replace('200,300','200,301');
 await assert.rejects(f.run(proof),/changed after review/);
 deps.runCommand=async()=>'';await assert.rejects(f.run(proof));
 deps.runCommand=async(...args)=>valid(...args);observations.spaces=[{workspace_id:'w12'}];await assert.rejects(f.run(proof));
 observations.spaces=[];team.ceo.resumeSessionId='old';await assert.rejects(f.run(proof));
 team.ceo.resumeSessionId=undefined;
 await f.run(proof);
 assert.equal(team.ceo.exitVerification,'owner_verified_vanished_codex_process');
 assert.equal(team.status,'closed');
});
test('general directory handoff combines verified previous reservation release with one native prompt',async t=>{
 const {team,state,deps}=fixture(),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-directory-recovery-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'index.html'),'fixture');
 team.cwd=dir;team.ceo.checkoutIdentity=require('../src/project-identity.cjs').directory(dir);
 const caller=state.sessions.caller={id:'caller',ownerId:'owner',cwd:dir,status:'dormant',tasks:[],workers:{}};
 for(const [key,fn] of Object.entries({...deps,readState:()=>state,localOwnerId:()=>'owner',
  config:()=>({projects:[],agents:[{role:'ceo',harness:'codex'},{role:'engineer',harness:'codex'}]})}))t.mock.method(c,key,fn);
 const manager=require('../src/manager.cjs');
 t.mock.method(manager,'requestTask',async arg=>({state:'queued',checkout:arg.task_workspace.path}));
 const current=require('../src/tasks/current-folder-task.cjs'),catalog=async()=>({account:'connected',models:[{id:'fixture'}]});
 const reviews=[];
 const denied=await current.workHere(caller.id,'Change the sample and create a new file.',async message=>{reviews.push(message);return false;},catalog);
 assert.equal(denied.state,'not_submitted');assert.equal(team.status,'active');assert.equal(reviews.length,1);
 const accepted=await current.workHere(caller.id,'Change the sample and create a new file.',async message=>{reviews.push(message);return true;},catalog);
 assert.equal(accepted.state,'queued');assert.equal(reviews.length,2);assert.equal(team.status,'closed');
 assert.match(reviews[1],/Allow MultiVision to work in this directory/);
 assert.match(reviews[1],/Release the previous verified-exited team reservation/);
 assert.equal(fs.readFileSync(path.join(dir,'index.html'),'utf8'),'fixture');
});

test('retired failed Codex team with new Herdr client and independent daemon helpers is recoverable, not live native CLI', {skip:process.platform!=='win32'}, async t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process'),projects=require('../src/project-identity.cjs');
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-retired-client-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const f=retiredServer(),{team,deps}=f,r=team.ceo,identity=projects.directory(root);
 team.cwd=root;team.projectIdentity=identity;team.status='active';delete team.endRequestedAt;
 team.registeredAt='2026-11-12T08:00:00Z';team.lastHookAt='2026-11-12T09:00:00Z';
 team.tasks=[{id:'fixture',state:'failed',createdAt:'2026-11-12T08:01:00Z'}];
 Object.assign(r,{harness:'codex',phase:'exiting',cwd:root,projectIdentity:identity,checkoutIdentity:identity,
  tabId:'tab',allocationTerminalId:'term',initialized:true,codexSessionId:'session-fixture',
  initializationTranscriptId:'transcript',agentStartedAt:'2026-11-12T08:02:00Z',exitRequestedAt:'2026-11-12T09:00:00Z',
  recoveryOwnership:{schema:1,workspaceId:'w12',paneId:'w12:p1',tabId:'tab',terminalId:'term',shellPid:1234,
   projectIdentity:identity,checkoutIdentity:identity}});
 const oldReport={path:'fixture-report.md'};team.tasks[0].reportPath=oldReport.path;
 const herdr='C:\\fixture\\herdr.exe',daemon=path.join(root,'.codex','packages','app-server-daemon','releases','0.180.0-x86_64-pc-windows-msvc','bin','codex.exe');
 const process=(Name,ProcessId,ExecutablePath,CommandLine,CreationDate,ParentProcessId=0)=>({Name,ProcessId,ExecutablePath,CommandLine,CreationDate,ParentProcessId});
 const fixtures=[
  process('herdr.exe',50,herdr,'"'+herdr+'" server','2026-12-22T04:00:00Z'),
  process('herdr.exe',51,herdr,'"'+herdr+'" client','2026-12-22T04:01:00Z'),
  process('codex.exe',61,daemon,'"'+daemon+'" app-server --managed-daemon','2026-12-22T03:00:00Z',60),
  process('codex.exe',62,daemon,'"'+daemon+'" app-server ','2026-12-22T03:00:01Z',60)
 ];
 let processes=fixtures,extraPid=null;
 deps.runCommand=async(exe,args)=>{
  const json=JSON.stringify(processes).replace(/'/g,"''"), extra=extraPid===null?'':String(extraPid);
  const prelude="$env:USERPROFILE='"+root.replace(/'/g,"''")+"'; $fixture='"+json+"' | ConvertFrom-Json; foreach($entry in $fixture){$entry.CreationDate=[datetime]$entry.CreationDate}; "+
   "function Get-CimInstance { param($ClassName,$Filter) $fixture }; "+
   "function Get-Process { $fixture | ForEach-Object {[pscustomobject]@{Id=$_.ProcessId;ProcessName=($_.Name -replace '\\.exe$','')}}; "+(extra?"[pscustomobject]@{Id="+extra+";ProcessName='pwsh'}; ":"")+"}; ";
  try{return execFileSync(exe,[...args.slice(0,-1),prelude+args.at(-1)],{encoding:'utf8',windowsHide:true,timeout:5000});}catch{return '';}
 };
 const {proof}=await f.run();
 for(const mutate of [
  ()=>{extraPid=1234;},
  ()=>{processes=[...fixtures,process('codex.exe',63,daemon,'"'+daemon+'" resume session-fixture','2026-12-22T03:00:05Z',60)];},
  ()=>{processes=fixtures.map(p=>p.ProcessId===51?{...p,CommandLine:'"'+herdr+'" server --session other'}:p);},
  ()=>{processes=fixtures.map(p=>p.ProcessId===62?{...p,ParentProcessId:99}:p);},
  ()=>{processes=fixtures.map(p=>p.ProcessId===61?{...p,CreationDate:'2026-11-12T08:30:00Z'}:p);},
  ()=>{processes=fixtures.map(p=>p.ProcessId===62?{...p,ExecutablePath:'C:\\unknown\\codex.exe'}:p);}
 ]){
  processes=fixtures;extraPid=null;mutate();
  await assert.rejects(f.run(proof));assert.equal(r.phase,'exiting');
 }
 processes=fixtures;extraPid=null;
 await f.run(proof);
 assert.equal(team.status,'closed');assert.equal(r.phase,'exited');
 assert.equal(r.exitVerification,'owner_verified_retired_server');
 assert.equal(team.tasks[0].state,'failed');assert.equal(team.tasks[0].reportPath,oldReport.path);
});

test('unresolved runner fence blocks owner team recovery before any native inspection',async t=>{
 t.mock.method(c,'runnerActive',()=>false);
 const {team,state,observations,run}=fixture();
 team.runnerPid=72;team.runnerLaunch={id:'cc'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 assert.equal(rows(state,'owner')[0].pending,true);
 await assert.rejects(run(),/pending work/);assert.deepEqual(observations.calls,[]);assert.equal(team.ceo.phase,'ready');
});
