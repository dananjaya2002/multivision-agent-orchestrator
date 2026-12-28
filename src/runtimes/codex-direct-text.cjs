'use strict';

// Codex's first compatibility check uses synthetic text, not project files or tools.
const {randomBytes,createHash}=require('node:crypto');
const {codexExecutable}=require('./codex-cli.cjs');
const {runCommand}=require('../process-command.cjs');
const VERSION='codex-text-read-v2';
const validModel=m=>typeof m==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(m);
function readReceipt(raw,marker){
 if(typeof raw!=='string'||raw.length>10000)return null;
 try {
  const events=raw.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const [thread,start,message,done]=events;
  if(events.length!==4||thread.type!=='thread.started'||!(/^[0-9a-f-]{36}$/i.test(thread.thread_id||''))||
     start.type!=='turn.started'||message.type!=='item.completed'||message.item?.type!=='agent_message'||
     !['final_answer',undefined].includes(message.item.phase)||message.item.text?.trim()!==marker||
     done.type!=='turn.completed'||!Number.isInteger(done.usage?.output_tokens)||done.usage.output_tokens<1)return null;
  return createHash('sha256').update(JSON.stringify(events)).digest('hex');
 }catch{return null;}
}
async function runDirectCodexText({cwd,model,marker}={},{
 executable=codexExecutable(),run=runCommand
}={}){
 if(!executable||!validModel(model)||!/^[A-Z0-9-]{12,80}$/.test(marker||''))return {result:'failed'};
 const markerText=marker.toUpperCase();
 const env={...process.env};
 for(const key of Object.keys(env))if(/^(?:HERDR_|HSO_|CODEX_THREAD_ID$|OPENAI_BASE_URL$|CODEX_API_BASE_URL$)/i.test(key))delete env[key];
 const args=['-a','never','exec','--ephemeral','--ignore-user-config','--ignore-rules','--skip-git-repo-check',
  '--sandbox','read-only','--no-subagents','--disable','multi_agent_v2','--disable','hooks','--disable','apps',
  '--disable','shell_tool','--disable','unified_exec','--disable','shell_snapshot','--disable','plugins','--disable','image_generation','--disable','memories',
  '-c','project_doc_max_bytes=0','-c','model_provider="openai"','-c','web_search="disabled"','-C',cwd,
  '--model',model,'--json','--color','never','--',
  'Synthetic note-taking check. From this text: "Demo information: State is '+markerText+
  '." Reply only with the state token. Do not use tools.'];
 try{
  const output=await run(executable,args,{cwd,env,timeoutMs:90000,stdinClosedPipe:true});
  const receiptHash=readReceipt(output,markerText);
  return receiptHash?{result:'passed',receiptHash}:{result:'failed'};
 }catch{return {result:'failed'};}
}
module.exports={VERSION,validModel,readReceipt,runDirectCodexText};