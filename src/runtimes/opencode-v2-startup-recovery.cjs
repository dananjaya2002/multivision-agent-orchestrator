'use strict';
// A failed Herdr CLI start response may follow a successful server-side
// launch. This observer never sends a second launch, prompt, or keypress.
const {herdrSessionIdentity}=require('./opencode-v2-session.cjs');
const fail=message=>{throw Error(message);};
const nonempty=value=>typeof value==='string'&&value.length>0;
function check(record,observation,assertDirectory){
 if(observation==null)return null;
 const {roster,pane,processInfo}=observation,terminal=record.opencodeV2.terminalId,shell=record.opencodeV2.shellPid;
 if(!Array.isArray(roster)||pane?.pane_id!==record.paneId||pane.workspace_id!==record.workspaceId||pane.terminal_id!==terminal||record.tabId&&pane.tab_id!==record.tabId||processInfo?.pane_id!==record.paneId||processInfo.shell_pid!==shell)fail('Original OpenCode pane, terminal or shell identity changed');
 if(nonempty(pane.cwd))assertDirectory(record,pane.cwd);
 const matches=roster.filter(a=>a&&(a.name===record.name||a.pane_id===record.paneId||a.terminal_id===terminal));
 if(matches.length>1)fail('Owned OpenCode startup identity is ambiguous');
 if(!matches.length)return null;
 const live=matches[0];
 if(live.pane_id!==record.paneId||live.workspace_id!==record.workspaceId||live.terminal_id!==terminal||live.agent!=='opencode'||nonempty(live.name)&&live.name!==record.name)fail('Foreign OpenCode agent identity on the original allocation');
 if(live.agent_session!=null&&herdrSessionIdentity(live)!==record.opencodeSessionId)fail('OpenCode native session identity changed');
 if(nonempty(live.cwd))assertDirectory(record,live.cwd);
 if(live.agent_status==='blocked')fail('OpenCode startup is blocked; owner inspection required');
 if(herdrSessionIdentity(live)!==record.opencodeSessionId||live.interactive_ready!==true||!['idle','done'].includes(live.agent_status)||!nonempty(live.cwd)||!nonempty(pane.cwd))return null;
 const group=processInfo.foreground_process_group_id,foreground=processInfo.foreground_processes;
 if(!Number.isSafeInteger(group)||group<=0||group===shell||!Array.isArray(foreground)||!foreground.some(p=>p?.pid===group&&p.name?.toLowerCase()==='opencode.exe'))return null;
 return {live,group,named:live.name===record.name};
}
async function reconcile(record,{observe,active,sleep,now=Date.now,timeoutMs,intervalMs=250,assertDirectory,rename}){
 if(!record||!nonempty(record.name)||!nonempty(record.paneId)||!nonempty(record.workspaceId)||!nonempty(record.opencodeV2?.terminalId)||!Number.isSafeInteger(record.opencodeV2?.shellPid)||record.opencodeV2.shellPid<=0||!/^ses_[A-Za-z0-9_-]{6,128}$/.test(record.opencodeSessionId||'')||
  [observe,active,sleep,now,assertDirectory].some(f=>typeof f!=='function')||rename!==undefined&&typeof rename!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>20000||!Number.isSafeInteger(intervalMs)||intervalMs<=0)fail('Original OpenCode startup identity is unverified');
 const until=now()+timeoutMs;let previous=null,readyGroup=null,renameAttempted=false;
 while(now()<until){
  if(!await active())fail('Owner task ended during OpenCode startup reconciliation');
  const observation=await observe(until-now());
  if(!await active())fail('Owner task ended during OpenCode startup reconciliation');
  if(now()>=until)break;
  const current=check(record,observation,assertDirectory);
  if(current){
   if(readyGroup!==null&&current.group!==readyGroup)fail('OpenCode ready foreground process identity changed');
   readyGroup=current.group;
   if(previous?.named&&!current.named)fail('OpenCode ready agent identity lost its name');
   if(current.named&&previous?.named)return {result:{type:'agent_start_reconciled',agent:current.live}};
   if(!current.named&&previous&&!previous.named&&!renameAttempted&&rename){
    // Herdr 0.9.5 can clear an alias during foreground process replacement.
    // Both observations already prove the original native session, terminal,
    // shell, checkout and unique roster entry. Restore only that lost name,
    // once; a response is not proof and cannot authorize another rename.
    if(!await active())fail('Owner task ended during OpenCode startup reconciliation');
    const budget=until-now();if(budget<=0)break;
    renameAttempted=true;
    try{await rename(record.paneId,record.name,budget);}catch{} // May have applied.
    previous=null; // require two fresh exact named observations after mutation
   }else previous=current;
  }else{
   if(readyGroup!==null)fail('OpenCode ready foreground process identity became unavailable');
   previous=null;
  }
  const remaining=until-now();if(remaining>0)await sleep(Math.min(intervalMs,remaining));
 }
 fail('Original OpenCode startup was not verified; inspect the owned pane, do not restart automatically');
}
async function launchOrReconcile(record,{launch,...options}){
 if(typeof launch!=='function')fail('Exact launch operation required');
 try{return {response:await launch(),recovered:false};}
 catch{return {response:await reconcile(record,options),recovered:true};}
}
module.exports={reconcile,launchOrReconcile};
