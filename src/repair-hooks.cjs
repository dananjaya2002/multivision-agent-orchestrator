#!/usr/bin/env node
'use strict';
// Safe, idempotent replacement of only the Herdr Session Orchestrator hooks.
// Run locally using: node src/repair-hooks.cjs
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const hooksFile = path.join(codexHome, 'hooks.json');
const events = [['SessionStart','start'],['SessionEnd','end']];
function isOurHook(h) {
  if(!h || h.type !== 'command' || typeof h.command !== 'string')return false;
  const command = h.command.replace(/\\/g,'/').toLowerCase();
  // Include direct hooks from this installation, including renamed installations.
  // Require the complete quoted script path so unrelated hook.cjs files survive.
  const currentScript = path.join(ROOT, 'src', 'hook.cjs').replace(/\\/g, '/').toLowerCase();
  if(command.includes('"'+currentScript+'"') || command.includes("'"+currentScript+"'"))return true;
  // Match earlier v4 hook paths, or the stable v4.1 wrapper name.
  return /herdrhook-(?:sessionstart|sessionend)\.(?:cmd|ps1)/.test(command) ||
    ((command.includes('herdr-session-orchestrator') || command.includes('herdr-session-orchestrator-v4')) && /(?:\/src\/hook\.cjs|\/windows\/invoke-herdrhook\.cmd)/.test(command));
}
function validateWrapperPath(p) {
 if(/["\r\n]/.test(p))throw new Error('Unexpected character in installation path: ' + p);
}
function wrapperPath(event) { return path.join(ROOT, 'windows', `HerdrHook-${event}.ps1`); }
function makeWrapper(event, action) {
 const wrapper = wrapperPath(event); validateWrapperPath(wrapper);validateWrapperPath(process.execPath);
 const safeNode=process.execPath.replace(/'/g, "''");
 const lines = [
   "$ErrorActionPreference = 'Stop'",
   "$hook = Join-Path $PSScriptRoot '..\\src\\hook.cjs'",
   "if (-not (Test-Path -LiteralPath $hook -PathType Leaf)) { Write-Error 'Herdr hook.cjs is missing'; exit 1 }",
   '$OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
   '$hookInput = [Console]::In.ReadToEnd()',
   "if ([string]::IsNullOrWhiteSpace($hookInput)) { Write-Error 'Codex hook stdin was empty'; exit 1 }",
   `$hookInput | & '${safeNode}' $hook '${action}'`,
   'exit $LASTEXITCODE',''
 ];
 fs.mkdirSync(path.dirname(wrapper),{recursive:true});
 fs.writeFileSync(wrapper,lines.join('\r\n'),'utf8');
 return wrapper;
}
function repair() {
 const script = path.join(ROOT,'src','hook.cjs');
 if(!fs.existsSync(script))throw new Error('Hook script is missing: '+script);
 if(!fs.existsSync(path.join(ROOT,'organization.json')))throw new Error('organization.json is missing next to scripts');
 fs.mkdirSync(codexHome,{recursive:true});
 let settings = {};
 if(fs.existsSync(hooksFile)) {
   try {settings=JSON.parse(fs.readFileSync(hooksFile,'utf8'));}
   catch(e){throw new Error('Existing hooks.json is invalid JSON; nothing changed: '+e.message);}
 }
 if(!settings || typeof settings!=='object' || Array.isArray(settings)) throw new Error('hooks.json root must be an object');
 if(settings.hooks!==undefined && (!settings.hooks || typeof settings.hooks!=='object' || Array.isArray(settings.hooks))) throw new Error('hooks.json hooks must be an object');
 const hooks = settings.hooks || {};
 let removed = 0;
 for(const [event,action] of events) {
   const previous = hooks[event] || [];
   if(!Array.isArray(previous))throw new Error(`hooks.${event} must be an array`);
   const retained = [];
   for(const group of previous) {
      if(!group || !Array.isArray(group.hooks)) { retained.push(group); continue; }
      const filtered=group.hooks.filter(h=>{if(isOurHook(h)){removed++;return false;}return true;});
      if(filtered.length>0)retained.push({...group,hooks:filtered});
   }
   const wrapper=makeWrapper(event,action);
   const handler={type:'command',command:`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${wrapper}"`, timeout:event==='SessionEnd'?3:15};
   if(event==='SessionStart')handler.additionalContextLimit=1500;
   retained.push({hooks:[handler]});
   hooks[event]=retained;
 }
 settings.hooks=hooks;
 const output=JSON.stringify(settings,null,2)+'\n';
 let backup=null;
 if(fs.existsSync(hooksFile)){
    backup = hooksFile+'.backup-hso-'+new Date().toISOString().replace(/[:.]/g,'-');
    fs.copyFileSync(hooksFile,backup);
 }
 const temp = hooksFile+'.hso-'+process.pid+'-'+crypto.randomBytes(3).toString('hex')+'.tmp';
 try {fs.writeFileSync(temp,output,'utf8');fs.renameSync(temp,hooksFile);}
 catch(e){try{fs.rmSync(temp,{force:true});}catch{} throw e;}
 return {status:'repaired',file:hooksFile,backup,previousOrchestratorHandlersRemoved:removed,
        instructions:'Open /hooks in a NEW Codex conversation, review and trust the newly changed SessionStart and SessionEnd handlers.'};
}
if(require.main===module){
 try{console.log(JSON.stringify(repair(),null,2));}
 catch(e){console.error('Repair failed; original hooks were not intentionally changed: '+e.message);process.exitCode=1;}
}
module.exports={isOurHook};
