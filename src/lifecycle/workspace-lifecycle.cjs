'use strict';
const c=require('../common.cjs');
const reservation=require('../recovery/runner-reservation.cjs');
const crypto=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const outputHash=output=>crypto.createHash('sha256').update(output).digest('hex');
// Herdr can reuse public workspace and pane IDs after a verified close. Keep
// historical claims, but only supersede them when an exact newer owned layout
// proves a distinct terminal epoch. Bare workspace IDs never grant authority.
function supersededLayout(state,prior,current){
 const old=prior?.session,closed=prior?.layout,next=current?.session,layout=current?.layout;
 const valid=(session,record)=>session&&typeof session.id==='string'&&state.sessions[session.id]===session&&session.tag===c.sessionTag(session.id)&&
  record?.ownerId===session.id&&session.ownedLayouts?.[record.workspaceId]===record;
 if(!valid(old,closed)||!valid(next,layout)||old===next||typeof old.ownerId!=='string'||!old.ownerId||old.ownerId!==next.ownerId||closed.workspaceId!==layout.workspaceId||
    old.status!=='closed'||!old.endRequestedAt||old.runnerPid!=null||old.runnerLaunch!=null||!Array.isArray(old.tasks)||
    old.tasks.some(t=>!t||!['completed','reported','failed','cancelled','incomplete','needs_review','needs_attention'].includes(t.state)||t.lifecycleRequest!=null))return false;
 const times=[closed.createdAt,closed.closedAt,old.closedAt,layout.createdAt].map(Date.parse);
 if(!times.every(Number.isFinite)||times[0]>times[1]||times[1]>times[2]||times[2]>=times[3])return false;
 const pins=record=>Array.isArray(record.panes)&&record.panes.length&&record.panes.every(p=>typeof p?.paneId==='string'&&p.paneId.startsWith(record.workspaceId+':')&&typeof p.terminalId==='string'&&p.terminalId)&&
  new Set(record.panes.map(p=>p.paneId)).size===record.panes.length&&new Set(record.panes.map(p=>p.terminalId)).size===record.panes.length;
 if(!pins(closed)||!pins(layout)||closed.panes.some(p=>layout.panes.some(q=>q.terminalId===p.terminalId)))return false;
 const roles=[old.ceo,...Object.values(old.workers||{})].filter(Boolean);
 return roles.every(r=>r.phase==='exited'&&Number.isFinite(Date.parse(r.exitedAt))&&Date.parse(r.exitedAt)<=times[2]&&
  (r.workspaceId!==closed.workspaceId||closed.panes.some(p=>p.paneId===r.paneId&&p.terminalId===(r.allocationTerminalId||r.recoveryOwnership?.terminalId)))&&
  !layout.panes.some(p=>p.terminalId===r.allocationTerminalId||p.terminalId===r.recoveryOwnership?.terminalId));
}
function currentWorkspaceClaim(state,id,claims=null){
 const all=claims??Object.values(state.sessions||{}).filter(session=>Object.hasOwn(session.ownedLayouts||{},id)).map(session=>({session,layout:session.ownedLayouts[id]}));
 const open=all.filter(({layout})=>layout&&!layout.closedAt);
 if(open.length!==1)return null;
 const current=open[0];
 return all.every(prior=>prior===current||supersededLayout(state,prior,current))?current:null;
}
function otherWorkspaceClaim(state,session,layout){
 return Object.values(state.sessions).some(other=>other!==session&&
  [other.ceo,...Object.values(other.workers||{}),...Object.values(other.ownedLayouts||{})].some(r=>r?.workspaceId===layout.workspaceId)&&
  !supersededLayout(state,{session:other,layout:other.ownedLayouts?.[layout.workspaceId]},{session,layout}));
}
function title(project,task){return task?.id ? project.key+" | "+task.id.slice(0,6) : (project.label||project.key)+" | Team";}
function remember(session,record) {
 if(!record?.workspaceId||!record.paneId)return;
 session.ownedLayouts=session.ownedLayouts||{};
 const layout=session.ownedLayouts[record.workspaceId]||{ownerId:session.id,workspaceId:record.workspaceId,panes:[],createdAt:c.ISO()};
 if(layout.ownerId!==session.id)throw new Error('Workspace ownership mismatch');
 if(!layout.panes.some(p=>p.paneId===record.paneId))layout.panes.push({paneId:record.paneId,name:record.name});
 const pane=layout.panes.find(p=>p.paneId===record.paneId);
 const terminalId=record.allocationTerminalId||record.recoveryOwnership?.terminalId;
 if(terminalId&&!pane.terminalId)pane.terminalId=terminalId;
 if(record.exitShellPid&&record.exitShellOutputHash){pane.shellPid=record.exitShellPid;pane.shellOutputHash=record.exitShellOutputHash;}
 if(record.role==='ceo'){
  layout.cwd=record.cwd;
  if(record.phase==='exited')layout.retiredAt=record.exitedAt||c.ISO();
 }
 session.ownedLayouts[record.workspaceId]=layout;
}
async function inspect(layout) {
 const workspaces=(await c.herdr(['workspace','list'],{timeoutMs:5000})).result?.workspaces;
 if(!Array.isArray(workspaces))throw new Error('Workspace roster unavailable');
 const matches=workspaces.filter(w=>w.workspace_id===layout.workspaceId);
 if(matches.length===0)return false;
 if(matches.length!==1)throw new Error('Workspace identity is ambiguous');
 const panes=(await c.herdr(['pane','list','--workspace',layout.workspaceId],{timeoutMs:5000})).result?.panes;
 const agents=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
 if(!Array.isArray(panes)||!Array.isArray(agents)||!panes.length||!layout.panes.length)throw new Error('Workspace contents are unverified');
 const ids=new Set(layout.panes.map(p=>p.paneId));
 if(panes.length!==ids.size||new Set(panes.map(p=>p.pane_id)).size!==ids.size||panes.some(p=>p.workspace_id!==layout.workspaceId||!ids.has(p.pane_id)))throw new Error('Workspace contains extra, missing or moved panes');
 const relevant=agents.filter(a=>a.workspace_id===layout.workspaceId||ids.has(a.pane_id));
 if(relevant.length)throw new Error('Workspace still contains an agent');
 for(const rec of layout.panes){
  const pane=(await c.herdr(['pane','get',rec.paneId],{timeoutMs:3000})).result?.pane;
  const info=(await c.herdr(['pane','process-info','--pane',rec.paneId],{timeoutMs:3000})).result?.process_info;
  require('./worker-exit-proof.cjs').verifyShell({...rec,workspaceId:layout.workspaceId},relevant,pane,info);
  if(rec.terminalId&&pane.terminal_id!==rec.terminalId)throw new Error('Pane terminal changed during inspection');
  if(rec.cwd&&(!pane.cwd||path.resolve(rec.cwd).toLowerCase()!==path.resolve(pane.cwd).toLowerCase()))throw new Error('Pane launch directory changed during inspection');
  if(!rec.shellPid||!rec.shellOutputHash||info.shell_pid!==rec.shellPid)throw new Error('Original idle shell was not recorded or has changed');
  const output=await c.readHerdrPane(rec.paneId,'recent-unwrapped',220,{timeoutMs:5000});
  if(outputHash(output)!==rec.shellOutputHash)throw new Error('Shell output changed since exit; preserve workspace for inspection');
 }
 return true;
}
async function prune(sid,replacementId) {
 return c.withState(async st=>{
  const s=st.sessions[sid];
  if(!s||s.tag!==c.sessionTag(sid)||s.endRequestedAt||s.ceo?.phase!=='ready'||s.ceo.workspaceId!==replacementId)throw new Error('Replacement workspace is not ready and owned');
  const results=[];
  for(const layout of Object.values(s.ownedLayouts||{})){
   if(layout.workspaceId===replacementId||layout.closedAt||!layout.retiredAt)continue;
   try{
    if(layout.ownerId!==sid||otherWorkspaceClaim(st,s,layout))throw new Error('Workspace has another owner record');
    if([s.ceo,...Object.values(s.workers||{})].some(r=>r?.workspaceId===layout.workspaceId&&r.phase!=='exited'))throw new Error('Workspace has a live managed role');
    if(!await inspect(layout)){layout.closedAt=c.ISO();results.push({workspace_id:layout.workspaceId,state:'already_closed'});continue;}
    if(layout.closeRequestedAt)throw new Error('Previous close is uncertain; inspect workspace');
    // Recheck the complete pane set and foreground processes immediately before close.
    if(!await inspect(layout))throw new Error('Workspace changed during inspection');
    layout.closeRequestedAt=c.ISO();
    await c.herdr(['workspace','close',layout.workspaceId],{timeoutMs:5000});
    if(await inspect(layout))throw new Error('Workspace close was not verified');
    layout.closedAt=c.ISO();delete layout.blocker;
    results.push({workspace_id:layout.workspaceId,state:'closed'});
   }catch(e){layout.blocker=e.message;results.push({workspace_id:layout.workspaceId,state:'retained',reason:e.message});}
  }
  return results;
 });
}
async function projectSpaces(directory){
 const st=c.readState(),out=[];
 for(const session of Object.values(st.sessions))for(const layout of Object.values(session.ownedLayouts||{})){
 if(layout.closedAt||!layout.cwd||(directory&&path.resolve(layout.cwd).toLowerCase()!==path.resolve(directory).toLowerCase()))continue;
 let reason=null;
 if(layout.ownerId!==session.id||session.tag!==c.sessionTag(session.id))reason='Ownership mismatch';
 else if(otherWorkspaceClaim(st,session,layout))reason='Workspace has another owner record';
 else if(session.tasks.some(t=>['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(t.state)))reason='Owner has active tasks or approvals';
 else if(!layout.retiredAt)reason='Workspace retirement not verified';
 else if(layout.closeRequestedAt)reason='Previous close is uncertain';
 else if([session.ceo,...Object.values(session.workers||{})].some(r=>r?.workspaceId===layout.workspaceId&&r.phase!=='exited'))reason='Managed role has not verified exit';
 else try{await inspect(layout);}catch(e){reason=e.message;}
 out.push({workspace_id:layout.workspaceId,owner:session.id,project:session.projectKey,checkout:layout.cwd,tasks:session.tasks.map(t=>t.id),safe:!reason,reason});
 }return out;
}
async function guardProject(sid,directory){
 const old=(await projectSpaces(directory)).filter(x=>x.owner!==sid);
 if(old.length)throw new Error('Historical project workspace requires explicit verified cleanup before replacement: '+old.map(x=>x.workspace_id+': '+(x.reason||'verified idle; owner cleanup required')).join('; '));
}

function ownerWorkspace(state,owner,id){
 const selected=currentWorkspaceClaim(state,id),session=selected?.session,layout=selected?.layout;
 if(!session||session.ownerId!==owner||session.tag!==c.sessionTag(session.id)||
    layout.ownerId!==session.id||layout.workspaceId!==id||layout.closedAt)return null;
 const tasks=Array.isArray(session.tasks)?session.tasks:[],milestones=require('../tasks/task-milestones.cjs');
 const active=!Array.isArray(session.tasks)||!reservation.idle(reservation.inspect(session,c.runnerActive))||tasks.some(t=>['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(t.state)||t.lifecycleRequest!=null);
 const terminal=tasks.some(t=>t.state==='failed'&&t.error||
  ['completed','reported'].includes(t.state)&&t.reportPath&&!milestones.requiresOwnerReview(t));
 const other=otherWorkspaceClaim(state,session,layout);
 const live=[session.ceo,...Object.values(session.workers||{})].some(r=>r?.workspaceId===id&&r.phase!=='exited');
 // A saved report may still await human acceptance. Closing its idle
 // terminal must not remove or promote that report's task state.
 const historical=!live&&!active&&session.status==='closed'&&!!session.endRequestedAt&&tasks.length>0&&tasks.every(t=>!milestones.requiresOwnerReview(t)&&['completed','reported','failed','cancelled','incomplete','needs_review','needs_attention'].includes(t.state)&&(t.reportPath||t.error||t.state==='cancelled'));
 const reason=other?'Conflicting workspace ownership':active?'Task or approval still active':
  live||!layout.retiredAt&&!historical?'Managed agent exit has not been verified':
  layout.closeRequestedAt&&!historical?'A previous close is unverified':!terminal&&!historical?'No settled task with a report or failure record':null;
 const taskIds=tasks.slice(-8).map(t=>t.id);
 const proof=outputHash(JSON.stringify([session.id,layout,taskIds,tasks.map(t=>[t.id,t.state,t.reportPath||null])]));
 return {session,layout,historical,public:{id,project:session.projectKey||'Project',tasks:taskIds,previewAvailable:!reason,reason},proof};
}
function ownerWorkspaceRows(state,owner,{limit=30}={}){
 const ids=new Set(Object.values(state.sessions).filter(s=>s.ownerId===owner).flatMap(s=>Object.keys(s.ownedLayouts||{})));
 return [...ids].reverse().map(id=>ownerWorkspace(state,owner,id)?.public).filter(Boolean).slice(0,limit);
}
// An explicit new review of an already-ended workspace is distinct from the
// old managed exit receipt. Never rewrite the original shell/pane evidence.
const restoreUnavailable='Saved directory is unavailable. Restore the directory and restart this session.';
function missingDirectory(dir){
 try{fs.lstatSync(dir);return false;}catch(error){return error.code==='ENOENT';}
}
// A saved restore placeholder has no live terminal. Accept only Herdr's
// explicit restore-error state plus its exact process-info not-found receipt,
// an absent recorded directory and a complete verified idle/placeholder layout.
// This never changes historical managed-exit receipts.
const idleOwnerScript=String.raw`$ErrorActionPreference='Stop'
try{
 $all=@(Get-CimInstance Win32_Process);$mine=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$stamps=@()
 foreach($id in $env:MV_REVIEW_IDLE_SHELLS.Split(',')){
  if($id -notmatch '^[1-9]\d*$'){'unverified';exit}
  $rows=@($all|Where-Object ProcessId -eq ([int]$id));if($rows.Count -ne 1 -or $rows[0].Name -notin 'powershell.exe','pwsh.exe','cmd.exe' -or -not $rows[0].CreationDate){'unverified';exit}
  if(@($all|Where-Object ParentProcessId -eq ([int]$id)).Count){'busy';exit}
  $own=Invoke-CimMethod -InputObject $rows[0] -MethodName GetOwnerSid;if($own.ReturnValue -ne 0 -or $own.Sid -ne $mine){'unverified';exit}
  $stamps+=('{0}:{1}' -f $rows[0].ProcessId,([DateTimeOffset]$rows[0].CreationDate).ToUnixTimeMilliseconds())
 }
 $stamps -join '|'
}catch{'unverified'}
`;
async function relocatedShellStamps(ids){
 if(process.platform!=='win32'||!ids.length||new Set(ids).size!==ids.length)throw Error('Current shell ownership is unverified.');
 const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const stamps=(await c.runCommand(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(idleOwnerScript,'utf16le').toString('base64')],{env:{...process.env,MV_REVIEW_IDLE_SHELLS:ids.join(',')},timeoutMs:5000})).trim().split('|');
 if(stamps.length!==ids.length||stamps.some((stamp,i)=>!new RegExp('^'+ids[i]+':\\d{13}$').test(stamp)))throw Error('Current shell has child processes or its ownership is unverified.');
 return stamps;
}
async function currentIdleTopology(record,{allowRelocated=false}={}){
 const {layout,session}=record;
 const workspaces=(await c.herdr(['workspace','list'],{timeoutMs:5000})).result?.workspaces;
 if(!Array.isArray(workspaces)||workspaces.some(w=>typeof w?.workspace_id!=='string'||!w.workspace_id)||new Set(workspaces.map(w=>w.workspace_id)).size!==workspaces.length)throw new Error('Workspace roster unavailable or ambiguous');
 const matches=workspaces.filter(w=>w.workspace_id===layout.workspaceId);
 const agents=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
 const ids=new Set(layout.panes.map(p=>p.paneId));
 if(!Array.isArray(agents)||!ids.size)throw new Error('Workspace contents are unverified');
 if(agents.some(a=>a.workspace_id===layout.workspaceId||ids.has(a.pane_id)))throw new Error('Workspace still contains an agent');
 // No native close is sent for a workspace missing from the roster. An
 // appearance/reuse between preview and apply changes the review proof.
 if(!matches.length)return {kind:'absent'};
 if(layout.closeRequestedAt)throw new Error('A previous close is unverified; inspect the workspace manually.');
 const panes=(await c.herdr(['pane','list','--workspace',layout.workspaceId],{timeoutMs:5000})).result?.panes;
 if(!Array.isArray(panes)||!panes.length||panes.length>32||new Set(panes.map(p=>p.pane_id)).size!==panes.length||panes.some(p=>p.workspace_id!==layout.workspaceId||typeof p.pane_id!=='string'||!p.pane_id.startsWith(layout.workspaceId+':')))throw new Error('Current workspace panes are unverified');
 const changed=panes.length!==ids.size||panes.some(p=>!ids.has(p.pane_id));
 if(changed&&(!Number.isInteger(matches[0].pane_count)||matches[0].pane_count!==panes.length))throw new Error('Current workspace pane count is unverified.');
 let anchored=false;
 if(changed&&allowRelocated&&record.historical){
  for(const r of layout.panes.filter(r=>r.terminalId&&panes.some(p=>p.pane_id===r.paneId))){
   const observed=(await c.herdr(['pane','get',r.paneId],{timeoutMs:3000})).result?.pane;
   if(observed?.pane_id===r.paneId&&observed.workspace_id===layout.workspaceId&&observed.terminal_id===r.terminalId)anchored=true;
  }
 }
 if(changed&&(!allowRelocated||!record.historical||!anchored))throw new Error('Current workspace contains extra, missing, or moved panes');
 const currentIds=new Set(panes.map(p=>p.pane_id));
 if(agents.some(a=>currentIds.has(a.pane_id)))throw new Error('Workspace still contains an agent');
 const records=changed?panes.map(p=>({paneId:p.pane_id})):layout.panes;
 const normalize=v=>typeof v==='string'&&v?path.resolve(v).toLowerCase():null;
 const allowed=new Set([layout.cwd,session.ceo?.cwd,...Object.values(session.workers||{}).map(r=>r.cwd),...session.tasks.flatMap(t=>[t.approvedAt&&t.worktreePath,t.checkoutIdentity?.path])].map(normalize).filter(Boolean));
 const evidence=[],currentDirectories=[];let relocated=changed,matchedProject=false;
 for(const rec of records){
  const pane=(await c.herdr(['pane','get',rec.paneId],{timeoutMs:3000})).result?.pane;
  if(pane?.pane_id!==rec.paneId||pane.workspace_id!==layout.workspaceId||pane.agent||typeof pane.terminal_id!=='string'||!pane.terminal_id||typeof pane.cwd!=='string'||!path.isAbsolute(pane.cwd) )throw new Error('Current terminal identity or project directory is unverified; inspect its pane manually.');
  // A retired workspace with the same pane IDs but regenerated terminal
  // pins requires a new individual review and current-process ownership proof.
  // Do not turn changed pins into a bulk-close authorization.
  if(!changed&&layout.retiredAt&&rec.terminalId&&pane.terminal_id!==rec.terminalId){
   if(!allowRelocated)throw Error('Terminal changed. Review this workspace individually.');
   relocated=true;
  }
  const known=allowed.has(normalize(pane.cwd));
  if(!known&&!allowRelocated)throw Error('Directory changed. Review this workspace individually or inspect its pane.');
  if(known)matchedProject=true;else relocated=true;
  currentDirectories.push(pane.cwd);
  let info;
  try{info=(await c.herdr(['pane','process-info','--pane',rec.paneId],{timeoutMs:3000})).result?.process_info;}
  catch(error){
   if(!known||error.herdrErrorCode!=='pane_not_found'||pane.restore_error!==restoreUnavailable||pane.agent_status!=='unknown'||!missingDirectory(pane.cwd))throw error;
   evidence.push([rec.paneId,pane.terminal_id,'restore-placeholder',normalize(pane.cwd),pane.restore_error]);
   continue;
  }
  if(pane.restore_error)throw new Error('Restored pane process state is inconsistent; inspect it manually.');
  const pid=require('./worker-exit-proof.cjs').observeIdleShell({...rec,workspaceId:layout.workspaceId},agents,pane,info);
  const output=await c.readHerdrPane(rec.paneId,'recent-unwrapped',220,{timeoutMs:5000});
  evidence.push([rec.paneId,pane.terminal_id,pid,normalize(pane.cwd),outputHash(output)]);
 }
 // Re-read the complete pane/agent roster after observing process state.
 const finalPanes=(await c.herdr(['pane','list','--workspace',layout.workspaceId],{timeoutMs:5000})).result?.panes;
 const finalAgents=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
 if(!Array.isArray(finalPanes)||finalPanes.length!==currentIds.size||new Set(finalPanes.map(p=>p.pane_id)).size!==currentIds.size||finalPanes.some(p=>p.workspace_id!==layout.workspaceId||!currentIds.has(p.pane_id)||!evidence.some(e=>e[0]===p.pane_id&&e[1]===p.terminal_id))||!Array.isArray(finalAgents)||finalAgents.some(a=>a.workspace_id===layout.workspaceId||ids.has(a.pane_id)||currentIds.has(a.pane_id)))throw new Error('Workspace changed during review.');
 const sorted=evidence.sort((a,b)=>a[0].localeCompare(b[0]));
 if(relocated){
  if(!matchedProject||sorted.some(p=>typeof p[2]!=='number')||new Set(sorted.map(p=>p[1])).size!==sorted.length)throw Error('Current workspace cannot be tied to the recorded project; inspect it manually.');
  const stamps=await relocatedShellStamps(sorted.map(p=>p[2]));
  return {kind:'relocated-idle',evidence:sorted,stamps,directories:[...new Set(currentDirectories)].sort()};
 }
 return {kind:'layout',evidence:sorted};
}
async function inspectForReview(record,options){
 try{
  if(!record.layout.retiredAt||record.layout.closeRequestedAt)throw new Error('Original workspace retirement was not recorded or a prior close is uncertain');
  if(!await inspect(record.layout))throw new Error('This workspace is no longer open. Refresh the list.');
  return null;
 }catch(error){
  if(!record.historical)throw error;
  const first=await currentIdleTopology(record,options),again=await currentIdleTopology(record,options);
  if(JSON.stringify(first)!==JSON.stringify(again))throw new Error('Workspace changed during review');
  return again;
 }
}
const reviewProof=(record,observed)=>observed?outputHash(JSON.stringify([record.proof,observed])):record.proof;
async function previewOwnerClose(owner,id,options={}){
 const record=ownerWorkspace(c.readState(),owner,id);
 if(!record||record.public.reason)throw new Error(record?.public.reason||'Workspace is not available for owner cleanup.');
 const observed=await inspectForReview(record,options);
 return {workspace:{...record.public,...(observed?.kind==='absent'?{action:'archive already closed'}:observed?.kind==='relocated-idle'?{action:'Close current idle workspace (directory changed or panes changed): '+observed.directories.join(' | ')}:observed?.evidence?.some(p=>p[2]==='restore-placeholder')?{action:'close restored placeholder'}:{})},proof:reviewProof(record,observed),...(observed?.kind==='relocated-idle'?{allowRelocated:true}:{})};
}
async function closeOwnerWorkspace(owner,id,proof,authorize,options={}){
 return c.withState(async state=>{
  authorize(state);
  const record=ownerWorkspace(state,owner,id);
  if(!record||record.public.reason)throw new Error('Workspace changed. Refresh and review it again.');
  const {layout}=record;
  const observed=await inspectForReview(record,options);
  if(reviewProof(record,observed)!==proof)throw new Error('Workspace changed. Refresh and review it again.');
  if(observed?.kind==='absent'){
   layout.closedAt=c.ISO();delete layout.blocker;
   layout.ownerReviewedCurrentTopology={at:layout.closedAt,digest:outputHash(JSON.stringify(observed)),kind:'already-absent'};
   return {state:'closed',id,alreadyAbsent:true};
  }
  layout.closeRequestedAt=c.ISO();
  try{
   await c.herdr(['workspace','close',id],{timeoutMs:5000});
   if(await inspect(layout))throw new Error('Workspace still open.');
   layout.closedAt=c.ISO();delete layout.blocker;
   if(observed)layout.ownerReviewedCurrentTopology={at:layout.closedAt,digest:outputHash(JSON.stringify(observed))};
   return {state:'closed',id};
  }catch{
   layout.blocker='Workspace close was not verified. Inspect it before trying again.';
   return {state:'unverified',id};
  }
 });
}
async function previewBulkClose(owner,ids){
 if(!Array.isArray(ids)||ids.length>30||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(id)))throw new Error('Choose current listed workspaces.');
 const eligible=[],blocked=[];
 for(const id of ids){try{eligible.push(await previewOwnerClose(owner,id,{allowRelocated:ids.length===1}));}catch(e){blocked.push({id,reason:e.message});}}
 return {eligible,blocked};
}
async function closeBulk(owner,plans,authorize){
 const results=[];
 for(const plan of plans){try{results.push(await closeOwnerWorkspace(owner,plan.workspace.id,plan.proof,authorize,{allowRelocated:plan.allowRelocated===true}));}catch(e){results.push({id:plan.workspace.id,state:'retained',reason:e.message});}}
 return results;
}
module.exports={title,remember,inspect,prune,outputHash,projectSpaces,guardProject,currentWorkspaceClaim,ownerWorkspaceRows,previewOwnerClose,closeOwnerWorkspace,previewBulkClose,closeBulk};
