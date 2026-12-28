'use strict';
// Only synthetic fixtures and the caller-selected, catalog-verified model.
// Codex exec emits typed tool receipts. Model prose or byte changes alone never pass.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {codexExecutable}=require('./codex-cli.cjs'),{validModel}=require('./codex-direct-text.cjs');
const {runCommand}=require('../process-command.cjs');
const {approvedFile}=require('./opencode-v2-session.cjs');
const qa=require('./opencode-v2-qa-tool.cjs');
const VERSION='codex-synthetic-work-v3',FILE='probe.txt';
const markerPattern=/^[A-Z0-9-]{12,80}$/i,HASH=/^[a-f0-9]{64}$/;
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
function receipt(raw,operation,cwd,reply,nonce){
 if(typeof raw!=='string'||raw.length>60000||!['edit','read','test'].includes(operation))return null;
 try{
  const events=raw.trim().split(/\r?\n/).map(JSON.parse);
  const [thread,start,...rest]=events,done=rest.pop(),final=rest.pop();
  if(events.length<5||events.length>18||thread?.type!=='thread.started'||
     !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread.thread_id||'')||
     start?.type!=='turn.started'||done?.type!=='turn.completed'||
     !Number.isInteger(done.usage?.output_tokens)||done.usage.output_tokens<1||
     final?.type!=='item.completed'||final.item?.type!=='agent_message'||
     ![undefined,'final_answer'].includes(final.item.phase)||final.item.text?.trim()!==reply)return null;
  const type=operation==='edit'?'file_change':'mcp_tool_call';
  // Codex 0.180 emits an exec transport wrapper around native MCP events.
  // Match only complete exact wrappers; they are never evidence of tool success.
  const wrappers=new Set(),seenWrappers=new Set();
  let inWrapper=null;
  for(const e of rest.filter(e=>e.item?.type==='tool_call')){
   const i=e.item;
   if(Object.keys(i).sort().join(',')!=='id,tool,type'||i.tool!=='exec'||typeof i.id!=='string'||!i.id)return null;
   if(e.type==='item.started'){
    if(inWrapper!==null||seenWrappers.has(i.id))return null;
    seenWrappers.add(i.id);wrappers.add(i.id);inWrapper=i.id;
   }else if(e.type==='item.completed'){
    if(inWrapper!==i.id||!wrappers.delete(i.id))return null;
    inWrapper=null;
   }else return null;
  }
  if(inWrapper!==null||wrappers.size)return null;
  const tools=rest.filter(e=>e.item?.type===type);
  const completed=tools.filter(e=>e.type==='item.completed');
  const started=tools.filter(e=>e.type==='item.started');
  if(completed.length!==1||started.length>1||tools.length!==completed.length+started.length||
     rest.some(e=>!['reasoning','tool_call',type].includes(e.item?.type)&&
      !(e.item?.type==='agent_message'&&e.type==='item.completed'&&e.item.phase==='commentary')||
      e.item?.type==='reasoning'&&e.type!=='item.completed'))return null;
  const item=completed[0].item;
  if(typeof item.id!=='string'||!item.id||item.status!=='completed'||
     started.length&&(started[0].item.id!==item.id||started[0].item.status!=='in_progress'||
      rest.indexOf(started[0])>=rest.indexOf(completed[0])))return null;
  if(operation==='edit'){
   const change=item.changes?.[0],target=path.join(cwd,FILE);
   if(item.changes?.length!==1||change?.kind!=='update'||typeof change.path!=='string'||
      (change.path!==FILE&&(!path.isAbsolute(change.path)||!samePath(change.path,target)))||
      change.move_path_uri!=null)return null;
  }else if(operation==='read'){
   const info=item.result?.content;
   if(item.server!=='mvread'||item.tool!=='read_fixture'||item.error!=null||
      item.arguments!=null&&(!object(item.arguments)||Object.keys(item.arguments).length)||
      !Array.isArray(info)||info.length!==1||info[0]?.type!=='text'||info[0].text!==reply)return null;
  }else{
   const info=item.result?.content;
   if(!/^[a-f0-9]{32}$/.test(nonce||'')||item.server!==qa.SERVER||item.tool!==qa.TOOL||item.error!=null||
      item.arguments!=null&&(!object(item.arguments)||Object.keys(item.arguments).length)||
      !Array.isArray(info)||info.length!==1||info[0]?.type!=='text'||
      info[0].text!==qa.qaToolOutput(nonce,'PASS'))return null;
  }
  return digest(JSON.stringify(events));
 }catch{return null;}
}
function exactFixture(cwd,file){
 if(!path.isAbsolute(cwd||'')||file!==FILE)return null;
 const resolved=fs.realpathSync.native(cwd);
 if(!samePath(cwd,resolved)||!/^direct-role-check-[a-z0-9]{6}$/i.test(path.basename(cwd)))return null;
 const entries=fs.readdirSync(cwd);
 return entries.length===1&&entries[0]===FILE?approvedFile(cwd,FILE):null;
}
const tomlString=value=>JSON.stringify(value);
function command(operation,model,cwd,prompt,mcpArgs){
 const isolated=['-a','never','exec','--ephemeral','--ignore-user-config','--ignore-rules',
  '--skip-git-repo-check','--sandbox',operation==='edit'?'workspace-write':'read-only',
  '--no-subagents','--disable','multi_agent_v2','--disable','hooks','--disable','apps',
  '--disable','shell_tool','--disable','unified_exec','--disable','shell_snapshot','--disable','plugins','--disable','image_generation','--disable','memories',
  '-c','project_doc_max_bytes=0','-c','model_provider="openai"','-c','web_search="disabled"'];
 if(operation==='edit')isolated.push('-c','sandbox_workspace_write.network_access=false',
  '-c','sandbox_workspace_write.exclude_tmpdir_env_var=true','-c','sandbox_workspace_write.exclude_slash_tmp=true');
 if(operation==='test'||operation==='read'){
  const fixed=operation==='read'?require('../setup/managed-codex-fixture.cjs'):qa;
  const key='mcp_servers.'+fixed.SERVER+'.';
  isolated.push('-c',key+'command='+tomlString(process.execPath),
   '-c',key+'args='+JSON.stringify(mcpArgs),'-c',key+'required=true',
   '-c',key+'enabled_tools=["'+fixed.TOOL+'"]','-c',key+'tools.'+fixed.TOOL+'.approval_mode="approve"');
 }
 return [...isolated,'-C',cwd,'--model',model,'--json','--color','never','--',prompt];
}
const fail=failureCode=>({result:'failed',failureCode});
const denied=new Set(['sandbox_denied','SANDBOX_DENIED','SandboxDenied']);
const deniedPermission=new Set(['EACCES','EPERM','permission_denied','PERMISSION_DENIED']);
function failureFromNative(raw,operation,cwd,nonce){
 if(typeof raw!=='string'||raw.length>60000)return 'evidence_unverified';
 try{
  const rows=raw.trim().split(/\r?\n/).map(JSON.parse);
  const errors=rows.filter(e=>e.type==='error'||e.type==='turn.failed'||e.type==='item.completed'&&e.item?.status==='failed');
  const codes=errors.map(e=>e.error?.code??e.item?.error?.code??e.code);
  if(codes.some(code=>denied.has(code)))return 'native_sandbox_denied';
  if(codes.some(code=>deniedPermission.has(code)))return 'native_permission_denied';
  const completed=rows.filter(e=>e.type==='item.completed').map(e=>e.item);
  if(operation==='edit'&&completed.some(i=>{
   const changes=i?.changes,c=changes?.[0];
   return i?.type==='file_change'&&i.status==='failed'&&changes?.length===1&&c?.kind==='update'&&
    typeof c.path==='string'&&(c.path===FILE||path.isAbsolute(c.path)&&samePath(path.join(cwd,FILE),c.path));
  }))return 'native_patch_failed';
  if(operation==='test'&&completed.some(i=>{
   if(i?.type!=='mcp_tool_call'||i.server!==qa.SERVER||i.tool!==qa.TOOL)return false;
   const output=i.result?.content;
   return i.status==='failed'||output?.length===1&&output[0]?.type==='text'&&
    ['FAIL','STALE'].some(status=>output[0].text===qa.qaToolOutput(nonce,status));
  }))return 'native_qa_failed';
  if(operation==='read'&&completed.some(i=>i?.type==='mcp_tool_call'&&i.server==='mvread'&&i.tool==='read_fixture'&&i.status==='failed'))return 'native_read_failed';
  if(rows.some(e=>e.type==='turn.failed'))return 'native_turn_failed';
 }catch{/* Invalid native evidence cannot pass or be returned to the user. */}
 return 'evidence_unverified';
}
function failureFromProcess(error){
 if(error?.category==='operation timed out')return 'invocation_timeout';
 if(error?.category==='permission denied (elevated server or sandbox access)'||deniedPermission.has(error?.code))
  return 'native_permission_denied';
 if(denied.has(error?.code))return 'native_sandbox_denied';
 return 'invocation_failed';
}
async function probe(operation,{cwd,file,model,beforeMarker,afterMarker,fileHash,expectedHash}={},
 {run=runCommand,executable=codexExecutable()}={}){
 if(!executable)return fail('runtime_unavailable');
 try{
  const fixture=exactFixture(cwd,file);
  if(!fixture||!validModel(model)||!HASH.test(fileHash||'')||fixture.hash!==fileHash)return fail('probe_input_invalid');
  const edit=operation==='edit';
  if(edit&&(!markerPattern.test(beforeMarker||'')||!markerPattern.test(afterMarker||'')||
    beforeMarker===afterMarker||fileHash!==digest(beforeMarker+'\n')))return fail('probe_input_invalid');
  if(!edit&&expectedHash!==fileHash)return fail('probe_input_invalid');
  const nonce=crypto.randomBytes(16).toString('hex'),reply=edit?'EDIT COMPLETE':'QA PASS';
  const args=edit?[]:[require.resolve('./opencode-v2-qa-tool.cjs'),cwd,file,fileHash,expectedHash,nonce];
  const prompt=edit
   ?'Use the native apply_patch tool once to replace the only line '+beforeMarker+' in probe.txt with '+afterMarker+
    '. Edit only probe.txt; do not use shell or other tools. Then reply exactly: '+reply
   :'Call the mvqa check tool once with no arguments. It runs the fixed check on the synthetic file. If it succeeds, reply exactly: '+reply+
    '. Do not read other files, run other tools or use shell.';
  const env={...process.env};
  for(const key of Object.keys(env))if(/^(?:HERDR_|HSO_|CODEX_THREAD_ID$|OPENAI_BASE_URL$|CODEX_API_BASE_URL$)/i.test(key))delete env[key];
  let output;
  try{output=await run(executable,command(operation,model,cwd,prompt,args),{cwd,env,timeoutMs:90000,stdinClosedPipe:true});}
  catch(error){return fail(failureFromProcess(error));}
  const receiptHash=receipt(output,operation,cwd,reply,nonce);
  if(!receiptHash)return fail(failureFromNative(output,operation,cwd,nonce));
  if(exactFixture(cwd,file)?.hash!==(edit?digest(afterMarker+'\n'):fileHash))return fail('fixture_mismatch');
  return {result:'passed',receiptHash};
 }catch{return fail('probe_input_invalid');}
}
async function runDirectCodexRead({cwd,file,model,marker,fileHash}={}, {run=runCommand,executable=codexExecutable()}={}){
 if(!executable)return fail('runtime_unavailable');
 try{
  if(file!==FILE||!validModel(model)||!/^MV-[A-F0-9]{24}$/.test(marker||'')||fileHash!==digest(marker+'\n'))return fail('probe_input_invalid');
  const fixture=require('../setup/managed-codex-fixture.cjs');
  fixture.bind(cwd,fileHash); // validates the exact private file; no local read receipt
  const args=[require.resolve('../setup/managed-codex-fixture.cjs'),cwd,fileHash];
  const env={...process.env};
  for(const key of Object.keys(env))if(/^(?:HERDR_|HSO_|CODEX_THREAD_ID$|OPENAI_BASE_URL$|CODEX_API_BASE_URL$)/i.test(key))delete env[key];
  const prompt='Call the mvread read_fixture tool once without arguments. Reply with exactly its result. No other tools.';
  let output;
  try{output=await run(executable,command('read',model,cwd,prompt,args),{cwd,env,timeoutMs:90000,stdinClosedPipe:true});}
  catch(error){return fail(failureFromProcess(error));}
  const receiptHash=receipt(output,'read',cwd,marker);
  try{fixture.bind(cwd,fileHash);}catch{return fail('fixture_mismatch');}
  return receiptHash?{result:'passed',receiptHash}:fail(failureFromNative(output,'read',cwd));
 }catch{return fail('probe_input_invalid');}
}
module.exports={VERSION,receipt,runDirectCodexRead,runDirectCodexEdit:(options,deps)=>probe('edit',options,deps),
 runDirectCodexQa:(options,deps)=>probe('test',options,deps)};
