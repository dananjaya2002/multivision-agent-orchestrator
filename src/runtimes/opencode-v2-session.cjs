'use strict';
// OpenCode 2.5 session transfer format. This verifies identity of an explicit
// standalone export; it never marks a managed role, report or task complete.
const {directory,equal}=require('../project-directory.cjs');
const {createHash}=require('node:crypto');
const sessionId=/^ses_[A-Za-z0-9_-]{6,128}$/;
const messageId=/^msg_[A-Za-z0-9_-]{6,128}$/;
function herdrSessionIdentity(live){
 const a=live?.agent_session;
 return a?.kind==='id'&&a.source==='herdr:opencode'&&sessionId.test(a.value||'')?a.value:null;
}
function v2ExportArgs(id){
  if(!sessionId.test(id||''))throw new Error('Expected an explicit OpenCode session ID (ses_...).');
  return ['session','export',id,'--standalone'];
}
const DIRECTORY_EXPORT_BYTES=16*1024*1024;
function loadV2Export(raw,id,cwd,{directoryWork=false}={}){
  if(typeof raw!=='string'||Buffer.byteLength(raw)>(directoryWork?DIRECTORY_EXPORT_BYTES:250000)||!sessionId.test(id||''))return null;
  let data;
  try{
    data=JSON.parse(raw);
    if(data?.info?.id!==id||data.info.parentID||
       !equal(directory(cwd),directory(data.info?.location?.directory)))return null;
  }catch{return null;}
  if(!Array.isArray(data.messages)||data.messages.length>2000)return null;
  const ids=new Set();
  for(const item of data.messages){
    if(!item||!messageId.test(item.id||'')||ids.has(item.id)||
       typeof item.type!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(item.type)||
       (item.sessionID!==undefined&&item.sessionID!==id))return null;
    ids.add(item.id);
  }
  return data;
}
function inspectV2Export(raw,id,cwd,options){
  const data=loadV2Export(raw,id,cwd,options);
  return data?{sessionId:id,directoryVerified:true,messageCount:data.messages.length}:null;
}
function matchesModel(ref,model){
  return typeof ref?.providerID==='string'&&typeof ref.id==='string'&&ref.providerID+'/'+ref.id===model;
}
function matchesSubmittedPrompt(text,hash){
  // The Windows Herdr handoff can append one space. Match no other text changes.
  return promptHash(text)===hash||(text.endsWith(' ')&&!/\s$/.test(text.slice(0,-1))&&promptHash(text.slice(0,-1))===hash);
}
function promptHash(text){
  return createHash('sha256').update(text.replace(/\r\n/g,'\n')).digest('hex');
}

// Strictly a no-tool turn. V2 messages are ordered in the session export,
// rather than linked by V1's assistant parent ID. Require one exact user
// prompt followed by one assistant response and a successful idle event.
// Keep this separate from managed task completion until launch/pane proof
// and approved read-tool receipts are tested together.
function verifyV2NoToolTurn(raw,id,cwd,{hash,model,agent,latest=true,directoryWork=false}={}){
  if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)||
     typeof model!=='string'||!model.includes('/')||typeof agent!=='string'||!agent)return null;
  const data=loadV2Export(raw,id,cwd,{directoryWork});
  if(!data)return null;
  const hits=[];
  for(const [i,row] of data.messages.entries()){
    if(row.type==='user'&&typeof row.text==='string'&&matchesSubmittedPrompt(row.text,hash))hits.push(i);
  }
  if(hits.length!==1)return null;
  const index=hits[0],user=data.messages[index];
  if(!Array.isArray(user.files)||user.files.length!==0)return null;
  const nextUser=data.messages.findIndex((row,i)=>i>index&&row.type==='user');
  if(latest&&nextUser>=0)return null;
  const rows=data.messages.slice(index+1,nextUser<0?undefined:nextUser);
  if(rows.length!==2)return null;
  const [reply,idle]=rows;
  if(reply.type!=='assistant'||idle.type!=='idle'||idle.outcome!=='succeeded'||
     reply.agent!==agent||!matchesModel(reply.model,model)||reply.finish!=='stop'||
     !Array.isArray(reply.content)||reply.content.length>1000||
     reply.content.some(part=>part?.type!=='text'||typeof part.text!=='string'))return null;
  const times=[user.time?.created,reply.time?.created,reply.time?.completed,idle.time?.created];
  if(times.some((value,i)=>!Number.isSafeInteger(value)||value<0||(i>0&&value<times[i-1])))return null;
  if(latest&&(data.info.outcome!=='succeeded'||data.info.time?.idle!==times[3]||
     !matchesModel(data.info.model,model)))return null;
  const text=reply.content.map(part=>part.text).join('\n').trim();
  return text&&text.length<=25000?{text,assistantId:reply.id,completedAt:times[3]}:null;
}

const fs=require('node:fs'),path=require('node:path');
const {readVerified}=require('../verified-file.cjs');
const isHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function approvedFile(cwd,readPath){
 if(!require('../tasks/task-scope-syntax.cjs').validRelativeFile(readPath))return null;
 try{
  let file=directory(cwd).path;
  for(const segment of readPath.split('/')){
   file=path.join(file,segment);
   if(fs.lstatSync(file).isSymbolicLink())return null;
  }
  const {bytes}=readVerified(file,{maxBytes:65536});
  if(!bytes.length)return null;
  return {path:file,hash:createHash('sha256').update(bytes).digest('hex')};
 }catch{return null;}
}

function verifyV2ReadTurn(raw,id,cwd,{hash,model,agent,readPath,fileHash,notBefore}={}){
 if(!isHash(hash)||!isHash(fileHash)||typeof model!=='string'||typeof agent!=='string'||!agent||
    !Number.isSafeInteger(notBefore)||notBefore<0)return null;
 const data=loadV2Export(raw,id,cwd),file=approvedFile(cwd,readPath);
 if(!data||!file||file.hash!==fileHash||data.info.agent!==agent||
    !matchesModel(data.info.model,model)||data.info.outcome!=='succeeded')return null;
 // The real 2.5 export has two assistant records for this bounded operation.
 // Do not use the reported pane state or the reply text as the receipt.
 const hits=data.messages.flatMap((m,i)=>m.type==='user'&&typeof m.text==='string'&&
   matchesSubmittedPrompt(m.text,hash)?[i]:[]);
 if(hits.length!==1||data.messages.length!==hits[0]+4)return null;
 const [user,toolTurn,final,idle]=data.messages.slice(hits[0]);
 if(!Array.isArray(user.files)||user.files.length||toolTurn.type!=='assistant'||final.type!=='assistant'||
    [toolTurn,final].some(x=>x.agent!==agent||!matchesModel(x.model,model))||
    toolTurn.finish!=='tool-calls'||final.finish!=='stop'||idle.type!=='idle'||idle.outcome!=='succeeded')return null;
 if(!Array.isArray(toolTurn.content)||toolTurn.content.length<1||toolTurn.content.length>64||
    toolTurn.content.some(x=>!x||!['tool','text','reasoning'].includes(x.type)))return null;
 const calls=toolTurn.content.filter(x=>x.type==='tool');
 const call=calls[0],state=call?.state;
 if(calls.length!==1||call.name!=='read'||typeof call.id!=='string'||!call.id||call.id.length>512||
    state?.status!=='completed'||!state.input||Array.isArray(state.input)||
    !Array.isArray(state.content)||state.content.length!==1||
    state.content[0]?.type!=='text'||typeof state.content[0].text!=='string'||!state.content[0].text.trim())return null;
 const keys=Object.keys(state.input),observed=state.input[keys[0]];
 if(keys.length!==1||!['path','filePath','file'].includes(keys[0])||typeof observed!=='string'||
    (path.isAbsolute(observed)?!require('../project-directory.cjs').samePath(path.normalize(observed),file.path):observed.replaceAll('\\','/')!==readPath))return null;
 const times=[user.time?.created,toolTurn.time?.created,call.time?.created,call.time?.ran,
  call.time?.completed,toolTurn.time?.completed,final.time?.created,final.time?.completed,idle.time?.created];
 if(times.some((n,i)=>!Number.isSafeInteger(n)||n<notBefore||(i>0&&n<times[i-1]))||data.info.time?.idle!==times.at(-1))return null;
 if(!Array.isArray(final.content)||final.content.length>64||
    final.content.some(x=>!x||!['text','reasoning'].includes(x.type)||x.type==='text'&&typeof x.text!=='string'))return null;
 const text=final.content.filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
 if(!text||text.length>25000)return null;
 const resultHash=createHash('sha256').update(state.content[0].text).digest('hex');
 const receiptHash=createHash('sha256').update(JSON.stringify(
  [id,hash,user.id,toolTurn.id,call.id,final.id,readPath,fileHash,resultHash,times])).digest('hex');
 return {text,evidence:{path:readPath,receiptHash}};
}
// Evidence for the scoped Engineer path. The caller must separately verify
// the approved Git checkout, restrict the whole diff, and verify worker exit.
// Native auto-compaction may legitimately occur after a completed edit.
// It supplies no edit proof and may not introduce executable/unknown fields.
function completedCompaction(row,model,userId){
 const allowed=new Set(['type','id','sessionID','time','status','reason','model','summary','cost','tokens','metadata']);
 return row?.type==='compaction'&&row.status==='completed'&&row.reason==='auto'&&matchesModel(row.model,model)&&
  typeof row.summary==='string'&&row.summary.length>0&&row.summary.length<=25000&&
  Object.keys(row).every(k=>allowed.has(k))&&
  (row.metadata===undefined||row.metadata&&Object.keys(row.metadata).length===1&&row.metadata.keepID===userId)&&Object.keys(row.time||{}).length===1&&Number.isSafeInteger(row.time?.created);
}
function verifyV2EditTurn(raw,id,cwd,{hash,model,agent,editPath,beforeHash,notBefore}={}){
 if(!isHash(hash)||!isHash(beforeHash)||typeof model!=='string'||typeof agent!=='string'||!agent||
    !Number.isSafeInteger(notBefore)||notBefore<0)return null;
 const file=approvedFile(cwd,editPath),data=loadV2Export(raw,id,cwd);
 if(!file||file.hash===beforeHash||!data||data.info.agent!==agent||
    !matchesModel(data.info.model,model)||data.info.outcome!=='succeeded')return null;
 const hits=data.messages.flatMap((m,i)=>m.type==='user'&&typeof m.text==='string'&&
   matchesSubmittedPrompt(m.text,hash)?[i]:[]);
 if(hits.length!==1)return null;
 const [user,...turn]=data.messages.slice(hits[0]);
 if(!Array.isArray(user.files)||user.files.length||turn.length<3||turn.length>5)return null;
 const idle=turn.pop(),final=turn.pop(),assistantTime=row=>[row.time?.created,row.time?.completed];
 if(idle.type!=='idle'||idle.outcome!=='succeeded'||data.info.time?.idle!==idle.time?.created||
    final.type!=='assistant'||final.finish!=='stop'||final.agent!==agent||!matchesModel(final.model,model)||
    !Array.isArray(final.content)||final.content.length>64||
    final.content.some(x=>!x||!['text','reasoning'].includes(x.type)||x.type==='text'&&typeof x.text!=='string'))return null;
 const times=[user.time?.created],calls=[],compactions=[];
 for(const row of turn){
  if(row.type==='compaction'){
   if(compactions.length||calls.at(-1)?.name!=='edit'||row!==turn.at(-1)||!completedCompaction(row,model,user.id))return null;
   compactions.push(row.id);times.push(row.time.created);continue;
  }
  if(row.type!=='assistant'||row.finish!=='tool-calls'||row.agent!==agent||!matchesModel(row.model,model)||
     !Array.isArray(row.content)||row.content.length>64||
     row.content.some(x=>!x||!['tool','text','reasoning'].includes(x.type)))return null;
  const [started,ended]=assistantTime(row),tools=row.content.filter(x=>x.type==='tool');
  if(!tools.length)return null;
  times.push(started);
  for(const call of tools){
   const state=call.state,target=state?.input?.path;
   if(!['read','edit'].includes(call.name)||typeof call.id!=='string'||!call.id||call.id.length>512||
      state?.status!=='completed'||typeof target!=='string'||!Array.isArray(state.content)||
      !state.content.some(p=>p?.type==='text'&&typeof p.text==='string'&&p.text.trim())||
      (path.isAbsolute(target)?!require('../project-directory.cjs').samePath(path.normalize(target),file.path):
         target.replaceAll('\\','/')!==editPath))return null;
   if(call.name==='edit'&&(!['oldString','newString'].every(k=>typeof state.input[k]==='string')||
      !state.input.oldString||state.input.oldString===state.input.newString))return null;
   calls.push(call);
   times.push(call.time?.created,call.time?.ran,call.time?.completed);
  }
  times.push(ended);
 }
 times.push(...assistantTime(final),idle.time?.created);
 if(times.some((n,i)=>!Number.isSafeInteger(n)||n<notBefore||i>0&&n<times[i-1]))return null;
 if(calls.length>2||calls.at(-1)?.name!=='edit'||calls.filter(c=>c.name==='edit').length!==1)return null;
 const text=final.content.filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
 if(!text||text.length>25000)return null;
 const receiptHash=createHash('sha256').update(JSON.stringify(
   [id,hash,user.id,calls.map(c=>c.id),compactions,final.id,editPath,beforeHash,file.hash,times])).digest('hex');
 return {text,evidence:{path:editPath,beforeHash,afterHash:file.hash,receiptHash}};
}

// The multi-file contract allows multiple read/edit rounds, but every changed
// file must have a completed native edit and a matching Git manifest entry.
function verifyV2FileCreations(raw,id,cwd,params){
 return verifyV2FileChanges(raw,id,cwd,{...params,beforeHashes:undefined},true);
}
function verifyV2FileEdits(raw,id,cwd,params){
 return verifyV2FileChanges(raw,id,cwd,params,false);
}
function verifyV2FileChanges(raw,id,cwd,{hash,model,agent,beforeHashes,newFiles,notBefore}={},creating){
 const scope=require('../tasks/task-scope.cjs');
 const folder=require('../tasks/folder-checkpoint.cjs');
 let files,manifest;
 if(creating){
  try{
   files=require('../tasks/task-scope-syntax.cjs').opencodeCreationFiles(newFiles);
   const current=folder.inspect(cwd);folder.verify(current,files,true);manifest=current.manifest;
  }catch{return null;}
 }else files=require('../tasks/task-scope-syntax.cjs').nativeEditPaths({paths:Object.keys(beforeHashes||{})});
 if(!files||!expectBaseline()||!isHash(hash)||
    typeof model!=='string'||typeof agent!=='string'||!agent||
    !Number.isSafeInteger(notBefore)||notBefore<0)return null;
 const data=loadV2Export(raw,id,cwd);
 if(!data||data.info.agent!==agent||!matchesModel(data.info.model,model)||data.info.outcome!=='succeeded')return null;
 function expectBaseline(){return creating||files.every(p=>isHash(beforeHashes[p]));}
 const targets=new Map();
 for(const file of files){
  const approved=creating?{path:path.join(cwd,file),hash:manifest[file]}:approvedFile(cwd,file);
  if(!approved)return null;
  targets.set(file,approved);
 }
 const hits=data.messages.flatMap((m,i)=>m.type==='user'&&typeof m.text==='string'&&matchesSubmittedPrompt(m.text,hash)?[i]:[]);
 if(hits.length!==1)return null;
 const [user,...turn]=data.messages.slice(hits[0]);
 if(!Array.isArray(user.files)||user.files.length||turn.length<3||turn.length>34)return null;
 const idle=turn.pop(),final=turn.pop();
 const inOrder=values=>values.every((n,i)=>Number.isSafeInteger(n)&&n>=notBefore&&(!i||n>=values[i-1]));
 const assistant=(row,finish)=>row.type==='assistant'&&row.finish===finish&&row.agent===agent&&matchesModel(row.model,model)&&
  Array.isArray(row.content)&&row.content.length<=64&&row.content.every(x=>x&&
  ['tool','text','reasoning'].includes(x.type)&&(x.type!=='text'||typeof x.text==='string'));
 if(idle.type!=='idle'||idle.outcome!=='succeeded'||data.info.time?.idle!==idle.time?.created||
    !assistant(final,'stop')||final.content.some(x=>x.type==='tool'))return null;
 const edited=new Set(),seen=new Set(),receipts=[],createdContents=new Map();let compacted=false;
 let timestamp=user.time?.created;
 for(const row of turn){
  if(row.type==='compaction'){
   if(compacted||!edited.size||!completedCompaction(row,model,user.id)||!inOrder([timestamp,row.time.created]))return null;
   compacted=true;timestamp=row.time.created;receipts.push([row.id,'compaction',timestamp]);continue;
  }
  const started=row.time?.created,ended=row.time?.completed;
  if(!assistant(row,'tool-calls')||!inOrder([timestamp,started,ended]))return null;
  const calls=row.content.filter(x=>x.type==='tool');
  if(!calls.length||seen.size+calls.length>64)return null;
  for(const call of calls){
   const state=call.state,target=state?.input?.path,cTimes=[call.time?.created,call.time?.ran,call.time?.completed];
   if(!(creating?['write','edit']:['read','edit']).includes(call.name)||typeof call.id!=='string'||!call.id||call.id.length>512||seen.has(call.id)||
      state?.status!=='completed'||typeof target!=='string'||!Array.isArray(state.content)||
      !state.content.some(p=>p?.type==='text'&&typeof p.text==='string'&&p.text.trim())||
      !inOrder([started,...cTimes,ended]))return null;
   const file=path.isAbsolute(target)?files.find(p=>require('../project-directory.cjs').samePath(path.normalize(target),targets.get(p).path)):
    target.replaceAll('\\','/');
   if(!targets.has(file))return null;
   if(creating){
    // Only one native creation write. Additional small edits to that same
    // approved new file are proven by replaying exact unique replacements
    // against the initial tool input, then comparing final on-disk bytes.
    if(call.executed!==false)return null;
    if(call.name==='write'){
     if(createdContents.has(file)||typeof state.input.content!=='string'||!state.input.content)return null;
     createdContents.set(file,state.input.content);
    }else{
     const value=createdContents.get(file),old=state.input.oldString,newText=state.input.newString;
     if(typeof value!=='string'||typeof old!=='string'||!old||typeof newText!=='string'||old===newText||state.input.replaceAll===true)return null;
     const index=value.indexOf(old);
     if(index<0||value.indexOf(old,index+1)>=0)return null;
     const next=value.slice(0,index)+newText+value.slice(index+old.length);
     if(Buffer.byteLength(next)>65536)return null;
     createdContents.set(file,next);
    }
    if(Buffer.byteLength(createdContents.get(file))>65536)return null;
    edited.add(file);
   }else if(call.name==='edit'){
    if(typeof state.input.oldString!=='string'||!state.input.oldString||
       typeof state.input.newString!=='string'||state.input.oldString===state.input.newString)return null;
    edited.add(file);
   }
   seen.add(call.id);
   receipts.push([row.id,call.id,call.name,file,...cTimes]);
  }
  timestamp=ended;
 }
 if(!inOrder([timestamp,final.time?.created,final.time?.completed,idle.time?.created]))return null;
 const changes=[];
 for(const [file,approved] of targets){
  if(creating&&(!createdContents.has(file)||createHash('sha256').update(createdContents.get(file)).digest('hex')!==approved.hash))return null;
  const before=creating?null:beforeHashes[file];
  if(before!==approved.hash){
   if(!edited.has(file))return null;
   changes.push({path:file,beforeHash:before,afterHash:approved.hash});
  }
 }
 const text=final.content.filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
 if(!changes.length||!text||text.length>25000)return null;
 const receiptHash=createHash('sha256').update(JSON.stringify([id,hash,user.id,receipts,final.id,changes,idle.time.created])).digest('hex');
 return {text,evidence:{files:changes,receiptHash}};
}

// Ordinary directory work: verify the native conversation, exact assignment and
// settled final only. The coordinator judges the work; no project-file replay.
 // Observe only native, assignment-bound mutation receipts. This is not a file
 // checkpoint, a content verdict, or a requirement for inspection-only work.
function directoryWriteObservation(turn,cwd,{agent,model,notBefore,user,final,text}){
 const objective=/(?:^|\n)Objective: ([\s\S]+?)(?=\r?\n(?:CURRENT ASSIGNMENT ID:|Report actual changes and blockers\.)|(?![\s\S]))/.exec(user.text)?.[1]||'';
 // Classify clear instructions, not every mention of earlier edits. A separate
 // negative directive cannot cancel a preceding explicit positive directive.
 const editRequested=objective.split(/\r?\n|[.!?;]\s+|,\s*(?:then\s+)?|\band then\s+/i).some(part=>/^\s*(?:[-*]\s+|\d+\.\s+)?(?:please\s+|then\s+|first\s+|also\s+)*(?:create|write|update|edit|modify|add|change|save|implement|generate|fix|build|redesign|remove|delete)\b/i.test(part));
 // A positive first-person claim, an action-led summary or an explicit
 // created-file label is materially different from a reference to prior work.
 const claims=text.split(/\r?\n|[.!?;]\s+/).some(line=>/^\s*(?:[-*]\s+)?(?:I\s+(?:have\s+)?|we\s+(?:have\s+)?)?(?:created|wrote|updated|edited|modified|added|changed|saved|implemented|generated)\s+(?!by\b)/i.test(line)||/^\s*(?:[-*]\s+)?(?:new\s+)?files?\s+(?:created|written|updated|edited|modified|added|changed|saved)\s*:\s*\S/i.test(line));
 const receipts=[],seen=new Set();let malformed=false,read=false;
 for(const row of turn){
  if(row?.type!=='assistant'||!Array.isArray(row.content))continue;
  for(const call of row.content.filter(c=>c?.type==='tool'&&['read','write','edit'].includes(c.name))){
   const st=call.state,times=[user.time?.created,row.time?.created,call.time?.created,call.time?.ran,call.time?.completed,row.time?.completed,final.time?.created];
   if(st?.status!=='completed')continue;
   if(row.agent!==agent||!matchesModel(row.model,model)||typeof call.id!=='string'||!call.id||seen.has(call.id)||times.some((v,i)=>!Number.isSafeInteger(v)||v<notBefore||i>0&&v<times[i-1])||!Array.isArray(st.content)||!st.content.some(p=>p?.type==='text'&&typeof p.text==='string'&&p.text.trim())){malformed=true;continue;}
   seen.add(call.id);
   const target=st.input?.path;
   if(typeof target!=='string'||!target||target.includes('\0')||target.split(/[\\/]/).includes('..')){malformed=true;continue;}
   const absolute=path.resolve(cwd,target),rel=path.relative(cwd,absolute);
   if(!rel||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||rel.includes(':')){malformed=true;continue;}
   // If the target still exists, reject aliases that escape the approved root.
   // Absence now does not invalidate an observed earlier successful native tool.
   try{if(!require('../project-directory.cjs').samePath(fs.realpathSync.native(absolute),absolute)){malformed=true;continue;}}
   catch(e){if(e.code!=='ENOENT'){malformed=true;continue;}}
   if(call.name==='read'){read=true;continue;}
   if(call.name==='write'?typeof st.input.content!=='string':typeof st.input.oldString!=='string'||!st.input.oldString||typeof st.input.newString!=='string'||st.input.oldString===st.input.newString){malformed=true;continue;}
   receipts.push([row.id,call.id,call.name,rel.replaceAll('\\','/'),...times]);
  }
 }
 if(receipts.length)return {writeStatus:'observed_write',receipts};
 if(!editRequested&&!claims)return {};
 const noChange=/^\s*Changes:\s*none\.?\s*$/im.test(text);
 if(noChange&&read)return {writeStatus:'reported_no_change'};
 return {writeStatus:malformed?'evidence_unavailable':'unconfirmed_claim'};
}
function verifyV2DirectoryReport(raw,id,cwd,{hash,model,agent,notBefore,reportTool,role,assignmentId}={}){
 if(!isHash(hash)||!Number.isSafeInteger(notBefore))return null;
 const data=loadV2Export(raw,id,cwd,{directoryWork:true});
 if(!data||data.info.agent!==agent||!matchesModel(data.info.model,model)||data.info.outcome!=='succeeded')return null;
 const hits=data.messages.flatMap((m,i)=>m.type==='user'&&typeof m.text==='string'&&matchesSubmittedPrompt(m.text,hash)?[i]:[]);
 if(hits.length!==1)return null;
 const [user,...turn]=data.messages.slice(hits[0]),idle=turn.pop(),final=turn.pop();
 if(!Array.isArray(user.files)||user.files.length||turn.some(x=>x.type==='user')||
    idle?.type!=='idle'||idle.outcome!=='succeeded'||data.info.time?.idle!==idle.time?.created||
    final?.type!=='assistant'||final.finish!=='stop'||final.agent!==agent||!matchesModel(final.model,model)||
    !Array.isArray(final.content)||final.content.some(x=>!x||!['text','reasoning'].includes(x.type)||x.type==='text'&&typeof x.text!=='string'))return null;
 const times=[user.time?.created,final.time?.created,final.time?.completed,idle.time?.created];
 if(times.some((v,i)=>!Number.isSafeInteger(v)||v<notBefore||i>0&&v<times[i-1]))return null;
 const text=final.content.filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
 if(!text||text.length>25000||/^ROLE_READY_[a-f0-9]{12}$/i.test(text))return null;
 const report=require('../assignments/report-tool.cjs');
 const calls=turn.flatMap(x=>x.type==='assistant'&&Array.isArray(x.content)?x.content.filter(c=>c?.type==='tool'):[]);
 const finishes=calls.filter(c=>c.name===report.NATIVE);
 let projected=null;
 if(reportTool&&finishes.length){
  if(finishes.length!==1||calls.at(-1)!==finishes[0]||finishes[0].state?.status!=='completed'||!report.acknowledged(finishes[0].state.content))return null;
  projected=report.openCodeResult(finishes[0].state.input,role,assignmentId);
  if(!projected||/^[ \t]*Status: (blocked|failed)\.?[ \t]*$/im.test(text)||text.includes('HERDR_ASSIGNMENT_RESULT'))return null;
 }
 const observation=directoryWriteObservation(turn,cwd,{agent,model,notBefore,user,final,text});
 const receiptHash=createHash('sha256').update(JSON.stringify([id,hash,user.id,final.id,text,idle.id,projected?.marker||null,observation])).digest('hex');
 return {text:projected?text+'\n'+projected.marker:text,evidence:{kind:'native_assignment_report',receiptHash,...(observation.writeStatus?{writeStatus:observation.writeStatus}: {})}};
}

// Directory-level file evidence permits an existing edit and a new write in
// the same native turn. This does not grant any tool permission or run shell.
function verifyV2DirectoryEdit(raw,id,cwd,{hash,model,agent,before,notBefore,reportTool=false,role,assignmentId}={}){
 const checkpoint=require('../tasks/directory-checkpoint.cjs'),projects=require('../project-directory.cjs');
 if(!isHash(hash)||typeof model!=='string'||!agent||!Number.isSafeInteger(notBefore))return null;
 let after,changed;
 try{after=checkpoint.inspect(cwd);changed=checkpoint.verify(before,after);}
 catch{return null;}
 if(!changed.length||changed.some(file=>!Object.hasOwn(after.manifest,file)))return null;
 const data=loadV2Export(raw,id,cwd,{directoryWork:true});
 if(!data||data.info.agent!==agent||!matchesModel(data.info.model,model)||data.info.outcome!=='succeeded')return null;
 const hits=data.messages.flatMap((m,i)=>m.type==='user'&&typeof m.text==='string'&&matchesSubmittedPrompt(m.text,hash)?[i]:[]);
 if(hits.length!==1)return null;
 const [user,...turn]=data.messages.slice(hits[0]);
 if(!Array.isArray(user.files)||user.files.length||turn.length<3)return null;
 const idle=turn.pop(),final=turn.pop(),seen=new Set(),mutated=new Set(),recorded=new Map(),receipts=[],needsFullWrite=new Set();
 let reported=null; const report=require('../assignments/report-tool.cjs');
 const ordered=times=>times.every((n,i)=>Number.isSafeInteger(n)&&n>=notBefore&&(!i||n>=times[i-1]));
 const assistant=(row,finish)=>row?.type==='assistant'&&row.finish===finish&&row.agent===agent&&matchesModel(row.model,model)&&
  Array.isArray(row.content)&&row.content.every(x=>x&&['tool','text','reasoning'].includes(x.type)&&(x.type!=='text'||typeof x.text==='string'));
 if(idle?.type!=='idle'||idle.outcome!=='succeeded'||data.info.time?.idle!==idle.time?.created||
    !assistant(final,'stop')||final.content.some(x=>x.type==='tool'))return null;
 function relative(target,readOnly,missing=false){
  if(typeof target!=='string'||!target||target.includes('\0')||target.split(/[\\/]/).includes('..'))return null;
  const absolute=path.resolve(cwd,target),rel=path.relative(cwd,absolute);
  if(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||rel.includes(':')||!rel&&!readOnly)return null;
  try{if(!projects.samePath(fs.realpathSync.native(absolute),absolute))return null;}catch(error){
   if(!missing||error.code!=='ENOENT'||!readOnly)return null;
   try{const parent=path.dirname(absolute);if(!projects.samePath(fs.realpathSync.native(parent),parent))return null;}catch{return null;}
  }
  return rel.replaceAll('\\','/');
 }
 let timestamp=user.time?.created;
 for(const row of turn){
  if(row.type==='compaction'){
   // Native context management is informational, not a task completion gate.
   // It cannot stand in for missing tool evidence, change the approved scope,
   // or provide a mutation receipt. The full current turn and final bytes are still verified.
   if(row.content!==undefined||row.tool!==undefined)return null;
   continue;
  }
  const started=row.time?.created,ended=row.time?.completed;
  const truncated=row.finish==='length';
  if(!assistant(row,truncated?'length':'tool-calls')||!ordered([timestamp,started,ended]))return null;
  const calls=row.content.filter(x=>x.type==='tool');
  if(!calls.length)return null;
  for(const call of calls){
   const state=call.state,cTimes=[call.time?.created,call.time?.ran,call.time?.completed];
   if(reported)return null; // Receipt must follow the last read/edit/write tool.
   if(reportTool&&call.name===report.NATIVE){
    if(truncated||typeof call.id!=='string'||!call.id||seen.has(call.id)||state?.status!=='completed'||!report.acknowledged(state.content)||!ordered([started,...cTimes,ended]))return null;
    reported=report.openCodeResult(state.input,role,assignmentId);
    if(!reported)return null;
    seen.add(call.id);receipts.push([row.id,call.id,'report',reported.marker,...cTimes]);continue;
   }
   // A native truncated tool call that never executed is an informational attempt.
   // Only the exact observed receipt with no input or run timestamp is accepted.
   if(truncated){
    const message='The tool call was not executed because the output token limit (stop reason: length) was reached before you could complete the arguments. Break large payloads into smaller tool calls and reissue the call with complete arguments.';
    const errorMessage=state?.error?.message;
    const excerpt=typeof errorMessage==='string'&&errorMessage.startsWith(message)?/^\n\nInput excerpt \(first 2048 of ([1-9][0-9]*) characters\):\n([\s\S]{1,2048})(?:\n\[truncated\])?$/.exec(errorMessage.slice(message.length)):null;
    if(!['read','edit','write'].includes(call.name)||typeof call.id!=='string'||!call.id||seen.has(call.id)||call.executed!==false||call.time?.ran!==undefined||state?.status!=='error'||state.error?.type!=='tool.input-incomplete'||!(errorMessage===message||excerpt&&Number(excerpt[1])>2048)||!state.input||Object.keys(state.input).length||state.content!==undefined||!ordered([started,call.time?.created,call.time?.completed,ended]))return null;
    seen.add(call.id);receipts.push([row.id,call.id,'unexecuted-input-limit',call.name,call.time.created,call.time.completed]);continue;
   }
   // An existence read of a not-yet-created file is not an edit failure.
   // Recognize only the native tool's exact missing-file error, not a denial.
   const missing=call.name==='read'&&state?.status==='error'&&state.error?.type==='tool.execution'&&
    typeof state.input?.path==='string'&&state.error.message==='File not found: '+state.input.path;
   const mismatchMessage=typeof state?.input?.path==='string'?'Could not find oldString in '+state.input.path+'. It must match exactly, including whitespace and indentation.':null;
   const mismatch=call.name==='edit'&&state?.status==='error'&&state.error?.type==='tool.execution'&&mismatchMessage&&
    (state.error.message===mismatchMessage||typeof state.error.message==='string'&&state.error.message.startsWith(mismatchMessage+'\n\nThe closest lines in the file:\n'));
   if(!['read','edit','write'].includes(call.name)||typeof call.id!=='string'||!call.id||seen.has(call.id)||
      !missing&&!mismatch&&(state?.status!=='completed'||!Array.isArray(state.content)||!state.content.some(p=>p?.type==='text'&&typeof p.text==='string'&&p.text.trim()))||
      !ordered([started,...cTimes,ended]))return null;
   const file=relative(state.input?.path,call.name==='read',missing);
   if(file===null)return null;
   if(missing){
    if(!file||Object.hasOwn(before.manifest,file)||mutated.has(file))return null;
    seen.add(call.id);receipts.push([row.id,call.id,'missing-read',file,...cTimes]);continue;
   }
   if(mismatch){
    // A known write establishes the exact prior bytes. Allow only the native
    // missing-oldString error that demonstrably made no change in those bytes.
    // Final replay below must still match the actual file; never count this as an edit.
    const old=state.input.oldString,next=state.input.newString,current=recorded.get(file);
    if(typeof old!=='string'||!old||typeof next!=='string'||old===next)return null;
    if(typeof current==='string'){if(current.includes(old))return null;}
    else{
     // Existing-file mismatch: accept only after a later full native write establishes
     // the actual final bytes. Never count the failed edit as a mutation.
     if(!Object.hasOwn(before.manifest,file))return null;
     needsFullWrite.add(file);
    }
    seen.add(call.id);receipts.push([row.id,call.id,'no-match-edit',file,...cTimes]);continue;
   }
   if(call.name!=='read'){
    if(!Object.hasOwn(after.manifest,file))return null;
    if(call.name==='write'){
     if(typeof state.input.content!=='string'||Buffer.byteLength(state.input.content)>DIRECTORY_EXPORT_BYTES)return null;
     recorded.set(file,state.input.content);needsFullWrite.delete(file);
    }else{
     const old=state.input.oldString,next=state.input.newString;
     if(typeof old!=='string'||!old||typeof next!=='string'||old===next)return null;
     if(recorded.has(file)){
      const value=recorded.get(file),offset=value.indexOf(old);
      if(offset<0||state.input.replaceAll!==true&&value.indexOf(old,offset+1)>=0)return null;
      recorded.set(file,state.input.replaceAll===true?value.split(old).join(next):value.slice(0,offset)+next+value.slice(offset+old.length));
     }else if(!Object.hasOwn(before.manifest,file))return null;
    }
    mutated.add(file);
   }
   seen.add(call.id);receipts.push([row.id,call.id,call.name,file,...cTimes]);
  }
  timestamp=ended;
 }
 if(needsFullWrite.size||!ordered([timestamp,final.time?.created,final.time?.completed,idle.time?.created]))return null;
 for(const [file,content] of recorded)
  if(createHash('sha256').update(content).digest('hex')!==after.manifest[file])return null;
 if(changed.some(file=>!mutated.has(file)||!Object.hasOwn(before.manifest,file)&&!recorded.has(file)))return null;
 const text=final.content.filter(x=>x.type==='text').map(x=>x.text).join('\n').trim();
 if(!text||text.length>25000)return null;
 const files=changed.map(file=>({path:file,beforeHash:Object.hasOwn(before.manifest,file)?before.manifest[file]:null,afterHash:after.manifest[file]}));
 const receiptHash=createHash('sha256').update(JSON.stringify([id,hash,user.id,receipts,final.id,files,idle.time.created])).digest('hex');
 if(reported&&text.includes('HERDR_ASSIGNMENT_RESULT'))return null;
 return {text:reported?text+'\n'+reported.marker:text,evidence:{files,receiptHash}};
}

function classifyV2ReadinessEcho(raw,id,cwd,{hash,model,agent,notBefore,initializationToken,directoryWork=false}={}){
 if(!isHash(hash)||!Number.isSafeInteger(notBefore)||!/^ROLE_READY_[a-f0-9]{12}$/.test(initializationToken||''))return null;
 const data=loadV2Export(raw,id,cwd,{directoryWork});
 if(!data||data.info.agent!==agent||!matchesModel(data.info.model,model))return null;
 const reply=verifyV2NoToolTurn(raw,id,cwd,{hash,model,agent,directoryWork});
 const user=data.messages.find(row=>row.type==='user'&&typeof row.text==='string'&&matchesSubmittedPrompt(row.text,hash));
 if(reply?.text!==initializationToken||!Number.isSafeInteger(user?.time?.created)||user.time.created<notBefore)return null;
 return {code:'readiness-echo',lengths:0,malformed:0,duplicate:0,completedMutations:0,unknown:0,compactions:0,
  evidenceSha256:createHash('sha256').update(JSON.stringify([id,user.id,reply.assistantId,reply.completedAt,hash,'readiness-echo'])).digest('hex')};
}

// Classify only the selected native assignment's terminal failed turn. No
// raw error, prompt, path or tool arguments are exposed outside this helper.
function classifyV2Failure(raw,id,cwd,{hash,model,agent,notBefore,directoryWork=false}={}){
 if(!isHash(hash)||typeof model!=='string'||!agent||!Number.isSafeInteger(notBefore))return null;
 const data=loadV2Export(raw,id,cwd,{directoryWork});
 if(!data||data.info.agent!==agent||!matchesModel(data.info.model,model)||data.info.outcome!=='failed')return null;
 const hits=data.messages.flatMap((row,i)=>row.type==='user'&&typeof row.text==='string'&&matchesSubmittedPrompt(row.text,hash)?[i]:[]);
 if(hits.length!==1)return null;
 const [user,...turn]=data.messages.slice(hits[0]);
 if(!Array.isArray(user.files)||user.files.length||!Number.isSafeInteger(user.time?.created)||user.time.created<notBefore||turn.length<2||turn.some(row=>row.type==='user'))return null;
 const idle=turn.at(-1);
 if(idle.type!=='idle'||idle.outcome!=='failed'||data.info.time?.idle!==idle.time?.created||!Number.isSafeInteger(idle.time?.created)||idle.time.created<notBefore)return null;
 let lengths=0,malformed=0,duplicate=0,completedMutations=0,unknown=0,compactions=0,sawContext=false,sawOutput=false;
 const ids=new Set();
 const classify=error=>{
  const variants=typeof error==='string'?[error]:[error?.type,error?.name,error?.code,error?.message,error?.data?.type,error?.cause?.type];
  for(const value of variants){
   if(typeof value!=='string'||value.length>500)continue;
   if(/(?:context[-_ ]?(?:length|window|overflow)|context_length_exceeded|prompt too long|maximum context)/i.test(value))sawContext=true;
   if(/(?:output[-_ ]?limit|max[_ -]?tokens|maximum output)/i.test(value))sawOutput=true;
  }
 };
 classify(data.info.error);classify(idle.error);
 for(const row of turn){
  if(row.type!=='assistant'){if(row!==idle)compactions++;continue;}
  if(row.content?.some(p=>p?.type==='compaction'))compactions++;
  if(row.agent!==agent||!matchesModel(row.model,model)||!Array.isArray(row.content)||!Number.isSafeInteger(row.time?.created)||row.time.created<notBefore)return null;
  classify(row.error);
  if(row.finish==='length'||row.rawFinish==='length')lengths++;
  for(const call of row.content.filter(x=>x?.type==='tool')){
   const state=call.state;
   if(typeof call.id!=='string'||!call.id||ids.has(call.id)){duplicate++;unknown++;}
   ids.add(call.id);
   if(!['read','edit','write'].includes(call.name)||!['completed','error'].includes(state?.status))unknown++;
   if(['edit','write'].includes(call.name)&&state?.status==='completed')completedMutations++;
   if(state?.status==='error'){
    classify(state.error);
    const detail=typeof state.error==='string'?state.error:state.error?.message||state.error?.type;
    if(typeof detail==='string'&&detail.length<=2000&&/incomplete|malformed|invalid (?:json|tool)|unexpected (?:end|eof)|unterminated|truncated|parse|schema/i.test(detail))malformed++;
   }
  }
 }
 const code=sawContext?'context-overflow':sawOutput||lengths?'output-limit':malformed>=2||duplicate?'malformed-call':'native-failure';
 return {code,lengths,malformed,duplicate,completedMutations,unknown,compactions,
  evidenceSha256:createHash('sha256').update(JSON.stringify([id,user.id,idle.id,code,lengths,malformed,duplicate,completedMutations,unknown,compactions])).digest('hex')};
}
module.exports={herdrSessionIdentity,verifyV2DirectoryReport,verifyV2DirectoryEdit,verifyV2FileCreations,verifyV2FileEdits,v2ExportArgs,inspectV2Export,verifyV2NoToolTurn,verifyV2ReadTurn,verifyV2EditTurn,approvedFile,classifyV2Failure,classifyV2ReadinessEcho};
