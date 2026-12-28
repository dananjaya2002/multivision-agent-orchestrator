#!/usr/bin/env node
'use strict';
// Checks the hook command and its output with a fake session ID. Never prints tokens.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
const {isOurHook}=require('./repair-hooks.cjs');
const ROOT=path.resolve(__dirname,'..');
const hookFile=path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'hooks.json');
const id='thr_hso_diagnostic_'+crypto.randomBytes(5).toString('hex');
const fakeData=fs.mkdtempSync(path.join(os.tmpdir(),'hso-hook-test-'));
function diagnose(){
 const hooks=JSON.parse(fs.readFileSync(hookFile,'utf8')).hooks||{};
 const events=['SessionStart','SessionEnd'];
 const summary={node:process.version,installRoot:ROOT,hookConfig:hookFile,events:{}};
 for(const event of events){
   const entries=(hooks[event]||[]).flatMap(g=>g.hooks||[]).filter(isOurHook);
   summary.events[event]={found:entries.length};
   if(entries.length!==1)throw new Error(`Expected exactly one v4.1 hook for ${event}; found ${entries.length}`);
   const wrapper=path.join(ROOT,'windows',`HerdrHook-${event}.ps1`);
   const exact=`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"${wrapper}\"`;
   if(entries[0].command!==exact)throw new Error(`${event} hook path differs from this installation. Run node src/repair-hooks.cjs and retry.`);
   if(!fs.existsSync(wrapper))throw new Error('Hook wrapper missing: '+wrapper);
   const args=process.platform==='win32' ? ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',wrapper]:[path.join(ROOT,'src','hook.cjs'),event==='SessionStart'?'start':'end'];
   const exe=process.platform==='win32' ? 'powershell.exe':process.execPath;
   const env={...process.env,HSO_DATA_DIR:fakeData,HSO_TEST_MODE:'1'};
   delete env.HERDR_ENV; // We are testing a NORMAL Codex session, not a Herdr child.
   const input=JSON.stringify({session_id:id,cwd:ROOT,hook_event_name:event,source:'startup'});
   const run=cp.spawnSync(exe,args,{input,env,encoding:'utf8',windowsHide:true,timeout:12000});
   summary.events[event].exitCode=run.status;
   if(run.error)throw new Error(`${event}: ${run.error.message}`);
   if(run.status!==0)throw new Error(`${event} exited ${run.status}: ${(run.stderr||'').trim().slice(0,800)}`);
   if(event==='SessionStart'){
      let payload;try{payload=JSON.parse(run.stdout.trim());}catch{throw new Error('SessionStart did not return valid JSON');}
      const context=payload.hookSpecificOutput?.additionalContext;
      if(!context || !context.includes(id)|| !/PRIVATE session_token is [a-f0-9]{64}/.test(context))throw new Error('SessionStart returned no usable session context/token');
      summary.events[event].credentialsInjected=true;
   }
 }
 const st=JSON.parse(fs.readFileSync(path.join(fakeData,'state.json'),'utf8'));
 if(st.sessions[id].status!=='ending')throw new Error('SessionEnd did not register the expected ending state');
 summary.result='PASS (synthetic test only; real Codex hook trust and a new conversation must be verified separately)';
 return summary;
}
try{console.log(JSON.stringify(diagnose(),null,2));}
catch(e){console.error('Diagnostic failed: '+e.message);process.exitCode=1;}
finally{try{fs.rmSync(fakeData,{recursive:true,force:true});}catch{}}
