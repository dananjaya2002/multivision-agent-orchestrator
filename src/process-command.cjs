'use strict';
const path=require('node:path');
const {spawn}=require('node:child_process');
const {normalizePathEnv}=require('./windows-path-environment.cjs');
// Avoid including raw argv, stdout or stderr in exceptions: task prompts,
// project text and capability-shaped values may appear in subprocess output.
function commandFailureCategory(output){
  const message=String(output||'');
  if(/PSSecurityException|running\s+scripts\s+is\s+disabled|cannot\s+be\s+loaded\s+because[\s\S]*not\s+digitally\s+signed/i.test(message))
    return 'PowerShell execution policy blocked the script';
  if(/permission.?denied|access is denied|elevat|os error 5/i.test(message))return 'permission denied (elevated server or sandbox access)';
  if(/protocol mismatch|incompatible version/i.test(message))return 'protocol mismatch';
  if(/server.not.running|server.*not.*found|no running server|could not connect|failed to connect|connection refused|socket.*not.*found|cannot find the file specified/i.test(message))return 'server not running or unreachable';
  if(/timeout|timed out/i.test(message))return 'operation timed out';
  if(/not found|enoent|not recognized/i.test(message))return 'command or target not found';
  return 'external process failure (inspect local diagnostics)';
}
// Only this exact structured diagnostic is used by the restored-workspace
// owner review. Unrelated stdout/stderr values never escape the runner.
function structuralHerdrError(args,code,timedOut,out,err){
  const offset=args[0]==='--session'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(args[1]||'')?2:0;
  if(timedOut||code!==1||args[offset]!=='pane'||args[offset+1]!=='process-info')return null;
  const streams=[out,err].filter(x=>typeof x==='string'&&x.trim());
  if(streams.length!==1)return null;
  try{const value=JSON.parse(streams[0]);return value?.id==='cli:pane:process_info'&&value.error?.code==='pane_not_found'?'pane_not_found':null;}catch{return null;}
}
function runCommand(command,args,options={}) {
  const timeoutMs=options.timeoutMs??30000;
  const maxStdout=options.maxStdoutChars??250000;
  if(!Number.isSafeInteger(maxStdout)||maxStdout<1||maxStdout>16*1024*1024)throw new Error("Invalid process output limit");
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd:options.cwd,env:normalizePathEnv(options.env||process.env),windowsHide:true,stdio:[options.stdinClosedPipe===true?'pipe':'ignore','pipe','pipe']});
    if(options.stdinClosedPipe===true){child.stdin.on('error',()=>{});child.stdin.end();}
    let out='',err='',ended=false,timedOut=false,outputLimited=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill();},timeoutMs);
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',t=>{if(outputLimited)return;out+=t;if(out.length>maxStdout){outputLimited=true;child.kill();}});
    child.stderr.on('data',t=>{if(outputLimited)return;err+=t;if(err.length>100000){outputLimited=true;child.kill();}});
    child.once('error',e=>{if(ended)return;ended=true;clearTimeout(timer);reject(e);});
    child.once('close',(code,signal)=>{
      if(ended)return;ended=true;clearTimeout(timer);
      if(code!==0||timedOut||outputLimited){
        const safeArgs=args.slice(0,2).filter(x=>/^[a-zA-Z0-9_.-]+$/.test(x));
        const operation=[path.basename(command),...safeArgs].join(' ');
        const reason=timedOut?'operation timed out':outputLimited?'process output limit exceeded':commandFailureCategory(err+'\n'+out);
        const failure=new Error(operation+' failed (exit '+String(code)+', '+reason+(signal?', signal '+signal:'')+')');
        failure.code=code;failure.category=reason;
        // Expose only this allowlisted structural Herdr result to the
        // historical restore-placeholder proof; never raw command output.
        const structural=structuralHerdrError(args,code,timedOut,out,err);if(structural)failure.herdrErrorCode=structural;
        return reject(failure);
      }
      resolve(out.trim());
    });
  });
}
module.exports={runCommand,structuralHerdrError};
