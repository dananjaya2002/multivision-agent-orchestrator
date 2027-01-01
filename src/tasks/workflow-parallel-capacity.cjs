'use strict';
// State-only capacity projection for a reviewed schema-2 graph. The caller
// still authenticates the owner and verifies fresh checkout/worker authority.
const {isDeepStrictEqual}=require('node:util'),ledger=require('./workflow-ledger.cjs'),reservations=require('./task-reservations.cjs');
const {configuredLimit}=require('../config/specialist-capacity.cjs'),{overlaps}=require('../project-identity-comparison.cjs');
const fail=()=>{throw Error('Parallel workflow specialist capacity or reviewed graph identity is unverified');};
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
function context({state,sessionId,taskId,config,authority},now){
 const session=state?.sessions?.[sessionId],matches=(session?.tasks||[]).filter(t=>t.id===taskId),task=matches[0],w=task?.workflow;
 if(matches.length!==1||!['running','awaiting_report'].includes(task.state)||!task.checkoutIdentity||w?.schema!==1||w.ledger?.plan?.schema!==2||w.ledger.plan.taskId!==taskId||!isDeepStrictEqual(w.authority,authority))fail();
 const active=ledger.activeReservations(w.ledger,authority),occupied=reservations.occupiedKeys(state),logicalKeys=new Set();
 for(const attempt of active){
  const roles=Object.entries(task.directoryAgentPlan||{}).filter(([,a])=>a?.id===attempt.agentId);
  if(roles.length!==1||roles[0][0]==='ceo')fail();
  const key=sessionId+':'+roles[0][0];if(logicalKeys.has(key)||!occupied.has(key))fail();
  logicalKeys.add(key);
 }
 const externalActive=[...occupied].filter(key=>!logicalKeys.has(key)).length,busy=new Set();
 let writerBusy=false;
 for(const [role,worker] of Object.entries(session.workers||{}))if(worker&&worker.phase!=='exited'&&!logicalKeys.has(sessionId+':'+role)){
  const candidate=task.directoryAgentPlan?.[role];
  if(candidate&&(!hex(worker.agentId,16)||worker.agentId!==candidate.id))fail();
  if(hex(worker.agentId,16))busy.add(worker.agentId);
  // Retained QA has read-only sandbox but test capability; it is not a reader.
  if(!isDeepStrictEqual(candidate?.capabilities,['read'])||worker.sandboxMode!=='read-only')writerBusy=true;
 }
 // Unbound same-session specialist reservations are not verified readers.
 for(const other of session.tasks||[])if(reservations.ACTIVE_TASKS.has(other.state))for(const role of other.specialists||[])if(!logicalKeys.has(sessionId+':'+role)&&!reservations.isLiveRecord(session.workers?.[role]))writerBusy=true;
 // An exact overlapping retained worker in a different session is also unsafe,
 // even when its former task is terminal. A disjoint worker still only counts capacity.
 for(const [sid,s] of Object.entries(state.sessions))if(sid!==sessionId)for(const worker of Object.values(s.workers||{}))if(reservations.isLiveRecord(worker)&&overlaps(worker.checkoutIdentity,task.checkoutIdentity))writerBusy=true;
 for(const s of Object.values(state.sessions))for(const other of s.tasks||[]){
  if(other===task||!reservations.reservesCheckout(other))continue;
  if(overlaps(other.checkoutIdentity,task.checkoutIdentity)||!other.checkoutIdentity&&(overlaps(other.projectIdentity,task.checkoutIdentity)||other.projectKey===task.projectKey))writerBusy=true;
 }
 return {now,executionAllowed:true,capacity:{limit:configuredLimit(config),externalActive,busyAgentIds:[...busy].sort(),writerBusy}};
}
module.exports={context};
