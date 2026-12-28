'use strict';
// Optional foreground-process memory read. Fixed native commands only;
// never query command lines, environment, credentials or an arbitrary PID
// supplied by a client. Retain no raw process-info or OS output.
const path=require('node:path');
const c=()=>require('../common.cjs');
const normalizeName=name=>typeof name==='string'?name.toLowerCase().replace(/\.exe$/,''):null;
const unknown=reason=>({available:false,working_set_bytes:null,scope:'single_verified_foreground_process',reason});
function foreground(record,info){
 if(!record||record.phase!=='ready'||record.initialized!==true||record.exitRequestedAt||!info||info.pane_id!==record.paneId)return null;
 const group=info.foreground_process_group_id,processes=info.foreground_processes;
 if(!Number.isSafeInteger(group)||group<=0||!Number.isSafeInteger(info.shell_pid)||info.shell_pid<=0||group===info.shell_pid||!Array.isArray(processes)||processes.length!==1||processes[0]?.pid!==group)return null;
 const kind=require('../agent-adapters.cjs').forRecord(record).herdrKind,name=normalizeName(processes[0].name);
 // A wrapper or process tree is not equivalent to a known native binary.
 if(name!==kind||!['codex','opencode'].includes(name))return null;
 return {pid:group,name,shellPid:info.shell_pid};
}
function parseWindows(raw,target){
 try{
  const data=JSON.parse(raw);
  if(data.pid!==target.pid||normalizeName(data.name)!==target.name||!Number.isSafeInteger(data.working_set_bytes)||data.working_set_bytes<=0)return null;
  return data.working_set_bytes;
 }catch{return null;}
}
function parseLinux(raw,target){
 const m=/^\s*(\d+)\s+(\d+)\s+([A-Za-z0-9._-]+)\s*$/.exec(raw);
 if(!m||Number(m[1])!==target.pid||normalizeName(m[3])!==target.name)return null;
 const bytes=Number(m[2])*1024;return Number.isSafeInteger(bytes)&&bytes>0?bytes:null;
}
async function readMemory(target,options={}){
 const platform=options.platform||process.platform,run=options.run||c().runCommand;
 if(!Number.isSafeInteger(target?.pid)||target.pid<=0||!['codex','opencode'].includes(target.name))return null;
 if(platform==='win32'){
  const executable=path.win32.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  // pid is a validated positive integer; no other caller string in the script.
  const script='$p=Get-Process -Id '+target.pid+' -ErrorAction Stop; [pscustomobject]@{pid=[int]$p.Id;name=$p.ProcessName;working_set_bytes=[long]$p.WorkingSet64}|ConvertTo-Json -Compress';
  return parseWindows(await run(executable,['-NoProfile','-NonInteractive','-Command',script],{timeoutMs:3000}),target);
 }
 if(platform==='linux')return parseLinux(await run('/bin/ps',['-p',String(target.pid),'-o','pid=,rss=,comm='],{timeoutMs:3000}),target);
 return null;
}
async function readInfo(record){
 try{return (await c().herdr(['pane','process-info','--pane',record.paneId],{timeoutMs:3000})).result?.process_info||null;}catch{return null;}
}
async function sample(record,live,options={}){
 if(!record||!live)return unknown('owned_live_agent_unavailable');
 if(!['win32','linux'].includes(options.platform||process.platform))return unknown('platform_unsupported');
 const M=require('./monitoring.cjs');let adapter;try{adapter=require('../agent-adapters.cjs').forRecord(record);}catch{return unknown('live_harness_identity_unverified');}
 // Require an explicit native kind and an exact live roster identity. Never
 // infer PID ownership from a pane title or from a historical record alone.
 if(live.agent!==adapter.herdrKind||!M.rosterObservation(record,[live]).live)return unknown('live_harness_identity_unverified');
 try{
  const info=options.info||readInfo,observe=options.observe||(async()=> (await c().herdr(['agent','get',record.name],{timeoutMs:3000})).result?.agent);
  const before=foreground(record,await info(record));
  if(!before)return unknown('foreground_process_unverified');
  const bytes=await readMemory(before,options);
  if(bytes===null)return unknown('native_memory_sample_unavailable');
  const [afterInfo,afterLive]=await Promise.all([info(record),observe()]);
  const after=foreground(record,afterInfo);
  if(!after||JSON.stringify(before)!==JSON.stringify(after)||!M.rosterObservation(record,[afterLive]).live||afterLive.agent!==adapter.herdrKind||live.terminal_id&&live.terminal_id!==afterLive.terminal_id)return unknown('identity_changed_during_sample');
  return {available:true,working_set_bytes:bytes,scope:'single_verified_foreground_process',observed_at:c().ISO(),source:(options.platform||process.platform)==='win32'?'windows_working_set':'linux_rss',reason:null,note:'Bracketed pane and roster identity; point-in-time sample, not process-tree memory or proof against PID reuse.'};
 }catch{return unknown('native_memory_sample_unavailable');}
}
module.exports={foreground,parseWindows,parseLinux,readMemory,sample};
