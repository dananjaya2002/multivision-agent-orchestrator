'use strict';
// Read-only native approval observation and display-only focus of an existing
// owned terminal. The binding comes from private approved test state; never
// construct one from an HTTP request, CLI text, or a path supplied by the model.
const fs=require('node:fs'),path=require('node:path'),win=path.win32;
const ID=/^[a-z0-9][a-z0-9:._-]{0,127}$/i,TASK=/^[a-f0-9]{10}$/;
const hasId=x=>typeof x==='string'&&ID.test(x);
const validSocket=x=>typeof x==='string'&&x.length<=512&&/^[A-Z]:[\\/]/i.test(x)&&/\.sock$/i.test(x)&&!/[\x00-\x1f";]/.test(x);
const sameSocket=(x,y)=>validSocket(x)&&validSocket(y)&&win.normalize(x).toLowerCase()===win.normalize(y).toLowerCase();
const phase=new Set(['workspace_created','started','initializing','ready']);
const active=new Set(['starting','running','awaiting_report']);
const failure=new Set(['failed','incomplete','needs_attention','needs_review']);
const unavailable=()=>({state:'unavailable',reason:'No native approval prompt is verified in an owned test terminal.',canOpenTerminal:false});
function nativePrompt(raw){
 if(typeof raw!=='string'||raw.length>16000)return null;
 const screen=raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
 const text=screen.replace(/\s+/g,' ');
 const decline=/(?:^|[\r\n])[^\S\r\n›]*(?:›\s*)?(?:[1-9]\.\s*)?(?:Quit|Keep current directory|Back to Agent Command Center)[^\S\r\n]*(?=$|[\r\n])/i.test(screen);
 if(/(?:Do you trust the contents of this (?:folder|directory)|Trust this folder\?)/i.test(text)&&
    /(?:Yes[, ]+I trust this (?:folder|directory)|Yes[, ]+trust (?:this|the) (?:folder|directory)|\bTrust and continue\b)/i.test(text)&&
    (decline||/(?:No[, ]+(?:exit|do not trust|don't trust)|\b(?:Don’t|Don't|Do not) trust(?: and exit)?\b|\bExit without trusting\b)/i.test(text)))return 'native_trust';
 if(/(?:Set up (?:the |a )?Windows sandbox|Windows sandbox setup|Set up the Codex agent sandbox)/i.test(text)&&
    /(?:Set up (?:the |a )?(?:default|elevated|non-admin|non administrator|standard) sandbox|Use (?:the )?(?:standard|non-admin) sandbox)/i.test(text)&&
    (decline||/(?:\bCancel\b|\bGo back\b|\bExit\b)/i.test(text)))return 'native_setup';
 if(/(?:Would you like to run the following command\?|Do you want to run this command\?|Permission required)/i.test(text)&&
    /(?:Yes[, ]+proceed|Allow once|Allow for this call)/i.test(text)&&/(?:No[, ]+and tell|Deny|Reject)/i.test(text))return 'native_approval';
 return null;
}
const messages={
 native_trust:'The native runtime is asking you to review folder trust in its existing test terminal.',
 native_setup:'The native runtime is waiting at its sandbox setup screen. No settings were changed.',
 native_approval:'The native runtime is waiting for your decision in its existing test terminal.'
};
function depsFor(options){
 const common=()=>require('../common.cjs');
 return {owner:()=>common().localOwnerId(), sessionTag:id=>common().sessionTag(id),
  run:(...args)=>common().runCommand(...args), projects:require('../project-identity.cjs'),
  assertAgent:(...args)=>require('../sessions/owned-agent.cjs').assertIdentity(...args),
  prepare:options=>require('../../dashboard/open-herdr.cjs').prepare(options),
  focus:(...args)=>require('../../dashboard/focus-herdr-window.cjs').focusWindowsTerminal(...args),
  workspace:input=>require('./capability-test-workspace.cjs').status(input),
  startupEvidence,env:process.env,...options};
}
function readTarget(context,d){
 const b=typeof context?.readBinding==='function'?context.readBinding():context?.binding;
 const state=typeof context?.readState==='function'?context.readState():context?.state;
 if(!b||!state?.sessions||b.ownerId!==d.owner()||!TASK.test(b.taskId||'')||!validSocket(b.endpoint)||
  ![b.sessionId,b.role,b.workspaceId,b.tabId,b.paneId,b.terminalId].every(hasId))return null;
 const s=Object.hasOwn(state.sessions,b.sessionId)&&state.sessions[b.sessionId];
 if(!s||s.id!==b.sessionId||s.tag!==d.sessionTag(s.id)||s.ownerId!==b.ownerId||s.status!=='active'||s.endRequestedAt||s.parentEndedAt)return null;
 const tasks=(s.tasks||[]).filter(x=>x.id===b.taskId),t=tasks[0];
 if(tasks.length!==1||t.ownerId!==b.ownerId||t.cancelRequestedAt||t.background&&!(Date.now()<Date.parse(t.deadlineAt))||
    !(active.has(t.state)||failure.has(t.state))||
    !d.projects.equal(s.projectIdentity,t.projectIdentity)||!d.projects.equal(t.checkoutIdentity,b.workspaceIdentity))return null;
 const r=b.role==='ceo'?s.ceo:s.workers?.[b.role];
 if(!r||r.role!==b.role||!phase.has(r.phase)||r.exitRequestedAt||!['codex','opencode'].includes(r.harness)||
    !hasId(r.name)||r.workspaceId!==b.workspaceId||r.paneId!==b.paneId||r.tabId!==b.tabId||
    !d.projects.equal(r.checkoutIdentity,b.workspaceIdentity)||!d.projects.equal(r.projectIdentity,t.projectIdentity))return null;
 const a=t.assignmentWorkers?.[b.role];
 const taskBound=b.role==='ceo'?r.brokerMcp?.taskId===t.id||r.opencodeV2?.taskId===t.id||r.teamDispatchTaskId===t.id:
  r.opencodeV2?.taskId===t.id||r.teamDispatchTaskId===t.id||
  a?.assignmentId===t.assignmentIds?.[b.role]&&!!a?.assignmentId&&a.paneId===r.paneId&&a.workspaceId===r.workspaceId&&a.name===r.name;
 if(!(taskBound||r.capabilityTerminal?.schema===1&&r.capabilityTerminal.taskId===t.id&&
  r.capabilityTerminal.terminalId===b.terminalId&&sameSocket(r.capabilityTerminal.endpoint,b.endpoint)))return null;
 const storedTerminal=r.allocationTerminalId||r.recoveryOwnership?.terminalId||a?.terminalId||a?.terminal_id||r.capabilityTerminal?.terminalId;
 if(storedTerminal&&storedTerminal!==b.terminalId)return null;
 if(b.role==='ceo'&&!storedTerminal)return null;
 for(const other of Object.values(state.sessions)){
  for(const record of [other.ceo,...Object.values(other.workers||{})]){
   if(!record||record===r||record.phase==='exited')continue;
   if(record.paneId===b.paneId||record.allocationTerminalId===b.terminalId||record.recoveryOwnership?.terminalId===b.terminalId||
      record.capabilityTerminal?.terminalId===b.terminalId||other!==s&&record.workspaceId===b.workspaceId)return null;
  }
 }
 d.projects.assertDirectory(b.workspaceIdentity,r.cwd);
 return {b,s,t,r,key:JSON.stringify([b.ownerId,b.sessionId,b.taskId,b.role,b.workspaceId,b.tabId,b.paneId,b.terminalId,
  r.name,r.phase,r.harness,r.opencodeSessionId||r.nativeSessionId||r.codexSessionId||null,t.state,b.workspaceIdentity,b.endpoint])};
}
// Private owner receipt + canonical directory identity; not a project guess.
function approvedWorkspace({dataDir,ownerId,workspaceIdentity},d){
 if(typeof dataDir!=='string'||!path.isAbsolute(dataDir)||typeof ownerId!=='string'||ownerId!==d.owner()||
  !d.projects.samePath(workspaceIdentity?.path,path.join(dataDir,'capability-test-workspace','workspace')))return false;
 const receipt=d.workspace({data:dataDir,ownerId});
 return receipt?.approved===true&&d.projects.equal(workspaceIdentity,d.projects.directory(receipt.workspacePath));
}
function socketFromStatus(value){
 return value?.status==='running'&&value.running===true&&value.compatible===true&&value.endpoint_compatible===true&&
  value.restart_needed!==true&&validSocket(value.socket)?value.socket:null;
}
// Probe the exact endpoint used by the runner that is about to allocate a new
// role. The caller uses the same native transport for the allocation and post-check.
async function pinWorkspaceEndpoint(input,{herdr,platform=process.platform,...options}={}){
 try{
  const d=depsFor(options);
  if(platform!=='win32'||!input?.task||input.task.ownerId!==input.ownerId||!TASK.test(input.task.id)||
     !d.projects.equal(input.workspaceIdentity,input.task.checkoutIdentity)||!approvedWorkspace(input,d))return null;
  const endpoint=socketFromStatus(await herdr(['status','server','--json'],{timeoutMs:2500}));
  return endpoint?Object.freeze({endpoint,taskId:input.task.id,ownership:input}):null;
 }catch{return null;}
}
async function pinWorkspaceAllocation(pin,r,{herdr,...options}={}){
 if(!pin)return null;
 try{
  const d=depsFor(options),scope=pin.ownership;
  if(!d.projects.equal(r.checkoutIdentity,scope.workspaceIdentity)||!['codex','opencode'].includes(r.harness)||
     ![r.workspaceId,r.tabId,r.paneId].every(hasId)||!approvedWorkspace(scope,d))return null;
  const pane=(await herdr(['pane','get',r.paneId],{timeoutMs:2500}))?.result?.pane;
  const terminalId=pane?.terminal_id;
  if(!hasId(terminalId)||r.allocationTerminalId&&r.allocationTerminalId!==terminalId||
     !paneMatches(pane,{...r,terminalId,workspaceIdentity:scope.workspaceIdentity},d))return null;
  if(!sameSocket(socketFromStatus(await herdr(['status','server','--json'],{timeoutMs:2500})),pin.endpoint))return null;
  return {schema:1,taskId:pin.taskId,endpoint:pin.endpoint,terminalId};
 }catch{return null;}
}
// Derive only from allocations explicitly pinned by the runner. No live
// endpoint scan, legacy pane adoption, shell launch, or browser inputs.
async function findWorkspaceContext(input={},options={}){
 try{
  const d=depsFor(options);
  const readState=typeof input.readState==='function'?input.readState:()=>input.state;
  const snapshot=()=>{
   const state=readState();
   if(!state?.sessions||!approvedWorkspace(input,d))return null;
   const out=[];
   for(const s of Object.values(state.sessions)){
    if(s?.ownerId!==input.ownerId||s.status!=='active'||s.endRequestedAt||s.parentEndedAt)continue;
    for(const r of [s.ceo,...Object.values(s.workers||{})]){
     const pin=r?.capabilityTerminal;
     if(pin?.schema!==1||!d.projects.equal(r.checkoutIdentity,input.workspaceIdentity))continue;
     const b={ownerId:input.ownerId,sessionId:s.id,taskId:pin.taskId,role:r.role,workspaceId:r.workspaceId,
      tabId:r.tabId,paneId:r.paneId,terminalId:pin.terminalId,workspaceIdentity:input.workspaceIdentity,endpoint:pin.endpoint};
     if(readTarget({binding:b,state},d))out.push(b);
    }
   }
   return out;
  };
  const binds=snapshot();
  if(!binds?.length||binds.length>8||new Set(binds.map(b=>b.sessionId+':'+b.taskId)).size!==1)return null;
  const signature=JSON.stringify(binds);
  let match=null;
  for(const b of binds){
   const context={readState,dataDir:input.dataDir,readBinding:()=>JSON.stringify(snapshot())===signature?b:null};
   const result=await status(context,options);
   if(result.state!=='waiting_for_owner')continue;
   if(match)return null;
   match=context;
  }
  return match?.readBinding()?match:null;
 }catch{return null;}
}
function startupEvidence(context,{s,t,r,b},d){
 if(typeof context.dataDir!=='string'||!path.isAbsolute(context.dataDir)||!r.startupDiagnosticsDir)return null;
 const expected=path.join(context.dataDir,'diagnostics',s.tag);
 if(!d.projects.samePath(r.startupDiagnosticsDir,expected)||!d.projects.samePath(fs.realpathSync.native(expected),expected))return null;
 const from=Math.max(Date.parse(t.createdAt),Date.parse(r.lastUsedAt));
 const until=Date.parse(t.settledAt);
 if(!Number.isFinite(from)||!Number.isFinite(until)||until<from)return null;
 const files=fs.readdirSync(expected).filter(file=>{
  const m=/^ceo-startup-(\d{13})\.jsonl$/.exec(file);return m&&Number(m[1])>=from&&Number(m[1])<=until;
 });
 if(files.length!==1)return null;
 const file=path.join(expected,files[0]),st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>1024*1024)return null;
 const rows=fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
 const start=rows[0],end=rows.at(-1);
 const began=Date.parse(start?.at),finished=Date.parse(end?.at);
 if(start?.stage!=='context'||start.expected_name!==r.name||start.pane_id!==b.paneId||start.workspace_id!==b.workspaceId||
    end?.stage!=='finished'||end.outcome!=='failed'||end.write_failed!==false||
    !Number.isFinite(began)||!Number.isFinite(finished)||began<from||finished<began||finished>until)return null;
 const attached=rows.some(e=>e.kind==='agent'&&e.name===r.name&&e.pane_id===b.paneId&&
  e.workspace_id===b.workspaceId&&e.terminal_id===b.terminalId);
 const exact=rows.findLast(e=>e.stage==='after'&&e.kind==='process');
 const pid=exact?.foreground_process_group_id;
 if(!attached||exact?.shell_pid!==r.recoveryOwnership?.shellPid||pid===exact?.shell_pid||
    !Number.isSafeInteger(pid)||pid<=0||!exact.foreground_processes?.some(proc=>proc.pid===pid&&proc.name?.toLowerCase()==='codex.exe'))return null;
 return {originalShell:exact.shell_pid,pid};
}
function paneMatches(p,b,d){
 if(!p||p.pane_id!==b.paneId||p.workspace_id!==b.workspaceId||p.tab_id!==b.tabId||p.terminal_id!==b.terminalId)return false;
 try{d.projects.assertDirectory(b.workspaceIdentity,p.cwd);return true;}catch{return false;}
}
async function observe(context,d){
 const target=readTarget(context,d);if(!target)return null;
 const {b,r,t}=target;
 const env=Object.fromEntries(Object.entries(d.env).filter(([k])=>!/^HERDR_/i.test(k)));
 env.HERDR_SOCKET_PATH=b.endpoint;
 const plan=await d.prepare({env,run:d.run});
 if(!sameSocket(plan.session?.socket,b.endpoint))return null;
 const native=async (...args)=>JSON.parse(await d.run(plan.session.binary,args,{env:plan.env,timeoutMs:3500})).result;
 const w=(await native('workspace','list'))?.workspaces;
 if(!Array.isArray(w)||w.filter(x=>x?.workspace_id===b.workspaceId).length!==1)return null;
 const pane=(await native('pane','get',b.paneId))?.pane;
 if(!paneMatches(pane,b,d))return null;
 const all=(await native('agent','list'))?.agents;
 if(!Array.isArray(all)||all.some(x=>!x||!hasId(x.pane_id)))return null;
 const hits=all.filter(x=>x.name===r.name||x.pane_id===b.paneId||x.terminal_id===b.terminalId);
 if(hits.length>1)return null;
 const a=hits[0];
 if(a?.name){
  if(a.name!==r.name||a.pane_id!==b.paneId||a.workspace_id!==b.workspaceId||a.terminal_id!==b.terminalId||
     a.agent!==r.harness||a.agent_status!=='blocked')return null;
  d.assertAgent(r,a);
 }else{
  // Herdr may remove the registered name after startup returns agent_not_ready.
  // Do not adopt an anonymous pane. Require the exact retained startup sample,
  // original shell and same foreground Codex process from that failed launch.
  if(b.role!=='ceo'||r.harness!=='codex'||r.phase!=='workspace_created'||r.initialized!==false||
     !failure.has(t.state)||r.agentStartedAt||!/^herdr(?:\.exe)? agent start failed \(exit\b/i.test(t.error||'')||
     a&&(a.pane_id!==b.paneId||a.workspace_id!==b.workspaceId||a.terminal_id!==b.terminalId||a.agent!=='codex')||
     (a?.agent_status??pane.agent_status)!=='blocked')return null;
  const initial=d.startupEvidence(context,target,d);
  if(!initial)return null;
  const live=(await native('pane','process-info','--pane',b.paneId))?.process_info;
  if(live?.pane_id!==b.paneId||live.shell_pid!==initial.originalShell||live.foreground_process_group_id!==initial.pid||
     !live.foreground_processes?.some(p=>p.pid===initial.pid&&p.name?.toLowerCase()==='codex.exe'))return null;
 }
 const raw=await d.run(plan.session.binary,['pane','read',b.paneId,'--source','visible','--lines','32'],{env:plan.env,timeoutMs:3500});
 const prompt=nativePrompt(raw);if(!prompt||readTarget(context,d)?.key!==target.key)return null;
 const panes=(await native('pane','list','--workspace',b.workspaceId))?.panes;
 const sameTab=Array.isArray(panes)&&panes.filter(p=>p?.workspace_id===b.workspaceId&&p.tab_id===b.tabId);
 const exactTab=!!sameTab&&sameTab.length===1&&paneMatches({...sameTab[0],cwd:pane.cwd},b,d);
 const canOpenTerminal=exactTab&&await d.focus(plan,{run:d.run,inspect:true})==='match';
 return {prompt,canOpenTerminal,plan,target,native};
}
async function status(context,options={}){
 try{
  const check=await observe(context,depsFor(options));if(!check)return unavailable();
  return {state:'waiting_for_owner',kind:check.prompt,reason:messages[check.prompt],canOpenTerminal:check.canOpenTerminal};
 }catch{return unavailable();}
}
async function openTerminal(context,options={}){
 const fail=()=>({opened:false,reason:'The exact blocked test terminal is no longer verified. No terminal was opened.'});
 try{
  const d=depsFor(options),check=await observe(context,d);
  if(!check?.canOpenTerminal||readTarget(context,d)?.key!==check.target.key)return fail();
  const {plan,native,target:{b}}=check;
  await native('workspace','focus',b.workspaceId);
  await native('tab','focus',b.tabId);
  const pane=(await native('pane','current'))?.pane;
  if(!paneMatches(pane,b,d)||readTarget(context,d)?.key!==check.target.key)return fail();
  if(await d.focus(plan,{run:d.run})!=='focused')return fail();
  return {opened:true,reason:'Focused the existing owned test terminal. Review the native prompt yourself.'};
 }catch{return fail();}
}

// Separate, explicit owner action for reviewing a native CLI. This is not a
// Herdr allocation or a managed diagnostic, and cannot attest to approval.
const windowsPath=x=>typeof x==='string'&&x.length<=1024&&/^[A-Z]:[\\/]/i.test(x)&&!/[\x00-\x1f";%]/.test(x);
const psQuote=x=>"'"+x.replaceAll("'","''")+"'";
function findNativeRuntime(runtime,env){
 const {findExecutable}=require('../executable-discovery.cjs');
 if(runtime==='codex')return require('../runtimes/codex-cli.cjs').codexExecutable();
 return require('../runtimes/opencode-executable.cjs').findOpenCode({find:names=>findExecutable(names,env),localAppData:env.LOCALAPPDATA})?.path;
}
async function openNativeReview(input={},{
 platform=process.platform,env=process.env,projects=require('../project-identity.cjs'),
 findRuntime=findNativeRuntime,realpath=fs.realpathSync.native,lstat=fs.lstatSync,
 launch=plan=>require('../../dashboard/open-herdr.cjs').launch(plan)
}={}){
 const unavailable={opened:false,readinessVerified:false,reason:'The dedicated test workspace or requested runtime is not verified. No terminal was opened.'};
 if(!input||Object.keys(input).sort().join(',')!=='runtime,workspaceIdentity'||!['codex','opencode'].includes(input.runtime))return unavailable;
 const {runtime,workspaceIdentity}=input,dir=workspaceIdentity?.path;
 if(!windowsPath(dir))return unavailable;
 try{projects.assertDirectory(workspaceIdentity,dir);}catch{return unavailable;}
 let program;
 const matches=x=>windowsPath(x)&&win.basename(x).toLowerCase()===runtime+'.exe';
 try{
  const found=findRuntime(runtime,env),real=matches(found)&&realpath(found);
  if(matches(real)){
   const stat=lstat(real);
   if(stat.isFile()&&!stat.isSymbolicLink())program=real;
  }
 }catch{}
 const manualCommand="& { Set-Location -LiteralPath "+psQuote(dir)+" -ErrorAction Stop; & "+psQuote(program||runtime)+" }";
 const manual=()=>{
  try{projects.assertDirectory(workspaceIdentity,dir);}catch{return unavailable;}
  return {opened:false,readinessVerified:false,reason:'Could not open Windows Terminal. To review the native runtime yourself, use this exact workspace in PowerShell.',manualCommand};
 };
 if(platform!=='win32'||!program||!windowsPath(env.LOCALAPPDATA))return manual();
 const terminal=win.join(env.LOCALAPPDATA,'Microsoft','WindowsApps','wt.exe');
 try{
  const alias=lstat(terminal);
  if(!alias.isFile()&&!alias.isSymbolicLink())return manual();
  projects.assertDirectory(workspaceIdentity,dir);
  const cleanEnv=Object.fromEntries(Object.entries(env).filter(([key])=>!/^(?:HERDR_|HSO_)/i.test(key)));
  await launch({terminal,args:['--window','new','new-tab','--startingDirectory',dir,program],env:cleanEnv});
  return {opened:true,readinessVerified:false,reason:'Requested the native runtime in the dedicated test workspace. Review any prompt yourself. No managed test was started.'};
 }catch{return manual();}
}
module.exports={status,openTerminal,openNativeReview,nativePrompt,findWorkspaceContext,pinWorkspaceEndpoint,pinWorkspaceAllocation};
