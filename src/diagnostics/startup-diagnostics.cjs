'use strict';
const fs=require('node:fs');
const path=require('node:path');
const transport=require('../runtimes/herdr-transport.cjs');
const {ISO}=require('../time.cjs');

// Persist observations, never terminal text, argv, hook context or credentials.
function summarize(result) {
 const a=result?.agent||result?.pane;
 if(a&&typeof a==='object'){
  const out={};
  for(const key of ['name','agent','agent_status','interactive_ready','launch_pending','pane_id','workspace_id','terminal_id','revision','state_change_seq'])
   if(['string','boolean','number'].includes(typeof a[key]))out[key]=a[key];
  return out;
 }
 const p=result?.process_info;
 if(p)return {shell_pid:p.shell_pid,foreground_process_group_id:p.foreground_process_group_id,
  foreground_processes:(p.foreground_processes||[]).map(x=>({pid:x.pid,name:x.name}))};
 return {unrecognized_response:true};
}
function summarizeExplanation(result) {
 const out={response_fields:Object.keys(result||{})};
 // Never retain evidence strings, region previews or evaluated screen contents.
 for(const key of ['state','agent','agent_label','manifest_version','rule_id','full_lifecycle_hook_authority'])
  if(['string','boolean'].includes(typeof result?.[key]))out[key]=result[key];
 if(typeof result?.matched_rule?.id==='string')out.matched_rule_id=result.matched_rule.id;
 if(typeof result?.manifest?.version==='string')out.manifest_version=result.manifest.version;
 for(const key of ['idle','working','blocker'])
  if(typeof result?.visible?.[key]==='boolean')out[`visible_${key}`]=result.visible[key];
 return out;
}
async function startWithDiagnostics(rec,directory,start,options={}) {
 const probe=options.probe||((args)=>transport.herdr(args,{timeoutMs:1500}));
 const readScreen=options.readScreen||(()=>transport.readHerdrAgent(rec.paneId,'visible',40,{timeoutMs:1500}));
 const interval=options.intervalMs??3000;
 const file=path.join(directory,`${rec.role}-startup-${Date.now()}.jsonl`);
 try{fs.mkdirSync(directory,{recursive:true});}catch{return start();}
 let writeFailed=false;
 function write(row){try{fs.appendFileSync(file,JSON.stringify({at:ISO(),...row})+'\n','utf8');}catch{writeFailed=true;}}
 async function sample(stage){
  for(const [kind,args] of [
   ['agent',['agent','get',rec.paneId]],
   ['process',['pane','process-info','--pane',rec.paneId]]
  ]){
   try{write({stage,kind,...summarize((await probe(args)).result)});}
   catch{write({stage,kind,probe_failed:true});} // Errors may embed private output.
  }
  try{
   const explanation=await probe(['agent','explain',rec.paneId,'--json']);
   write({stage,kind:'explanation',...summarizeExplanation(explanation.result||explanation)});
  }catch{write({stage,kind:'explanation',probe_failed:true});}
  try{
   const screen=await readScreen();
   write({stage,kind:'screen',prompt_visible:/[›>]\s*(Ask Codex|Write|Implement|Find|Explain)/i.test(screen),
    trust_dialog:/Trust this folder|Do you trust the contents/i.test(screen),
    update_dialog:/Update available/i.test(screen),warning_visible:/\bwarning\b/i.test(screen)});
  }catch{write({stage,kind:'screen',probe_failed:true});}
 }
 write({stage:'context',expected_name:rec.name,pane_id:rec.paneId,workspace_id:rec.workspaceId});
 await sample('before');
 let stopped=false,wake;
 const sampler=(async()=>{
  for(let samples=0;!stopped&&samples<(options.maxSamples??30);samples++){
   await new Promise(resolve=>{const timer=setTimeout(resolve,interval);wake=()=>{clearTimeout(timer);resolve();};});
   if(!stopped)await sample('during');
  }
 })();
 let failure;
 try{return await start();}
 catch(e){failure=e;throw e;}
 finally{
  stopped=true;wake?.();await sampler;
  await sample('after');
  write({stage:'finished',outcome:failure?'failed':'started',write_failed:writeFailed});
 }
}
module.exports={startWithDiagnostics,summarize,summarizeExplanation};
