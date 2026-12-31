'use strict';
// Bounded assignment status projection and revision; no agent or state side effects.
const WAIT_PENDING=new Set(['working','waiting_for_dispatch','report_pending']);
const waitRevision=summary=>require('node:crypto').createHash('sha256').update(JSON.stringify(summary)).digest('hex');
function compactWorkerStatus(raw,assignmentId){
 const s=typeof raw==='string'?JSON.parse(raw):raw;
 const summary={assignment_id:assignmentId,status:s.status,assignment_state:s.assignment_state,report_ready:s.report_ready===true,report_state:s.report_state,interactive_ready:s.interactive_ready===true,next_action:s.next_action};
 if(WAIT_PENDING.has(summary.assignment_state))summary.next_action='wait_for_worker';
 return {...summary,revision:waitRevision(summary)};
}
const isWaitPending=state=>WAIT_PENDING.has(state);
module.exports={compactWorkerStatus,isWaitPending};
