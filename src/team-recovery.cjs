'use strict';
const path=require('node:path');
const c=require('./common.cjs');
const reservation=require('./recovery/runner-reservation.cjs');
const {ACTIVE_TASKS}=require('./tasks/task-reservations.cjs');
const {observeIdleShell}=require('./lifecycle/worker-exit-proof.cjs');
const workflowCleanup=require('./tasks/workflow-cleanup.cjs');

const records=s=>[...Object.entries(s.workers||{}),['ceo',s.ceo]].filter(([,r])=>r&&r.phase!=='exited');
const pending=s=>!reservation.idle(reservation.inspect(s,c.runnerActive))||!Array.isArray(s.tasks)||s.tasks.some(t=>!t||ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval');
const tagPattern=/^[a-f0-9]{10}$/;
function rows(state,owner) {
 return Object.values(state.sessions).filter(s=>s.ownerId===owner&&tagPattern.test(s.tag)&&records(s).length)
  .map(s=>({team:s.tag,folder:path.basename(s.cwd||'')||s.projectKey||'Recorded project',pending:pending(s)}));
}
function select(state,owner,tag) {
 if(!tagPattern.test(tag||''))throw new Error('Select a listed team.');
 const matches=Object.values(state.sessions).filter(s=>s.tag===tag);
 const s=matches.length===1?matches[0]:null;
 if(!s||s.ownerId!==owner||s.tag!==c.sessionTag(s.id)||state.sessions[s.id]!==s)
  throw new Error('Team ownership could not be verified.');
 if(pending(s))throw new Error('The team still has pending work or a running task runner.');
 const active=records(s);
 if(!active.length)throw new Error('No outstanding reservations remain for this team.');
 if(active.some(([role,r])=>r.role!==role||r.name!==require('./session-identity.cjs').agentName(s,role)||!r.paneId||!r.workspaceId)||
    new Set(active.map(([,r])=>r.paneId)).size!==active.length)
  throw new Error('The recorded team or pane identity is ambiguous.');
 const panes=new Set(active.map(([,r])=>r.paneId));
 if(Object.values(state.sessions).some(other=>other!==s&&records(other).some(([,r])=>panes.has(r.paneId))))
  throw new Error('Another team claims one of these panes.');
 return {s,active};
}
const proofFor=(s,checks)=>{const workflow=workflowCleanup.reviewFingerprint(s);return JSON.stringify([s.id,s.lastHookAt,s.endRequestedAt,checks.map(({r,pid,terminal,prelaunch})=>
 [r.name,r.phase,r.workspaceId,r.paneId,pid,terminal,r.opencodeV2?.shellPid,r.opencodeV2?.taskId,r.opencodeSessionId,r.agentStartedAt,r.exitRequestedAt,prelaunch]),...(workflow?[workflow]:[])]);};

// A failed profile setup can leave a workspace without a persisted launch pin.
// Recover only the matching failed attempt, never infer exit from a missing PID.
function directoryPrelaunch(task,record){
 const v=record.opencodeV2;
 return v.directoryEdit===true&&!v.plainEdit&&!v.create&&!v.readPath&&!v.editPath&&!v.editPaths&&
  require('./tasks/task-scope.cjs').nativeDirectoryEdit(task,record.role)?.model===record.model&&
  require('./project-identity.cjs').equal(task.checkoutIdentity,record.checkoutIdentity);
}
function failedStartup(s,r,deps){
 const v=r.opencodeV2,t=s.tasks[0];
 if(s.tasks.length!==1||!t?.id||t.id!==v.taskId||t.state!=='failed'||t.resumePending||
    !(t.plainFolderEdit&&v.plainEdit===true||directoryPrelaunch(t,r))||t.harnessPlan?.engineer!=='opencode'||
    r.role!=='engineer'||r.harness!=='opencode'||r.phase!=='workspace_created'||
    r.initialized!==false||r.initializationAttemptedAt!==null||r.previousInitialization||
    r.agentStartedAt||r.opencodeSessionId||r.resumeSessionId||r.exitRequestedAt||
    ['profile','exeStamp','fileHash','shellPid'].some(key=>Object.hasOwn(v,key)))return null;
 const fs=require('node:fs'),dir=path.join(deps.DATA_DIR,'diagnostics',s.tag);
 if(r.startupDiagnosticsDir!==dir)return null;
 const from=Date.parse(r.lastUsedAt),until=Date.parse(t.settledAt);
 const files=fs.readdirSync(dir).filter(name=>{
  const match=/^engineer-startup-([0-9]{13})[.]jsonl$/.exec(name);
  return match&&Number(match[1])>=from&&Number(match[1])<=until;
 });
 if(files.length!==1)return null;
 const file=path.join(dir,files[0]),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.size>1024*1024)return null;
 const rows=fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 const end=rows.at(-1),samples=rows.filter(row=>row.kind==='process');
 if(end.stage!=='finished'||end.outcome!=='failed'||end.write_failed!==false||
    samples.length!==2||samples[0].stage!=='before'||samples[1].stage!=='after'||
    !(from<=Date.parse(samples[0].at)&&Date.parse(samples[0].at)<=Date.parse(samples[1].at)&&
      Date.parse(samples[1].at)<=Date.parse(end.at)&&Date.parse(end.at)<=until))return null;
 const pid=samples[0].shell_pid;
 if(!Number.isSafeInteger(pid)||pid<=0||!samples.every(p=>p.shell_pid===pid&&
    p.foreground_process_group_id===pid&&p.foreground_processes?.length===1&&
    p.foreground_processes[0].pid===pid&&['powershell.exe','pwsh.exe'].includes(p.foreground_processes[0].name)))return null;
 return {pid,file:files[0],finished:end.at};
}

// Owner review only. Never relax automatic cleanup or adopt the replacement shell.
async function exitedOnWindows(s,r,pid,deps){
 const {shellPid,taskId}=r.opencodeV2;
 if((deps.platform??process.platform)!=='win32'||r.harness!=='opencode'||r.phase!=='exiting'||
    !Number.isSafeInteger(shellPid)||shellPid<=0||!Number.isSafeInteger(pid)||
    !r.opencodeSessionId||!taskId||!s.tasks.some(t=>t.id===taskId&&t.state==='failed')||
    !(Date.parse(r.exitRequestedAt)>=Date.parse(r.agentStartedAt)))return false;
 return windowsExitProbe(shellPid,pid,deps);
}
async function windowsExitProbe(shellPid,pid,deps){
 if((deps.platform??process.platform)!=='win32'||!Number.isSafeInteger(pid)||pid<=0)return false;
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 // Only validated integer PIDs enter the script. Do not collect command lines.
 const script="$ErrorActionPreference='Stop'; $all=Get-Process; "+
  "if($all.Id -contains "+shellPid+" -or $all.ProcessName -contains 'opencode'){exit 1}; "+
  "$shell=$all | Where-Object Id -eq "+pid+"; "+
  "if($shell.ProcessName -in 'powershell','pwsh','cmd','bash'){'verified'}";
 try{return (await deps.runCommand(exe,['-NoProfile','-NonInteractive','-Command',script],{timeoutMs:3000})).trim()==='verified';}
 catch{return false;}
}
async function windowsPrelaunchProbe(original,pid,deps){
 if(original!==pid)return windowsExitProbe(original,pid,deps);
 if((deps.platform??process.platform)!=='win32'||!Number.isSafeInteger(pid)||pid<=0)return false;
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 // Both startup samples and both live Herdr samples pin the same idle shell.
 // Confirm that process still exists and no native OpenCode process survived.
 const script="$ErrorActionPreference='Stop'; $all=Get-Process; "+
  "if($all.ProcessName -contains 'opencode'){exit 1}; "+
  "$shell=$all | Where-Object Id -eq "+pid+"; "+
  "if($shell.ProcessName -in 'powershell','pwsh','cmd','bash'){'verified'}";
 try{return (await deps.runCommand(exe,['-NoProfile','-NonInteractive','-Command',script],{timeoutMs:3000})).trim()==='verified';}
 catch{return false;}
}
// Only owner recovery may reconcile a vanished workspace. Require a newer local
// server and no surviving native CLI workers, including detached processes.
async function retiredServer(s,active,agents,herdr,deps){
 if((deps.platform??process.platform)!=='win32'||!Array.isArray(agents)||agents.length||
    !(s.status==='ending'&&s.endRequestedAt||s.tasks.length===1&&s.tasks[0].state==='failed'))return null;
 const last=[],shells=[];
 for(const [role,r] of active){
  if(!['ready','exiting'].includes(r.phase)||!r.paneId.startsWith(r.workspaceId+':')||
     !(role==='ceo'&&(!r.harness||r.harness==='codex')||role==='engineer'&&r.harness==='opencode'&&
       r.opencodeV2?.taskId&&r.opencodeV2.taskId===s.tasks[0]?.id&&r.opencodeSessionId))return null;
  last.push(Date.parse(r.lastUsedAt||r.agentStartedAt));
  if(r.opencodeV2){
   if(!Number.isSafeInteger(r.opencodeV2.shellPid)||r.opencodeV2.shellPid<=0)return null;
   shells.push(r.opencodeV2.shellPid);
  }
  for(const date of [r.agentStartedAt,r.exitRequestedAt,s.lastHookAt,s.endRequestedAt])if(date)last.push(Date.parse(date));
 }
 if(!last.every(Number.isFinite))return null;
 // A restarted server may have an unrelated client and Codex daemon helpers.
 // Extend the proof only for a single exiting, fully pinned Codex coordinator
 // whose other managed workers are already verified exited.
 const rec=active.length===1&&active[0][0]==='ceo'?active[0][1]:null,e=rec?.recoveryOwnership;
 const projects=require('./project-identity.cjs');
 let extended=!!(rec?.harness==='codex'&&rec.phase==='exiting'&&rec.initialized&&rec.codexSessionId&&
  rec.initializationTranscriptId&&!rec.resumeSessionId&&Date.parse(rec.exitRequestedAt)>=Date.parse(rec.agentStartedAt)&&
  s.tasks.length===1&&s.tasks[0].state==='failed'&&!s.tasks[0].lifecycleRequest&&
  Object.values(s.workers||{}).every(w=>w.phase==='exited')&&e?.schema===1&&
  e.workspaceId===rec.workspaceId&&e.paneId===rec.paneId&&e.tabId===rec.tabId&&
  e.terminalId&&e.terminalId===rec.allocationTerminalId&&Number.isSafeInteger(e.shellPid)&&e.shellPid>0&&
  projects.equal(s.projectIdentity,rec.projectIdentity)&&projects.equal(e.projectIdentity,rec.projectIdentity)&&
  projects.equal(e.checkoutIdentity,rec.checkoutIdentity));
 if(extended){try{projects.assertDirectory(rec.checkoutIdentity,rec.cwd);shells.push(e.shellPid);}catch{extended=false;}}
 const spaces=(await herdr(['workspace','list'],{timeoutMs:3000})).result?.workspaces;
 if(!Array.isArray(spaces)||spaces.some(w=>!w?.workspace_id||active.some(([,r])=>r.workspaceId===w.workspace_id)))return null;
 const exe=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 // Emit only the server identity. Exclude desktop helpers only when their
 // parent, executable, mode and creation time all agree.
 const script=String.raw`
 $ErrorActionPreference='Stop'
 $allowExtended=${extended?'$true':'$false'}
 $processes=@(Get-Process)
 foreach($old in @(${shells.join(',')})){if($processes.Id -contains $old){exit 1}}
 $all=@(Get-CimInstance Win32_Process -Filter "Name='herdr.exe' OR Name='codex.exe' OR Name='opencode.exe' OR Name='ChatGPT.exe'")
 $native=@($all | Where-Object Name -in 'herdr.exe','codex.exe','opencode.exe')
 $actual=@($processes | Where-Object ProcessName -in 'herdr','codex','opencode')
 if((($native.ProcessId | Sort-Object) -join ',') -ne (($actual.Id | Sort-Object) -join ',')){exit 1}
 $herdr=@($all | Where-Object Name -eq 'herdr.exe')
 $servers=@($herdr | Where-Object CommandLine -match '\sserver(\s|$)')
 if($servers.Count -ne 1 -or $all.Name -contains 'opencode.exe' -or (!$allowExtended -and $herdr.Count -ne 1)){exit 1}
 $server=$servers[0]
 if(!$server.ExecutablePath -or !$server.CreationDate -or $server.CommandLine -match '\s--session(\s|=|$)'){exit 1}
 foreach($client in ($herdr | Where-Object ProcessId -ne $server.ProcessId)){
  if(!$allowExtended -or $client.ExecutablePath -ne $server.ExecutablePath -or !$client.CreationDate -or
     $client.CreationDate -le $server.CreationDate -or
     ($client.CommandLine -replace ('^\s*"?'+[regex]::Escape($client.ExecutablePath)+'"?\s*'),'').Trim() -ne 'client'){exit 1}
 }
 $daemonRoot=Join-Path $env:USERPROFILE '.codex\packages\app-server-daemon\releases'
 $daemonPath='^'+[regex]::Escape($daemonRoot)+'\\[0-9][a-zA-Z0-9._-]+\\bin\\codex\.exe$'
 $daemons=@()
 foreach($p in ($all | Where-Object Name -eq 'codex.exe')){
  if(!$p.CreationDate -or !$p.ExecutablePath -or !$p.CommandLine -or $p.CreationDate -ge $server.CreationDate){exit 1}
  $parent=$all | Where-Object ProcessId -eq $p.ParentProcessId
  if($parent -and $parent.Name -eq 'ChatGPT.exe' -and $parent.CreationDate -lt $p.CreationDate -and
     $p.CommandLine -match '\s(app-server|exec-server)(\s|$)' -and
     $p.ExecutablePath -eq (Join-Path (Split-Path $parent.ExecutablePath) 'resources\codex.exe')){continue}
  if(!$allowExtended -or $p.ExecutablePath -notmatch $daemonPath -or
     $p.CommandLine -notmatch '\sapp-server(\s|$)' -or $p.CommandLine -match '\s(resume|exec|--session)(\s|=|$)' -or
     ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() -le ${Math.max(...last)} -or $p.ParentProcessId -le 0){exit 1}
  $daemons+= $p
 }
 # The managed daemon and its plain app-server companion must have the
 # same release executable, original parent and closely spaced launch times.
 foreach($p in $daemons){
  $managed=$p.CommandLine -match '\s--managed-daemon(\s|$)'
  $peers=@($daemons | Where-Object { $_.ProcessId -ne $p.ProcessId -and
    $_.ExecutablePath -eq $p.ExecutablePath -and $_.ParentProcessId -eq $p.ParentProcessId -and
    ($_.CommandLine -match '\s--managed-daemon(\s|$)') -ne $managed -and
    [math]::Abs(($_.CreationDate-$p.CreationDate).TotalSeconds) -le 5 })
  if($peers.Count -ne 1){exit 1}
 }
 '{0}:{1}' -f $server.ProcessId,([DateTimeOffset]$server.CreationDate).ToUnixTimeMilliseconds()`;
 const stamp=(await deps.runCommand(exe,['-NoProfile','-NonInteractive','-Command',script],{timeoutMs:5000})).trim();
 if(!/^[1-9]\d*:\d{13}$/.test(stamp)||Number(stamp.split(':')[1])<=Math.max(...last))return null;
 return active.map(([,r])=>({r,retired:true,terminal:'retired:'+stamp}));
}
// A single fresh Codex CEO can lose its whole workspace on the same server.
// Owner recovery must prove original shell and native process absence, not
// infer exit from the vanished pane. No process is terminated here.
async function vanishedCodex(s,active,agents,herdr,deps){
 if((deps.platform??process.platform)!=='win32'||s.status!=='ending'||!s.endRequestedAt||
    !Array.isArray(agents)||agents.length||active.length!==1||active[0][0]!=='ceo'||
    s.tasks.length!==1||s.tasks[0]?.lifecycleRequest||Object.values(s.workers||{}).some(r=>r.phase!=='exited'))return null;
 const r=active[0][1],e=r.recoveryOwnership,projects=require('./project-identity.cjs');
 const cutoff=Date.parse(s.registeredAt),created=Date.parse(s.tasks[0].createdAt),started=Date.parse(r.agentStartedAt);
 if(r.harness!=='codex'||!['ready','exiting'].includes(r.phase)||!r.initialized||r.resumeSessionId||
    typeof r.codexSessionId!=='string'||!r.codexSessionId||!r.initializationTranscriptId||
    !Number.isSafeInteger(cutoff)||!Number.isSafeInteger(created)||!Number.isSafeInteger(started)||cutoff>created||created>started||
    e?.schema!==1||e.workspaceId!==r.workspaceId||e.paneId!==r.paneId||e.tabId!==r.tabId||
    !e.terminalId||e.terminalId!==r.allocationTerminalId||!Number.isSafeInteger(e.shellPid)||e.shellPid<=0||
    !projects.equal(s.projectIdentity,r.projectIdentity)||!projects.equal(r.projectIdentity,e.projectIdentity)||
    !projects.equal(r.checkoutIdentity,e.checkoutIdentity))return null;
 // The original folder must still be the same real directory.
 try{projects.assertDirectory(r.checkoutIdentity,r.cwd);}catch{return null;}
 const spaces=(await herdr(['workspace','list'],{timeoutMs:3000})).result?.workspaces;
 if(!Array.isArray(spaces)||spaces.some(w=>!w?.workspace_id||w.workspace_id===r.workspaceId))return null;
 const exe=path.win32.join(process.env.SystemRoot||'C:\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 // Match process metadata only; do not return command lines or inspect user data.
 const script=String.raw`
 $ErrorActionPreference='Stop'
 if(Get-Process -Id ${e.shellPid} -ErrorAction SilentlyContinue){exit 1}
 $native=@(Get-CimInstance Win32_Process -Filter "Name='codex.exe' OR Name='opencode.exe'")
 $actual=@(Get-Process codex,opencode -ErrorAction SilentlyContinue)
 if((($native.ProcessId | Sort-Object) -join ',') -ne (($actual.Id | Sort-Object) -join ',')){exit 1}
 foreach($p in $native){if(!$p.CreationDate -or ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() -ge ${cutoff}){exit 1}}
 $herdr=@(Get-CimInstance Win32_Process -Filter "Name='herdr.exe'" | Where-Object CommandLine -match '\sserver(\s|$)')
 if($herdr.Count -ne 1 -or !$herdr[0].CreationDate -or $herdr[0].CommandLine -match '--session'){exit 1}
 'vanished:{0}:{1}:{2}' -f $herdr[0].ProcessId,([DateTimeOffset]$herdr[0].CreationDate).ToUnixTimeMilliseconds(),(($native.ProcessId | Sort-Object) -join ',')`;
 let stamp;
 try{stamp=(await deps.runCommand(exe,['-NoProfile','-NonInteractive','-Command',script],{timeoutMs:5000})).trim();}catch{return null;}
 if(!/^vanished:[1-9]\d*:\d{13}:(?:[1-9]\d*(?:,[1-9]\d*)*)?$/.test(stamp))return null;
 return [{r,vanished:true,terminal:stamp}];
}
async function inspect(s,active,herdr,deps=c) {
 const roster=async()=> (await herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
 const observe=async agents=>{
  const checks=[];
  for(const [,r] of active){
   let pane,process;
   try{pane=(await herdr(['pane','get',r.paneId],{timeoutMs:3000})).result?.pane;}
   catch{
    if(!checks.length){
     const retired=await retiredServer(s,active,agents,herdr,deps).catch(()=>null);
     if(retired)return retired;
     const vanished=await vanishedCodex(s,active,agents,herdr,deps).catch(()=>null);
     if(vanished)return vanished;
    }
    throw new Error('Recorded pane unavailable');
   }
   try{process=(await herdr(['pane','process-info','--pane',r.paneId],{timeoutMs:3000})).result?.process_info;}
   catch{throw new Error('Recorded process unavailable');}
   const pid=observeIdleShell(r,agents,pane,process);
   let prelaunch;
   if(r.opencodeV2&&!Object.hasOwn(r.opencodeV2,'shellPid')){
    try{prelaunch=failedStartup(s,r,deps);}catch{prelaunch=null;}
    if(!prelaunch||!(await windowsPrelaunchProbe(prelaunch.pid,pid,deps)))
     throw new Error('OpenCode startup exit unverified; reservation retained');
   }else if(r.opencodeV2&&pid!==r.opencodeV2.shellPid&&!(await exitedOnWindows(s,r,pid,deps)))
    throw new Error('Original OpenCode 2.5 foreground shell changed; reservation retained');
   checks.push({r,pid,prelaunch,terminal:pane.terminal_id||null,pane,process});
  }
  return checks;
 };
 const first=await observe(await roster());
 // A native worker can resume before it appears in the roster.
 const checks=await observe(await roster());
 const proof=proofFor(s,checks);
 if(proof!==proofFor(s,first)){
  throw new Error('The team changed during verification. Review it again.');
 }
 return {checks,proof};
}
async function recover(owner,tag,expected,verify=()=>{},deps=c) {
 return deps.withState(async state=>{
  verify(state);
  const {s,active}=select(state,owner,tag);
  const {checks,proof}=await inspect(s,active,deps.herdr,deps);
  verify(state);
  if(expected===undefined)return {proof};
  if(proof!==expected)throw new Error('The team changed after review. Review it again.');
  const at=c.ISO();
  for(const {r,pid,retired,prelaunch,vanished} of checks){
   r.phase='exited';r.exitedAt=at;
   if(vanished)r.exitVerification='owner_verified_vanished_codex_process';
    else if(retired)r.exitVerification='owner_verified_retired_server';
   else if(prelaunch)r.exitVerification='owner_verified_failed_prelaunch';
   else if(r.opencodeV2&&pid!==r.opencodeV2.shellPid)r.exitVerification='owner_reconciled_windows_process_exit';
   else {r.exitShellPid=pid;r.exitVerification='owner_reconciled_foreground_shell';}
  }
  s.endRequestedAt=s.endRequestedAt||at;s.closedAt=at;s.status='closed';
  workflowCleanup.recordReviewedClosure(s,owner,checks,proof);
  return {team:tag,state:'closed'};
 });
}
function recoveryMessage(error){
 const reason=error.message;
 if(reason==='OpenCode startup exit unverified; reservation retained')
  return 'OpenCode startup was not confirmed. Check for live OpenCode processes and the original team before reviewing again.';
 if(reason==='Recorded pane unavailable')return 'Herdr could not find or read the saved pane. Check the original workspace in Herdr.';
 if(reason==='Recorded process unavailable')return 'Herdr could not read the terminal process. Check the pane in Herdr and try again.';
 if(reason==='Original OpenCode 2.5 foreground shell changed; reservation retained')
  return 'The original OpenCode shell changed. Its exit could not be verified, so this team remains blocked.';
 if(reason==='The team still has pending work or a running task runner.')
  return 'Finish pending work or review the approval in the original chat first.';
 if(reason==='An agent still occupies the recorded identity or pane')
  return 'An agent is still registered. Check the original chat and end the team there only if idle.';
 if(reason==='Foreground shell ownership is unverified; reservation retained')
  return 'The terminal is not confirmed idle. Check it in Herdr and review again after work finishes.';
 if(reason==='Owned pane is missing, moved, or still reports an agent')
  return 'The original pane is missing, moved or occupied. Check the team in Herdr before retrying.';
 if(reason==='Another team claims one of these panes.')
  return 'Two teams claim the same pane. Leave both reservations in place and check their original chats.';
 if(reason==='The recorded team or pane identity is ambiguous.'||reason==='Team ownership could not be verified.')
  return 'The saved team or pane identity could not be verified. Check the original owner chat.';
 if(reason==='An agent is not ready for an idle managed stop')return 'An agent is active or not ready for a normal stop. Inspect it in Herdr; no stop was sent.';
 if(reason==='Exact live agent could not be verified'||reason==='Live agent terminal or process identity is unverified'||reason==='Live agent directory changed')return 'The exact live terminal or agent could not be verified. Inspect its original session first.';
 if(reason==='Team changed during stop review'||reason==='Team changed after review'||reason==='Team changed; stop retained for inspection')return 'Team state changed. Refresh and review its current state again.';
 if(reason==='The team changed during verification. Review it again.'||reason==='The team changed after review. Review it again.')
  return 'The team changed during review. Check its current state and review again.';
 return 'Could not verify the team. Check the Herdr connection and the original panes, then retry.';
}
// Explicit dashboard stop of an idle, still-registered team. This is a
// distinct action from reconciling already-exited agents; never claim exit
// based on an idle agent. The targeted runner path emits normal exit receipts.
async function liveStopProof(owner,tag,state,deps=c){
 const {s,active}=select(state,owner,tag);
 const roster=(await deps.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
 if(!Array.isArray(roster))throw new Error('Agent roster unavailable');
 const evidence=[];
 for(const [role,r] of active){
  const matches=roster.filter(a=>a.name===r.name||a.pane_id===r.paneId);
  if(matches.length!==1)throw new Error('Exact live agent could not be verified');
  const a=matches[0];
  if(a.name!==r.name||a.pane_id!==r.paneId||a.workspace_id!==r.workspaceId||
     !['idle','done'].includes(a.agent_status)||a.interactive_ready!==true||r.exitRequestedAt)
   throw new Error('An agent is not ready for an idle managed stop');
  const pane=(await deps.herdr(['pane','get',r.paneId],{timeoutMs:3000})).result?.pane;
  const process=(await deps.herdr(['pane','process-info','--pane',r.paneId],{timeoutMs:3000})).result?.process_info;
  if(pane?.pane_id!==r.paneId||pane.workspace_id!==r.workspaceId||!pane.terminal_id||
     process?.pane_id!==r.paneId||!Number.isSafeInteger(process.shell_pid)||process.shell_pid<=0||
     !Array.isArray(process.foreground_processes)||!process.foreground_processes.length||
     !Number.isSafeInteger(process.foreground_process_group_id)||process.foreground_process_group_id<=0)
   throw new Error('Live agent terminal or process identity is unverified');
  require('./agent-adapters.cjs').assertLive(r,a);
  if(r.cwd&&(!pane.cwd||path.resolve(r.cwd).toLowerCase()!==path.resolve(pane.cwd).toLowerCase()))throw new Error('Live agent directory changed');
  const screen=await deps.readHerdrPane(r.paneId,'recent-unwrapped',220,{timeoutMs:5000});
  const hash=require('node:crypto').createHash('sha256').update(screen).digest('hex');
  evidence.push([role,r.name,r.phase,r.workspaceId,r.paneId,pane.terminal_id,process.shell_pid,process.foreground_process_group_id,process.foreground_processes.map(p=>[p.pid,p.name]),a.agent_status,a.interactive_ready,hash]);
 }
 return JSON.stringify([s.id,s.tag,s.lastHookAt,s.endRequestedAt,s.tasks.map(t=>[t.id,t.state]),evidence]);
}
async function reviewOwnerTeam(owner,tag,verify=()=>{},deps=c){
 // No registry writes (including incidental milestone sync) during preview.
 const read=deps.readState||c.readState;
 const state=read();verify(state);
 try{
  const {s,active}=select(state,owner,tag);
  const {proof}=await inspect(s,active,deps.herdr,deps);
  verify(read());
  return {team:tag,action:'release',proof};
 }catch{
  const proof=await liveStopProof(owner,tag,read(),deps);
  const next=read();verify(next);
  if(proof!==await liveStopProof(owner,tag,next,deps))throw new Error('Team changed during stop review');
  return {team:tag,action:'stop',proof};
 }
}
async function applyOwnerTeam(owner,plan,verify=()=>{},deps=c){
 if(plan.action==='release')return recover(owner,plan.team,plan.proof,verify,deps);
 if(plan.action!=='stop')throw new Error('Review a current team action');
 const sid=await deps.withState(async state=>{
  verify(state);
  const first=await liveStopProof(owner,plan.team,state,deps);
  if(first!==plan.proof||first!==await liveStopProof(owner,plan.team,state,deps))throw new Error('Team changed after review');
  const {s}=select(state,owner,plan.team);
  s.endRequestedAt=s.endRequestedAt||c.ISO();s.status='ending';
  return s.id;
 });
 // Target only this reviewed owner. A retry is a normal recheck of the
 // original runner's idempotent exit path, never a forced process kill.
 const runner=require('./runner.cjs');
 const baseline=new Map(JSON.parse(plan.proof)[5].map(e=>[e[0],e]));
 const deadline=Date.now()+25000;
 do{
  const done=await deps.withState(async state=>{
   verify(state);
   const s=state.sessions[sid];
   if(!s||s.ownerId!==owner||s.tag!==plan.team||s.tag!==c.sessionTag(s.id)||pending(s)||!s.endRequestedAt)throw new Error('Team changed; stop retained for inspection');
   const all=(await deps.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
   if(!Array.isArray(all))throw new Error('Agent roster unavailable');
   const retire=async(role,r)=>{
    if(!r||r.phase==='exited')return;
    const e=baseline.get(role);
    if(!e||e[1]!==r.name||e[3]!==r.workspaceId||e[4]!==r.paneId)throw new Error('Team changed; stop retained for inspection');
    // Before sending a new native exit, recheck the same verified idle
    // foreground, terminal and screen fingerprint from the owner preview.
    if(!r.exitRequestedAt){
      const hits=all.filter(a=>a.name===r.name||a.pane_id===r.paneId),a=hits[0];
      if(hits.length!==1||a.name!==r.name||a.workspace_id!==r.workspaceId||a.pane_id!==r.paneId||!['idle','done'].includes(a.agent_status)||a.interactive_ready!==true||r.phase!==e[2])throw new Error('Team changed; stop retained for inspection');
      const pane=(await deps.herdr(['pane','get',r.paneId],{timeoutMs:3000})).result?.pane;
      const process=(await deps.herdr(['pane','process-info','--pane',r.paneId],{timeoutMs:3000})).result?.process_info;
      const screen=await deps.readHerdrPane(r.paneId,'recent-unwrapped',220,{timeoutMs:5000});
      const hash=require('node:crypto').createHash('sha256').update(screen).digest('hex');
      if(pane?.terminal_id!==e[5]||pane.pane_id!==r.paneId||pane.workspace_id!==r.workspaceId||process?.pane_id!==r.paneId||process.shell_pid!==e[6]||process.foreground_process_group_id!==e[7]||
         JSON.stringify(process.foreground_processes?.map(p=>[p.pid,p.name]))!==JSON.stringify(e[8])||hash!==e[11])throw new Error('Team changed; stop retained for inspection');
    }
    await runner.tryRetire(sid,role,s,all,[]);
   };
   for(const [role,r] of Object.entries(s.workers||{}))await retire(role,r);
   if(Object.values(s.workers||{}).every(r=>r.phase==='exited'))await retire('ceo',s.ceo);
   if([s.ceo,...Object.values(s.workers||{})].some(r=>r&&r.phase!=='exited'))return false;
   s.status='closed';s.closedAt=c.ISO();return true;
  });
  if(done)return {team:plan.team,state:'closed'};
  await c.sleep(750);
 }while(Date.now()<deadline);
 return {team:plan.team,state:'awaiting-exit',reason:'Managed stop requested; verify exit before workspace close.'};
}
async function reviewAllTeams(owner,tags,verify=()=>{},deps=c){
 if(!Array.isArray(tags)||tags.length>30||new Set(tags).size!==tags.length||tags.some(tag=>!tagPattern.test(tag)))throw new Error('Choose current listed teams');
 const eligible=[],blocked=[];
 for(const tag of tags)try{eligible.push(await reviewOwnerTeam(owner,tag,verify,deps));}catch(e){blocked.push({team:tag,reason:recoveryMessage(e)});}
 return {eligible,blocked};
}
async function applyAllTeams(owner,plans,verify=()=>{},deps=c){
 const results=[];
 for(const plan of plans)try{results.push(await applyOwnerTeam(owner,plan,verify,deps));}catch(e){results.push({team:plan.team,state:'retained',reason:recoveryMessage(e)});}
 return results;
}
module.exports={rows,inspect,recover,recoveryMessage,reviewOwnerTeam,applyOwnerTeam,reviewAllTeams,applyAllTeams};
