'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {spawnSync,spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso cleanup spaces '));
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.HSO_CONFIG=path.join(tmp,'organization.json');fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({...require('../examples/organization.example.json'),projects:[]}));
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');
process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
const c=require('../src/common.cjs'),r=require('../src/runner.cjs'),m=require('../src/manager.cjs');
const sid='cleanup_test_session_123';
const old=new Date(Date.now()-35*60000).toISOString();
function session(){return {id:sid,tag:c.sessionTag(sid),status:'ending',endRequestedAt:c.ISO(),lastTouchedAt:old,workers:{},tasks:[],ceo:null,runnerPid:null};}
function worker(s){return {name:r.agentName(s,'engineer'),role:'engineer',paneId:'p1',workspaceId:'w1',phase:'ready',lastUsedAt:old};}
function live(w,status='done'){return {name:w.name,pane_id:w.paneId,workspace_id:w.workspaceId,agent_status:status,interactive_ready:true};}
async function setup(s,agents=[]){await c.withState(st=>{st.sessions=s?{[sid]:s}:{};});fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,calls:[],agents,workspaces:[],panes:[{pane_id:'p1',workspace_id:'w1'}]}));}
function calls(){return JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE)).calls;}
function offline(){process.env.HSO_MOCK_HERDR=path.join(tmp,'missing mock.cjs');}
function online(){process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');}
test('offline empty state performs no RPC; latest status and no-work deduplication',async()=>{
 await setup();offline();assert.equal((await r.sweep()).outcome,'no_work');assert.equal((await r.sweep()).herdr,'not_checked');
 assert.equal(calls().length,0);assert.equal(require('../src/diagnostics/cleanup-log.cjs').latest().outcome,'no_work');online();
});
test('offline ending session defers without releasing capacity; reconnect reconciles',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;w.exitRequestedAt=old;await setup(s,[]);offline();
 assert.equal((await r.sweep()).outcome,'deferred');assert.equal(m.occupiedKeys(c.readState()).size,1);
 online();assert.equal((await r.sweep()).outcome,'completed');assert.equal(c.readState().sessions[sid].status,'closed');
});
for(const status of ['working','blocked','unknown'])test(status+' worker is preserved',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;await setup(s,[live(w,status)]);
 assert.equal((await r.sweep()).outcome,'deferred');assert.ok(!calls().some(a=>a[1]==='prompt'));
});

test('idle cleanup does not request exit before or at the 30-minute boundary',async()=>{
 const now=Date.now(),originalNow=Date.now;
 const s=session(),w=worker(s);s.status='active';s.endRequestedAt=null;
 s.lastTouchedAt=new Date(now).toISOString();w.lastUsedAt=s.lastTouchedAt;s.workers.engineer=w;
 await setup(s,[live(w)]);
 try{
  for(const elapsed of [29*60000,30*60000]){
   Date.now=()=>now+elapsed;await r.sweep();
   assert.ok(!calls().some(args=>args[1]==='prompt'));
   assert.equal(c.readState().sessions[sid].workers.engineer.phase,'ready');
  }
  Date.now=()=>now+30*60000+1;await r.sweep();
  const prompts=calls().filter(args=>args[1]==='prompt');
  assert.equal(prompts.length,1);assert.equal(prompts[0][2],w.name);assert.equal(prompts[0][3],'/exit');
 }finally{Date.now=originalNow;}
});
test('identity mismatch fails closed and keeps reservation',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;await setup(s,[{...live(w),pane_id:'unrelated'}]);
 assert.equal((await r.sweep()).outcome,'partial_failure');assert.equal(m.occupiedKeys(c.readState()).size,1);
});
test('interrupted startup without registered agent retains reservation',async()=>{
 const s=session(),w=worker(s);w.phase='workspace_created';s.workers.engineer=w;await setup(s);
 assert.equal((await r.sweep()).outcome,'deferred');assert.equal(m.occupiedKeys(c.readState()).size,1);
});
test('interrupted cleanup preserves reports, unrelated agents and idempotently closes',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;s.tasks=[{id:'saved',state:'needs_review',reportPath:path.join(tmp,'report.md')}];
 fs.writeFileSync(s.tasks[0].reportPath,'saved report');await setup(s,[live(w),{name:'manual',pane_id:'other',workspace_id:'other',agent_status:'idle'}]);
 await r.sweep();await r.sweep();assert.equal((await r.sweep()).outcome,'no_work');
 assert.equal(fs.readFileSync(s.tasks[0].reportPath,'utf8'),'saved report');assert.equal(JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE)).agents[0].name,'manual');
});

test('ending one owner retires its worker and CEO without changing another active team',async()=>{
 const ended=session(),endedWorker=worker(ended);
 const activeId='cleanup_other_active_owner_456';
 const active={...session(),id:activeId,tag:c.sessionTag(activeId),status:'active',endRequestedAt:null,lastTouchedAt:c.ISO()};
 const activeWorker={...worker(active),paneId:'w2:p2',workspaceId:'w2',lastUsedAt:c.ISO()};
 const ceo=(owner,workspaceId,paneId)=>({name:r.agentName(owner,'ceo'),role:'ceo',workspaceId,paneId,phase:'ready',lastUsedAt:c.ISO()});
 ended.ceo=ceo(ended,'w1','w1:p0');ended.workers={engineer:endedWorker};
 active.ceo=ceo(active,'w2','w2:p1');active.workers={engineer:activeWorker};
 const preserved=JSON.stringify(active);
 await c.withState(st=>{st.sessions={[sid]:ended,[activeId]:active};});
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,calls:[],agents:[live(endedWorker),live(ended.ceo),live(activeWorker),live(active.ceo)],workspaces:[],
  panes:[{pane_id:endedWorker.paneId,workspace_id:'w1'},{pane_id:ended.ceo.paneId,workspace_id:'w1'},{pane_id:activeWorker.paneId,workspace_id:'w2'},{pane_id:active.ceo.paneId,workspace_id:'w2'}]}));
 for(let i=0;i<4;i++)await r.sweep();
 const result=c.readState();assert.equal(result.sessions[sid].status,'closed');
 assert.equal(JSON.stringify(result.sessions[activeId]),preserved);
 const mock=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE));
 assert.deepEqual(new Set(mock.agents.map(a=>a.name)),new Set([activeWorker.name,active.ceo.name]));
 assert.ok(mock.calls.filter(args=>args[1]==='prompt').every(args=>[endedWorker.name,ended.ceo.name].includes(args[2])));
});
test('SessionEnd follow-up verifies workers then CEO without waiting for scheduled sweeps',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;
 s.ceo={...w,name:r.agentName(s,'ceo'),role:'ceo',paneId:'p0'};
 await setup(s,[live(w),live(s.ceo)]);
 const mock=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE));mock.panes.push({pane_id:'p0',workspace_id:'w1'});fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(mock));
 await r.followCleanup(sid,{sleep:async()=>{}});
 assert.equal(c.readState().sessions[sid].status,'closed');
 assert.deepEqual(calls().filter(x=>x[1]==='prompt').map(x=>x[2]),[w.name,s.ceo.name]);
});
test('cleanup follow-up stops when owner resumes and respects its time bound',async()=>{
 let ticks=0,steps=0;
 const options={step:async()=>{steps++;return {herdr:'reachable'};},read:()=>({sessions:{[sid]:{endRequestedAt:'now',status:'ending'}}}),now:()=>ticks,sleep:async ms=>{ticks+=ms;},timeoutMs:2000};
 await r.followCleanup(sid,options);assert.equal(steps,3);
 steps=0;await r.followCleanup(sid,{...options,read:()=>({sessions:{[sid]:{status:'active'}}})});assert.equal(steps,1);
});
test('pending approval blocks retirement; global capacity is retained',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;s.tasks=[{state:'awaiting_owner_approval',specialists:['engineer']}];await setup(s,[live(w)]);
 assert.equal((await r.sweep()).outcome,'deferred');assert.ok(!calls().some(a=>a[1]==='prompt'));
 assert.throws(()=>m.assertCapacity(c.readState(),'another',['qa','security']),/capacity full/);
});
test('dead runner recovery preserves live worker and marks interrupted task',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;s.tasks=[{state:'starting',specialists:['engineer']}];await setup(s,[live(w,'working')]);
 await r.sweep();assert.equal(c.readState().sessions[sid].tasks[0].state,'needs_attention');assert.equal(m.occupiedKeys(c.readState()).size,1);
});
test('concurrent sweep and SessionEnd wait for a live state owner',async()=>{
 await setup(session());let release;const gate=new Promise(resolve=>{release=resolve;});let acquired;const ready=new Promise(resolve=>{acquired=resolve;});
 const held=c.withState(async()=>{acquired();await gate;});await ready;
 assert.equal((await r.sweep()).outcome,'already_running');const ending=m.markSessionEnd(sid);release();await held;await ending;
 assert.ok(c.readState().sessions[sid].endRequestedAt);
});
test('cross-process live lock is never stolen even when old',async()=>{
 await setup();const lock=path.join(c.DATA_DIR,'.state-lock');fs.mkdirSync(lock);fs.writeFileSync(path.join(lock,'owner.txt'),process.pid+'\n');
 fs.utimesSync(lock,new Date(0),new Date(0));
 const child=spawnSync(process.execPath,[path.join(root,'src/cli.cjs'),'sweep'],{env:process.env,encoding:'utf8',windowsHide:true});
 assert.equal(JSON.parse(child.stdout).outcome,'already_running');assert.ok(fs.existsSync(lock));fs.rmSync(lock,{recursive:true});
});
test('SessionEnd persists intent promptly while sweep owns lock',async()=>{
 await setup(session());let release,acquired;const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{acquired=resolve;});
 const held=c.withState(async()=>{acquired();await gate;});await ready;const started=Date.now();
 try{assert.equal((await m.markSessionEnd(sid)).found,true);assert.ok(Date.now()-started<2500);assert.ok(fs.existsSync(c.pendingEndPath(sid)));}
 finally{release();await held;}
 assert.ok(c.readState().sessions[sid].endRequestedAt);await m.registerSession({session_id:sid});assert.equal(c.readState().sessions[sid].endRequestedAt,null);
});
test('approval text protects a nominally idle agent',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;await setup(s,[live(w)]);
 const file=process.env.HSO_MOCK_HERDR_STATE,st=JSON.parse(fs.readFileSync(file));st[w.name+'_output']='Would you like to run the following command';fs.writeFileSync(file,JSON.stringify(st));
 await r.sweep();assert.ok(!calls().some(a=>a[1]==='prompt'));
});
test('wrapped rate-limit model dialog protects a nominally idle worker from exit',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;await setup(s,[live(w,'idle')]);
 const file=process.env.HSO_MOCK_HERDR_STATE,st=JSON.parse(fs.readFileSync(file));
 st[w.name+'_output']='Approaching\n rate limits\n Switch to\n gpt-6-luna\n Keep current model\n enter select · esc back';
 fs.writeFileSync(file,JSON.stringify(st));
 await r.sweep();assert.ok(!calls().some(a=>a[1]==='prompt'));
 assert.equal(c.readState().sessions[sid].workers.engineer.cleanupBlocker,'model_choice');
});
test('uncertain exit is never repeated; invalid roster cannot release records',async()=>{
 const s=session(),w=worker(s);s.workers.engineer=w;w.exitRequestedAt=new Date(Date.now()-60000).toISOString();await setup(s,[live(w)]);
 await r.sweep();await r.sweep();assert.ok(!calls().some(a=>a[1]==='prompt'));
 const invalid=path.join(tmp,'invalid-roster.cjs');fs.writeFileSync(invalid,'console.log(JSON.stringify({result:{}}))');process.env.HSO_MOCK_HERDR=invalid;
 try{assert.equal((await r.sweep()).herdr,'unavailable');assert.equal(m.occupiedKeys(c.readState()).size,1);}finally{online();}
});
test('cleanup log rotation is bounded and contains only structured metadata',()=>{
 const log=path.join(c.DATA_DIR,'cleanup.jsonl');fs.writeFileSync(log,'x'.repeat(262145));
 require('../src/diagnostics/cleanup-log.cjs').record({timestamp:c.ISO(),outcome:'completed',exit_code:0});
 assert.ok(fs.existsSync(log+'.1'));assert.ok(fs.statSync(log).size<1000);
});
test('dead process lock is reclaimed; malformed state fails with nonzero result',async()=>{
 await setup();
 const child=spawnSync(process.execPath,['-e',''],{windowsHide:true});
 const lock=path.join(c.DATA_DIR,'.state-lock');fs.mkdirSync(lock);fs.writeFileSync(path.join(lock,'owner.txt'),child.pid+'\n');
 assert.equal((await r.sweep()).outcome,'no_work');fs.writeFileSync(c.STATE_PATH,'invalid');
 assert.equal((await r.sweep()).exit_code,1);fs.writeFileSync(c.STATE_PATH,'{"version":4,"sessions":{}}');
});
test('partial source distribution does not advertise or allow scheduled cleanup setup',async()=>{
 const lifecycle=require('../src/setup/setup-lifecycle.cjs');
 const launcher=path.join(root,'windows','Cleanup.js');
 const adapter=path.join(root,'windows','setup-task.cjs');
 const complete=[launcher,adapter].every(file=>{try{return fs.statSync(file).isFile();}catch{return false;}});
 assert.equal(lifecycle.schedulerAvailable(),complete);
 if(!complete){
  for(const op of ['install','repair','uninstall'])
   await assert.rejects(lifecycle.run(op,['--apply']),/Scheduled cleanup integration is not included/);
 }
});
// The release checklist deliberately excludes this licensed legacy launcher.
// Preserve its behavioral tests for any future complete source distribution.
const missingLegacyLauncher=fs.existsSync(path.join(root,'windows','Cleanup.js'))?false:'Legacy WSH launcher deliberately omitted; covered by the unavailable-scheduler contract above.';
test('launcher quotes spaces, waits, hides child and propagates exit code',{skip:missingLegacyLauncher},()=>{
 let invocation,exit;const script=fs.readFileSync(path.join(root,'windows/Cleanup.js'),'utf8');
 vm.runInNewContext(script,{ActiveXObject:function(name){return name==='WScript.Shell'?{Run(...args){invocation=args;return 7;}}:{FileExists(){return true;},GetParentFolderName(){return 'C:\\path spaces';}};},WScript:{Arguments:{length:2,Item(i){return ['C:\\Node Space\\node.exe','C:\\App Space\\src\\cli.cjs'][i];}},Quit(code){exit=code;}}});
 assert.deepEqual(Array.from(invocation),['"C:\\Node Space\\node.exe" "C:\\App Space\\src\\cli.cjs" sweep',0,true]);assert.equal(exit,7);
});
for(const missing of [0,1])test('launcher reports missing '+(missing?'installation':'Node')+' without popup',{skip:missingLegacyLauncher},()=>{
 let exit,written=false;vm.runInNewContext(fs.readFileSync(path.join(root,'windows/Cleanup.js'),'utf8'),{ActiveXObject:function(name){return name==='WScript.Shell'?{ExpandEnvironmentStrings(){return tmp;}}:{FileExists(p){return !p.includes(missing?'cli':'node');},FolderExists(){return true;},OpenTextFile(){return {WriteLine(){written=true;},Close(){}};}};},WScript:{Arguments:{length:2,Item(i){return ['C:\\node.exe','C:\\src\\cli.cjs'][i];}},Quit(code){exit=code;}}});assert.equal(exit,1);assert.ok(written);
});
test('installer cannot recreate direct-node task and requires explicit approval',()=>{
 const installer=fs.readFileSync(path.join(root,'windows/Install.ps1'),'utf8'),task=fs.readFileSync(path.join(root,'windows/CleanupTask.ps1'),'utf8');
 assert.doesNotMatch(installer,/schtasks.exe \/Create/);assert.match(installer,/ApproveScheduledTask/);
 for(const term of ['IgnoreNew','Minutes 5','RunLevel Limited','Export-ScheduledTask','Rollback','WorkingDirectory','if(-not $Approved)'])assert.ok(task.includes(term));
});
