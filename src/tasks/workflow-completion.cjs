'use strict';
// Historical completion seal. Fresh native report/checkout/exit verification
// happens at settlement; the dashboard read model checks the sealed facts
// without repeatedly opening report files or recapturing the live checkout.
const {isDeepStrictEqual}=require('node:util');
const ledger=require('./workflow-ledger.cjs'),receipts=require('./workflow-receipts.cjs');
const {latestReleased}=require('../lifecycle/resource-release-records.cjs'),{sameWorker}=require('../lifecycle/worker-record-binding.cjs');
const V=require('../evidence/execution-receipts.cjs');
const fail=message=>{throw Error(message);};
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
function releaseFacts(task){
 const w=task.workflow,proofs=w.proofs,byRole=new Map();
 for(const p of proofs)byRole.set(p.role,p);
 if((task.specialists||[]).length||task.lifecycleRequest||!isDeepStrictEqual([...byRole.keys()].sort(),Object.keys(task.assignmentIds||{}).sort()))fail('Workflow verified specialist release remains incomplete');
 const rows=[];
 for(const [role,p] of [...byRole].sort(([a],[b])=>a<b?-1:a>b?1:0)){
  const release=latestReleased(task,role),bound=task.assignmentWorkers?.[role];
  if(!release||!bound||release.assignmentId!==p.settlement.assignmentId||task.assignmentIds[role]!==release.assignmentId||bound.assignmentId!==release.assignmentId||!sameWorker(bound,release)||!timestamp(release.exitRequestedAt)||!timestamp(release.exitVerifiedAt)||Date.parse(release.exitVerifiedAt)<Date.parse(release.exitRequestedAt)||release.report?.sha256!==p.settlement.reportSha256||!task.retiredRoles?.includes(role))fail('Workflow exact verified worker exit or release receipt is missing');
  rows.push({role,release,proof:p});
 }
 return rows;
}
function facts(task,verifiedAt,graph){
 const w=task?.workflow,plan=w?.ledger?.plan;
 // The schema-2 path is presently verified only with synthetic allocation
 // and transport. Neither fresh certification nor stored seal validation may
 // turn this into a live native completion until the native lane is enabled.
 if(plan?.schema===2||Object.hasOwn(w||{},'mockAllocationReceipts'))fail('Parallel workflow is offline only; native completion is not enabled');
 if(w?.schema!==1||plan?.taskId!==task.id||!timestamp(verifiedAt)||task.cancelRequestedAt||task.scopeViolation||!Array.isArray(w.proofs)||!w.proofs.length)fail('Workflow final evidence is missing');
 const view=graph||ledger.view(w.ledger,w.authority);
 if(view.status!=='completed'||w.proofs.length!==w.ledger.events.filter(e=>e.command.kind==='settle').length)fail('Workflow graph is not verified complete');
 const rows=releaseFacts(task),last=w.proofs.at(-1).observation;
 const assignments=w.proofs.map(p=>{
  const matches=(task.assignmentAttempts||[]).filter(a=>a.id===p.settlement.assignmentId),a=matches[0];
  if(matches.length!==1||a.role!==p.role||a.agentId!==p.settlement.agentId||a.reportSha256!==p.settlement.reportSha256||a.invalidatedAt)fail('Workflow historical assignment receipt changed');
  return a;
 });
 const data={schema:1,taskId:task.id,planFingerprint:plan.fingerprint,ledgerFingerprint:w.ledger.events.at(-1).fingerprint,proofsFingerprint:V.digest(w.proofs),assignmentFingerprint:V.digest(assignments),releaseFingerprint:V.digest(rows.map(({release})=>({id:release.id,role:release.role,assignmentId:release.assignmentId,exitRequestedAt:release.exitRequestedAt,exitVerifiedAt:release.exitVerifiedAt,report:release.report}))),checkoutFingerprint:last.afterFingerprint,manifestFingerprint:last.afterManifestSha256,indexFingerprint:last.indexFingerprint,verifiedAt};
 return {rows,seal:{...data,fingerprint:V.digest(data)}};
}
function certify(session,task,authority,current,now,readArchive){
 if(typeof readArchive!=='function')fail('Trusted native release archive verification is required');
 if(!session||session.ownerId!==task.ownerId||session.endRequestedAt||session.parentEndedAt&&!task.background||!timestamp(now)||Date.parse(now)>=Date.parse(task.deadlineAt))fail('Workflow owner session or deadline is no longer current');
 if(!receipts.verify(task,authority,current).complete)fail('Workflow native graph is not verified complete');
 const {rows,seal}=facts(task,now);
 for(const {role,release} of rows){
  const worker=session.workers?.[role];if(!worker||worker.phase!=='exited'||!worker.exitRequestedAt||!worker.exitedAt||!Number.isInteger(worker.exitShellPid)||worker.exitShellPid<=0||!sameWorker(worker,release)||worker.exitedAt!==release.exitVerifiedAt)fail('Workflow native owned worker exit cannot be verified');
  if(V.digest(readArchive(task,release))!==release.report.sha256)fail('Workflow archived native release report changed');
 }
 task.workflow={...task.workflow,completion:seal};delete task.workflow.completionFailure;return seal;
}
function valid(task){
 const seal=task?.workflow?.completion;if(!seal)return false;
 try{return isDeepStrictEqual(seal,facts(task,seal.verifiedAt).seal);}catch{return false;}
}
function inspect(task){
 const w=task?.workflow,graph=ledger.view(w?.ledger,w?.authority),seal=w.completion;
 let completionVerified=false;
 // Only this function supplies a validated graph from this same task.
 if(seal)try{completionVerified=isDeepStrictEqual(seal,facts(task,seal.verifiedAt,graph).seal);}catch{}
 return {graph,completionVerified};
}
module.exports={certify,valid,inspect};
