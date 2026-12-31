'use strict';
const path=require('node:path'),os=require('node:os');
const {runCommand}=require('../process-command.cjs');
async function runWindows(script,variables={}){
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return runCommand(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
  {cwd:os.homedir(),env:{...process.env,...variables},timeoutMs:10000});
}
const blockerReasons=new Set(['package_path_match','command_line_unavailable']);
function normalizeInventory(rows){
 if(!Array.isArray(rows))throw new Error('Cannot verify MultiVision package processes.');
 const seen=new Set();
 return rows.map(row=>{
  if(!row||!Number.isSafeInteger(row.pid)||row.pid<=0||row.pid===process.pid||seen.has(row.pid)||!blockerReasons.has(row.reason))
   throw new Error('Cannot verify MultiVision package processes.');
  seen.add(row.pid);
  return {pid:row.pid,reason:row.reason};
 });
}
async function packageProcessInventory(root,{run=runWindows}={}){
 const script=[
  "$ErrorActionPreference='Stop'",
  "$root=$env:MV_REMOVE_ROOT.Replace('/','\\')",
  "$matches=@(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Where-Object { $_.ProcessId -ne [int]$env:MV_REMOVE_PID -and ($null -eq $_.CommandLine -or $_.CommandLine.Replace('/','\\').IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0) })",
  "$rows=@($matches | ForEach-Object { @{ pid=[int]$_.ProcessId; reason=$(if ($null -eq $_.CommandLine) {'command_line_unavailable'} else {'package_path_match'}) } })",
  "ConvertTo-Json -InputObject $rows -Compress"
 ].join('\n');
 const raw=await run(script,{MV_REMOVE_ROOT:root,MV_REMOVE_PID:String(process.pid)});
 let rows;try{rows=JSON.parse(raw);}catch{throw new Error('Cannot verify MultiVision package processes.');}
 return normalizeInventory(rows);
}
async function packageProcesses(root){return (await packageProcessInventory(root)).length;}
module.exports={runWindows,packageProcesses,packageProcessInventory,normalizeInventory};
