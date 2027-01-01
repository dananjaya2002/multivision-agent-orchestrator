'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'hso-legacy-cleanup-'));
const c=require('../src/common.cjs'),cleanup=require('../src/lifecycle/legacy-workspace-cleanup.cjs');
const sid='legacy_cleanup_owner_12345',tag=c.sessionTag(sid),cwd=process.env.HSO_DATA_DIR;
let workspaces,panes,agents,output,busy,calls;
async function setup(){
 await c.withState(st=>{st.sessions={[sid]:{id:sid,tag,status:'ending',endRequestedAt:'now',tasks:[],workers:{},ceo:{cwd,workspaceId:'old',paneId:'old:p1',phase:'ready'}}};});
 // WorkspaceInfo has no cwd; launch directories live on PaneInfo.
 workspaces=[{workspace_id:'old',label:`HSO ${tag}`},{workspace_id:'personal',label:'Personal'}];
 panes=[{pane_id:'old:p1',workspace_id:'old',cwd}];agents=[];output='idle shell';busy=false;calls=[];
}
const original=c.herdr,originalRead=c.readHerdrPane;
test.before(()=>{c.readHerdrPane=async()=>output;c.herdr=async args=>{
 calls.push(args);
 if(args[0]==='workspace'&&args[1]==='list')return {result:{workspaces}};
 if(args[0]==='workspace'&&args[1]==='close'){workspaces=workspaces.filter(w=>w.workspace_id!==args[2]);return {result:{}};}
 if(args[0]==='agent')return {result:{agents}};
 if(args[1]==='list')return {result:{panes}};
 if(args[1]==='get')return {result:{pane:panes.find(p=>p.pane_id===args[2])}};
 return {result:{process_info:{pane_id:args[3],shell_pid:42,foreground_process_group_id:busy?99:42,foreground_processes:[{pid:42,name:'pwsh.exe'}]}}};
};});
test.after(()=>{c.herdr=original;c.readHerdrPane=originalRead;});
test('legacy plan is read-only, ignores personal spaces and requires owner confirmation',async()=>{
 await setup();const plan=await cleanup.plan();assert.equal(plan.candidates.length,1);
 assert.ok(!calls.some(x=>x[1]==='close'));await assert.rejects(cleanup.close(plan,false),/confirmation/);
 const report=path.join(c.DATA_DIR,'evidence.md');fs.writeFileSync(report,'saved evidence');
 assert.equal((await cleanup.close(plan,true))[0].state,'closed');
 assert.deepEqual(workspaces.map(w=>w.workspace_id),['personal']);assert.equal(fs.readFileSync(report,'utf8'),'saved evidence');
});
for(const kind of ['agent','running command','active owner','wrong directory','missing pane directory'])test('legacy plan preserves '+kind,async()=>{
 await setup();
 if(kind==='agent')agents.push({name:'unnamed',pane_id:'old:p1',workspace_id:'old'});
 if(kind==='running command')busy=true;
 if(kind==='active owner')await c.withState(st=>{st.sessions[sid].endRequestedAt=null;});
 if(kind==='wrong directory')panes[0].cwd=path.join(cwd,'other');
 if(kind==='missing pane directory')delete panes[0].cwd;
 const plan=await cleanup.plan();assert.equal(plan.candidates.length,0);assert.equal(plan.blocked.length,1);
 assert.ok(!calls.some(x=>x[1]==='close'));
});
test('owner-approved worktree panes can accompany the original project pane',async()=>{
 await setup();const worktree=path.join(cwd,'isolated');
 await c.withState(st=>{st.sessions[sid].tasks=[{state:'incomplete',approvedAt:'approved',worktreePath:worktree}];});
 panes.push({pane_id:'old:p2',workspace_id:'old',cwd:worktree});
 const plan=await cleanup.plan();assert.equal(plan.candidates.length,1);assert.equal(plan.candidates[0].panes.length,2);
});
test('legacy cleanup rechecks activity and output after owner review',async()=>{
 await setup();const plan=await cleanup.plan();output='new user command';
 assert.equal((await cleanup.close(plan,true))[0].state,'retained_or_unverified');assert.ok(!calls.some(x=>x[1]==='close'));
});
test('legacy cleanup refuses conflicting owner references',async()=>{
 await setup();await c.withState(st=>{st.sessions.other={id:'another_owner',ceo:{workspaceId:'old'},workers:{}};});
 const plan=await cleanup.plan();assert.equal(plan.candidates.length,0);assert.match(plan.blocked[0].reason,/another owner/);
});
test('owner CLI refuses piped cleanup before making a live Herdr request',()=>{
 const result=cp.spawnSync(process.execPath,[path.join(__dirname,'..','src','cli.cjs'),'cleanup-spaces'],{env:{...process.env,HERDR_ENV:''},encoding:'utf8',input:'CLOSE old\n',windowsHide:true});
 assert.equal(result.status,1);assert.match(result.stderr,/reviewed interactively/);
});

test('unresolved runner fence excludes an otherwise eligible legacy workspace',async t=>{
 await setup();t.mock.method(c,'runnerActive',()=>false);
 const plan=await cleanup.plan();assert.equal(plan.candidates.length,1);
 await c.withState(st=>{const s=st.sessions[sid];s.runnerPid=72;s.runnerLaunch={id:'dd'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};});
 const blocked=await cleanup.plan();assert.equal(blocked.candidates.length,0);assert.equal(blocked.blocked.length,1);
 assert.equal((await cleanup.close(plan,true))[0].state,'retained_or_unverified');assert.ok(!calls.some(x=>x[1]==='close'));
});
