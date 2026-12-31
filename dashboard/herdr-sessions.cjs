'use strict';
// Native local session management: inspect only, then owner-confirmed stop.
// Never delete persistent sessions or force-kill an endpoint.
const path=require('node:path').win32, c=require('../src/common.cjs'), crypto=require('node:crypto');
const {findHerdr}=require('./open-herdr.cjs');
const reservation=require('../src/recovery/runner-reservation.cjs');
const namePattern=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const canonical=p=>typeof p==='string'&&/^[a-z]:[\\/]/i.test(p)?path.normalize(p).toLowerCase():null;
const restoreError='Saved directory is unavailable. Restore the directory and restart this session.';
function missingDirectory(dir){try{require('node:fs').lstatSync(dir);return false;}catch(e){return e.code==='ENOENT';}}
function isRestorePlaceholder(pane,error,missing=missingDirectory){return error?.herdrErrorCode==='pane_not_found'&&pane?.restore_error===restoreError&&pane.agent_status==='unknown'&&!pane.agent&&!!canonical(pane.cwd)&&missing(pane.cwd);}
const activeStates=new Set(['queued','starting','running','awaiting_report','awaiting_owner_approval']);
function idleState(state){
 const sessions=state?.sessions;
 return !!sessions&&typeof sessions==='object'&&!Array.isArray(sessions)&&!Object.values(sessions).some(s=>!s||!reservation.idle(reservation.inspect(s,c.runnerActive))||!Array.isArray(s.tasks)||s.tasks.some(t=>!t||activeStates.has(t.state)||t.lifecycleRequest!=null));
}
const probeScript=String.raw`$ErrorActionPreference='Stop'
try{
 $all=@(Get-CimInstance Win32_Process -Filter "Name='herdr.exe'")
 $mine=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 function Tokens($p){foreach($m in [regex]::Matches($p.CommandLine,'"([^"]*)"|(\S+)')){if($m.Groups[1].Success){$m.Groups[1].Value}else{$m.Groups[2].Value}}}
 $matches=@()
 foreach($p in $all){
  $a=@(Tokens $p)
  if(-not $p.ExecutablePath -or $p.ExecutablePath -ine $env:MV_HERDR_BIN){'unverified';exit}
  $isDefault=$a.Count -eq 2 -and $a[1] -ceq 'server'
  $isNamed=$a.Count -eq 4 -and $a[1] -ceq '--session' -and $a[3] -ceq 'server'
  # A separate running client could have an environment-pinned endpoint.
  # Unless it can be excluded, do not interrupt any session.
  if(-not ($isDefault -or $isNamed)){if($env:MV_WORKSPACE_ONLY -eq '1'){continue};'client';exit}
  if(($isDefault -and $env:MV_HERDR_DEFAULT -eq '1') -or ($isNamed -and $env:MV_HERDR_DEFAULT -eq '0' -and $a[2] -ceq $env:MV_HERDR_NAME)){
   $owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
   if($owner.ReturnValue -ne 0 -or $owner.Sid -ne $mine -or -not $p.CreationDate){'unverified';exit}
   $matches+=$p
  }
 }
 if($matches.Count -ne 1){'unverified';exit}
 $serverStamp='{0}:{1}' -f $matches[0].ProcessId,([DateTimeOffset]$matches[0].CreationDate).ToUnixTimeMilliseconds()
 # Every reviewed terminal must still be a local owner's idle shell, without
 # child/background processes. The process inventory stays in this script.
 $shellStamps=@()
 if($env:MV_IDLE_SHELLS){
  $allProcs=@(Get-CimInstance Win32_Process)
  foreach($id in $env:MV_IDLE_SHELLS.Split(',')){
   if($id -notmatch '^[1-9]\d*$'){'unverified';exit}
   $rows=@($allProcs|Where-Object ProcessId -eq ([int]$id))
   if($rows.Count -ne 1 -or $rows[0].Name -notin 'powershell.exe','pwsh.exe','cmd.exe' -or -not $rows[0].CreationDate){'unverified';exit}
   if(@($allProcs|Where-Object ParentProcessId -eq ([int]$id)).Count){'shell-busy';exit}
   $own=Invoke-CimMethod -InputObject $rows[0] -MethodName GetOwnerSid
   if($own.ReturnValue -ne 0 -or $own.Sid -ne $mine){'unverified';exit}
   $shellStamps+=('{0}:{1}' -f $rows[0].ProcessId,([DateTimeOffset]$rows[0].CreationDate).ToUnixTimeMilliseconds())
  }
 }
 (@($serverStamp)+@($shellStamps)) -join '|'
}catch{'unverified'}
`;
function createSessionFinder({env=process.env,platform=process.platform,run=c.runCommand,exists=require('node:fs').existsSync,missing=missingDirectory,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 if(platform!=='win32')throw Error('Herdr session controls require Windows.');
 const binary=findHerdr(env,exists);
 if(!binary)throw Error('Herdr executable is unavailable.');
 const localEnv=Object.fromEntries(Object.entries(env).filter(([k])=>!/^HERDR_(?:SESSION|SOCKET_PATH|CLIENT_SOCKET_PATH|ENV|PANE_ID|TAB_ID|WORKSPACE_ID)$/i.test(k)));
 const invoke=async args=>JSON.parse(await run(binary,args,{env:localEnv,timeoutMs:5000}));
 const discover=async()=>{
  const data=await invoke(['session','list','--json']);
  if(!Array.isArray(data.sessions))throw Error('Native Herdr session inventory unavailable.');
  const rows=data.sessions.filter(s=>typeof s?.name==='string'&&namePattern.test(s.name)&&canonical(s.socket_path)&&canonical(s.session_dir)&&typeof s.running==='boolean'&&typeof s.default==='boolean');
  return {rows,invalid:data.sessions.length-rows.length};
 };
 const native=async()=> (await discover()).rows;
 const endpoint=async(name)=>{
  const matches=(await native()).filter(s=>s.name===name);
  if(matches.length!==1||!matches[0].running)throw Error('Session is not a unique running local endpoint.');
  const row=matches[0],root=canonical(env.APPDATA)&&path.join(canonical(env.APPDATA),'herdr');
  const expectedDir=root&&(row.default?root:path.join(root,'sessions',name.toLowerCase()));
  if(!expectedDir||(row.default&&name!=='default')||canonical(row.session_dir)!==expectedDir||canonical(row.socket_path)!==path.join(expectedDir,'herdr.sock'))throw Error('Local Herdr session path is unverified.');
  const prefix=row.default?[]:['--session',name];
  const status=await invoke([...prefix,'status','server','--json']);
  if(status.running!==true||status.compatible!==true||status.endpoint_compatible!==true||status.restart_needed===true||canonical(status.socket)!==canonical(row.socket_path))throw Error('Session endpoint changed or is incompatible.');
  return {row,prefix,socket:canonical(row.socket_path)};
 };
 // The inventory is a display projection only, never a cleanup authorization.
 // Verify the endpoint both before and after reading its complete roster.
 const workspaceRows=async prefix=>{
  const workspaces=(await invoke([...prefix,'workspace','list'])).result?.workspaces;
  if(!Array.isArray(workspaces)||workspaces.some(w=>typeof w?.workspace_id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(w.workspace_id))||new Set(workspaces.map(w=>w.workspace_id)).size!==workspaces.length)throw Error('Native workspace inventory unavailable or ambiguous.');
  return workspaces.map(w=>({id:w.workspace_id,label:typeof w.label==='string'?w.label.replace(/[\x00-\x1f]/g,' ').slice(0,120):'',paneCount:Number.isSafeInteger(w.pane_count)&&w.pane_count>=0?w.pane_count:null}));
 };
 const sameEndpoint=(a,b)=>a.row.name===b.row.name&&a.row.default===b.row.default&&a.socket===b.socket&&canonical(a.row.session_dir)===canonical(b.row.session_dir);
 // A named or differently pinned caller must not treat the default roster
 // as evidence that its managed workspace IDs are absent.
 const managedDefault=first=>first.row.default&&!(env.HERDR_SESSION&&env.HERDR_SESSION!=='default'||
     env.HERDR_SOCKET_PATH&&canonical(env.HERDR_SOCKET_PATH)!==first.socket||
     env.HERDR_CLIENT_SOCKET_PATH||env.HERDR_ENV||env.HERDR_PANE_ID||env.HERDR_TAB_ID||env.HERDR_WORKSPACE_ID);
 const defaultWorkspaceRoster=async()=>{
  const first=await endpoint('default');
  if(!managedDefault(first))throw Error('Managed workspace endpoint is unverified.');
  const rows=await workspaceRows(first.prefix);
  if(!sameEndpoint(first,await endpoint('default')))throw Error('Managed workspace endpoint changed.');
  return rows;
 };
 const panePattern=/^[A-Za-z0-9:_-]{1,64}$/;
 const workspacePattern=/^[A-Za-z0-9_-]{1,64}$/;
 const terminalPin=value=>typeof value==='string'&&value.length>0&&value.length<=256;
 const paneTopology=async(prefix,w)=>{
  const panes=(await invoke([...prefix,'pane','list','--workspace',w.id])).result?.panes;
  if(!Array.isArray(panes)||!panes.length||panes.length!==w.paneCount||panes.some(p=>p?.workspace_id!==w.id||!panePattern.test(p.pane_id||'')||!p.pane_id.startsWith(w.id+':')||!terminalPin(p.terminal_id))||
     new Set(panes.map(p=>p.pane_id)).size!==panes.length||new Set(panes.map(p=>p.terminal_id)).size!==panes.length)throw Error('Workspace pane identity unverified.');
  return panes.map(p=>({pane:p.pane_id,terminal:p.terminal_id}));
 };
 // Resource mode returns internal identity pins to the owner-scoped projection.
 // The legacy session API omits these pins. Both use one workspace and one
 // agent roster per inspected session; no second default roster is needed.
 const list=async({workspacesOnly=false,resourceInventory=false,managedWorkspaceIds=[]}={})=>{
  const {rows,invalid}=await discover(),sessions=[],listed=new Set(),managedIds=new Set(managedWorkspaceIds);
  for(const row of rows){
   if(listed.has(row.name))continue;
   listed.add(row.name);
   const item={name:row.name,running:row.running,default:row.default};
   if(resourceInventory){item.workspaceInspection='skipped';item.agentInspection='skipped';}
   const sameName=rows.filter(candidate=>candidate.name===row.name);
   if(sameName.length!==1){
    item.running=sameName.some(candidate=>candidate.running);
    item.inspection='unavailable';
    if(resourceInventory){item.workspaceInspection='unavailable';item.agentInspection='unavailable';}
    sessions.push(item);continue;
   }
   if(row.running){
    try{
     const first=await endpoint(row.name),{prefix}=first;
     if(resourceInventory&&(first.row.default!==row.default||canonical(first.row.session_dir)!==canonical(row.session_dir)||first.socket!==canonical(row.socket_path)))throw Error('Native session identity changed before inspection.');
     try{
      item.workspaces=await workspaceRows(prefix);
      if(resourceInventory)item.workspaceInspection='verified';
     }catch(error){if(!resourceInventory)throw error;item.workspaceInspection='unavailable';}
     try{
      const agents=workspacesOnly?[]:(await invoke([...prefix,'agent','list'])).result?.agents;
      if(!Array.isArray(agents)||agents.length>32)throw Error('Native agent inventory unavailable.');
      if(!workspacesOnly){
       item.agents=[];
       for(const a of agents){
       const pane=typeof a?.pane_id==='string'&&/^[A-Za-z0-9:_-]{1,64}$/.test(a.pane_id)?a.pane_id:null;
       const status=['idle','done','working','blocked','starting'].includes(a?.agent_status)?a.agent_status:'unknown';
       let process='unverified';
       if(pane){try{
        const info=(await invoke([...prefix,'pane','process-info','--pane',pane])).result?.process_info;
        if(info?.pane_id===pane&&Number.isSafeInteger(info.shell_pid)&&info.shell_pid>0&&Number.isSafeInteger(info.foreground_process_group_id)&&info.foreground_process_group_id>0&&Array.isArray(info.foreground_processes)&&info.foreground_processes.length>0&&info.foreground_processes.every(p=>Number.isSafeInteger(p.pid)&&p.pid>0))
         process=info.foreground_process_group_id!==info.shell_pid?'foreground process active':'shell foreground';
       }catch{}}
       const runtime=typeof a?.agent==='string'&&/^[A-Za-z0-9_.-]{1,32}$/.test(a.agent)?a.agent:'agent';
       item.agents.push({pane:pane||'unknown',runtime,status,process,...(resourceInventory?{
        workspaceId:typeof a?.workspace_id==='string'&&workspacePattern.test(a.workspace_id)?a.workspace_id:null,
        terminal:terminalPin(a?.terminal_id)?a.terminal_id:null,
        nativeName:typeof a?.name==='string'&&a.name.length<=256?a.name:null}: {})});
       }
       if(resourceInventory)item.agentInspection='verified';
      }
     }catch(error){if(!resourceInventory)throw error;delete item.agents;item.agentInspection='unavailable';}
     if(resourceInventory&&managedDefault(first)&&item.workspaceInspection==='verified'){
      item.managedDefault=true;
      for(const w of item.workspaces)if(managedIds.has(w.id)){
       try{w.paneIdentity=await paneTopology(prefix,w);}catch{w.paneIdentity=null;}
      }
     }
     if(!sameEndpoint(first,await endpoint(row.name)))throw Error('Native session changed during inspection.');
     item.inspection=resourceInventory&&(item.workspaceInspection!=='verified'||item.agentInspection!=='verified')?'unavailable':'verified';
     if(resourceInventory)item.verifiedAt=item.inspection==='verified'?c.ISO():null;
    }catch{
     delete item.workspaces;delete item.agents;delete item.managedDefault;
     item.inspection='unavailable';
     if(resourceInventory){item.workspaceInspection='unavailable';item.agentInspection='unavailable';item.verifiedAt=null;}
     // A fresh discovery may explicitly say the original endpoint stopped.
     // A failed status call alone never proves that it stopped or is absent.
     try{
      const latest=(await native()).filter(candidate=>candidate.name===row.name);
      if(latest.length===1&&latest[0].running===false&&latest[0].default===row.default&&canonical(latest[0].session_dir)===canonical(row.session_dir)&&canonical(latest[0].socket_path)===canonical(row.socket_path)){
       item.running=false;delete item.inspection;
       if(resourceInventory){item.workspaceInspection='skipped';item.agentInspection='skipped';}
      }
     }catch{}
    }
   }
   sessions.push(item);
  }
  return resourceInventory?{sessions,invalid}:{sessions};
 };
 const view=async name=>{if(!namePattern.test(name||''))throw Error('Invalid session name.');return endpoint(name);};
 const probe=async(name,workspaceId=null)=>{
  const matches=(await native()).filter(s=>s.name===name);
  if(matches.length!==1||!matches[0].running)throw Error('Session is not a unique running local endpoint.');
  const row=matches[0], root=canonical(env.APPDATA)&&path.join(canonical(env.APPDATA),'herdr');
  const expectedDir=root&&(row.default?root:path.join(root,'sessions',name.toLowerCase()));
  if(!expectedDir||(row.default&&name!=='default')||canonical(row.session_dir)!==expectedDir||canonical(row.socket_path)!==path.join(expectedDir,'herdr.sock'))throw Error('Local Herdr session path is unverified.');
  const prefix=row.default?[]:['--session',name];
  const status=await invoke([...prefix,'status','server','--json']);
  if(status.running!==true||status.compatible!==true||status.endpoint_compatible!==true||status.restart_needed===true||canonical(status.socket)!==canonical(row.socket_path))throw Error('Session endpoint changed or is incompatible.');
  const allSpaces=(await invoke([...prefix,'workspace','list'])).result?.workspaces;
  const allAgents=(await invoke([...prefix,'agent','list'])).result?.agents;
  if(!Array.isArray(allSpaces)||!Array.isArray(allAgents)||allSpaces.some(w=>typeof w?.workspace_id!=='string'||!w.workspace_id)||new Set(allSpaces.map(w=>w.workspace_id)).size!==allSpaces.length)throw Error('Session workspace or agent inventory is unavailable.');
  const workspaces=workspaceId?allSpaces.filter(w=>w.workspace_id===workspaceId):allSpaces;
  const agents=workspaceId?allAgents.filter(a=>!a?.workspace_id||a.workspace_id===workspaceId):allAgents;
  if(workspaceId&&workspaces.length!==1)throw Error('Native workspace is absent or ambiguous.');
  if(!Array.isArray(workspaces)||!Array.isArray(agents)||workspaces.some(w=>typeof w?.workspace_id!=='string'||!w.workspace_id)||new Set(workspaces.map(w=>w.workspace_id)).size!==workspaces.length)throw Error('Session workspace or agent inventory is unavailable.');
  if(agents.length){
   const panes=agents.map(a=>typeof a?.pane_id==='string'&&/^[A-Za-z0-9:_-]{1,64}$/.test(a.pane_id)?a.pane_id:null).filter(Boolean);
   throw Error('Session has open workspaces or agents: '+agents.length+' registered agent(s). Exit their native CLIs normally'+(panes.length?' in '+panes.slice(0,5).join(', '):'')+' before reviewing stop.');
  }
  // Herdr 0.9.5 snapshot restore retains the saved layout, not live
  // shells/scrollback. Only reviewed native idle shells can be stopped.
  // https://github.com/herdrdev/herdr/blob/master/docs/versions/0.9.5/website/src/content/docs/session-state.mdx
  const idlePanes=[],seenPanes=new Set(),seenShells=new Set(),seenTerminals=new Set();
  if(workspaces.length>30)throw Error('Too many open workspaces to verify in one review. Close verified idle workspaces first.');
  for(const w of workspaces){
   const wid=w.workspace_id;
   if(!/^[A-Za-z0-9_-]{1,64}$/.test(wid))throw Error('Native workspace identity is unverified.');
   const panes=(await invoke([...prefix,'pane','list','--workspace',wid])).result?.panes;
   if(!Array.isArray(panes)||!panes.length||panes.length!==w.pane_count||idlePanes.length+panes.length>32)throw Error('Session has open workspaces or agents; complete idle pane inventory could not be verified.');
   for(const p of panes){
    const id=p?.pane_id;
    if(typeof id!=='string'||!/^[A-Za-z0-9:_-]{1,64}$/.test(id)||!id.startsWith(wid+':')||p.workspace_id!==wid||seenPanes.has(id))throw Error('Native pane ownership is ambiguous.');
    const pane=(await invoke([...prefix,'pane','get',id])).result?.pane;
    let info;
    try{info=(await invoke([...prefix,'pane','process-info','--pane',id])).result?.process_info;}catch(error){
     if(!isRestorePlaceholder(pane,error,missing)||pane?.pane_id!==id||pane.workspace_id!==wid||typeof pane.terminal_id!=='string'||!pane.terminal_id||seenTerminals.has(pane.terminal_id))throw error;
     seenPanes.add(id);seenTerminals.add(pane.terminal_id);
     idlePanes.push([wid,id,pane.tab_id||null,pane.terminal_id,canonical(pane.cwd),null,restoreError]);continue;
    }
    const processes=info?.foreground_processes;
    if(pane?.pane_id!==id||pane.workspace_id!==wid||pane.agent||pane.agent_status!=='unknown'||pane.restore_error||!canonical(pane.cwd)||!pane.terminal_id||typeof pane.terminal_id!=='string'||seenTerminals.has(pane.terminal_id)||info?.pane_id!==id||!Number.isSafeInteger(info.shell_pid)||info.shell_pid<=0||info.foreground_process_group_id!==info.shell_pid||!Array.isArray(processes)||processes.length!==1||processes[0].pid!==info.shell_pid||!['powershell.exe','pwsh.exe','cmd.exe'].includes(processes[0].name?.toLowerCase())||seenShells.has(info.shell_pid))throw Error('A session pane is active or its idle shell is unverified; inspect '+id+' in Herdr.');
    seenPanes.add(id);seenShells.add(info.shell_pid);seenTerminals.add(pane.terminal_id);
    const output=await run(binary,[...prefix,'pane','read',id,'--source','recent-unwrapped','--lines','220'],{env:localEnv,timeoutMs:5000});
    idlePanes.push([wid,id,pane.tab_id||null,pane.terminal_id,canonical(pane.cwd),info.shell_pid,crypto.createHash('sha256').update(output).digest('hex')]);
   }
  }
  idlePanes.sort((a,b)=>a[1].localeCompare(b[1]));
  const idleShells=idlePanes.map(p=>p[5]).filter(p=>p!==null);
  const shell=path.join(env.SystemRoot||env.SYSTEMROOT||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const stamp=(await run(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(probeScript,'utf16le').toString('base64')],{env:{...localEnv,MV_HERDR_BIN:binary,MV_HERDR_DEFAULT:row.default?'1':'0',MV_HERDR_NAME:name,MV_IDLE_SHELLS:idleShells.join(','),MV_WORKSPACE_ONLY:workspaceId?'1':'0'},timeoutMs:5000})).trim();
  const stamps=stamp.split('|');
  if(stamps.length!==1+idleShells.length||stamps.some(x=>!/^[1-9]\d*:\d{13}$/.test(x))||stamps.slice(1).some((x,i)=>Number(x.split(':')[0])!==idleShells[i]))throw Error(stamp==='client'?'A Herdr client remains open or cannot be excluded; detach its terminal normally before stopping an idle session.':stamp==='shell-busy'?'An idle-looking shell has child processes; finish them before reviewing stop.':'Native server or idle shell ownership could not be verified.');
  const finalAllSpaces=(await invoke([...prefix,'workspace','list'])).result?.workspaces;
  const finalAllAgents=(await invoke([...prefix,'agent','list'])).result?.agents;
  if(!Array.isArray(finalAllSpaces)||!Array.isArray(finalAllAgents))throw Error('Session inventory changed during review.');
  const finalSpaces=workspaceId?finalAllSpaces.filter(w=>w.workspace_id===workspaceId):finalAllSpaces;
  const finalAgents=workspaceId?finalAllAgents.filter(a=>!a?.workspace_id||a.workspace_id===workspaceId):finalAllAgents;
  const spaceKey=rows=>JSON.stringify(rows.map(w=>[w.workspace_id,w.pane_count]).sort((a,b)=>a[0].localeCompare(b[0])));
  if(!Array.isArray(finalSpaces)||finalSpaces.some(w=>typeof w?.workspace_id!=='string'||!w.workspace_id)||!Array.isArray(finalAgents)||finalAgents.length||spaceKey(workspaces)!==spaceKey(finalSpaces))throw Error('Session workspace or agent inventory changed during review.');
  return {name,prefix,socket:canonical(row.socket_path),stamp,default:row.default,idlePanes,workspaceCount:workspaces.length};
 };
 const review=async(name,state)=>{
  if(!namePattern.test(name||'')||!idleState(state))throw Error('Pending work or running task runner; session stop unavailable.');
  const proof=await probe(name);
  if(JSON.stringify(proof)!==JSON.stringify(await probe(name)))throw Error('Session changed during review.');
  return proof;
 };
 const apply=async(proof,state)=>{
  if(!idleState(state)||JSON.stringify(proof)!==JSON.stringify(await review(proof.name,state)))throw Error('Session changed after review.');
  // A shutdown may end the CLI acknowledgement connection. Verify the
  // endpoint outcome even if that single normal stop invocation reports an
  // error. Never repeat an uncertain stop or infer success from the error.
  try{await run(binary,[...proof.prefix,'server','stop'],{env:localEnv,timeoutMs:5000});}catch{}
  // The acknowledgement can precede endpoint teardown. Read-only polling,
  // never a repeated stop request.
  for(let attempt=0;attempt<8;attempt++){
   try{
    const after=await invoke([...proof.prefix,'status','server','--json']);
    const rows=(await native()).filter(s=>s.name===proof.name);
    if(after.running===false&&canonical(after.socket)===proof.socket&&rows.length===1&&rows[0].running===false&&rows[0].default===proof.default&&canonical(rows[0].socket_path)===proof.socket)return {name:proof.name,state:'stopped'};
   }catch{}
   if(attempt<7)await sleep(500);
  }
  return {name:proof.name,state:'unverified'};
 };
 const reviewWorkspace=async(name,id,state)=>{
  if(!namePattern.test(name||'')||!/^[A-Za-z0-9_-]{1,64}$/.test(id||'')||!idleState(state))throw Error('Pending work or invalid native workspace.');
  if(name==='default'&&Object.values(state.sessions||{}).some(s=>s.ownedLayouts?.[id]))throw Error('This workspace is retained by MultiVision. Use its owned workspace review instead.');
  const proof=await probe(name,id);
  if(JSON.stringify(proof)!==JSON.stringify(await probe(name,id)))throw Error('Native workspace changed during review.');
  return {...proof,workspaceId:id};
 };
 const applyWorkspace=async(proof,state)=>{
  if(JSON.stringify(proof)!==JSON.stringify(await reviewWorkspace(proof.name,proof.workspaceId,state)))throw Error('Native workspace changed after review.');
  try{await run(binary,[...proof.prefix,'workspace','close',proof.workspaceId],{env:localEnv,timeoutMs:5000});}catch{}
  try{const e=await endpoint(proof.name);const rows=(await invoke([...proof.prefix,'workspace','list'])).result?.workspaces;
   if(e.socket===proof.socket&&Array.isArray(rows)&&!rows.some(w=>w.workspace_id===proof.workspaceId))return {id:proof.workspaceId,state:'closed'};
  }catch{}
  return {id:proof.workspaceId,state:'unverified',reason:'Native workspace closure not verified; inspect instead of retrying.'};
 };
 return {list,defaultWorkspaceRoster,review,apply,view,reviewWorkspace,applyWorkspace};
}
async function openSessionView(name,{finder=createSessionFinder(),terminal=require('./open-herdr.cjs'),env=process.env,verify=()=>{}}={}){
 const selected=await finder.view(name);
 const childEnv=Object.fromEntries(Object.entries(env).filter(([key])=>!/^HERDR_(?:SESSION|SOCKET_PATH|CLIENT_SOCKET_PATH|ENV|PANE_ID|TAB_ID|WORKSPACE_ID)$/i.test(key)));
 childEnv.HERDR_SOCKET_PATH=selected.socket;
 const plan=await terminal.prepare({env:childEnv});
 const checked=await finder.view(name);
 if(checked.socket!==selected.socket||checked.row.default!==selected.row.default)throw Error('Session changed while opening.');
 verify();
 return terminal.open(plan,{allowPinnedNewClient:true});
}
module.exports={createSessionFinder,openSessionView,idleState,isRestorePlaceholder};
