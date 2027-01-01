'use strict';
// Mock-only resource proof adapter. Its caller must own the state lock; it
// never retires a worker, creates a native effect or authorizes schema-2 work.
const ledger=require('./workflow-ledger.cjs'),reports=require('./report-files.cjs'),{history,derive}=require('./workflow-reader-release-history.cjs');
const fail=()=>{throw Error('Workflow reader release proof or receipt is unverified');};
function verifyHistory(task,authority){
 const h=history(task,authority);
 for(const item of h.releases)reports.readReleaseArchive(task,item.receipt);
 return h;
}
function record(task,authority,assignmentId,now){
 const {w,plan,view,releases}=verifyHistory(task,authority),attempt=view.attempts.find(a=>a.assignmentId===assignmentId);
 const {role,receipt,proof}=derive(task,plan,attempt),prior=releases.find(item=>item.proof.assignmentId===assignmentId);
 if(!prior&&(task.assignmentIds?.[role]!==assignmentId||!task.retiredRoles?.includes(role)||task.specialists?.includes(role)||task.lifecycleRequest?.receiptId===receipt.id))fail();
 reports.readReleaseArchive(task,receipt);
 const result=ledger.apply(w.ledger,authority,{kind:'reader_release',requestId:'reader-release-'+assignmentId,expectedRevision:view.revision,proof},{now});
 if(result.effect)fail();
 if(!result.replayed)task.workflow={...w,ledger:result.ledger};
 return {receipt:result.receipt,replayed:result.replayed,effect:null};
}
module.exports={record,verifyHistory};
