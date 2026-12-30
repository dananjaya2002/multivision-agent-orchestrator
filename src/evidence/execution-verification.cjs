'use strict';
// The broker-owned native observation stays separate from persisted receipt queries.
const scope=require('../tasks/task-scope.cjs');
const {required,digest,claimDigest,compare,current,verified,passed,publicView}=require('./execution-receipts.cjs');
const ID=/^[a-f0-9]{24}$/;
function capture(record,task,report,checkpoint,now){
 const base=scope.baseline(task),q=report?.qa;
 if(!required(task)||!q||!ID.test(report.assignmentId||'')||report.assignmentId!==task.assignmentIds?.[scope.checkRole(task)]||!scope.assignmentIdentityMatches(task,scope.checkRole(task),report.assignmentId))return null;
 const result=require('../agent-adapters.cjs').forRecord(record).observeExecution(record,task,report);
 const match=result.status==='observed'?compare(q,result.commands):{status:result.status,checks:[]};
 return {schema:1,assignmentId:report.assignmentId,source:result.source,status:match.status,claimSha256:claimDigest(q),handoffFingerprint:base?.fingerprint||null,checkoutFingerprint:checkpoint?.fingerprint||null,indexFingerprint:checkpoint?.indexFingerprint||null,observedAt:now,checks:match.checks,sourceSha256:result.sourceSha256||null};
}
module.exports={required,digest,claimDigest,compare,capture,current,verified,passed,publicView};
