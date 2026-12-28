'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'hso-layout-cleanup-'));
const c=require('../src/common.cjs'),layout=require('../src/lifecycle/workspace-lifecycle.cjs');
const sid='workspace_cleanup_owner_1234';let panes,workspaces,agents,calls,busy;
async function setup(){
 const s={id:sid,tag:c.sessionTag(sid),status:'active',projectKey:'sample-site',workers:{},tasks:[],ceo:{role:'ceo',phase:'ready',name:'ceo-name',workspaceId:'new',paneId:'new:p1'}};
 const shell={exitShellPid:42,exitShellOutputHash:layout.outputHash('idle shell')};
 layout.remember(s,{...shell,role:'ceo',name:'ceo-name',workspaceId:'old',paneId:'old:p1',phase:'exited',cwd:'repo'});
 layout.remember(s,{...shell,role:'engineer',name:'engineer-name',workspaceId:'old',paneId:'old:p2',phase:'exited'});
 await c.withState(st=>{st.sessions={[sid]:s};});
 panes=[{pane_id:'old:p1',workspace_id:'old'},{pane_id:'old:p2',workspace_id:'old'}];workspaces=[{workspace_id:'old'},{workspace_id:'new'}];
 agents=[{name:'ceo-name',pane_id:'new:p1',workspace_id:'new'}];calls=[];busy=false;
}
const original=c.herdr;
const originalRead=c.readHerdrPane;
test.before(()=>{c.readHerdrPane=async()=> 'idle shell';c.herdr=async args=>{
 calls.push(args);
 if(args[0]==='workspace'&&args[1]==='list')return {result:{workspaces}};
 if(args[0]==='workspace'&&args[1]==='close'){workspaces=workspaces.filter(w=>w.workspace_id!==args[2]);return {result:{}};}
 if(args[0]==='agent')return {result:{agents}};
 if(args[1]==='list')return {result:{panes}};
 if(args[1]==='get')return {result:{pane:panes.find(p=>p.pane_id===args[2])}};
 return {result:{process_info:{pane_id:args[3],shell_pid:42,foreground_process_group_id:busy?99:42,foreground_processes:[{pid:42,name:'pwsh.exe'}]}}};
};});
test.after(()=>{c.herdr=original;c.readHerdrPane=originalRead;});
test('workspace title uses the project label without an ownership hash',()=>{
 assert.equal(layout.title({key:'sample-site',label:'Sample Site'}),'Sample Site | Team');
});
test('replacement closes only verified old shells and preserves history and current workspace',async()=>{
 await setup();const report=path.join(c.DATA_DIR,'report.md');fs.writeFileSync(report,'preserved evidence');
 const results=await layout.prune(sid,'new');assert.equal(results[0].state,'closed');
 assert.deepEqual(calls.filter(x=>x[1]==='close'),[['workspace','close','old']]);
 assert.equal(fs.readFileSync(report,'utf8'),'preserved evidence');assert.equal(workspaces[0].workspace_id,'new');
 assert.ok(c.readState().sessions[sid].ownedLayouts.old.closedAt);
});
for(const failure of ['extra pane','running command','agent','other owner','unknown replacement','uncertain close','changed shell','legacy shell'])test('retains layout with '+failure,async()=>{
 await setup();
 c.readHerdrPane=async()=>failure==='changed shell'?'new user command':'idle shell';
 if(failure==='legacy shell')await c.withState(st=>{delete st.sessions[sid].ownedLayouts.old.panes[0].shellOutputHash;});
 if(failure==='extra pane')panes.push({pane_id:'old:user',workspace_id:'old'});
 if(failure==='running command')busy=true;
 if(failure==='agent')agents.push({name:'user-agent',workspace_id:'old',pane_id:'old:p1'});
 if(failure==='other owner')await c.withState(st=>{st.sessions.other={id:'other',ceo:{workspaceId:'old'},workers:{}};});
 if(failure==='uncertain close')await c.withState(st=>{st.sessions[sid].ownedLayouts.old.closeRequestedAt='earlier';});
 if(failure==='unknown replacement')await assert.rejects(layout.prune(sid,'wrong'),/not ready and owned/);
 else assert.equal((await layout.prune(sid,'new'))[0].state,'retained');
 assert.ok(!calls.some(x=>x[1]==='close'));
});

test('the workspace preview lists current records without closing or changing them',async()=>{
 await setup();
 assert.deepEqual(await layout.projectSpaces('a different repo'),[]);
 const [entry]=await layout.projectSpaces();
 assert.equal(entry.workspace_id,'old');
 assert.equal(entry.safe,true);
 assert.ok(!calls.some(x=>x[1]==='close'));
 assert.equal(c.readState().sessions[sid].ownedLayouts.old.closedAt,undefined);
});

test('the workspace preview retains a space while owner approval is pending',async()=>{
 await setup();
 await c.withState(st=>{st.sessions[sid].tasks.push({id:'fixture',state:'awaiting_owner_approval'});});
 const [entry]=await layout.projectSpaces('repo');
 assert.equal(entry.safe,false);
 assert.match(entry.reason,/approvals/);
 assert.ok(!calls.some(x=>x[1]==='close'));
});


test('owner workspace cleanup preserves tasks and files and rechecks after review',async()=>{
 await setup();
 const owner=c.localOwnerId(),report=path.join(c.DATA_DIR,'owner-cleanup-report.md');
 fs.writeFileSync(report,'keep the report');
 await c.withState(state=>{
  const s=state.sessions[sid];s.ownerId=owner;
  s.tasks.push({id:'feedbeefab',state:'failed',error:'Test stopped early',reportPath:report});
 });
 const [row]=layout.ownerWorkspaceRows(c.readState(),owner);
 assert.equal(row.id,'old');
 assert.equal(row.previewAvailable,true);
 assert.deepEqual(layout.ownerWorkspaceRows(c.readState(),'not-this-owner'),[]);
 const review=await layout.previewOwnerClose(owner,'old');
 assert.deepEqual(review.workspace,row);
 assert.ok(!calls.some(x=>x[1]==='close'));
 busy=true;
 await assert.rejects(layout.closeOwnerWorkspace(owner,'old',review.proof,()=>{}),/foreground|idle|process/i);
 assert.ok(!calls.some(x=>x[1]==='close'));
 busy=false;
 const closed=await layout.closeOwnerWorkspace(owner,'old',review.proof,()=>{});
 assert.deepEqual(closed,{state:'closed',id:'old'});
 assert.equal(fs.readFileSync(report,'utf8'),'keep the report');
 const after=c.readState().sessions[sid];
 assert.equal(after.tasks[0].id,'feedbeefab');
 assert.equal(after.tasks[0].reportPath,report);
 assert.equal(workspaces[0].workspace_id,'new');
 await assert.rejects(layout.closeOwnerWorkspace(owner,'old',review.proof,()=>{}),/Refresh and review/);
 assert.deepEqual(calls.filter(x=>x[1]==='close'),[['workspace','close','old']]);
});
