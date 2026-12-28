'use strict';
// Synthetic harness-native records for offline testing. These are fixtures,
// not proof that Codex or a real test command ran.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const event=(type,payload={})=>({type:'event_msg',payload:{type,...payload}});
const message=(role,content,phase)=>({type:'response_item',payload:{type:'message',role,content:[{type:role==='user'?'input_text':'output_text',text:content}],...(phase?{phase}:{})}});
function initial(record){return [{type:'session_meta',payload:{id:record.codexSessionId,cwd:record.cwd}},message('assistant',record.initializationToken)];}
function turn(record,task,id,prompt,report,checks,options={}){
 const turnId='fixture-turn-'+id;
 const rows=[event('task_started',{turn_id:turnId}),message('user',prompt)];
 checks.forEach(({command,argv,exitCode},i)=>{
  const callId=id+'-call-'+i;
  rows.push({type:'response_item',payload:{type:'function_call',name:'exec_command',call_id:callId,arguments:JSON.stringify({cmd:command,workdir:record.cwd})}});
  const data={command:argv||['bash','-c',command],cwd:record.cwd,source:'agent',status:exitCode===0?'completed':'failed',exit_code:exitCode};
  if(options.format!=='item')rows.push(event('exec_command_end',{call_id:callId,turn_id:turnId,...data}));
  if(options.format==='item'||options.format==='both')rows.push(event('item_completed',{turn_id:turnId,item:{type:'CommandExecution',id:callId,...data}}));
 });
 rows.push(message('assistant',report,'final_answer'),event('task_complete',{turn_id:turnId}));
 return rows;
}
function write(home,record,rows){
 const dir=path.join(home,'sessions');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'fixture-'+record.codexSessionId+'.jsonl');
 fs.writeFileSync(file,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');return file;
}
function append(home,record,task,id,prompt,report,checks,options){
 const file=path.join(home,'sessions','fixture-'+record.codexSessionId+'.jsonl');
 const rows=fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split(/\r?\n/).map(JSON.parse):initial(record);
 return write(home,record,[...rows,...turn(record,task,id,prompt,report,checks,options)]);
}
module.exports={event,message,initial,turn,write,append};
