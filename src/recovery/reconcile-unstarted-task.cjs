'use strict';
// Owner-only recovery of a narrowly proved never-started admission. No native
// commands, worker release, task deletion, project writes or resumed dispatch.
const {createHash}=require('node:crypto');
const {sessionTag,assertSessionId,reservedClientId}=require('../session-identity.cjs');
const admission=require('../tasks/task-admission.cjs');
const c=require('../common.cjs');
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const empty=value=>object(value)&&Object.keys(value).length===0;
function select(state,taskId,deps){
 if(typeof taskId!=='string'||!/^[a-f0-9]{10}$/.test(taskId)||!object(state?.sessions)||!object(state.taskIndex))
  throw Error('Cannot verify task identity.');
 const owner=deps.localOwnerId(),index=state.taskIndex[taskId];
 if(typeof owner!=='string'||!owner||!object(index)||index.ownerId!==owner)
  throw Error('Task ownership could not be verified.');
 try{assertSessionId(index.sessionId);}catch{throw Error('Cannot verify task session identity.');}
 const session=state.sessions[index.sessionId];
 if(!session||session.id!==index.sessionId||session.tag!==sessionTag(session.id)||reservedClientId(session.id)||session.ownerId!==owner)
  throw Error('Task session ownership could not be verified.');
 let matches=0;
 for(const entry of Object.values(state.sessions)){
  if(!object(entry)||!Array.isArray(entry.tasks)||entry.tasks.some(t=>!object(t)))throw Error('Cannot verify saved task records.');
  matches+=entry.tasks.filter(t=>t.id===taskId).length;
 }
 if(matches!==1||session.tasks.length!==1)throw Error('Cannot verify a unique unstarted first task.');
 const task=session.tasks[0],marker=task.admission;
 if(task.id!==taskId||task.ownerId!==owner||!['active','ending'].includes(session.status)||
    session.closedAt!=null||session.status==='ending'&&!Number.isFinite(Date.parse(session.endRequestedAt||''))||
    task.state!=='queued'||!admission.valid(marker)||marker.phase!=='blocked'||
    task.mode!=='read_only'||task.allowFileEdits!==false||task.checkoutMode&&task.checkoutMode!=='direct'||
    task.artifactPath&&task.artifactStorage!=='private_read_only'||task.gitCheckpoint||
    ['workflow','oneTimeFolder','directoryWork','approvedTeam','soloAgentId','capabilityEditDiagnostic','capabilityQa','opencodeCeoModel'].some(k=>Object.hasOwn(task,k))||
    task.taskScope?.implementation||task.taskScope?.testing||
    task.startedAt||task.ceoDispatched||task.ceoDispatchAttempt||task.reportPath||task.cancelRequestedAt||
    task.scopeViolation||task.lifecycleRequest||task.settledAt||task.assignmentIds!=null&&!empty(task.assignmentIds))
  throw Error('Task is not a verified unstarted blocked read-only admission.');
 if(session.runnerPid!==null||session.runnerLaunch!=null||session.ceo!==null||!empty(session.workers)||
    session.ownedLayouts!=null&&!empty(session.ownedLayouts)||deps.runnerActive(marker.ownerPid)!==false)
  throw Error('The owner admission, runner or native team is active or unverified.');
 const identity=createHash('sha256').update(JSON.stringify([session,index])).digest('hex');
 return {session,task,identity,summary:{task_id:taskId,session_tag:session.tag,state:task.state,reason:marker.reason,action:'cancel_unstarted_task'}};
}
async function preview(taskId,deps=c){
 const {summary,identity}=select(deps.readState(),taskId,deps);
 return {summary,identity};
}
async function reconcile(taskId,confirmed,review,deps=c){
 if(confirmed!==true||!review||!Object.hasOwn(review,'identity'))throw Error('Exact owner confirmation and review are required.');
 return deps.withState(state=>{
  const current=select(state,taskId,deps);
  if(current.identity!==review.identity)throw Error('Task or owner session changed after review.');
  const at=deps.ISO();current.task.cancelRequestedAt=at;current.task.settledAt=at;
  current.task.state='cancelled';current.task.error='Cancelled by owner after verified unstarted admission review';
  const closing=current.session.status==='ending';
  if(closing){current.session.status='closed';current.session.closedAt=at;}
  return {task_id:taskId,session_tag:current.session.tag,state:'cancelled',history_retained:true,...closing&&{session_closed:true}};
 });
}
module.exports={preview,reconcile};
