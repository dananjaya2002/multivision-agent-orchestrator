'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createSessionFinder}=require('../dashboard/herdr-sessions.cjs');
const name='named-idle',id='w1:p1',root='C:\\Users\\Fixture\\AppData\\Roaming\\herdr';
function fixture(){
 const env={APPDATA:'C:\\Users\\Fixture\\AppData\\Roaming',SystemRoot:'C:\\Windows',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe'};
 const f={running:true,agents:[],workspaces:[{workspace_id:'w1',pane_count:1}],shell:100,terminal:'term1',history:'idle history',cwd:'C:\\Fixture',agentStatus:'unknown',restoreError:null,foreground:100,foregroundName:'pwsh.exe',stamp:'1000:1790000000000|100:1790000000001',dir:root+'\\sessions\\'+name,stop:0,extra:false};
 const run=async(_bin,args,opt)=>{
  if(args.includes('-EncodedCommand')){assert.equal(opt.env.MV_IDLE_SHELLS,f.placeholder?'':String(f.shell));assert.equal(opt.env.MV_HERDR_NAME,name);return f.stamp;}
  const socket=f.dir+'\\herdr.sock';
  if(args.join(' ')==='session list --json')return JSON.stringify({sessions:[{name,running:f.running,default:false,socket_path:socket,session_dir:f.dir}]});
  assert.deepEqual(args.slice(0,2),['--session',name]);
  const command=args.slice(2).join(' ');
  if(command==='status server --json'){
   if(f.stop&&f.delay>0){f.delay--;throw Error('endpoint closing');}
   return JSON.stringify({running:f.running,compatible:true,endpoint_compatible:true,socket});
  }
  if(command==='workspace list')return JSON.stringify({result:{workspaces:f.workspaces}});
  if(command==='agent list')return JSON.stringify({result:{agents:f.agents}});
  const pane={pane_id:id,workspace_id:'w1',terminal_id:f.terminal,cwd:f.cwd,tab_id:'t1',agent_status:f.agentStatus,restore_error:f.restoreError};
  if(command==='pane list --workspace w1')return JSON.stringify({result:{panes:[pane,...(f.extra?[{...pane,pane_id:'w1:p2'}]:[])]}});
  if(command==='pane get '+id)return JSON.stringify({result:{pane}});
  if(command==='pane process-info --pane '+id&&f.placeholder)throw Object.assign(Error('process-info failed'),{herdrErrorCode:f.errorCode===undefined?'pane_not_found':f.errorCode});
  if(command==='pane process-info --pane '+id)return JSON.stringify({result:{process_info:{pane_id:id,shell_pid:f.shell,foreground_process_group_id:f.foreground,foreground_processes:[{pid:f.foreground,name:f.foregroundName}]}}});
  if(command.startsWith('pane read '+id))return f.history;
  if(command==='workspace close w1'){f.workspaces=[];f.closed=true;return '';}
  assert.equal(command,'server stop');f.stop++;f.running=false;return '';
 };
 return {f,api:createSessionFinder({env,platform:'win32',run,exists:()=>true,missing:()=>!f.directoryRestored,sleep:async()=>{}}),state:{sessions:{}}};
}
test('native stop review binds a whole named session of verified idle shells; save layout and stop only confirmed endpoint',async()=>{
 const {f,api,state}=fixture(),review=await api.review(name,state);assert.equal(f.stop,0);assert.equal(review.workspaceCount,1);assert.equal(review.idlePanes.length,1);
 assert.deepEqual(await api.apply(review,state),{name,state:'stopped'});assert.equal(f.stop,1);
});
for(const change of ['new-agent','workspaces-reused','changed-terminal','changed-directory','changed-output','changed-socket','shell-busy','shell-reused','foreground-job','restored-pane','extra-pane','new-client','lifecycle-pending'])test('native stop refuses '+change+' after review',async()=>{
 const {f,api,state}=fixture();const review=await api.review(name,state);
 if(change==='new-agent')f.agents=[{pane_id:id,agent_status:'idle'}];
 if(change==='workspaces-reused')f.workspaces=[{workspace_id:'other',pane_count:1}];
 if(change==='changed-terminal')f.terminal='term2';
 if(change==='changed-directory')f.cwd='C:\\Other';
 if(change==='changed-output')f.history='new output';
 if(change==='changed-socket')f.dir=root+'\\sessions\\other';
 if(change==='shell-busy')f.stamp='shell-busy';
 if(change==='shell-reused')f.stamp='1000:1790000000000|100:1790000000002';
 if(change==='foreground-job'){f.foreground=101;f.foregroundName='codex.exe';}
 if(change==='restored-pane')f.restoreError='restore failure';
 if(change==='extra-pane')f.extra=true;
 if(change==='new-client')f.stamp='client';
 if(change==='lifecycle-pending')state.sessions.a={tasks:[{state:'reported',lifecycleRequest:{action:'release'}}]};
 await assert.rejects(api.apply(review,state));assert.equal(f.stop,0);
});
test('existing registered native agents have explicit safe manual exit guidance and no stop',async()=>{
 const {f,api,state}=fixture();f.agents=[{pane_id:id,agent_status:'idle'}];await assert.rejects(api.review(name,state),/1 registered agent\(s\).*w1:p1/);assert.equal(f.stop,0);
});
test('session finder independently verifies the exact restore placeholder before closing a workspace',async()=>{
 const {f,api,state}=fixture();f.placeholder=true;f.restoreError='Saved directory is unavailable. Restore the directory and restart this session.';f.stamp='1000:1790000000000';
 const proof=await api.reviewWorkspace(name,'w1',state);assert.equal(proof.idlePanes[0][5],null);
 f.directoryRestored=true;await assert.rejects(api.applyWorkspace(proof,state));assert.equal(f.closed,undefined);
 f.directoryRestored=false;assert.equal((await api.applyWorkspace(proof,state)).state,'closed');assert.equal(f.closed,true);
});

test('shutdown waits for delayed endpoint confirmation without sending another stop',async()=>{
 const {f,api,state}=fixture();f.delay=3;
 const proof=await api.review(name,state);
 assert.deepEqual(await api.apply(proof,state),{name,state:'stopped'});assert.equal(f.stop,1);
});
test('shutdown remains unverified if all bounded probes fail',async()=>{
 const {f,api,state}=fixture();f.delay=20;
 const proof=await api.review(name,state);
 assert.deepEqual(await api.apply(proof,state),{name,state:'unverified'});assert.equal(f.stop,1);
});
