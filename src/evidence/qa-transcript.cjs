'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const saved=require('../sessions/saved-role-session.cjs');
function qaFinal(record,task,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
 const root=path.join(home,'sessions');
 const matches=[];
 try{
  for(const relative of fs.readdirSync(root,{recursive:true})){
   if(!relative.endsWith('.jsonl'))continue;
   const file=path.join(root,relative);
   const rows=fs.readFileSync(file,'utf8').split('\n').flatMap(l=>{try{return [JSON.parse(l)];}catch{return [];}});
   const meta=rows[0];
   if(meta?.type!=='session_meta'||!saved.verifyTranscript(meta.payload?.id,record.cwd,home))continue;
   const messages=rows.filter(x=>x.type==='response_item'&&x.payload?.type==='message').map(x=>x.payload);
   const text=m=>(m.content||[]).map(c=>c.text||'').join('\n');
   if(!messages.some(m=>m.role==='assistant'&&text(m).trim()===record.initializationToken))continue;
   const assignment=messages.findLastIndex(m=>m.role==='user'&&text(m).includes('TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE qa'));
   if(assignment<0)continue;
   const final=messages.slice(assignment+1).filter(m=>m.role==='assistant'&&m.phase==='final_answer').at(-1);
   if(final)matches.push(text(final));
  }
 }catch{return null;}
 return matches.length===1?matches[0]:null;
}
// Optional native transcript recovery for the current scoped assignment only.
// A missing native transcript is not authority to reuse an older assignment.
function assignmentFinal(record,task,role,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
 const id=task.assignmentIds?.[role];
 if(!/^[a-f0-9]{24}$/.test(id||'')||!record.initializationToken)return null;
 const root=path.join(home,'sessions'),matches=[];
 try{
  for(const relative of fs.readdirSync(root,{recursive:true})){
   if(!relative.endsWith('.jsonl'))continue;
   const rows=fs.readFileSync(path.join(root,relative),'utf8').split('\n').flatMap(l=>{try{return [JSON.parse(l)];}catch{return [];}});
   const meta=rows[0],sid=meta?.payload?.id;
   if(meta?.type!=='session_meta'||record.codexSessionId&&sid!==record.codexSessionId||!saved.verifyTranscript(sid,record.cwd,home))continue;
   const messages=rows.filter(x=>x.type==='response_item'&&x.payload?.type==='message').map(x=>x.payload);
   const text=m=>(m.content||[]).map(c=>c.text||'').join('\n');
   if(!messages.some(m=>m.role==='assistant'&&text(m).trim()===record.initializationToken))continue;
   const hits=messages.map((m,i)=>m.role==='user'&&text(m).includes('TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+role+' / MODE ')&&text(m).includes('CURRENT ASSIGNMENT ID: '+id+'.')?i:-1).filter(i=>i>=0);
   if(hits.length!==1)continue;
   const start=hits[0]+1,next=messages.findIndex((m,i)=>i>=start&&m.role==='user');
   const finals=messages.slice(start,next<0?undefined:next).filter(m=>m.role==='assistant'&&m.phase==='final_answer');
   if(finals.length!==1)continue;
   const plain=text(finals[0]);
   if(record.reportTool!==true){matches.push(plain);continue;}
   const userIndex=rows.findIndex(r=>r.type==='response_item'&&r.payload===messages[hits[0]]);
   const event=(r,types)=>r?.type==='event_msg'&&types.includes(r.payload?.type);
   const turn=rows.slice(0,userIndex).findLast(r=>event(r,['task_started','turn_started','task_complete','turn_complete']));
   const end=rows.findIndex((r,i)=>i>userIndex&&(event(r,['task_started','turn_started','task_complete','turn_complete'])||r.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='user'));
   const segment=end>userIndex?rows.slice(userIndex+1,end):[];
   const tool=require('../assignments/report-tool.cjs');
   const native=segment.some(r=>r.type==='event_msg'&&r.payload?.type==='item_completed'&&r.payload.item?.server===tool.NAME&&r.payload.item?.tool===tool.TOOL);
   if(!native){matches.push(plain);continue;} // Compatibility fallback if the tool was not invoked.
   if(!event(turn,['task_started','turn_started'])||!event(rows[end],['task_complete','turn_complete'])||turn.payload.turn_id!==rows[end].payload.turn_id||plain.includes('HERDR_ASSIGNMENT_RESULT'))continue;
   const receipt=tool.codexResult(segment,{sid,turnId:turn.payload.turn_id,id,role,isCheck:require('../tasks/task-scope.cjs').isCheckRole(task,role),allowReviewOnly:require('../tasks/task-scope.cjs').coordinatorReports(task)});
   // Project the verified tool receipt into the legacy internal parser. The
   // original native transcript remains unchanged and is independently audited.
   if(receipt)matches.push(plain+'\n'+receipt.marker);
  }
 }catch{return null;}
 return matches.length===1?matches[0]:null;
}
module.exports={qaFinal,assignmentFinal};
