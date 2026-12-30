'use strict';
// Verify only supplied native observations; no state mutation or process control.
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
module.exports={verifyPendingCodexExit,verifyPendingV2Exit,observeIdleShell,verifyShell};
