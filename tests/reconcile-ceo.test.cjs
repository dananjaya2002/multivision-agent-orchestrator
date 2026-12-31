'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {PassThrough}=require('node:stream');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-reconcile-ceo-'));
process.env.HSO_DATA_DIR=path.join(temp,'data');
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');
process.env.HSO_MOCK_HERDR_STATE=path.join(temp,'mock.json');
const c=require('../src/common.cjs');
const projects=require('../src/project-identity.cjs');
const {reconcileCeo}=require('../src/cli.cjs');

test('CEO reconciliation refuses a noninteractive invocation',()=>{
 const cli=path.join(__dirname,'..','src','cli.cjs');
 const result=spawnSync(process.execPath,[cli,'reconcile-ceo','fc44909a26'],{
  encoding:'utf8',env:{...process.env,HERDR_ENV:'1'}
 });
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/interactive owner terminal/i);
});

test('CLI help lists reconcile-ceo and piped confirmation is refused outside Herdr',()=>{
 const cli=path.join(__dirname,'..','src','cli.cjs');
 const env={...process.env,HERDR_ENV:'',HERDR_PANE_ID:'',HERDR_WORKSPACE_ID:'',HERDR_TAB_ID:''};
 const help=spawnSync(process.execPath,[cli,'--help'],{encoding:'utf8',env});
 assert.equal(help.status,0);
 assert.match(help.stdout,/reconcile-ceo SESSION_TAG/);
 const piped=spawnSync(process.execPath,[cli,'reconcile-ceo','fc44909a26'],{
  encoding:'utf8',env,input:'RECONCILE fc44909a26\n'
 });
 assert.equal(piped.status,1);
 assert.match(piped.stderr,/interactive owner terminal/);
});

function fixture(){
 const id='ceo_reconciliation_owner',tag=c.sessionTag(id),cwd=process.cwd(),identity=projects.directory(cwd);
 const ceo={role:'ceo',name:`hso${tag}c`,paneId:'w1:p1',workspaceId:'w1',tabId:'w1:t1',cwd,projectIdentity:identity,phase:'workspace_created',
  recoveryOwnership:{schema:1,workspaceId:'w1',paneId:'w1:p1',tabId:'w1:t1',terminalId:'terminal-original',shellPid:42,projectIdentity:identity}};
 const session={id,tag,ownerId:c.localOwnerId(),status:'ending',endRequestedAt:'2026-01-01',projectKey:'test',projectIdentity:identity,runnerPid:null,ceo,workers:{},tasks:[{state:'needs_review',reportPath:'preserve/report.md',nativeSessionId:'preserve-native'}]};
 return {state:{sessions:{[id]:session}},session,ceo,tag,identity};
}
test('ordinary retirement defers an absent CEO without an exit request',async()=>{
 const {session,ceo}=fixture();
 const before=structuredClone(ceo);
 assert.equal(await require('../src/runner.cjs').tryRetire(session.id,'ceo',session,[],[]),false);
 assert.deepEqual(ceo,before);
 assert.equal(session.status,'ending');
});
async function scenario(change,check){
 const f=fixture(),oldState=c.withState,oldHerdr=c.herdr,oldProjectLookup=c.projectForKey,oldActive=c.runnerActive,oldPending=c.pendingEndPath;
 const data={agents:[],workspaces:[{workspace_id:'w1'}],pane:{pane_id:'w1:p1',workspace_id:'w1',tab_id:'w1:t1',terminal_id:'terminal-original',cwd:f.ceo.cwd},
  info:{pane_id:'w1:p1',shell_pid:42,foreground_process_group_id:42,foreground_processes:[{pid:42,name:'powershell.exe'}]}};
 let calls=0;
 c.withState=async fn=>fn(f.state);c.projectForKey=key=>{
  if(key!=='test')throw Error('Unexpected fixture project key');
  return {key,path:f.identity.path};
 };c.runnerActive=()=>false;
 c.pendingEndPath=()=>path.join(__dirname,'nonexistent-test-pending-marker');
 c.herdr=async args=>{calls++;if(data.onCall)data.onCall(calls,args,f,data);
  if(args[0]==='agent')return {result:{agents:data.agents}};
  if(args[0]==='workspace')return {result:{workspaces:data.workspaces}};
  if(args[1]==='get')return {result:{pane:data.pane}};
  return {result:{process_info:data.info}};
 };
 try{if(change)change(f,data);await check(f,data,()=>require('../src/recovery/reconcile-ceo.cjs').reconcile(f.tag,true));}
 finally{c.withState=oldState;c.herdr=oldHerdr;c.projectForKey=oldProjectLookup;c.runnerActive=oldActive;c.pendingEndPath=oldPending;}
}
test('verified failed startup reconciles and retains historical reports',async()=>scenario(null,async(f,d,run)=>{
 const tasks=JSON.stringify(f.session.tasks);const result=await run();
 assert.equal(result.phase,'exited');assert.equal(f.ceo.phase,'exited');assert.equal(f.session.status,'closed');
 assert.equal(JSON.stringify(f.session.tasks),tasks);assert.equal((await run()).already_exited,true);
}));
function oneOff(f){
 const task=f.session.tasks[0],id='1234567abc',key='folder-'+id;
 Object.assign(task,{id,projectKey:key,checkoutMode:'plain_folder',oneTimeFolder:true,approvedAt:'2026-01-01',
  projectIdentity:f.identity,checkoutIdentity:f.identity,ownerId:f.session.ownerId});
 f.session.projectKey=key;
}
test('reconciles an approved plain folder with no registered project',async()=>scenario(oneOff,async(f,d,run)=>{
 assert.equal((await run()).phase,'exited');
 assert.equal(f.session.status,'closed');
}));
test('plain-folder reconciliation still rejects a different task owner',async()=>scenario(f=>{
 oneOff(f);f.session.tasks[0].ownerId='not-the-session-owner';
},async(f,d,run)=>{
 await assert.rejects(run(),/no longer belongs to this conversation/);
 assert.equal(f.ceo.phase,'workspace_created');
}));
for(const [label,change] of [
 ['active task',f=>{f.session.tasks[0].state='running';}],
 ['pending approval',f=>{f.session.tasks[0].state='awaiting_owner_approval';}],
 ['agent in pane',(f,d)=>{d.agents=[{name:'other',pane_id:f.ceo.paneId}];}],
 ['running CEO',(f,d)=>{d.agents=[{name:f.ceo.name,pane_id:f.ceo.paneId,agent_status:'working'}];}],
 ['blocked CEO',(f,d)=>{d.agents=[{name:f.ceo.name,pane_id:f.ceo.paneId,agent_status:'blocked'}];}],
 ['reused workspace',(f,d)=>{d.workspaces=[{workspace_id:'w1'},{workspace_id:'w1'}];}],
 ['reused pane',(f,d)=>{d.pane.pane_id='w1:p2';}],
 ['terminal mismatch',(f,d)=>{d.pane.terminal_id='different';}],
 ['project mismatch',(f,d)=>{d.pane.cwd=path.dirname(f.ceo.cwd);}],
 ['missing process',(f,d)=>{d.info=null;}],
 ['ambiguous process',(f,d)=>{d.info.foreground_processes.push({pid:99,name:'node.exe'});}],
 ['legacy evidence',f=>{delete f.ceo.recoveryOwnership;}],
 ['identity changed during inspection',(f,d)=>{d.onCall=(n)=>{if(n===5)d.pane.terminal_id='changed';};}],
 ['concurrent task change',(f,d)=>{d.onCall=(n)=>{if(n===5)f.session.tasks[0].state='running';};}],
 ['active runner',f=>{f.session.runnerPid=-1;}]
])test('refuses '+label,async()=>scenario(change,async(f,d,run)=>{await assert.rejects(run());assert.equal(f.ceo.phase,'workspace_created');}));
test('does not close while another managed role lacks a verified exit',async()=>scenario(f=>{f.session.workers.qa={phase:'ready'};},async(f,d,run)=>{
 await run();assert.equal(f.ceo.phase,'exited');assert.equal(f.session.status,'ending');
}));

for(const [label,change,reason] of [
 ['pending lifecycle request on a settled task',f=>{f.session.tasks[0].lifecycleRequest={action:'release'};},/pending specialist lifecycle request/],
 ['historical pane claim by another session',f=>{
  f.state.sessions.other={ownedLayouts:{old:{workspaceId:'old',panes:[{paneId:f.ceo.paneId}]}}};
 },/ownership is ambiguous/],
 ['malformed roster entries',(f,d)=>{d.agents=[{}];},/malformed allocation identities/],
 ['terminal changes during the last process observation',(f,d)=>{
  d.onCall=n=>{if(n===11)d.pane.terminal_id='replacement';};
 },/terminal or tab changed/],
 ['a command appears after the first shell sample of the final pass',(f,d)=>{
  d.onCall=n=>{if(n===13)d.info.foreground_processes.push({pid:99,name:'node.exe'});};
 },/Foreground shell ownership/],
 ['internal call for a different local owner',f=>{f.session.ownerId='other-owner';},/current local owner/]
]){
 test('security review refuses '+label,async()=>scenario(change,async(f,d,run)=>{
  const previous=structuredClone(f.state);
  await assert.rejects(run(),reason);
  assert.deepEqual(f.state,previous);
 }));
}

function terminal({answer,beforeAnswer,env={},inputTTY=true,outputTTY=true}={}){
 const stdin=new PassThrough(),stdout=new PassThrough();
 stdin.isTTY=inputTTY;stdout.isTTY=outputTTY;
 let output='',prompted=false;
 stdout.on('data',chunk=>{
  output+=chunk;
  if(!prompted&&output.includes(' to record the verified CEO exit: ')){
   prompted=true;
   setImmediate(()=>{
    beforeAnswer?.();
    if(answer===undefined)stdin.end();
    else stdin.write(answer+'\n');
   });
  }
 });
 return {stdin,stdout,env,output:()=>output,prompted:()=>prompted};
}

async function ownerCli(change,check){
 await scenario((f,d)=>{
  f.session.ownerId=c.localOwnerId();
  change?.(f,d);
 },async(f,d)=>{
  const readState=c.readState,withState=c.withState;
  const registry={writes:0};
  c.readState=()=>structuredClone(f.state);
  c.withState=fn=>{registry.writes++;return withState(fn);};
  try{await check(f,d,registry);}finally{c.readState=readState;c.withState=withState;}
 });
}

test('CLI rejects Herdr markers, non-TTY stdout, invalid tags and incorrect argument counts',async()=>{
 const tag=fixture().tag;
 await assert.rejects(reconcileCeo([tag],terminal({env:{HERDR_ENV:'1'}})),/outside Herdr/);
 await assert.rejects(reconcileCeo([tag],terminal({env:{HERDR_PANE_ID:'w1:p1'}})),/outside Herdr/);
 await assert.rejects(reconcileCeo([tag],terminal({outputTTY:false})),/interactive owner terminal/);
 await assert.rejects(reconcileCeo(['notahextag'],terminal()),/hexadecimal/);
 await assert.rejects(reconcileCeo([tag+'\n'],terminal()),/hexadecimal/);
 for(const args of [[],[tag,'--force'],[tag,'--yes']]){
  await assert.rejects(reconcileCeo(args,terminal()),/Usage:.*reconcile-ceo SESSION_TAG/);
 }
});

for(const [name,change,error] of [
 ['ambiguous tag',f=>{f.state.sessions.other={...f.session,id:'other'};},/tag is missing or ambiguous/],
 ['wrong local owner',f=>{f.session.ownerId='other-owner';},/current local owner/],
 ['missing local owner',f=>{delete f.session.ownerId;},/current local owner/],
 ['historical record',f=>{delete f.ceo.recoveryOwnership;},/ownership is missing or inconsistent/]
]){
 test('CLI refuses '+name,async()=>ownerCli(change,async(f,d,registry)=>{
  const tty=terminal();
  await assert.rejects(reconcileCeo([f.tag],tty),error);
  assert.equal(tty.output(),'');
  assert.equal(registry.writes,0);
 }));
}

for(const [label,answer,error] of [
 ['incorrect text','RECONCILE 0000000000',/did not exactly match/],
 ['extra whitespace','trailing-space',/did not exactly match/],
 ['owner cancellation at EOF',undefined,/cancelled by owner/]
]){
 test('CLI preserves the registry on '+label,async()=>ownerCli(null,async(f,d,registry)=>{
  const before=structuredClone(f.state);
  const tty=terminal({answer:answer==='trailing-space'?`RECONCILE ${f.tag} `:answer});
  await assert.rejects(reconcileCeo([f.tag],tty),error);
  assert.equal(tty.prompted(),true);
  assert.equal(registry.writes,0);
  assert.deepEqual(f.state,before);
 }));
}

test('exact confirmation reconciles, with a limited preview and an idempotent repeat',async()=>ownerCli(null,async(f,d,registry)=>{
 const tag=f.tag.toUpperCase();
 const tty=terminal({answer:`RECONCILE ${tag}`,beforeAnswer:()=>assert.equal(registry.writes,0)});
 const result=await reconcileCeo([tag],tty);
 assert.match(tty.output(),new RegExp(f.tag));
 assert.doesNotMatch(tty.output(),/preserve-native|preserve\/report|terminal-original|projectIdentity|ownerId|shellPid/);
 assert.equal(result.phase,'exited');
 assert.equal(f.session.status,'closed');
 assert.equal(registry.writes,1);
 const repeat=terminal();
 assert.equal((await reconcileCeo([f.tag],repeat)).already_exited,true);
 assert.equal(repeat.prompted(),false);
 assert.equal(registry.writes,1);
}));

for(const [label,change,error] of [
 ['local owner changes',f=>{f.session.ownerId='other-owner';},/current local owner/],
 ['recorded terminal changes',(f,d)=>{f.ceo.recoveryOwnership.terminalId=d.pane.terminal_id='new-terminal';},/changed after preview/],
 ['foreground shell changes',(f,d)=>{
  d.info.shell_pid=d.info.foreground_process_group_id=d.info.foreground_processes[0].pid=43;
 },/shell ownership is unverified/]
]){
 test('CLI refuses when '+label+' after preview',async()=>ownerCli(null,async(f,d)=>{
  const tty=terminal({answer:`RECONCILE ${f.tag}`,beforeAnswer:()=>change(f,d)});
  await assert.rejects(reconcileCeo([f.tag],tty),error);
  assert.equal(f.ceo.phase,'workspace_created');
 }));
}

test.after(()=>fs.rmSync(temp,{recursive:true,force:true}));

for(const conflict of ['closed allocation','retained workspace','reused terminal','unverified exit']){
 test(`reconciliation distinguishes ${conflict} from independent history`,async()=>scenario(f=>{
  const id='previous_owner';
  f.state.sessions[id]={id,status:'closed',ceo:{phase:'exited',exitedAt:conflict==='unverified exit'?null:c.ISO(),
   workspaceId:'w1',paneId:'w1:p1',recoveryOwnership:{terminalId:conflict==='reused terminal'?'terminal-original':'old-terminal'}},
   ownedLayouts:{w1:{ownerId:id,workspaceId:'w1',panes:[{paneId:'w1:p1'}],
    closedAt:conflict==='retained workspace'?null:c.ISO()}}};
 },async(f,d,run)=>{
  const historical=structuredClone(f.state.sessions.previous_owner);
  if(conflict==='closed allocation')assert.equal((await run()).phase,'exited');
  else await assert.rejects(run(),/ownership is ambiguous/);
  assert.deepEqual(f.state.sessions.previous_owner,historical);
 }));
}

function settledTeam(f){
 Object.assign(f.ceo,{phase:'exited',exitedAt:'2026-01-02T00:00:00.000Z',exitShellPid:42});
 f.session.workers.qa={role:'qa',name:require('../src/session-identity.cjs').agentName(f.session,'qa'),paneId:'w1:p2',workspaceId:'w1',phase:'exited',exitedAt:'2026-01-02T00:01:00.000Z',exitVerification:'owner_reconciled_foreground_shell'};
}
test('owner explicitly finalizes a completely verified ending team without contacting Herdr',async()=>ownerCli(settledTeam,async(f,d,registry)=>{
 const setup=require('../src/setup/setup-lifecycle.cjs');
 await assert.rejects(setup.ensureIdle(false,c),/Finish active/);
 const tasks=structuredClone(f.session.tasks),workers=structuredClone(f.session.workers);
 d.onCall=()=>assert.fail('Finalization must not contact Herdr');
 const result=await reconcileCeo([f.tag],terminal({answer:`RECONCILE ${f.tag}`}));
 assert.equal(result.session_closed,true);assert.equal(f.session.status,'closed');
 assert.deepEqual(f.session.tasks,tasks);assert.deepEqual(f.session.workers,workers);
 assert.equal(registry.writes,1);await setup.ensureIdle(false,c);
}));
for(const [label,change] of [
 ['missing proof',f=>delete f.session.workers.qa.exitVerification],
 ['wrong allocation identity',f=>{f.session.workers.qa.name='unrelated';}],
 ['active worker',f=>{f.session.workers.qa.phase='ready';}],
 ['duplicate pane',f=>{f.session.workers.qa.paneId=f.ceo.paneId;}]
])test('ending team cannot finalize with '+label,async()=>ownerCli(f=>{settledTeam(f);change(f);},async(f,d,registry)=>{
 const result=await reconcileCeo([f.tag],terminal());assert.equal(result.already_exited,true);
 assert.equal(f.session.status,'ending');assert.equal(registry.writes,0);
}));
test('owner finalization refuses changed specialist proof after review',async()=>ownerCli(settledTeam,async(f,d,registry)=>{
 const tty=terminal({answer:`RECONCILE ${f.tag}`,beforeAnswer:()=>{f.session.workers.qa.exitedAt='2026-01-03T00:00:00.000Z';}});
 await assert.rejects(reconcileCeo([f.tag],tty),/changed after preview/);assert.equal(f.session.status,'ending');
}));
test('cancelling an already verified finalization leaves the entire registry unchanged',async()=>ownerCli(settledTeam,async(f,d,registry)=>{
 const before=structuredClone(f.state);
 await assert.rejects(reconcileCeo([f.tag],terminal({answer:'NO'})),/did not exactly match/);
 assert.deepEqual(f.state,before);assert.equal(registry.writes,0);
}));
test('unresolved runner fence blocks reviewed CEO reconciliation',async()=>scenario(f=>{
 f.session.runnerPid=72;f.session.runnerLaunch={id:'ee'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
},async(f,d,run)=>{await assert.rejects(run(),/pending work|active runner/i);assert.equal(f.ceo.phase,'workspace_created');}));
