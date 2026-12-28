'use strict';
const crypto=require('node:crypto'),scope=require('../tasks/task-scope.cjs');
const labels={
 'output-limit':'OpenCode reached its output-token limit before finishing.',
 'context-overflow':'OpenCode reported a context-window overflow.',
 'malformed-call':'OpenCode repeatedly produced malformed or duplicate tool calls.',
 'readiness-echo':'OpenCode repeated its startup acknowledgment instead of executing the assignment.',
 'native-failure':'OpenCode reported a native assignment failure.'
};
const hash=x=>crypto.createHash('sha256').update(JSON.stringify([x.kind,x.head,x.branch,x.indexFingerprint,x.fingerprint,x.dirty,Object.entries(x.manifest||{}).sort(([a],[b])=>a.localeCompare(b)),x.unborn||null])).digest('hex');
function current(task,role){const row=task?.nativeAssignmentFailures?.[role];return row?.assignmentId===task?.assignmentIds?.[role]?row:null;}
function safeRetryLane(task,role,code){
 if(task.checkoutMode!=='plain_folder'||!task.approvedAt)return false;
 if(code==='readiness-echo')return !!scope.nativeDirectoryEdit(task,role);
 return !!scope.nativeV2Edit(task,role)&&!require('../evidence/execution-verification.cjs').required(task)&&
  ['output-limit','context-overflow','malformed-call'].includes(code);
}
function record(task,role,failure,checkpoint,model,budget,now){
 if(!failure||!Object.hasOwn(labels,failure.code)||!task.assignmentIds?.[role])return null;
 const baseline=task.assignmentCheckpoints?.[role];
 const unchanged=scope.sameCheckout(baseline,checkpoint);
 const eligible=safeRetryLane(task,role,failure.code)&&
  failure.completedMutations===0&&failure.unknown===0&&failure.compactions===0&&unchanged&&
  !(task.nativeSafeRetries?.[role]>0);
 const row={...failure,assignmentId:task.assignmentIds[role],model,at:now,unchanged,
  retryEligible:!!eligible,checkpointSha256:unchanged?hash(checkpoint):null,
  ...(budget?{budget:{context:budget.context,input:budget.input,output:budget.output,source:budget.source}}:{})};
 task.nativeAssignmentFailures??={};task.nativeAssignmentFailures[role]=row;
 if(failure.code==='readiness-echo'){const attempt=(task.assignmentAttempts||[]).find(a=>a.role===role&&a.id===row.assignmentId);if(attempt){attempt.status='unverified';attempt.recordedAt=now;}}
 return row;
}
function retryCandidate(task,role){
 const row=current(task,role);
 return !!(row?.retryEligible&&safeRetryLane(task,role,row.code)&&
  !(task.nativeSafeRetries?.[role]>0)&&['running','awaiting_report'].includes(task.state)&&['idle','done'].includes(task.delegations?.[role])&&
  !task.cancelRequestedAt&&!task.lifecycleRequest);
}
function canRetry(task,role,checkpoint){
 const row=current(task,role);
 return retryCandidate(task,role)&&scope.sameCheckout(task.assignmentCheckpoints?.[role],checkpoint)&&row.checkpointSha256===hash(checkpoint);
}
function message(row){
 if(!row||!Object.hasOwn(labels,row.code))return 'OpenCode current native assignment final is unverified; no report completion recorded. Inspect the original native session before retrying.';
 const evidence=row.completedMutations>0?' Native write/edit receipts exist; any partial files are kept for inspection.':!row.unchanged?' Current workspace could not be proven unchanged.':'';
 return labels[row.code]+evidence+(row.retryEligible?' One explicit retry is available only while the same approved files, worker and permissions remain unchanged.':' Do not resend. Review the actual files and start a new owner-approved task for remaining work.');
}
function latestForOwner(state,owner){
 const rows=Object.values(state.sessions||{}).filter(s=>s.ownerId===owner).flatMap(s=>(s.tasks||[]).filter(t=>t.ownerId===owner).flatMap(t=>Object.entries(t.nativeAssignmentFailures||{}).map(([role,r])=>{let retryEligible=false;try{retryEligible=retryCandidate(t,role)}catch{}return {...r,retryEligible};})));
 return rows.filter(r=>Object.hasOwn(labels,r?.code)&&typeof r.at==='string'&&typeof r.model==='string').sort((a,b)=>b.at.localeCompare(a.at)).slice(0,4)
  .map(r=>({model:r.model,code:r.code,at:r.at,reason:message(r),...(r.budget?{budget:r.budget}:{})}));
}
module.exports={record,current,retryCandidate,canRetry,message,latestForOwner};
