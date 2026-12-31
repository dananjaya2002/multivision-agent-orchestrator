'use strict';
const path=require('node:path'),os=require('node:os');
const {runCommand}=require('../process-command.cjs');
async function runWindows(script,variables={}){
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return runCommand(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
  {cwd:os.homedir(),env:{...process.env,...variables},timeoutMs:10000});
}
async function packageProcesses(root){
 const script=[
  "$ErrorActionPreference='Stop'",
  "$root=$env:MV_REMOVE_ROOT.Replace('/','\\')",
  "$matches=@(Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" | Where-Object { $_.ProcessId -ne [int]$env:MV_REMOVE_PID -and ($null -eq $_.CommandLine -or $_.CommandLine.Replace('/','\\').IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0) })",
  '$matches.Count'
 ].join('\n');
 const count=await runWindows(script,{MV_REMOVE_ROOT:root,MV_REMOVE_PID:String(process.pid)});
 if(!/^\d+$/.test(count))throw new Error('Cannot verify MultiVision package processes.');
 return Number(count);
}
module.exports={runWindows,packageProcesses};
