'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createNativeCleanup}=require('../dashboard/native-cleanup.cjs');
function fixture(){
 const env={APPDATA:'C:\\Fixture\\AppData\\Roaming',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe',SystemRoot:'C:\\Windows'};
 const rows=[{id:'w1:p1',runtime:'opencode',shell:10,process:20,agent:true,status:'idle',revision:1},{id:'w1:p2',runtime:'codex',shell:11,process:21,agent:true,status:'done',revision:1}];
 const calls=[],closes=[],attempted=new Set();
 let stalled=false,clock=100,blocked=false,changedEndpoint=false;
 const state={sessions:{}};
 const finder={
  view:async name=>({socket:changedEndpoint?'C:\\other.sock':env.APPDATA+'\\herdr\\sessions\\'+name+'\\herdr.sock',prefix:['--session',name],row:{default:false}}),
  reviewWorkspace:async(name,id)=>({name,workspaceId:id}),applyWorkspace:async proof=>{closes.push(['workspace',proof]);return {id:proof.workspaceId,state:'closed'};},
  review:async name=>({name}),apply:async proof=>{closes.push(['session',proof]);return {name:proof.name,state:'stopped'};}
 };
 const run=async(_binary,args)=>{
  calls.push(args);assert.deepEqual(args.slice(0,2),['--session','named']);
  const cmd=args.slice(2),r=rows.find(x=>x.id===(cmd[1]==='process-info'?cmd[3]:cmd[2]));
  if(cmd[0]==='agent'&&cmd[1]==='list')return JSON.stringify({result:{agents:rows.filter(x=>x.agent).map(x=>({pane_id:x.id,workspace_id:x.id.split(':')[0],terminal_id:'t'+x.shell,name:x.runtime+'-test',agent:x.runtime,agent_status:x.status,interactive_ready:x.status!=='blocked',revision:x.revision,agent_session:{kind:'id',value:'fixture'}}))}});
  if(cmd[0]==='workspace'&&cmd[1]==='list')return JSON.stringify({result:{workspaces:[...new Set(rows.map(x=>x.id.split(':')[0]))].map(id=>({workspace_id:id,pane_count:rows.filter(x=>x.id.startsWith(id+':')).length}))}});
  if(cmd[0]==='pane'&&cmd[1]==='list')return JSON.stringify({result:{panes:rows.filter(x=>x.id.startsWith(cmd[3]+':')).map(x=>({pane_id:x.id,workspace_id:x.id.split(':')[0]}))}});
  if(cmd[0]==='pane'&&cmd[1]==='get')return JSON.stringify({result:{pane:{pane_id:r.id,workspace_id:r.id.split(':')[0],terminal_id:'t'+r.shell,cwd:'C:\\Fixture',agent:r.agent?r.runtime:null,agent_status:r.agent?r.status:'unknown',...(r.placeholder?{restore_error:r.restoreError||'Saved directory is unavailable. Restore the directory and restart this session.'}:{})}}});
  if(cmd[0]==='pane'&&cmd[1]==='process-info'&&r.placeholder)throw Object.assign(Error('native process-info failed'),{herdrErrorCode:r.errorCode===undefined?'pane_not_found':r.errorCode});
  if(cmd[0]==='pane'&&cmd[1]==='process-info')return JSON.stringify({result:{process_info:{pane_id:r.id,shell_pid:r.shell,foreground_process_group_id:r.agent?r.process:r.shell,foreground_processes:[{pid:r.agent?r.process:r.shell,name:r.agent?r.runtime+'.exe':'powershell.exe'}]}}});
  if(cmd[0]==='pane'&&cmd[1]==='read')return blocked?'Permission request':'synthetic idle screen';
  if(cmd[0]==='agent'&&['prompt','send-keys'].includes(cmd[1])){assert.ok(r.agent);assert.equal(cmd[3],r.runtime==='codex'?'/exit':'ctrl+d');if(!stalled)r.agent=false;return '{}';}
  throw Error('Unexpected '+cmd.slice(0,2).join(' '));
 };
 const stamp=async ids=>ids.map(id=>id+':'+(id<20?'powershell.exe':id===20?'opencode.exe':'codex.exe')+':1790000000000');
 const api=createNativeCleanup({env,platform:'win32',run,exists:()=>true,finder,stamp,missing:()=>!rows.some(r=>r.directoryRestored),attempted,pause:async ms=>{clock+=ms;},now:()=>clock});
 const writes=()=>calls.filter(a=>a[2]==='agent'&&['prompt','send-keys'].includes(a[3]));
 return {api,state,rows,calls,closes,writes,setBlocked:()=>{blocked=true},setStalled:()=>{stalled=true},move:()=>{changedEndpoint=true}};
}
test('review native agents is read-only and normal exit requires two verified shell observations',async()=>{
 const f=fixture(),plan=await f.api.review('native-agents','named',null,f.state);
 assert.equal(plan.agents.length,2);assert.equal(f.writes().length,0);
 const r=await f.api.apply(plan,f.state);
 assert.deepEqual(r.results,[{id:'w1:p1',state:'exited'},{id:'w1:p2',state:'exited'}]);
 assert.deepEqual(f.writes().map(a=>a.slice(2)),[['agent','send-keys','w1:p1','ctrl+d'],['agent','prompt','w1:p2','/exit']]);
 assert.equal(f.closes.length,0);
});
test('blocked, changed, or managed agents are never sent exit input',async()=>{
 const f=fixture();f.rows[0].status='working';await assert.rejects(f.api.review('native-agents','named',null,f.state),/active/);f.rows[0].status='idle';
 f.state.sessions.one={tasks:[],ceo:{name:'opencode-test',phase:'ready'}};await assert.rejects(f.api.review('native-agent','named','w1:p1',f.state),/managed/);delete f.state.sessions.one;
 const plan=await f.api.review('native-agent','named','w1:p1',f.state);f.rows[0].revision++;await assert.rejects(f.api.apply(plan,f.state),/changed/);
 const g=fixture();g.setBlocked();await assert.rejects(g.api.review('native-agent','named','w1:p1',g.state),/owner inspection/);assert.equal(f.writes().length+g.writes().length,0);
});
test('unverified exit sends only once, never touches the next agent or stops the session',async()=>{
 const f=fixture(),plan=await f.api.review('native-session','named',null,f.state);f.setStalled();const r=await f.api.apply(plan,f.state);
 assert.equal(r.results[0].state,'unverified');assert.equal(f.writes().length,1);assert.equal(f.closes.length,0);
 const retry=await f.api.apply(plan,f.state);assert.equal(retry.results[0].state,'retained');assert.equal(f.writes().length,1);
});
test('composed native close uses an exact workspace and session only after verified exits',async()=>{
 for(const [kind,target,op] of [['native-workspace','w1','workspace'],['native-session',null,'session']]){
  const f=fixture(),plan=await f.api.review(kind,'named',target,f.state);
  const r=await f.api.apply(plan,f.state);assert.equal(f.writes().length,2);
  assert.equal(f.closes.length,1);assert.equal(f.closes[0][0],op);assert.equal(r.results.length,3);
 }
});
test('changed endpoint and pending managed tasks fail closed before sending input',async()=>{
 const f=fixture(),plan=await f.api.review('native-agent','named','w1:p1',f.state);f.move();await assert.rejects(f.api.apply(plan,f.state),/changed/);assert.equal(f.writes().length,0);
 const g=fixture();g.state.sessions.one={tasks:[{state:'running'}]};await assert.rejects(g.api.review('native-agent','named','w1:p1',g.state),/Pending/);assert.equal(g.writes().length,0);
});

test('bulk native close reviews exact scoped targets, reports blocked targets, and applies only approved plans',async()=>{
 const f=fixture();
 const targets=[{name:'named',target:'w1'},{name:'named',target:'w2'}];
 const result=await f.api.reviewWorkspaces(targets,f.state);
 assert.equal(result.eligible.length,1);assert.equal(result.blocked[0].id,'named / w2');assert.equal(f.writes().length,0);
 await assert.rejects(f.api.reviewWorkspaces([targets[0],targets[0]],f.state),/Duplicate/);
 await assert.rejects(f.api.reviewWorkspaces([{name:'named',target:'../w1'}],f.state),/Choose/);
 const applied=await f.api.applyWorkspaces(result.eligible,f.state);
 assert.equal(f.closes.length,1);assert.equal(applied.results.at(-1).id,'named / w1');assert.equal(applied.results.at(-1).state,'closed');
});
test('bulk native apply retains a changed endpoint and sends no exit or close',async()=>{
 const f=fixture(),result=await f.api.reviewWorkspaces([{name:'named',target:'w1'}],f.state);
 f.move();const applied=await f.api.applyWorkspaces(result.eligible,f.state);
 assert.equal(applied.results[0].state,'retained');assert.equal(f.writes().length+f.closes.length,0);
});
test('native workspace review can include an exact missing-directory restore placeholder and a verified idle shell',async()=>{
 const f=fixture();f.rows.forEach(r=>r.agent=false);f.rows[0].placeholder=true;
 const plan=await f.api.review('native-workspace','named','w1',f.state);assert.equal(plan.layout[0].placeholder,true);
 const r=await f.api.apply(plan,f.state);assert.equal(r.results.at(-1).state,'closed');assert.equal(f.writes().length,0);
});
for(const change of ['directoryRestored','errorCode','restoreError','agent'])test('native placeholder refuses '+change+' change',async()=>{
 const f=fixture();f.rows.forEach(r=>r.agent=false);f.rows[0].placeholder=true;
 const plan=await f.api.review('native-workspace','named','w1',f.state);
 f.rows[0][change]=change==='directoryRestored'||change==='agent'?true:'other';
 await assert.rejects(f.api.apply(plan,f.state));assert.equal(f.writes().length+f.closes.length,0);
});

test('workspace-scoped agent review exits only selected agents, retaining workspace and session until a separate fresh review',async()=>{
 const f=fixture();
 f.rows.push({id:'w2:p1',runtime:'codex',shell:12,process:22,agent:true,status:'idle',revision:1});
 const p=await f.api.review('native-workspace-agents','named','w1',f.state);
 assert.deepEqual(p.agents.map(x=>x.id),['w1:p1','w1:p2']);assert.equal(f.writes().length,0);
 const done=await f.api.apply(p,f.state);
 assert.deepEqual(done.results,[{id:'w1:p1',state:'exited'},{id:'w1:p2',state:'exited'}]);
 assert.equal(f.closes.length,0);assert.equal(f.rows[2].agent,true);
 const close=await f.api.review('native-workspace','named','w1',f.state);
 assert.equal(close.agents.length,0);
 assert.equal((await f.api.apply(close,f.state)).results.at(-1).state,'closed');
 assert.equal(f.closes.length,1);assert.equal(f.rows[2].agent,true);assert.equal(f.writes().length,2);
});
test('workspace-scoped stop fails closed if a selected agent changes, is busy or scope changes',async()=>{
 const f=fixture(),p=await f.api.review('native-workspace-agents','named','w1',f.state);
 f.rows[0].status='working';await assert.rejects(f.api.apply(p,f.state),/active/);
 assert.equal(f.writes().length+f.closes.length,0);
 await assert.rejects(f.api.review('native-workspace-agents','named','w222',f.state),/No matching/);
 const g=fixture(),q=await g.api.review('native-workspace-agents','named','w1',g.state);
 g.rows[0].revision++;await assert.rejects(g.api.apply(q,g.state),/changed/);
 assert.equal(g.writes().length+g.closes.length,0);
});

test('unresolved runner fences block native cleanup review and invalidate an existing review',async t=>{
 const c=require('../src/common.cjs');t.mock.method(c,'runnerActive',()=>false);
 const f=fixture(),fence={id:'bb'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 const plan=await f.api.review('native-session','named',null,f.state);
 f.state.sessions.one={tasks:[],runnerPid:72,runnerLaunch:fence};
 await assert.rejects(f.api.review('native-session','named',null,f.state),/pending managed work/i);
 await assert.rejects(f.api.apply(plan,f.state),/pending managed work/i);
 assert.equal(f.writes().length,0);assert.equal(f.closes.length,0);
});
