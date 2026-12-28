'use strict';
// Owner-reviewed native cleanup; separate from managed-role retirement.
// Never force-kill agents, adopt native records, delete worktrees or replay an uncertain exit.
const c=require('../src/common.cjs'),path=require('node:path').win32,crypto=require('node:crypto');
const {findHerdr}=require('./open-herdr.cjs'),{createSessionFinder,idleState,isRestorePlaceholder}=require('./herdr-sessions.cjs');
const names=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const workspaceIds=/^[A-Za-z0-9_-]{1,64}$/;
const paneIds=/^[A-Za-z0-9:_-]{1,64}$/;
const runtimes=new Set(['codex','opencode']);
const shellNames=new Set(['powershell.exe','pwsh.exe','cmd.exe']);
const digest=value=>crypto.createHash('sha256').update(String(value)).digest('hex');
const local=value=>typeof value==='string'&&/^[a-z]:[\\/]/i.test(value)?path.normalize(value).toLowerCase():null;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const pid=n=>Number.isSafeInteger(n)&&n>0;
const attempts=new Set();
const ownerScript=String.raw`$ErrorActionPreference='Stop'
try{
 $ids=$env:MV_NATIVE_PIDS.Split(',');$all=@(Get-CimInstance Win32_Process);$mine=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $stamps=@()
 foreach($id in $ids){
  if($id -notmatch '^[1-9]\d*$'){'unverified';exit}
  $found=@($all|Where-Object ProcessId -eq ([int]$id))
  if($found.Count -ne 1 -or -not $found[0].CreationDate){'unverified';exit}
  $p=$found[0];$own=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
  if($own.ReturnValue -ne 0 -or $own.Sid -ne $mine){'unverified';exit}
  if($env:MV_NATIVE_IDLE -eq '1' -and @($all|Where-Object ParentProcessId -eq ([int]$id)).Count){'busy';exit}
  $stamps+=('{0}:{1}:{2}' -f $p.ProcessId,$p.Name.ToLowerInvariant(),([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds())
 }
 $stamps -join '|'
}catch{'unverified'}
`;
function createNativeCleanup({env=process.env,platform=process.platform,run=c.runCommand,exists=require('node:fs').existsSync,finder,stamp,missing,pause=c.sleep,now=Date.now,attempted=attempts}={}){
 if(platform!=='win32')throw Error('Native cleanup requires Windows.');
 const binary=findHerdr(env,exists);if(!binary)throw Error('Herdr executable is unavailable.');
 finder=finder||createSessionFinder({env,platform,run,exists});
 const cleanEnv=Object.fromEntries(Object.entries(env).filter(([key])=>!/^HERDR_(?:SESSION|SOCKET_PATH|CLIENT_SOCKET_PATH|ENV|PANE_ID|TAB_ID|WORKSPACE_ID)$/i.test(key)));
 const invoke=(e,args,timeoutMs=5000)=>run(binary,[...e.prefix,...args],{env:cleanEnv,timeoutMs});
 const json=async(e,args)=>JSON.parse(await invoke(e,args));
 const list=async(e,group,key)=>{const rows=(await json(e,[group,'list'])).result?.[key];if(!Array.isArray(rows))throw Error('Native inventory unavailable.');return rows;};
 const stampProcesses=stamp|| (async(ids,idle)=>{
   const shell=path.join(env.SystemRoot||env.SYSTEMROOT||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
   const raw=(await run(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ownerScript,'utf16le').toString('base64')],{env:{...cleanEnv,MV_NATIVE_PIDS:ids.join(','),MV_NATIVE_IDLE:idle?'1':'0'},timeoutMs:5000})).trim();
   const rows=raw.split('|');if(rows.length!==ids.length||rows.some((x,i)=>!new RegExp('^'+ids[i]+':[a-z0-9_.-]+:\\d{13}$').test(x)))throw Error(raw==='busy'?'A shell has child processes.':'Native process ownership unverified.');
   return rows;
 });
 const noWork=state=>{if(!idleState(state))throw Error('Pending managed work or approvals; native cleanup unavailable.');};
 function managedAgent(state,agent,pane,e){
  return Object.values(state.sessions||{}).some(s=>[s.ceo,...Object.values(s.workers||{})].some(r=>r&&r.phase!=='exited'&&((r.name&&r.name===agent.name)||(r.terminalId&&r.terminalId===pane.terminal_id)||(e.row.default&&r.paneId===pane.pane_id))));
 }
 function workspaceGuard(state,name,id){if(name==='default'&&Object.values(state.sessions||{}).some(s=>s.ownedLayouts?.[id]))throw Error('Use MultiVision owned-workspace recovery for this retained workspace.');}
 const endpoint=async name=>{if(!names.test(name||''))throw Error('Invalid native session.');return finder.view(name);};
 async function paneInfo(e,id,allowPlaceholder=false){
  if(!paneIds.test(id||''))throw Error('Invalid native pane.');
  const pane=(await json(e,['pane','get',id])).result?.pane;
  let info;try{info=(await json(e,['pane','process-info','--pane',id])).result?.process_info;}catch(error){
   if(allowPlaceholder&&pane?.pane_id===id&&workspaceIds.test(pane.workspace_id||'')&&id.startsWith(pane.workspace_id+':')&&typeof pane.terminal_id==='string'&&pane.terminal_id&&isRestorePlaceholder(pane,error,missing))return {pane,placeholder:true};
   throw error;
  }
  if(pane?.pane_id!==id||!workspaceIds.test(pane.workspace_id||'')||!id.startsWith(pane.workspace_id+':')||!pane.terminal_id||typeof pane.terminal_id!=='string'||!local(pane.cwd)||pane.restore_error||info?.pane_id!==id||!pid(info.shell_pid)||!pid(info.foreground_process_group_id)||!Array.isArray(info.foreground_processes)||info.foreground_processes.length!==1||!pid(info.foreground_processes[0].pid))throw Error('Native pane/process identity unverified.');
  return {pane,info,p:info.foreground_processes[0]};
 }
 async function agentProof(e,id,state){
  const rows=await list(e,'agent','agents'),matches=rows.filter(a=>a.pane_id===id);
  if(matches.length!==1)throw Error('Native agent absent or ambiguous.');
  const a=matches[0],{pane,info,p}=await paneInfo(e,id);
  if(!runtimes.has(a.agent)||!['idle','done'].includes(a.agent_status)||a.interactive_ready!==true||a.workspace_id!==pane.workspace_id||a.terminal_id!==pane.terminal_id||pane.agent!==a.agent||!['idle','done'].includes(pane.agent_status)||info.foreground_process_group_id===info.shell_pid||p.name?.toLowerCase()!==a.agent+'.exe'||managedAgent(state,a,pane,e))throw Error('Agent is active, blocked, unsupported, or belongs to a managed team.');
  const screen=await invoke(e,['pane','read',id,'--source','visible','--lines','50']);
  const adapter=a.agent==='codex'?require('../src/runtimes/codex.cjs'):require('../src/runtimes/opencode.cjs');
  if(adapter.interactiveBlocker(screen))throw Error('Native prompt requires owner inspection.');
  const process=await stampProcesses([info.shell_pid,p.pid],false);
  if(!shellNames.has(process[0].split(':')[1])||process[1].split(':')[1]!==a.agent+'.exe')throw Error('Native process type unverified.');
  return {id,workspace:pane.workspace_id,terminal:pane.terminal_id,cwd:local(pane.cwd),runtime:a.agent,shellPid:info.shell_pid,shell:process[0],agentPid:p.pid,process:process[1],agentIdentity:digest(JSON.stringify([a.name,a.agent_session,a.revision,a.state_change_seq,a.completion_seq])),screen:digest(screen)};
 }
 async function topology(e,workspace){
  const spaces=await list(e,'workspace','workspaces');
  if(spaces.some(x=>!workspaceIds.test(x?.workspace_id||''))||new Set(spaces.map(x=>x.workspace_id)).size!==spaces.length)throw Error('Native workspace inventory ambiguous.');
  const selected=workspace?spaces.filter(x=>x.workspace_id===workspace):spaces;
  if(workspace&&selected.length!==1)throw Error('Native workspace absent or ambiguous.');
  if(selected.length>30)throw Error('Too many workspaces in a single cleanup.');
  const rows=[];
  for(const w of selected){
   const panes=(await json(e,['pane','list','--workspace',w.workspace_id])).result?.panes;
   if(!Array.isArray(panes)||!panes.length||panes.length!==w.pane_count||rows.length+panes.length>32)throw Error('Incomplete native pane inventory.');
   for(const x of panes){
    const {pane,info,p,placeholder}=await paneInfo(e,x.pane_id,true);
    if(pane.workspace_id!==w.workspace_id||rows.some(r=>r.id===pane.pane_id||r.terminal===pane.terminal_id||(!placeholder&&r.shellPid===info.shell_pid)))throw Error('Ambiguous native topology.');
    if(placeholder){rows.push({id:pane.pane_id,workspace:w.workspace_id,terminal:pane.terminal_id,cwd:local(pane.cwd),shellPid:null,shell:null,agent:null,placeholder:true});continue;}
    if(!pane.agent&&(info.foreground_process_group_id!==info.shell_pid||p.pid!==info.shell_pid||!shellNames.has(p.name?.toLowerCase())))throw Error('A native pane is busy or unverified.');
    const owner=await stampProcesses([info.shell_pid],!pane.agent);
    if(!shellNames.has(owner[0].split(':')[1]))throw Error('Original shell type unverified.');
    rows.push({id:pane.pane_id,workspace:w.workspace_id,terminal:pane.terminal_id,cwd:local(pane.cwd),shellPid:info.shell_pid,shell:owner[0],agent:pane.agent||null});
   }
  }
  return rows.sort((a,b)=>a.id.localeCompare(b.id));
 }
 async function collect(kind,name,target,state){
  noWork(state);const e=await endpoint(name);
  const all=await list(e,'agent','agents');if(all.some(a=>!paneIds.test(a?.pane_id||'')||!workspaceIds.test(a?.workspace_id||''))||new Set(all.map(a=>a.pane_id)).size!==all.length)throw Error('Native agent inventory ambiguous.');
  const workspace=['native-workspace','native-workspace-agents'].includes(kind)?target:null;
  if(workspace){if(!workspaceIds.test(workspace))throw Error('Invalid native workspace.');workspaceGuard(state,name,workspace);}
  if(kind==='native-agent'&&!paneIds.test(target||''))throw Error('Invalid agent pane.');
  const selected=all.filter(a=>kind==='native-agent'?a.pane_id===target:workspace?a.workspace_id===workspace:true);
  if(kind==='native-agent'&&selected.length!==1||['native-agents','native-workspace-agents'].includes(kind)&&!selected.length)throw Error('No matching registered agents.');
  if(selected.length>8)throw Error('Review at most eight native agents at once.');
  const composed=['native-workspace','native-workspace-agents','native-session'].includes(kind);
  const layout=composed?await topology(e,workspace):null;
  if(layout&&(selected.some(a=>!layout.some(p=>p.id===a.pane_id&&p.agent===a.agent))||layout.some(p=>p.agent&&!selected.some(a=>a.pane_id===p.id))))throw Error('Native agent roster and pane layout disagree.');
  const agents=[];for(const a of selected.sort((a,b)=>a.pane_id.localeCompare(b.pane_id)))agents.push(await agentProof(e,a.pane_id,state));
  return {kind,name,target:target||null,socket:e.socket,layout,agents};
 }
 async function review(kind,name,target,state){
  if(!['native-agent','native-agents','native-workspace','native-workspace-agents','native-session'].includes(kind))throw Error('Invalid native cleanup kind.');
  const a=await collect(kind,name,target,state),b=await collect(kind,name,target,state);
  if(!same(a,b))throw Error('Native cleanup evidence changed. Review again.');
  return a;
 }
 async function shellVerified(e,proof){
  const agents=await list(e,'agent','agents');if(agents.some(a=>a.pane_id===proof.id))return false;
  const {pane,info,p}=await paneInfo(e,proof.id);
  if(pane.agent||pane.agent_status!=='unknown'||pane.workspace_id!==proof.workspace||pane.terminal_id!==proof.terminal||local(pane.cwd)!==proof.cwd||info.shell_pid!==proof.shellPid||info.foreground_process_group_id!==proof.shellPid||p.pid!==proof.shellPid||!shellNames.has(p.name?.toLowerCase()))return false;
  return (await stampProcesses([proof.shellPid],true))[0]===proof.shell;
 }
 async function retire(name,socket,proof,state,verify){
  const e=await endpoint(name);if(e.socket!==socket||!same(await agentProof(e,proof.id,state),proof))throw Error('Native agent changed after review.');
  verify(state);noWork(state);
  const key=digest(JSON.stringify([socket,proof.id,proof.process,proof.agentIdentity]));
  if(attempted.has(key))throw Error('Previous native exit is unverified; inspect its terminal instead of retrying.');
  attempted.add(key);
  try{
   // The only input sent is the runtime's normal exit; never a kill, approval, or arbitrary command.
   await invoke(e,proof.runtime==='codex'?['agent','prompt',proof.id,'/exit']:['agent','send-keys',proof.id,'ctrl+d'],10000);
  }catch{}
  const deadline=now()+12000;
  for(let i=0;i<12&&now()<deadline;i++){
   try{
    const fresh=await endpoint(name);
    if(fresh.socket===socket&&await shellVerified(fresh,proof)){
     await pause(250);
     const second=await endpoint(name);
     if(second.socket===socket&&await shellVerified(second,proof))return {id:proof.id,state:'exited'};
    }
   }catch{}
   await pause(500);
  }
  return {id:proof.id,state:'unverified',reason:'Normal exit requested; original shell exit could not be verified. Inspect the terminal.'};
 }
 async function apply(plan,state,verify=()=>{}){
  if(!same(plan,await review(plan.kind,plan.name,plan.target,state)))throw Error('Native cleanup changed after review.');
  const results=[];
  for(const a of plan.agents){
   try{const result=await retire(plan.name,plan.socket,a,state,verify);results.push(result);if(result.state!=='exited')return {results};}
   catch(error){results.push({id:a.id,state:'retained',reason:error.message});return {results};}
  }
  // This scope authorizes only reviewed exits. A fresh close review is mandatory.
  if(!plan.layout||plan.kind==='native-workspace-agents')return {results};
  try{
   const e=await endpoint(plan.name),workspace=plan.kind==='native-workspace'?plan.target:null;
   const fresh=await topology(e,workspace);
   if(e.socket!==plan.socket||!same(fresh.map(x=>({...x,agent:null})),plan.layout.map(x=>({...x,agent:null})))||fresh.some(x=>x.agent))throw Error('Native layout changed or agents remain. Review again.');
   verify(state);noWork(state);
   if(workspace){const proof=await finder.reviewWorkspace(plan.name,workspace,state);verify(state);results.push(await finder.applyWorkspace(proof,state));}
   else {const proof=await finder.review(plan.name,state);verify(state);results.push(await finder.apply(proof,state));}
  }catch(error){results.push({id:plan.target||plan.name,state:'retained',reason:error.message});}
  return {results};
 }
 async function reviewWorkspaces(targets,state){
  if(!Array.isArray(targets)||!targets.length||targets.length>30||targets.some(t=>!t||Object.keys(t).length!==2||!names.test(t.name||'')||!workspaceIds.test(t.target||'')))throw Error('Choose up to 30 listed native workspaces.');
  if(new Set(targets.map(t=>t.name+'/'+t.target)).size!==targets.length)throw Error('Duplicate native workspace target.');
  const eligible=[],blocked=[];
  for(const {name,target} of targets){
   try{eligible.push(await review('native-workspace',name,target,state));}
   catch(error){blocked.push({id:name+' / '+target,reason:error.message});}
  }
  return {eligible,blocked};
 }
 async function applyWorkspaces(plans,state,verify=()=>{}){
  const results=[];
  for(const plan of plans){
   const scoped=plan.name+' / '+plan.target;
   try{
    verify(state);noWork(state);
    const outcome=await apply(plan,state,verify);
    for(const r of outcome.results)results.push({...r,id:plan.name+' / '+(r.id||plan.target)});
   }catch(error){results.push({id:scoped,state:'retained',reason:error.message});}
  }
  return {results};
 }
 return {review,apply,reviewWorkspaces,applyWorkspaces};
}
module.exports={createNativeCleanup};
