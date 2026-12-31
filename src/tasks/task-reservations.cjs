'use strict';
// Reservation counting is state-only; this never authorizes native execution.
const ACTIVE_TASKS=new Set(['queued','starting','running','awaiting_report']);
// Pending owner decisions reserve their checkout, not specialist capacity.
function reservesCheckout(task){
 if(ACTIVE_TASKS.has(task.state)||task.state==='awaiting_owner_approval'||task.lifecycleRequest?.action==='parallel_read_allocate')return true;
 // Until a schema-2 resource is independently released, even terminal task
 // state is not proof of a free checkout. Invalid evidence blocks new work.
 if(task.workflow?.ledger?.plan?.schema===2)try{return logicalRoles(task).length>0;}catch{return true;}
 return false;
}
const terminalStatuses=new Set(['idle','done']);
function isLiveRecord(rec){return !!rec && rec.phase!=='exited';}
function logicalRoles(task){
 const w=task.workflow;
 if(w?.schema!==1||w.authority?.taskId!==task.id||w.ledger?.plan?.taskId!==task.id)throw Error('Invalid saved workflow reservation');
 if(w.ledger.plan.schema===2&&w.ledger.events.some(e=>e.command.kind==='reader_release'))require('./workflow-reader-release-history.cjs').history(task,w.authority);
 if(w.ledger.plan.schema===2&&(Object.hasOwn(w,'nativeStartReceipts')||w.ledger.events.some(e=>e.command.kind==='native_start')))require('./workflow-native-start-history.cjs').history(task,w.authority);
 return require('./workflow-ledger.cjs').activeReservations(w.ledger,w.authority).map(({agentId})=>{
  const roles=Object.entries(task.directoryAgentPlan||{}).filter(([,a])=>a?.id===agentId);
  if(roles.length!==1||roles[0][0]==='ceo'||agentId===w.authority.coordinatorId)throw Error('Ambiguous saved workflow reservation');
  return roles[0][0];
 });
}
// An interrupted allocation can have started a native resource before the
// worker record became durable. Cancellation only removes logical reservations;
// keep its exact pending physical slot until independently verified cleanup.
function pendingParallelAllocation(task){
 const r=task.lifecycleRequest,w=task.workflow,plan=w?.ledger?.plan;
 if(r?.action!=='parallel_read_allocate')return null;
 if(w?.schema!==1||w.authority?.taskId!==task.id||plan?.schema!==2||plan.taskId!==task.id||r.workflowPlanFingerprint!==plan.fingerprint||typeof r.role!=='string'||r.role==='ceo'||!Object.hasOwn(task.directoryAgentPlan||{},r.role)||!task.specialists?.includes(r.role))throw Error('Invalid pending parallel allocation reservation');
 const agent=task.directoryAgentPlan[r.role],view=require('./workflow-ledger.cjs').view(w.ledger,w.authority),attempt=view.attempts.find(a=>a.attemptId===r.workflowAttemptId),step=plan.steps.find(s=>s.id===attempt?.stepId),events=w.ledger.events.filter(e=>e.command.kind==='reserve'&&e.command.attemptId===r.workflowAttemptId);
 if(!attempt||!['reserved','cancelled'].includes(attempt.status)||attempt.agentId!==agent.id||agent.runtime!=='codex'||agent.capabilities?.length!==1||agent.capabilities[0]!=='read'||step?.capability!=='read'||events.length!==1||events[0].fingerprint!==r.workflowReservationFingerprint||r.reason!==step.goal||!Number.isFinite(Date.parse(r.at))||Date.parse(r.at)<Date.parse(events[0].context.now))throw Error('Invalid pending parallel allocation evidence');
 return r.role;
}
function inspect(state){
 const physical=new Set(),logical=new Set();let verified=true;
 for(const [sid,s] of Object.entries(state.sessions)) {
   for(const [role,record] of Object.entries(s.workers||{}))if(isLiveRecord(record))physical.add(sid+':'+role);
   for(const t of s.tasks||[]){
    try{const pending=pendingParallelAllocation(t);if(pending)physical.add(sid+':'+pending);}catch{verified=false;}
    const active=ACTIVE_TASKS.has(t.state);
    if(active)for(const role of t.specialists)physical.add(sid+':'+role);
    if(!active&&t.workflow?.ledger?.plan?.schema!==2)continue;
    // Terminal schema-2 tasks retain unresolved logical reservations. Native
    // records are still counted above until actual exit is verified.
    if(Object.hasOwn(t,'workflow'))try{for(const role of logicalRoles(t))logical.add(sid+':'+role);}catch{verified=false;}
   }
 }
 return {physical,keys:new Set([...physical,...logical]),verified};
}
function assertVerified(snapshot){if(!snapshot.verified)throw Error('Specialist capacity is unverified; inspect the saved active workflow before adding work.');return snapshot;}
function occupiedKeys(state){return assertVerified(inspect(state)).keys;}
function capacityView(state,limit){
 const snapshot=inspect(state);
 // Keep monitoring available when the count cannot be trusted. Never report
 // unknown capacity as zero; execution paths use the strict assertion above.
 return snapshot.verified?{reserved:snapshot.keys.size,limit}:{reserved:null,limit,status:'unverified'};
}
function createReservationPolicy(readConfig){
 if(typeof readConfig!=='function')throw new TypeError('A live config reader is required');
 function specialistLimit(cfg=readConfig()){return require('../config/specialist-capacity.cjs').configuredLimit(cfg);}
 function assertCapacity(state, sid, roles) {
  const {physical,keys}=assertVerified(inspect(state)),limit=specialistLimit();
  const requested=roles.map(r=>sid+':'+r),newPhysical=requested.some(key=>!physical.has(key));
  requested.forEach(key=>keys.add(key));
  // A lower limit preserves existing physical reservations, not a new
  // allocation converting a logical-only slot while already over limit.
  if(newPhysical&&keys.size>limit)throw new Error(`Specialist capacity full (${keys.size}/${limit} reserved). Release settled workers or finish another session before adding these roles.`);
 }
 return {specialistLimit,assertCapacity};
}
module.exports={ACTIVE_TASKS,reservesCheckout,terminalStatuses,isLiveRecord,occupiedKeys,capacityView,createReservationPolicy};
