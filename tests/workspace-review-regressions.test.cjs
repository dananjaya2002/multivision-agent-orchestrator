'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const c=require('../src/common.cjs'),layout=require('../src/lifecycle/workspace-lifecycle.cjs');
const owner='workspace-owner',sid='workspace-regression-session',id='w12',paneId=id+':p1';
const restoreError='Saved directory is unavailable. Restore the directory and restart this session.';
function fixture(t,{absent=false,placeholder=false,state='needs_review'}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-workspace-review-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const cwd=placeholder?path.join(root,'removed-project'):root;
 const original={paneId,name:'owner-agent',shellPid:11,shellOutputHash:'history',terminalId:'old'};
 const task={id:'workspace-task',state,reportPath:'saved/report.md'},ownerLayout={ownerId:sid,workspaceId:id,cwd,panes:[original]};
 const session={id:sid,tag:c.sessionTag(sid),ownerId:owner,status:'closed',endRequestedAt:'prior',projectKey:'test',tasks:[task],ceo:{phase:'exited',workspaceId:id,paneId,cwd},workers:{},ownedLayouts:{[id]:ownerLayout}};
 const f={state:{sessions:{[sid]:session}},session,task,ownerLayout,original,root,cwd,open:!absent,placeholder,restoreError,agentStatus:'unknown',nativeCode:'pane_not_found',terminal:'restored',processId:33,closeCalls:0,agents:[],duplicate:false,extra:false};
 t.mock.method(c,'readState',()=>f.state); t.mock.method(c,'withState',fn=>fn(f.state));
 t.mock.method(c,'readHerdrPane',async()=>{assert.equal(f.placeholder,false,'placeholder has no live terminal output');return 'idle shell';});
 t.mock.method(c,'herdr',async args=>{
  if(args[0]==='workspace'){
   if(args[1]==='close'){assert.equal(args[2],id);f.closeCalls++;f.open=false;return {result:{}};}
   return {result:{workspaces:f.open?[{workspace_id:id},...(f.duplicate?[{workspace_id:id}]:[])]:[]}};
  }
  if(args[0]==='agent')return {result:{agents:f.agents}};
  const pane={pane_id:paneId,workspace_id:id,terminal_id:f.terminal,cwd:f.cwd,agent_status:f.agentStatus,...(f.placeholder?{restore_error:f.restoreError}:{})};
  if(args[1]==='list')return {result:{panes:[pane,...(f.extra?[{pane_id:id+':p2',workspace_id:id}]:[])]}};
  if(args[1]==='get')return {result:{pane}};
  if(f.placeholder)throw Object.assign(Error('native process-info failure'),{herdrErrorCode:f.nativeCode});
  return {result:{process_info:{pane_id:paneId,shell_pid:f.processId,foreground_process_group_id:f.processId,foreground_processes:[{pid:f.processId,name:'pwsh.exe'}]}}};
 });
 return f;
}
test('verified absent historical layout is archived without a native close and keeps its report and exit evidence',async t=>{
 const f=fixture(t,{absent:true});const before=structuredClone(f.task),original=structuredClone(f.original);
 f.ownerLayout.closeRequestedAt='old uncertain request';
 const review=await layout.previewOwnerClose(owner,id);
 assert.equal(review.workspace.action,'archive already closed');assert.equal(f.ownerLayout.closedAt,undefined);
 assert.deepEqual(await layout.closeOwnerWorkspace(owner,id,review.proof,()=>{}),{state:'closed',id,alreadyAbsent:true});
 assert.equal(f.closeCalls,0);assert.deepEqual(f.task,before);assert.deepEqual(f.original,original);assert.ok(f.ownerLayout.closedAt);
 assert.equal(f.ownerLayout.ownerReviewedCurrentTopology.kind,'already-absent');
 assert.equal(layout.ownerWorkspaceRows(f.state,owner).length,0);
});
for(const transition of ['reappeared','foreign-agent','duplicate','active-lifecycle','running'])test('absent proof is invalid if '+transition,async t=>{
 const f=fixture(t,{absent:true});const review=await layout.previewOwnerClose(owner,id);
 if(transition==='reappeared')f.open=true;
 if(transition==='foreign-agent')f.agents=[{workspace_id:id,pane_id:paneId}];
 if(transition==='duplicate'){f.open=true;f.duplicate=true;}
 if(transition==='active-lifecycle')f.task.lifecycleRequest={action:'release'};
 if(transition==='running')f.session.runnerPid=-1;
 await assert.rejects(layout.closeOwnerWorkspace(owner,id,review.proof,()=>{}));
 assert.equal(f.closeCalls,0);assert.equal(f.ownerLayout.closedAt,undefined);
});
test('legacy needs_review terminal report can close an exact idle historical workspace but remains pending human report review',async t=>{
 const f=fixture(t),before=structuredClone(f.task),original=structuredClone(f.original);
 const review=await layout.previewOwnerClose(owner,id);
 assert.equal((await layout.closeOwnerWorkspace(owner,id,review.proof,()=>{})).state,'closed');
 assert.equal(f.closeCalls,1);assert.deepEqual(f.task,before);assert.deepEqual(f.original,original);
});
test('known Herdr restore placeholder may be closed after two matching proofs and explicit owner review',async t=>{
 const f=fixture(t,{placeholder:true});const before=structuredClone(f.original),task=structuredClone(f.task);
 const review=await layout.previewOwnerClose(owner,id);assert.equal(review.workspace.action,'close restored placeholder');assert.equal(f.closeCalls,0);
 assert.equal((await layout.closeOwnerWorkspace(owner,id,review.proof,()=>{})).state,'closed');assert.equal(f.closeCalls,1);
 assert.deepEqual(f.original,before);assert.deepEqual(f.task,task);
});
for(const change of ['directory-restored','untrusted-restore-error','generic-process-error','active-agent','extra-pane','changed-terminal','changed-project','unknown-agent-status'])test('restore placeholder retained on '+change,async t=>{
 const f=fixture(t,{placeholder:true});const review=await layout.previewOwnerClose(owner,id);
 if(change==='directory-restored')fs.mkdirSync(f.cwd);
 if(change==='untrusted-restore-error')f.restoreError='different restore problem';
 if(change==='generic-process-error')f.nativeCode=undefined;
 if(change==='active-agent')f.agents=[{workspace_id:id,pane_id:paneId,name:'fresh'}];
 if(change==='extra-pane')f.extra=true;
 if(change==='changed-terminal')f.terminal='reused';
 if(change==='changed-project')f.cwd=path.join(f.root,'unrelated');
 if(change==='unknown-agent-status')f.agentStatus='idle';
 await assert.rejects(layout.closeOwnerWorkspace(owner,id,review.proof,()=>{}));
 assert.equal(f.closeCalls,0);assert.equal(f.ownerLayout.closedAt,undefined);
});
test('relocated historical workspace requires individual review and exact new terminal and shell stamps', {skip:process.platform!=='win32'}, async t=>{
 const f=fixture(t),second=id+':p2';
 f.ownerLayout.panes.push({paneId:second,name:'old-second'});
 const oldH=f.session.tasks.map(t=>structuredClone(t)),oldLayout=structuredClone(f.ownerLayout.panes);
 const relocated=path.join(f.root,'another-folder');fs.mkdirSync(relocated);
 let current=relocated,terminal='current-2',busy=false,stamp='33:1790000000000|34:1790000000001',closed=false;
 t.mock.method(c,'runCommand',async(_exe,_args,opts)=>{assert.equal(opts.env.MV_REVIEW_IDLE_SHELLS,'33,34');return busy?'busy':stamp;});
 const getPane=p=>({pane_id:p,workspace_id:id,terminal_id:p===paneId?'current-1':terminal,cwd:p===paneId?f.root:current,agent_status:'unknown'});
 t.mock.method(c,'herdr',async args=>{
  if(args[0]==='workspace'){if(args[1]==='close'){closed=true;return {result:{}};}return {result:{workspaces:closed?[]:[{workspace_id:id}]}};}
  if(args[0]==='agent')return {result:{agents:[]}};
  if(args[1]==='list')return {result:{panes:[getPane(paneId),getPane(second)]}};
  if(args[1]==='get')return {result:{pane:getPane(args[2])}};
  const pid=args[3]===paneId?33:34;
  return {result:{process_info:{pane_id:args[3],shell_pid:pid,foreground_process_group_id:pid,foreground_processes:[{pid,name:'pwsh.exe'}]}}};
 });
 const bulk=await layout.previewBulkClose(owner,[id,'wunknown']);assert.equal(bulk.eligible.length,0);
 const single=await layout.previewBulkClose(owner,[id]);assert.equal(single.eligible.length,1);assert.match(single.eligible[0].workspace.action,/directory changed/);assert.ok(single.eligible[0].workspace.action.includes(relocated));
 for(const change of ['busy','stamp','terminal','directory']){
  if(change==='busy')busy=true;if(change==='stamp')stamp='33:1790000000000|34:1790000000002';if(change==='terminal')terminal='replaced';if(change==='directory')current=path.join(f.root,'different');
  assert.equal((await layout.closeBulk(owner,single.eligible,()=>{}))[0].state,'retained');assert.equal(closed,false);
  busy=false;stamp='33:1790000000000|34:1790000000001';terminal='current-2';current=relocated;
 }
 assert.equal((await layout.closeBulk(owner,single.eligible,()=>{}))[0].state,'closed');assert.equal(closed,true);
 assert.deepEqual(f.session.tasks,oldH);assert.deepEqual(f.ownerLayout.panes,oldLayout);
});

test('anchored historical pane drift requires individual idle review and revalidation', {skip:process.platform!=='win32'},async t=>{
 const f=fixture(t),old=structuredClone(f.ownerLayout.panes),oldTask=structuredClone(f.task),ids=[paneId,id+':p2',id+':p3'];
 let anchor='old',busy=false,stamp='33:1790000000000|34:1790000000001|35:1790000000002',closed=false;
 t.mock.method(c,'runCommand',async()=>busy?'busy':stamp);
 const pane=p=>({pane_id:p,workspace_id:id,terminal_id:p===paneId?anchor:'new-'+p,cwd:f.root,agent_status:'unknown'});
 t.mock.method(c,'herdr',async args=>{
  if(args[0]==='workspace'){if(args[1]==='close'){closed=true;return {result:{}};}return {result:{workspaces:closed?[]:[{workspace_id:id,pane_count:ids.length}]}};}
  if(args[0]==='agent')return {result:{agents:f.agents}};
  if(args[1]==='list')return {result:{panes:ids.map(pane)}};
  if(args[1]==='get')return {result:{pane:pane(args[2])}};
  const pid=33+ids.indexOf(args[3]);return {result:{process_info:{pane_id:args[3],shell_pid:pid,foreground_process_group_id:pid,foreground_processes:[{pid,name:busy?'codex.exe':'pwsh.exe'}]}}};
 });
 let bulk=await layout.previewBulkClose(owner,[id,'unknown']);assert.equal(bulk.eligible.length,0);
 let single=await layout.previewBulkClose(owner,[id]);assert.equal(single.eligible.length,1);
 busy=true;assert.equal((await layout.closeBulk(owner,single.eligible,()=>{}))[0].state,'retained');assert.equal(closed,false);busy=false;
 anchor='replaced';assert.equal((await layout.closeBulk(owner,single.eligible,()=>{}))[0].state,'retained');assert.equal(closed,false);anchor='old';
 stamp='33:1790000000000|34:1790000000001|35:1790000000003';assert.equal((await layout.closeBulk(owner,single.eligible,()=>{}))[0].state,'retained');assert.equal(closed,false);stamp='33:1790000000000|34:1790000000001|35:1790000000002';
 f.agents=[{workspace_id:id,pane_id:ids[2]}];assert.equal((await layout.closeBulk(owner,single.eligible,()=>{}))[0].state,'retained');f.agents=[];
 assert.equal((await layout.closeBulk(owner,single.eligible,()=>{}))[0].state,'closed');assert.equal(closed,true);
 assert.deepEqual(f.ownerLayout.panes,old);assert.deepEqual(f.task,oldTask);
});

test('regenerated terminal pins require individual review with owned current shell stamps', {skip:process.platform!=='win32'},async t=>{
 const f=fixture(t);f.ownerLayout.retiredAt='ended';
 let stamp='33:1790000000000',busy=false;
 t.mock.method(c,'runCommand',async(_exe,_args,opts)=>{assert.equal(opts.env.MV_REVIEW_IDLE_SHELLS,'33');return busy?'busy':stamp;});
 const bulk=await layout.previewBulkClose(owner,[id,'unknown']);assert.equal(bulk.eligible.length,0);
 const individual=await layout.previewBulkClose(owner,[id]);assert.equal(individual.eligible.length,1);assert.equal(individual.eligible[0].allowRelocated,true);
 busy=true;assert.equal((await layout.closeBulk(owner,individual.eligible,()=>{}))[0].state,'retained');assert.equal(f.closeCalls,0);busy=false;
 stamp='33:1790000000001';assert.equal((await layout.closeBulk(owner,individual.eligible,()=>{}))[0].state,'retained');assert.equal(f.closeCalls,0);stamp='33:1790000000000';
 f.terminal='changed-again';assert.equal((await layout.closeBulk(owner,individual.eligible,()=>{}))[0].state,'retained');assert.equal(f.closeCalls,0);f.terminal='restored';
 assert.equal((await layout.closeBulk(owner,individual.eligible,()=>{}))[0].state,'closed');assert.equal(f.closeCalls,1);assert.equal(f.original.terminalId,'old');
});

test('new unresolved runner fence invalidates an already reviewed historical workspace close',async t=>{
 const f=fixture(t,{absent:true}),review=await layout.previewOwnerClose(owner,id);t.mock.method(c,'runnerActive',()=>false);
 f.session.runnerPid=72;f.session.runnerLaunch={id:'ab'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 await assert.rejects(layout.closeOwnerWorkspace(owner,id,review.proof,()=>{}));
 assert.equal(f.closeCalls,0);assert.equal(f.ownerLayout.closedAt,undefined);
});
