'use strict';
const {sleep:defaultSleep}=require('../time.cjs');
// Observe a paused CEO without sending input or answering its approval dialog.
async function follow(initial,options){
 if(initial?.agent?.agent_status!=='blocked')return initial;
 const deadline=Date.now()+(options.timeoutMs??1200000);
 await options.update('blocked');
 while(Date.now()<deadline){
  if(!await options.active())throw new Error('Owner ended the session during approval; no prompt was resent');
  await (options.sleep||defaultSleep)(options.intervalMs??1000);
  const live=await options.observe();
  const r=options.record;
  if(!live||live.name!==r.name||live.pane_id!==r.paneId||live.workspace_id!==r.workspaceId)
   throw new Error('CEO identity changed during approval; manual inspection required');
  if(live.agent_status==='blocked')continue;
  if(live.agent_status==='working') {await options.update('working');continue;}
  if(['idle','done'].includes(live.agent_status)&&live.interactive_ready)return {agent:live};
  throw new Error('CEO readiness is uncertain after approval; manual inspection required');
 }
 throw new Error('Approval continuation timed out; inspect CEO before submitting another task');
}
function pendingWorkers(task){
 return Object.entries(task.delegations||{}).filter(([role,status])=>
  ['blocked','working','running','dispatch_uncertain'].includes(status)&&
  task.assignmentIds?.[role]&&task.assignmentWorkers?.[role]?.assignmentId===task.assignmentIds[role]&&
  task.assignmentResults?.[role]?.assignmentId!==task.assignmentIds[role]).map(([role])=>role);
}
// A coordinator may finish its turn while an owned specialist is still
// waiting for a native permission. Observe the same assignment; never resend.
async function followWorker(options){
 const now=options.now||Date.now,sleep=options.sleep||defaultSleep;
 let previous;
 while(now()<options.deadline){
  if(!await options.active())throw new Error('Owner cancelled while specialist approval was pending');
  const live=await options.observe(),r=options.record;
  if(!live||live.name!==r.name||live.pane_id!==r.paneId||live.workspace_id!==r.workspaceId)
   throw Object.assign(new Error('Specialist identity changed while awaiting approval; inspect original pane'),{workerApprovalUnverified:true});
  const status=live.agent_status;
  if(status!==previous){await options.update(status);previous=status;}
  if(['idle','done'].includes(status)&&live.interactive_ready&&(!options.settled||await options.settled(live)))return {status,terminalFailure:false};
  if(status==='blocked'&&await options.terminalFailure?.())return {status,terminalFailure:true};
  if(!['blocked','working','idle','done'].includes(status))
   throw Object.assign(new Error('Specialist readiness uncertain while awaiting approval; inspect original pane'),{workerApprovalUnverified:true});
  await sleep(options.intervalMs??1500);
 }
 throw new Error('Task approval deadline reached; original specialist still requires inspection. No prompt was resent.');
}
module.exports={follow,pendingWorkers,followWorker};
