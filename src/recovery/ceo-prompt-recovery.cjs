'use strict';
const fs=require('node:fs'),projects=require('../project-identity.cjs');
const owned=require('../sessions/owned-agent.cjs');
const c=require('../common.cjs');
const {findTranscript}=require('../sessions/saved-role-session.cjs');
const {transcriptAcknowledgment}=require('../sessions/role-acknowledgment.cjs');

const PROMPT_DISCOVERY_MS=90000;
const normalize=value=>(value||'').replace(/\r\n/g,'\n');
function readTurn(file,sessionId,record,turnTag){
 let rows;
 try{
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16*1024*1024)return null;
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
   const opened=fs.fstatSync(fd);
   if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.nlink!==1)return null;
   const data=Buffer.alloc(stat.size);
   if(fs.readSync(fd,data,0,data.length,0)!==data.length)return null;
   rows=data.toString('utf8').split('\n');
   // The last record might still be getting appended.
   rows.pop();
  }finally{fs.closeSync(fd);}
 }catch{return null;}
 try{
  const meta=JSON.parse(rows.shift());
  if(meta.type!=='session_meta'||meta.payload?.id!==sessionId||!projects.samePath(meta.payload.cwd,record.cwd))return null;
 }catch{return null;}
 let acknowledged=false,turnId=null,seen=false,final=null,complete=false;
 for(const line of rows){
  let row;try{row=JSON.parse(line);}catch{return null;}
  const p=row.payload;
  if(row.type==='event_msg'&&p?.type==='task_started'){
   if(seen)return null; // A new turn cannot finish the submitted task.
   turnId=p.turn_id;
  }
  if(row.type==='response_item'&&p?.type==='message'){
   if(p.role==='user'){
    if(seen)return null;
    const text=normalize(p.content?.filter(x=>x.type==='input_text').map(x=>x.text).join(''));
    if(acknowledged&&text.split('\n').includes(turnTag)&&typeof turnId==='string'&&turnId)seen=true;
   }else if(p.role==='assistant'&&p.phase==='final_answer'){
    const text=p.content?.filter(x=>x.type==='output_text').map(x=>x.text).join('').trim();
    if(text===record.initializationToken)acknowledged=true;
    if(seen){
     if(final!==null||!text)return null;
     final=text;
    }
   }
  }
  if(seen&&row.type==='event_msg'){
   if(p?.type==='turn_aborted'&&(!p.turn_id||p.turn_id===turnId))return {rejected:true};
   if(p?.type==='task_complete'&&p.turn_id===turnId){
    if(p.error!=null)return {rejected:true};
    complete=true;
   }
  }
 }
 return seen?{final:complete?final:null}:null;
}

// A failed Herdr wait is not proof of non-delivery. Never send input here.
async function recover(record,before,turnTag,{deadline,active,update}){
 if(!before?.terminal_id||record.allocationTerminalId&&before.terminal_id!==record.allocationTerminalId||!record.initializationToken)
  throw new Error('CEO prompt delivery could not be verified; inspect the owned pane before retrying');
 // A native turn can arrive well after Herdr's wait fails (observed after 40s).
 // Bound discovery separately from completion and never repeat the prompt.
 const discoveryDeadline=Math.min(deadline,Date.now()+PROMPT_DISCOVERY_MS);
 let sessionId=record.codexSessionId||record.nativeSessionId||record.initializationTranscriptId;
 let file=null,confirmed=false,status=null;
 while(Date.now()<deadline){
  await active();
  const live=await owned.observe(record);
  owned.sameObservation(before,live);
  sessionId ||= live.agent_session?.kind==='id'?live.agent_session.value:transcriptAcknowledgment(record,record.initializationToken,live);
  if(sessionId){
   file ||= findTranscript(sessionId,record.cwd);
   const turn=file&&readTurn(file,sessionId,record,turnTag);
   if(turn){
    if(turn.rejected)throw Object.assign(new Error('Codex ended the verified CEO turn with an error or abort'),{verifiedNativeTurnRejected:true});
    confirmed=true;
    const next=live.agent_status==='blocked'?'blocked':'working';
    if(status!==next){await update(next);status=next;}
    if(turn.final&&['idle','done'].includes(live.agent_status)&&live.interactive_ready===true){
     await active();
     return {result:{agent:live},final:turn.final};
    }
   }else if(confirmed){
    throw new Error('CEO task turn changed or became unverifiable; inspect the owned pane before retrying');
   }
  }
  if(!confirmed&&Date.now()>=discoveryDeadline)break;
  if(!confirmed&&!status){status='waiting_for_response';await update(status);}
  await c.sleep(Math.max(0,Math.min(500,(confirmed?deadline:discoveryDeadline)-Date.now())));
 }
 if(confirmed)throw new Error('Task deadline reached while waiting for the verified CEO turn; inspect the owned pane');
 throw new Error('CEO prompt delivery could not be verified; inspect the owned pane before retrying');
}
module.exports={recover};
