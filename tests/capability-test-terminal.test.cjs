'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const mod=require('../src/setup/capability-test-terminal.cjs');
const socket='C:\\Owner\\Herdr\\sessions\\capability\\herdr.sock';
const directory="C:\\Owner\\MultiVision's capability fixture",terminal='C:\\Owner\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe';
const trust='Do you trust the contents of this directory?\n1. Yes, I trust this folder\n2. No, exit';
const approval='Would you like to run the following command?\nYes, proceed\nNo, and tell Codex what to do';
function fixture(){
 const identity={path:directory,device:'1',inode:'2'},ownerId='owner',sessionId='owner-synthetic-session',taskId='0123456789';
 const tabId='tab-1',workspaceId='wA',paneId='wA:p2',terminalId='native-terminal-1';
 const task={id:taskId,ownerId,state:'awaiting_report',projectIdentity:identity,checkoutIdentity:identity};
 const worker={name:'hso-test-ceo',role:'ceo',harness:'codex',phase:'ready',cwd:directory,tabId,paneId,workspaceId,
  allocationTerminalId:terminalId,checkoutIdentity:identity,projectIdentity:identity,brokerMcp:{taskId}};
 const session={id:sessionId,tag:'abc123def0',ownerId,status:'active',projectIdentity:identity,tasks:[task],ceo:worker};
 const binding={ownerId,sessionId,taskId,role:'ceo',workspaceId,tabId,paneId,terminalId,workspaceIdentity:identity,endpoint:socket};
 const state={sessions:{[sessionId]:session}};
 const pane={workspace_id:workspaceId,tab_id:tabId,pane_id:paneId,terminal_id:terminalId,cwd:directory,agent_status:'blocked'};
 const roster=[{...pane,agent:'codex',name:worker.name}];
 const info={roster,pane,current:pane,list:[pane],screen:trust,planSocket:socket,window:'match',process:null};
 const calls=[];
 const plan={session:{socket,binary:'C:\\Reviewed\\herdr.exe'},env:{HERDR_SOCKET_PATH:socket}};
 const deps={owner:()=>ownerId,sessionTag:()=>session.tag,
  projects:{equal:(a,b)=>a===b,assertDirectory:(a,b)=>assert.ok(a===identity&&b===directory)},
  assertAgent:(r,a)=>assert.ok(r===worker&&a.name===r.name&&a.agent==='codex'),
  prepare:async({env})=>{assert.deepEqual(env,{HERDR_SOCKET_PATH:socket});return {...plan,session:{...plan.session,socket:info.planSocket}};},
  run:async(bin,args,{env})=>{
   assert.equal(bin,plan.session.binary);assert.equal(env.HERDR_SOCKET_PATH,socket);
   calls.push(args);const key=args.slice(0,2).join(' ');
   const replies={'workspace list':{workspaces:[{workspace_id:workspaceId}]},'pane get':{pane:info.pane},
    'agent list':{agents:info.roster},'pane list':{panes:info.list},'pane current':{pane:info.current},
    'pane process-info':{process_info:info.process},'workspace focus':{},'tab focus':{}};
   if(key==='pane read')return info.screen;
   assert.ok(Object.hasOwn(replies,key));return JSON.stringify({result:replies[key]});
  },
  focus:async(plan,{inspect})=>{calls.push(['window',inspect?'inspect':'focus']);return inspect?info.window:'focused';},
  env:{HERDR_SESSION:'ordinary-session',HERDR_PANE_ID:'unrelated-pane'}};
 return {context:{binding,state},worker,session,task,roster,info,calls,deps};
}
test('only a native question with its actual choices is classified, not tool-looking prose or updates',()=>{
 assert.equal(mod.nativePrompt(trust),'native_trust');assert.equal(mod.nativePrompt(approval),'native_approval');
 assert.equal(mod.nativePrompt('Do you trust the contents of this directory?\nTrust and continue\nExit without trusting'),'native_trust');
 assert.equal(mod.nativePrompt('Windows sandbox setup\nSet up elevated sandbox\nGo back'),'native_setup');
 assert.equal(mod.nativePrompt('Trust this folder?\n› 1. Trust and continue\n  2. Quit'),'native_trust');
 assert.equal(mod.nativePrompt('Set up the Codex agent sandbox\n› 1. Set up default sandbox\n  2. Use non-admin sandbox\n  3. Quit'),'native_setup');
 assert.equal(mod.nativePrompt('Trust this folder? That is just text. Quit soon.\nTrust and continue'),null);
 assert.equal(mod.nativePrompt('Trust and continue\nExit without trusting'),null);
 assert.equal(mod.nativePrompt('Trust this folder?\nTrust and continue'),null);
 assert.equal(mod.nativePrompt('Windows sandbox setup\nGo back'),null);
 for(const value of ['I heard a Trust this folder? prompt earlier', 'Would you like to run the following command? No further action','Update available!','Permission required, no choices','trust this folder? Yes, proceed'])assert.equal(mod.nativePrompt(value),null);
});
test('owned native prompt opens only the exact verified existing pane; status never focuses it',async()=>{
 const f=fixture();
 assert.deepEqual(await mod.status(f.context,f.deps),{state:'waiting_for_owner',kind:'native_trust',
  reason:'The native runtime is asking you to review folder trust in its existing test terminal.',canOpenTerminal:true});
 assert.equal(f.calls.some(x=>x.includes('focus')),false);
 assert.equal((await mod.openTerminal(f.context,f.deps)).opened,true);
 assert.deepEqual(f.calls.filter(x=>x.includes('focus')),[['workspace','focus','wA'],['tab','focus','tab-1'],['window','focus']]);
 assert.equal(f.calls.some(a=>a.some(x=>/send|prompt|run|start|client/.test(x))),false);
});
test('stale or foreign private identity fails closed, never focusing or launching',async()=>{
 for(const mutate of [
  f=>{f.context.binding.taskId='9999999999';},f=>{f.context.binding.ownerId='another';},f=>{f.info.planSocket='C:\\Owner\\Herdr\\herdr.sock';},
  f=>{f.task.cancelRequestedAt='now';},f=>{f.worker.brokerMcp.taskId='9999999999';},
  f=>{f.info.pane={...f.info.pane,terminal_id:'different'};},
  f=>{f.info.roster=[{...f.roster[0],agent_status:'idle'}];},f=>{f.info.screen='permission check done';},
  f=>{f.context.state.sessions.foreign={workers:{qa:{...f.worker}}};}
 ]){
  const f=fixture();mutate(f);
  assert.equal((await mod.status(f.context,f.deps)).canOpenTerminal,false);
  assert.equal((await mod.openTerminal(f.context,f.deps)).opened,false);
  assert.equal(f.calls.some(x=>x.includes('focus')),false);
 }
});
test('an expired live binding cannot fall back to a stale snapshot or focus',async()=>{
 const f=fixture();let reads=0;
 f.context.readBinding=()=>++reads===1?f.context.binding:null;
 assert.equal((await mod.openTerminal(f.context,f.deps)).opened,false);
 assert.equal(f.calls.some(x=>x.includes('focus')),false);
});
test('verified blockage without a uniquely focusable exact tab or window is manual only',async()=>{
 for(const change of [f=>f.info.window='none',f=>f.info.list.push({...f.info.pane,pane_id:'wA:p3'})]){
  const f=fixture();change(f);
  const status=await mod.status(f.context,f.deps);assert.equal(status.kind,'native_trust');assert.equal(status.canOpenTerminal,false);
  assert.equal((await mod.openTerminal(f.context,f.deps)).opened,false);
  assert.equal(f.calls.some(x=>x.includes('focus')),false);
 }
 const f=fixture();f.info.current={...f.info.current,pane_id:'wA:p3'};
 assert.equal((await mod.openTerminal(f.context,f.deps)).opened,false);
 assert.equal(f.calls.some(x=>x[0]==='window'&&x[1]==='focus'),false);
});
test('unnamed blocked failed startup needs the exact original launch PID and shell',async()=>{
 const f=fixture();f.task.state='failed';f.task.error='herdr.exe agent start failed (exit 1, agent_not_ready)';
 f.worker.phase='workspace_created';f.worker.initialized=false;
 f.info.roster=[{...f.roster[0],name:null}];
 f.deps.startupEvidence=()=>({pid:22,originalShell:15});
 f.info.process={pane_id:'wA:p2',shell_pid:15,foreground_process_group_id:22,foreground_processes:[{pid:22,name:'codex.exe'}]};
 assert.equal((await mod.status(f.context,f.deps)).canOpenTerminal,true);
 f.info.process.shell_pid=16;assert.equal((await mod.status(f.context,f.deps)).canOpenTerminal,false);
 f.info.process.shell_pid=15;f.deps.startupEvidence=()=>null;assert.equal((await mod.status(f.context,f.deps)).canOpenTerminal,false);
 assert.equal(f.calls.some(x=>x.includes('focus')),false);
});
function nativeFixture(){
 const identity={path:directory},calls=[];
 const options={platform:'win32',env:{LOCALAPPDATA:'C:\\Owner\\AppData\\Local',CODEX_HOME:'C:\\Owner\\.codex',HERDR_PANE_ID:'other',HSO_DATA_DIR:'scratch'},
  projects:{assertDirectory:(a,b)=>assert.ok(a===identity&&b===directory)},findRuntime:r=>'C:\\Reviewed apps\\'+r+'.exe',
  realpath:p=>p,lstat:p=>({isFile:()=>p===terminal||p.startsWith('C:\\Reviewed apps\\'),isSymbolicLink:()=>false}),
  launch:async plan=>{calls.push(plan);}};
 return {identity,options,calls};
}
test('owner-click native review uses one vetted executable and explicit approved cwd without changing native configuration',async()=>{
 for(const runtime of ['codex','opencode']){
  const {identity,options,calls}=nativeFixture();
  const out=await mod.openNativeReview({workspaceIdentity:identity,runtime},options);
  assert.equal(out.opened,true);assert.equal(out.readinessVerified,false);
  assert.deepEqual(calls,[{terminal,args:['--window','new','new-tab','--startingDirectory',directory,'C:\\Reviewed apps\\'+runtime+'.exe'],
   env:{LOCALAPPDATA:options.env.LOCALAPPDATA,CODEX_HOME:options.env.CODEX_HOME}}]);
 }
});
test('native review refuses injected fields, unknown runtime or unproved paths and returns an exact manual alternative only when safe',async()=>{
 const {identity,options,calls}=nativeFixture();
 for(const args of [{workspaceIdentity:identity,runtime:'powershell'},{workspaceIdentity:identity,runtime:'codex',cwd:'C:\\other'},
  {workspaceIdentity:{path:'C:\\Owner\\workspace; new-tab cmd.exe'},runtime:'codex'},
  {workspaceIdentity:{path:'C:\\Owner\\%redirected%'},runtime:'codex'},
  {workspaceIdentity:{path:'C:\\Owner\\unapproved'},runtime:'codex'}]){
  const result=await mod.openNativeReview(args,options);assert.equal(result.opened,false);assert.equal(result.manualCommand,undefined);
 }
 const result=await mod.openNativeReview({workspaceIdentity:identity,runtime:'codex'},{...options,findRuntime:()=>null});
 assert.equal(result.opened,false);assert.match(result.manualCommand,/Set-Location -LiteralPath 'C:\\Owner\\MultiVision''s capability fixture' -ErrorAction Stop; & 'codex'/);
 let count=0;
 const replaced=await mod.openNativeReview({workspaceIdentity:identity,runtime:'codex'},
  {...options,findRuntime:()=>null,projects:{assertDirectory:()=>{if(++count>1)throw Error('Changed');}}});
 assert.equal(replaced.manualCommand,undefined);
 assert.equal(calls.length,0);
});


function pinnedFixture(){
 const f=fixture(),dataDir=require('node:path').resolve('private-data');
 const approved=require('node:path').join(dataDir,'capability-test-workspace','workspace');
 const native=f.context.binding.workspaceIdentity;
 let approvedNow=true;
 f.deps.workspace=({data,ownerId})=>{assert.equal(data,dataDir);assert.equal(ownerId,'owner');return {approved:approvedNow,workspacePath:approved};};
 f.deps.projects.samePath=(a,b)=>a===directory&&b===approved;
 f.deps.projects.directory=p=>{assert.equal(p,approved);return native;};
 const input={dataDir,ownerId:'owner',workspaceIdentity:native,task:f.task,readState:()=>f.context.state};
 return {...f,input,revoke:()=>{approvedNow=false;}};
}
test('only a fresh role allocation in the approved synthetic workspace records an exact stable native endpoint',async()=>{
 const f=pinnedFixture(),calls=[];
 let currentSocket=socket;
 const herdr=async args=>{
  calls.push(args);
  if(args[0]==='pane')return {result:{pane:f.info.pane}};
  return {status:'running',running:true,compatible:true,endpoint_compatible:true,socket:currentSocket};
 };
 const deps={...f.deps,herdr,platform:'win32'};
 const notApproved={...f.input,workspaceIdentity:{...f.input.workspaceIdentity,path:'C:\\Other'}};
 assert.equal(await mod.pinWorkspaceEndpoint(notApproved,deps),null);assert.equal(calls.length,0);
 const badOwner={...f.input,ownerId:'Other'};
 assert.equal(await mod.pinWorkspaceEndpoint(badOwner,deps),null);assert.equal(calls.length,0);
 const pin=await mod.pinWorkspaceEndpoint(f.input,deps);
 assert.ok(pin);
 assert.deepEqual(await mod.pinWorkspaceAllocation(pin,f.worker,deps),
  {schema:1,taskId:f.task.id,endpoint:socket,terminalId:f.info.pane.terminal_id});
 assert.deepEqual(calls,[['status','server','--json'],['pane','get','wA:p2'],['status','server','--json']]);
 currentSocket='C:\\Owner\\Other\\herdr.sock';
 assert.equal(await mod.pinWorkspaceAllocation(pin,f.worker,deps),null);
 currentSocket=socket;f.info.pane={...f.info.pane,tab_id:'foreign-tab'};
 assert.equal(await mod.pinWorkspaceAllocation(pin,f.worker,deps),null);
 f.revoke();assert.equal(await mod.pinWorkspaceEndpoint(f.input,deps),null);
});
test('derived context never guesses a legacy endpoint; verifies fresh native setup status and rejects revoked or changed allocation',async()=>{
 const f=pinnedFixture();
 const {dataDir,ownerId,workspaceIdentity,readState}=f.input;
 const input={dataDir,ownerId,workspaceIdentity,readState};
 assert.equal(await mod.findWorkspaceContext(input,f.deps),null);assert.equal(f.calls.length,0);
 f.worker.capabilityTerminal={schema:1,taskId:f.task.id,endpoint:socket,terminalId:f.info.pane.terminal_id};
 delete f.worker.brokerMcp;
 f.info.screen='Windows sandbox setup\nSet up standard sandbox\nCancel';
 const ctx=await mod.findWorkspaceContext(input,f.deps);assert.ok(ctx);
 assert.equal((await mod.status(ctx,f.deps)).kind,'native_setup');
 assert.equal((await mod.status(ctx,f.deps)).canOpenTerminal,true);
 assert.equal(f.calls.some(a=>a.includes('focus')),false);
 const old=f.worker.capabilityTerminal;
 f.worker.capabilityTerminal={...old,endpoint:'C:\\Owner\\Other\\herdr.sock'};
 assert.equal((await mod.openTerminal(ctx,f.deps)).opened,false);
 f.worker.capabilityTerminal=old;
 f.revoke();assert.equal(await mod.findWorkspaceContext(input,f.deps),null);
 assert.equal((await mod.openTerminal(ctx,f.deps)).opened,false);
 assert.equal(f.calls.some(a=>a.includes('focus')),false);
});
test('expired or multiple task pins never derive a context',async()=>{
 const f=pinnedFixture();
 f.worker.capabilityTerminal={schema:1,taskId:f.task.id,endpoint:socket,terminalId:f.info.pane.terminal_id};
 f.task.background=true;f.task.deadlineAt=new Date(Date.now()-1000).toISOString();
 assert.equal(await mod.findWorkspaceContext(f.input,f.deps),null);assert.equal(f.calls.length,0);
 f.task.background=false;
 const other='other-synthetic-session',t={...f.task,id:'acef123456'};
 const role={...f.worker,role:'ceo',paneId:'wB:p2',workspaceId:'wB',tabId:'other-tab',allocationTerminalId:'other-terminal',
  capabilityTerminal:{...f.worker.capabilityTerminal,taskId:t.id,terminalId:'other-terminal'}};
 f.context.state.sessions[other]={...f.session,id:other,tasks:[t],ceo:role};
 assert.equal(await mod.findWorkspaceContext(f.input,f.deps),null);assert.equal(f.calls.length,0);
});

test('runner allocation binding has no terminal-control or owned-agent dependency',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict');const pins=require('./src/setup/capability-terminal-binding.cjs');for(const name of ['./src/common.cjs','./src/runner.cjs','./src/sessions/owned-agent.cjs','./src/setup/capability-test-terminal.cjs','./dashboard/open-herdr.cjs'])assert.equal(!!require.cache[require.resolve(name)],false,name);const terminal=require('./src/setup/capability-test-terminal.cjs');assert.equal(terminal.pinWorkspaceEndpoint,pins.pinWorkspaceEndpoint);assert.equal(terminal.pinWorkspaceAllocation,pins.pinWorkspaceAllocation);";
 const r=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
});
