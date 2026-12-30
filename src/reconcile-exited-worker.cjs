'use strict';
const c=require('./common.cjs');
const {ACTIVE_TASKS}=require('./tasks/task-reservations.cjs');

function observeIdleShell(record,roster,pane,processInfo) {
 if(!Array.isArray(roster))throw new Error('Agent roster unavailable');
 if(roster.some(a=>a.name===record.name||a.pane_id===record.paneId))throw new Error('An agent still occupies the recorded identity or pane');
 if(pane?.pane_id!==record.paneId||pane?.workspace_id!==record.workspaceId||pane.agent)
  throw new Error('Owned pane is missing, moved, or still reports an agent');
 const p=processInfo, processes=p?.foreground_processes;
 if(p?.pane_id!==record.paneId||!Number.isInteger(p.shell_pid)||p.shell_pid<=0||
  p.foreground_process_group_id!==p.shell_pid||!Array.isArray(processes)||processes.length!==1||
  processes[0].pid!==p.shell_pid||!['powershell.exe','pwsh.exe','cmd.exe','bash.exe','bash','zsh','fish','sh'].includes(processes[0].name?.toLowerCase()))
  throw new Error('Foreground shell ownership is unverified; reservation retained');
 return p.shell_pid;
}
function verifyShell(record,roster,pane,processInfo) {
 const pid=observeIdleShell(record,roster,pane,processInfo);
 if(record.opencodeV2?.terminalId&&pane.terminal_id!==record.opencodeV2.terminalId)throw Error('Original OpenCode 2.5 terminal changed; reservation retained');
 if(record.opencodeV2&&pid!==record.opencodeV2.shellPid)
  throw new Error('Original OpenCode 2.5 foreground shell changed; reservation retained');
 return pid;
}
function verifyPendingV2Exit(record,first,second){
 const a=first?.pane,b=second?.pane;
 if(!record.opencodeV2||first===second||a===b||first.processInfo===second.processInfo||
    typeof a?.terminal_id!=='string'||!a.terminal_id||a.terminal_id!==b?.terminal_id||
    (record.tabId&&(a.tab_id!==record.tabId||b.tab_id!==record.tabId))||
    (record.opencodeV2.terminalId&&a.terminal_id!==record.opencodeV2.terminalId))
  throw Error('Original OpenCode terminal identity is unverified; reservation retained');
 const x=verifyShell(record,first.roster,a,first.processInfo),y=verifyShell(record,second.roster,b,second.processInfo);
 if(x!==y)throw Error('Original OpenCode shell changed across exit verification');
 return y;
}
function verifyPendingCodexExit(record,first,second){
 const a=first?.pane,b=second?.pane;
 if(record.harness!=='codex'||first===second||a===b||first.processInfo===second.processInfo||
    ((a?.tab_id||b?.tab_id)&&(a?.tab_id!==b?.tab_id||record.tabId&&a.tab_id!==record.tabId))||
    (record.allocationTerminalId&&(a?.terminal_id!==record.allocationTerminalId||b?.terminal_id!==record.allocationTerminalId))||
    (a?.terminal_id||b?.terminal_id)&&a?.terminal_id!==b?.terminal_id)throw Error('Original Codex terminal identity is unverified; reservation retained');
 const x=verifyShell(record,first.roster,a,first.processInfo),y=verifyShell(record,second.roster,b,second.processInfo);
 if(x!==y)throw Error('Codex foreground shell changed across exit verification');
 return y;
}
async function reconcile(tag,role) {
 if(!/^[a-f0-9]{10}$/.test(tag||''))throw new Error('Expected exact owner session tag');
 c.assertRole(role);if(role==='ceo')throw new Error('Only specialist reservations can be reconciled');
 return c.withState(async state=>{
  const matches=Object.values(state.sessions).filter(s=>s.tag===tag);
  if(matches.length!==1)throw new Error('Owner session tag is missing or ambiguous');
  const s=matches[0],r=s.workers?.[role];
  if(s.tag!==c.sessionTag(s.id)||!s.endRequestedAt)throw new Error('Owner session must already be ending');
  if((s.tasks||[]).some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'))throw new Error('Owner session still has pending work');
  if(!r)throw new Error('No recorded worker');

  if(r.role!==role||r.name!==require('./session-identity.cjs').agentName(s,role))throw new Error('Recorded worker ownership mismatch');
  if(r.phase==='exited')return {role,already_exited:true};
  // Read-only checks under the registry lock; never send input or close layout.
  const roster=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
  const pane=(await c.herdr(['pane','get',r.paneId],{timeoutMs:3000})).result?.pane;
  const processInfo=(await c.herdr(['pane','process-info','--pane',r.paneId],{timeoutMs:3000})).result?.process_info;
  verifyShell(r,roster,pane,processInfo);
  // Confirm no agent appeared while inspecting the foreground process.
  const finalRoster=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
  verifyShell(r,finalRoster,pane,processInfo);
  r.phase='exited';r.exitedAt=c.ISO();r.exitVerification='owner_reconciled_foreground_shell';
  return {session_tag:tag,role,phase:r.phase,pane_id:r.paneId,layout_retained:true};
 });
}
if(require.main===module)reconcile(...process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2)))
 .catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={verifyPendingCodexExit,verifyPendingV2Exit,observeIdleShell,verifyShell,reconcile};
