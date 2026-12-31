'use strict';
// Reservation counting is state-only; a trusted caller supplies a fresh validated configuration when needed.
const ACTIVE_TASKS=new Set(['queued','starting','running','awaiting_report']);
// Pending owner decisions reserve their checkout, not specialist capacity.
function reservesCheckout(task){return ACTIVE_TASKS.has(task.state)||task.state==='awaiting_owner_approval';}
const terminalStatuses=new Set(['idle','done']);
function isLiveRecord(rec){return !!rec && rec.phase!=='exited';}
function occupiedKeys(state) {
 const active=new Set();
 for(const [sid,s] of Object.entries(state.sessions)) {
   for(const [role,record] of Object.entries(s.workers||{}))if(isLiveRecord(record))active.add(sid+':'+role);
   for(const t of s.tasks||[])if(ACTIVE_TASKS.has(t.state))for(const role of t.specialists)active.add(sid+':'+role);
 }
 return active;
}
function createReservationPolicy(readConfig){
 if(typeof readConfig!=='function')throw new TypeError('A live config reader is required');
 function specialistLimit(cfg=readConfig()){return require('../config/specialist-capacity.cjs').configuredLimit(cfg);}
 function assertCapacity(state, sid, roles) {
  const active=occupiedKeys(state),before=active.size,limit=specialistLimit();
  roles.forEach(r=>active.add(sid+':'+r));
  // A lower limit never retires or invalidates already-reserved workers.
  if(active.size>before&&active.size>limit)throw new Error(`Specialist capacity full (${active.size}/${limit} reserved). Release settled workers or finish another session before adding these roles.`);
 }
 return {specialistLimit,assertCapacity};
}
module.exports={ACTIVE_TASKS,reservesCheckout,terminalStatuses,isLiveRecord,occupiedKeys,createReservationPolicy};
