'use strict';
const {sessionTag}=require('../session-identity.cjs');
const {ACTIVE_TASKS}=require('../tasks/task-reservations.cjs');
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const validTask=t=>record(t)&&typeof t.state==='string';
async function summarize(state,{ownerId,runnerActive,processCount}){
 const unknown={integration:'unverified',package_removal:'unverified',sessions:[],other_or_unverified_package_processes:null};
 if(!record(state?.sessions))return unknown;
 const entries=Object.entries(state.sessions),sessions=[],tags=new Map();
 for(const [,s] of entries)if(typeof s?.tag==='string')tags.set(s.tag,(tags.get(s.tag)||0)+1);
 let integrationBlocked=false,removalBlocked=false;
 for(const [id,s] of entries){
  if(!record(s)||(s.runnerPid!=null&&(!Number.isInteger(s.runnerPid)||s.runnerPid===0||s.runnerPid< -1))||
   (s.tasks!=null&&(!Array.isArray(s.tasks)||!s.tasks.every(validTask)))||
   (s.workers!=null&&!record(s.workers))||[s.ceo,...Object.values(s.workers||{})].filter(r=>r!=null).some(r=>!record(r)||typeof r.phase!=='string'))return unknown;
  const tasks=s.tasks||[],reasons=[];
  if(s.runnerPid===-1||runnerActive(s.runnerPid))reasons.push('active_runner');
  if(tasks.some(t=>ACTIVE_TASKS.has(t.state)))reasons.push('active_task');
  if(tasks.some(t=>t.state==='awaiting_owner_approval'))reasons.push('pending_approval');
  if(tasks.some(t=>t.lifecycleRequest!=null))reasons.push('pending_lifecycle');
  if(s.status==='ending')reasons.push('ending_session');
  if(reasons.length)integrationBlocked=true;
  if([s.ceo,...Object.values(s.workers||{})].filter(Boolean).some(r=>r.phase!=='exited'))reasons.push('retained_agent');
  if(!reasons.length)continue;
  removalBlocked=true;
  const own=typeof ownerId==='string'&&s.ownerId===ownerId&&s.id===id&&s.tag===sessionTag(id)&&tags.get(s.tag)===1;
  sessions.push({...own&&{session_tag:s.tag},reasons});
 }
 let count=null;
 try{const n=await processCount();if(Number.isSafeInteger(n)&&n>=0)count=n;}catch{}
 return {integration:integrationBlocked?'blocked':'no_recorded_blockers',
  package_removal:removalBlocked||count>0?'blocked':count===null?'unverified':'no_recorded_blockers',sessions,
  other_or_unverified_package_processes:count,
  guidance:'Finish or review pending work and close other dashboards/MCP sessions. For a local ending session with verified exits, review multivision reconcile-ceo SESSION_TAG. Do not delete the saved registry. Removal rechecks all guards.'};
}
module.exports={summarize};