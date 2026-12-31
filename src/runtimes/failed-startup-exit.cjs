'use strict';
const fs=require('node:fs'),path=require('node:path');
const transport=require('./herdr-transport.cjs');
function launchEvidence(rec){
 if(!rec.startupDiagnosticsDir)return null;
 const files=fs.readdirSync(rec.startupDiagnosticsDir).filter(n=>n.startsWith(rec.role+'-startup-')&&n.endsWith('.jsonl')).sort((a,b)=>Number(b.match(/-(\d+)\.jsonl$/)?.[1])-Number(a.match(/-(\d+)\.jsonl$/)?.[1]));
 if(!files.length)return null;
 const rows=fs.readFileSync(path.join(rec.startupDiagnosticsDir,files[0]),'utf8').trim().split('\n').map(JSON.parse);
 const context=rows.find(x=>x.stage==='context');
 if(context?.expected_name!==rec.name||context.pane_id!==rec.paneId||context.workspace_id!==rec.workspaceId)return null;
 const agent=rows.findLast(x=>x.kind==='agent'&&x.name===rec.name&&x.pane_id===rec.paneId&&x.workspace_id===rec.workspaceId);
 const process=rows.findLast(x=>x.kind==='process'&&x.foreground_process_group_id&&x.foreground_process_group_id!==x.shell_pid);
 if(!agent?.terminal_id||!process)return null;
 return {terminalId:agent.terminal_id,shellPid:process.shell_pid,pid:process.foreground_process_group_id};
}
function verifyExitTarget(rec,evidence,all,pane,info,explanation,screen){
 if(!evidence||!Array.isArray(all))return false;
 const hits=all.filter(a=>a.name===rec.name||a.pane_id===rec.paneId),a=hits[0];
 if(hits.length!==1||a.name||a.agent!=='codex'||!['idle','done'].includes(a.agent_status)||
  a.pane_id!==rec.paneId||a.workspace_id!==rec.workspaceId||a.terminal_id!==evidence.terminalId||
  pane?.pane_id!==rec.paneId||pane.workspace_id!==rec.workspaceId||pane.terminal_id!==evidence.terminalId||
  info?.pane_id!==rec.paneId||info.shell_pid!==evidence.shellPid||info.foreground_process_group_id!==evidence.pid||
  info.foreground_processes?.length!==1||info.foreground_processes[0].pid!==evidence.pid)return false;
 const p=info.foreground_processes[0];
 const executable=String(p.name||'').toLowerCase();
 const argv=Array.isArray(p.argv)?p.argv:[];
 if(!['codex.exe','codex','node.exe','node'].includes(executable)||
  executable.startsWith('node')&&!argv.some(arg=>/(?:^|[\\/])codex\.js$/i.test(arg)))return false;
 if(explanation?.state!=='idle'||explanation.visible_blocker!==false||explanation.visible_working!==false)return false;
 if(!/[›>]\s*Ask Codex to do anything/i.test(screen)||/Waiting for startup|keep & next/i.test(screen)||transport.interactiveBlocker(screen))return false;
 return true;
}
async function inspect(rec,{herdr=transport.herdr,readHerdrPane=transport.readHerdrPane}={}){
 const evidence=launchEvidence(rec);if(!evidence)return false;
 const all=(await herdr(['agent','list'],{timeoutMs:3000})).result?.agents;
 const pane=(await herdr(['pane','get',rec.paneId],{timeoutMs:3000})).result?.pane;
 const info=(await herdr(['pane','process-info','--pane',rec.paneId],{timeoutMs:3000})).result?.process_info;
 const response=await herdr(['agent','explain',rec.paneId,'--json'],{timeoutMs:3000});
 const explanation=response.result?.explain||response.result||response;
 const screen=await readHerdrPane(rec.paneId,'visible',50,{timeoutMs:3000});
 return verifyExitTarget(rec,evidence,all,pane,info,explanation,screen);
}
module.exports={launchEvidence,verifyExitTarget,inspect};
