'use strict';
const {sessionTag}=require('../session-identity.cjs');
const {ACTIVE_TASKS}=require('../tasks/task-reservations.cjs');
const reservation=require('../recovery/runner-reservation.cjs');
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const validTask=t=>record(t)&&typeof t.state==='string';
// Keep the read-only diagnostic and destructive entry-point guards aligned.
function recordedSessions(state,runnerActive){
 if(!record(state?.sessions))return null;
 const entries=[];
 for(const [id,s] of Object.entries(state.sessions)){
  if(!record(s)||
   (s.tasks!=null&&(!Array.isArray(s.tasks)||!s.tasks.every(validTask)))||
   (s.workers!=null&&!record(s.workers))||[s.ceo,...Object.values(s.workers||{})].filter(r=>r!=null).some(r=>!record(r)||typeof r.phase!=='string'))return null;
  const tasks=s.tasks||[],reasons=[];
  const runner=reservation.inspect(s,runnerActive);
  if(runner==='unverified')return null;
  if(['active','fenced_live','legacy_reserved'].includes(runner))reasons.push('active_runner');
  else if(runner==='fenced_dead')reasons.push('runner_launch_pending');
  if(tasks.some(t=>ACTIVE_TASKS.has(t.state)))reasons.push('active_task');
  if(tasks.some(t=>t.state==='awaiting_owner_approval'))reasons.push('pending_approval');
  if(tasks.some(t=>t.lifecycleRequest!=null))reasons.push('pending_lifecycle');
  if(s.status==='ending')reasons.push('ending_session');
  if([s.ceo,...Object.values(s.workers||{})].filter(Boolean).some(r=>r.phase!=='exited'))reasons.push('retained_agent');
  entries.push({id,session:s,reasons});
 }
 return entries;
}
async function summarize(state,{ownerId,runnerActive,processCount,processInventory}){
 const unknown={integration:'unverified',package_removal:'unverified',sessions:[],other_or_unverified_package_processes:null,...processInventory&&{process_blockers:null}};
 const entries=recordedSessions(state,runnerActive);
 if(!entries)return unknown;
 const sessions=[],tags=new Map(),taskIds=new Map();
 for(const {session:s} of entries){
  if(typeof s.tag==='string')tags.set(s.tag,(tags.get(s.tag)||0)+1);
  for(const task of s.tasks||[])if(typeof task.id==='string')taskIds.set(task.id,(taskIds.get(task.id)||0)+1);
 }
 let integrationBlocked=false,removalBlocked=false;
 for(const {id,session:s,reasons} of entries){
  if(!reasons.length)continue;
  if(reasons.some(reason=>reason!=='retained_agent'))integrationBlocked=true;
  removalBlocked=true;
  const own=typeof ownerId==='string'&&s.ownerId===ownerId&&s.id===id&&s.tag===sessionTag(id)&&tags.get(s.tag)===1;
  const tasks=own?(s.tasks||[]).filter(t=>typeof t.id==='string'&&/^[a-f0-9]{10}$/.test(t.id)&&t.ownerId===ownerId&&
   taskIds.get(t.id)===1&&state.taskIndex?.[t.id]?.sessionId===id&&state.taskIndex?.[t.id]?.ownerId===ownerId&&
   (ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'||t.lifecycleRequest!=null))
   .map(t=>({task_id:t.id,state:ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'?t.state:'recorded_lifecycle'})):[];
  sessions.push({...own&&{session_tag:s.tag},reasons,...tasks.length&&{tasks}});
 }
 let count=null,processBlockers=null;
 try{
  if(processInventory){processBlockers=require('./package-process-inventory.cjs').normalizeInventory(await processInventory());count=processBlockers.length;}
  else{const n=await processCount();if(Number.isSafeInteger(n)&&n>=0)count=n;}
 }catch{}
 return {integration:integrationBlocked?'blocked':'no_recorded_blockers',
  package_removal:removalBlocked||count>0?'blocked':count===null?'unverified':'no_recorded_blockers',sessions,
  other_or_unverified_package_processes:count,
  ...processInventory&&{process_blockers:processBlockers},
  guidance:'Finish or review pending work and close other dashboards/MCP sessions. Process IDs are observations, not proof of ownership or permission to stop them. An unreadable command line remains unverified. For a local ending session with verified exits, review multivision reconcile-ceo SESSION_TAG. For a verified never-started blocked read-only admission only, review multivision reconcile-task TASK_ID. Do not delete the saved registry. Removal rechecks all guards.'};
}
module.exports={summarize,recordedSessions};