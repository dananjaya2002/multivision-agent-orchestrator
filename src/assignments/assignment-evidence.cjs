'use strict';
// A specialist requests help via its current assignment report. No specialist
// receives a lifecycle credential or callable startup/stop interface.
const crypto=require('node:crypto');
const scope=require('../tasks/task-scope.cjs');
const {parseQa,validQa}=require('../evidence/completion-evidence.cjs');
const ID=/^[a-f0-9]{24}$/;
const ROLE=/^[a-z][a-z0-9_-]{0,23}$/;
const AGENT_ID=/^[a-f0-9]{16}$/;
const CAPABILITIES=new Set(['read','edit','test']);
const SETTLED=new Set(['idle','done']);
const MAX_REQUESTS=32;
const own=(o,k)=>Object.hasOwn(o,k);
function newId(){return crypto.randomBytes(12).toString('hex');}
function completed(t,role){
 if(!SETTLED.has(t.delegations?.[role])||!t.reportsRead?.[role])return false;
 if(!scope.dynamic(t))return true;
 const id=t.assignmentIds?.[role],result=t.assignmentResults?.[role];
 return ID.test(id||'')&&scope.assignmentIdentityMatches(t,role,id)&&result?.assignmentId===id&&result.outcome==='completed'&&hasNativeRead(t,role,result.nativeReadEvidence)&&hasNativeEdit(t,role,result.nativeEditEvidence,result.finalCheckpoint||t.engineerHandoff)&&hasFixedQa(t,role,result.nativeQaEvidence);
}
function hasFixedQa(t,role,evidence){
 const qa=scope.fixedQa(t,role);
 if(!qa)return true;
 const bound=t.assignmentWorkers?.qa;
 return !!evidence&&evidence.contract===t.capabilityQa.contract&&evidence.taskId===t.id&&
  ID.test(evidence.assignmentId||'')&&evidence.assignmentId===t.assignmentIds?.qa&&bound?.assignmentId===evidence.assignmentId&&
  evidence.nativeSessionId===bound.opencodeSessionId&&evidence.model===qa.model&&
  ['passed','failed'].includes(evidence.outcome)&&/^[a-f0-9]{64}$/.test(evidence.receiptHash||'');
}
function hasNativeRead(t,role,evidence){
 const expected=scope.nativeReadPath(t,role);
 return !expected||evidence?.taskId===t.id&&evidence.assignmentId===t.assignmentIds?.[role]&&evidence.path===expected&&/^[a-f0-9]{64}$/.test(evidence.receiptHash||'');
}
function hasNativeEdit(t,role,evidence,checkpoint){
 const directoryEdit=scope.nativeDirectoryEdit(t,role),edit=scope.nativeV2Edit(t,role);
 if(scope.coordinatorReports(t))return !directoryEdit||evidence?.taskId===t.id&&evidence.assignmentId===t.assignmentIds?.[role]&&evidence.kind==='native_assignment_report'&&/^[a-f0-9]{64}$/.test(evidence.receiptHash||'');
 if(directoryEdit){
  if(evidence?.taskId!==t.id||evidence.assignmentId!==t.assignmentIds?.[role]||!/^[a-f0-9]{64}$/.test(evidence.receiptHash||'')||!Array.isArray(evidence.files))return false;
  const before=t.assignmentCheckpoints?.[role];let changed;
  try{changed=require('../tasks/directory-checkpoint.cjs').verify(before,checkpoint);}catch{return false;}
  return changed.length>0&&evidence.files.length===changed.length&&changed.every((file,i)=>Object.hasOwn(checkpoint.manifest,file)&&
   evidence.files[i]?.path===file&&evidence.files[i].beforeHash===(Object.hasOwn(before.manifest,file)?before.manifest[file]:null)&&
   evidence.files[i].afterHash===checkpoint.manifest[file]);
 }
 if(!edit)return true;
 if(evidence?.taskId!==t.id||evidence.assignmentId!==t.assignmentIds?.[role])return false;
 const before=t.assignmentCheckpoints?.[role];
 if(t.checkoutMode!=='plain_folder')return scope.nativeEditCompatible(before,checkpoint,edit.paths||edit.path,evidence);
 const folder=require('../tasks/folder-checkpoint.cjs');
 const existing=t.plainFolderEdit===true;
 if(!scope.sameCheckout(t.gitCheckpoint,before)||before.kind!==(existing?folder.EDIT_KIND:folder.KIND)||before.dirty!==existing||
    !before.manifest||(!existing&&Object.keys(before.manifest).length)||!Array.isArray(edit.paths)||
    !/^[a-f0-9]{64}$/.test(evidence.receiptHash||'')||!Array.isArray(evidence.files))return false;
 try{folder.verifyTask(t,checkpoint,true);}catch{return false;}
 const changed=existing?edit.paths.filter(file=>before.manifest[file]!==checkpoint.manifest[file]):edit.paths;
 return evidence.files.length===changed.length&&changed.every((file,i)=>evidence.files[i]?.path===file&&evidence.files[i].beforeHash===(existing?before.manifest[file]:null)&&
  /^[a-f0-9]{64}$/.test(evidence.files[i].afterHash||'')&&checkpoint.manifest[file]===evidence.files[i].afterHash);
}
function parseReport(text,id,role,isCheck=role==='qa',allowReviewOnly=false){
 if(!ID.test(id||'')||typeof text!=='string')return null;
 const prefix='HERDR_ASSIGNMENT_RESULT '+id+':';
 const lines=text.split(/\r?\n/).filter(l=>l.startsWith(prefix));
 if(lines.length!==1||lines[0].length>24000)return null;
 try{
  const o=JSON.parse(lines[0].slice(prefix.length));
  if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!['outcome','requests','qa'].includes(k))||!['completed','blocked','failed'].includes(o.outcome))return null;
  const requests=o.requests===undefined?[]:o.requests;
  if(!Array.isArray(requests)||requests.length>4)return null;
  for(const r of requests){
   if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).some(k=>!['kind','requested_role','requested_agent_id','requested_capability','reason','blocking'].includes(k))||!['assistance','handover'].includes(r.kind)||typeof r.reason!=='string'||!r.reason.trim()||r.reason.length>500||/[\x00-\x1f\x7f]/.test(r.reason)||typeof r.blocking!=='boolean')return null;
   const byRole=own(r,'requested_role'),byId=own(r,'requested_agent_id'),byCapability=own(r,'requested_capability');
   if(Number(byRole)+Number(byId)+Number(byCapability)!==1)return null;
   if(byRole&&(typeof r.requested_role!=='string'||!ROLE.test(r.requested_role.toLowerCase())||r.requested_role.toLowerCase()==='ceo'||r.requested_role.toLowerCase()===role))return null;
   if(byId&&(!allowReviewOnly||typeof r.requested_agent_id!=='string'||!AGENT_ID.test(r.requested_agent_id)))return null;
   if(byCapability&&(!allowReviewOnly||!CAPABILITIES.has(r.requested_capability)))return null;
  }
  if(!isCheck&&own(o,'qa'))return null;
  let qa=null;
  if(isCheck&&own(o,'qa')){
   qa=parseQa('HERDR_QA_RESULT: '+JSON.stringify(o.qa),{fingerprint:'validation'});
   if(!qa||qa.commands.length>32||qa.commands.some(c=>c.length>2000)||Object.keys(o.qa).some(k=>!['passed','commands','exitCodes'].includes(k)))return null;
   qa={passed:qa.passed,commands:qa.commands,exitCodes:qa.exitCodes};
  }
  if(isCheck&&o.outcome==='completed'&&!qa&&!allowReviewOnly)return null;
  return {assignmentId:id,outcome:o.outcome,requests:requests.map(r=>({kind:r.kind,...(own(r,'requested_role')?{targetRole:r.requested_role.toLowerCase()}:own(r,'requested_agent_id')?{targetAgentId:r.requested_agent_id}:{requestedCapability:r.requested_capability}),reason:r.reason.trim(),blocking:r.blocking})),qa};
 }catch{return null;}
}
function parseCapturedReport(t,role,text,checkpoint,nativeFinal){
 const id=t.assignmentIds?.[role];
 if(scope.fixedQa(t,role)){
  const proof=nativeFinal?.evidence;
  if(!ID.test(id||'')||typeof text!=='string'||nativeFinal?.text!==text||!hasFixedQa(t,role,proof))return null;
  const expected=require('../evidence/fixed-qa-contract.cjs').fixedReport(id,proof.outcome==='passed'?'PASS':'FAIL');
  return text===expected?{assignmentId:id,outcome:'completed',requests:[],qa:null,fixedCheck:proof.outcome}:null;
 }
 const reported=parseReport(text,id,role,scope.isCheckRole(t,role),scope.coordinatorReports(t));
 const ordinaryNativeReport=scope.coordinatorReports(t)&&scope.nativeDirectoryEdit(t,role)&&nativeFinal?.text===text&&nativeFinal.evidence?.kind==='native_assignment_report'&&hasNativeEdit(t,role,nativeFinal.evidence,null);
 const nativeWriteStatus=ordinaryNativeReport?nativeFinal.evidence.writeStatus:null;
 const applyWriteObservation=report=>nativeWriteStatus?{...report,nativeWriteStatus,...(report.outcome==='completed'&&['unconfirmed_claim','evidence_unavailable'].includes(nativeWriteStatus)?{outcome:'blocked'}:{})}:report;
 if(reported)return applyWriteObservation(reported);
 if(ordinaryNativeReport){
  const lines=text.split(/\r?\n/).filter(l=>/^Status: (completed|blocked|failed)\.?$/i.test(l.trim()));
  if(lines.length===1)return applyWriteObservation({assignmentId:id,outcome:lines[0].trim().match(/completed|blocked|failed/i)[0].toLowerCase(),requests:[],qa:null,source:'native_assignment_report'});
  return null;
 }
 if(role!=='engineer'||t.checkoutMode!=='plain_folder'||(scope.nativeV2Edit(t,role)||scope.nativeDirectoryEdit(t,role))?.version!=='2.5.0'||
    !ID.test(id||'')||typeof text!=='string'||!text.trim()||nativeFinal?.text!==text||
    /herdr[_\s-]+assignment[_\s-]+result|role_ready_[0-9a-f]{12}/i.test(text)||
    !hasNativeEdit(t,role,nativeFinal.evidence,checkpoint))return null;
 // This is a broker result from exact native file receipts, not a worker claim.
 // The worker transcript stays unchanged and the separate verified-exit gate still applies.
 return {assignmentId:id,outcome:'completed',requests:[],qa:null,source:t.directoryWork?'native_directory_edit':t.plainFolderEdit?'native_file_edit':'native_file_creation'};
}
function assignmentInstruction(id,role,isCheck=role==='qa',tool=false,coordinatorReports=false,roster=null){
 if(tool==='opencode'&&coordinatorReports)return 'CURRENT ASSIGNMENT ID: '+id+'. Report actual work and limitations in normal prose, including a short sentence naming the actual relative files and what you did. Use native file tools for requested edits; never claim a write you did not perform. If the requested state already exists, inspect it and report Changes: none on its own line with an explanation. Do not give only a status line. Finish with one plain status line: Status: completed, Status: blocked, or Status: failed. Only if completed, call mvreport_finish once with {} if available. Do not print JSON or a machine marker.';
 if(tool==='opencode')return 'CURRENT ASSIGNMENT ID: '+id+'. After the requested file edits are complete, you MUST call the native mvreport_finish tool once with no arguments ({}). This only records your completion receipt; it is not the coordinator broker. Then give a short plain-language summary. Do not print JSON. If blocked, explain the actual blocker and do not call mvreport_finish.';
 if(tool)return 'CURRENT ASSIGNMENT ID: '+id+'. After completing the task, call the '+(tool==='opencode'?'multivision_report_record_result':'multivision_report.record_result')+' reporting tool exactly once with assignment_id '+id+', outcome (completed, blocked, or failed), requests (array; use [] when none). '+(isCheck?'Include qa with actual passed, commands, and matching nonnegative exitCodes only if command checks ran. If the command did not actually execute (for example a shell startup failure or exit -1), use outcome blocked, requests: [], and omit qa. Explain the blocker in prose; never fabricate an exit code or submit mismatched arrays. '+(coordinatorReports?'If the assignment is a qualitative review, describe observations and limitations in prose without claiming shell execution. ':''):'Do not include qa. ')+(coordinatorReports?'For a follow-up, recommend the required capability (requested_capability: read, edit, or test), or an exact pinned requested_agent_id if necessary. Include kind, reason and blocking. Do not use display names or internal role tokens. The coordinator chooses a member of the assigned team. '+(roster?'Eligible team specialists: '+JSON.stringify(roster)+'. ':''):'Requests recommend assistance or handover with the exact lowercase roster role token (requested_role), reason and blocking. ')+'If the receipt tool rejects a malformed report, correct the report and retry the receipt once; do not rerun work. After the tool acknowledges, give a concise natural-language final report of actual work, files, results and limitations; do not print JSON or a machine marker. If the reporting tool is unavailable, fall back to the existing exact HERDR_ASSIGNMENT_RESULT '+id+': JSON line. Never claim unverified checks or launch other agents.';
 return `CURRENT ASSIGNMENT ID: ${id}. First report the actual work, files, evidence and limitations in concise prose. End the final report with exactly one unwrapped line beginning HERDR_ASSIGNMENT_RESULT ${id}: followed by JSON. Schema: outcome (completed, blocked, or failed); requests (array, max 4; each has kind assistance or handover, requested_role, reason, blocking boolean). Use requests: [] when none. ${isCheck?'If checks ran, include qa: {passed: boolean, commands: [actual command strings], exitCodes: [actual integer exit codes]}; report failed checks honestly. If no checks could run, report outcome blocked or failed and omit qa (never provide empty arrays or claim a pass).':'Do not include a qa field.'} A request is a recommendation only. Never launch, stop or directly delegate to other agents. If blocked, report blocked rather than claiming completion. Do not reuse an older assignment ID.`;
}
function start(t,role,id,checkpoint,now,{nativeRetry=false,parallelReadGrant=null}={}){
 if(!scope.dynamic(t))return;
 scope.assertAllowed(t,role);
 if(!ID.test(id))throw new Error('Invalid assignment ID');
 // The broker calls start under its state lock. Check the current state, not
 // the earlier worker snapshot, even after a prior report has settled.
 const retry= nativeRetry===true&&require('../runtimes/opencode-v2-failures.cjs').canRetry(t,role,checkpoint);
 if(nativeRetry&&!retry)throw Error('Native retry no longer verified');
 if(!retry&&t.checkoutMode==='plain_folder'&&!t.directoryWork&&t.assignmentIds?.[role])
  throw new Error('Plain-folder edits allow one assignment. Review any partial files before attempting new work.');
 if(!retry&&scope.nativeV2(t,role)&&t.assignmentIds?.[role])
  throw new Error('OpenCode 2.5 allows one assignment; inspect its native result rather than resending');
 const unread=r=>!SETTLED.has(t.delegations?.[r])||!t.reportsRead?.[r]||t.assignmentResults?.[r]?.assignmentId!==t.assignmentIds?.[r];
 const pending=Object.keys(t.assignmentIds||{}).filter(r=>r!==role&&unread(r));
 if(parallelReadGrant!==null){
  if(nativeRetry)throw Error('Native retry cannot use a parallel-read assignment grant');
  require('./workflow-parallel-grant.cjs').consume(parallelReadGrant,t,role,id,checkpoint,pending,now);
 }else if(pending.length)throw new Error('Another specialist assignment is not settled or has no current structured report: '+pending.join(', ')+'. No new assignment was sent. Collect the existing report with read_worker_report first; after it is verified and the checkpoint matches, delegate the next requested role once. Do not resend the existing assignment.');
 if(!retry&&t.assignmentIds?.[role]&&unread(role))throw new Error('Current assignment is not settled or has no current structured report; do not duplicate it');
 if(scope.needsCheckpoint(t)&&!scope.sameCheckout(t.lastScopedCheckpoint||t.gitCheckpoint,checkpoint))throw new Error('Checkout changed since the last verified checkpoint; owner inspection required');
 if(retry){t.nativeSafeRetries??={};t.nativeSafeRetries[role]=1;t.nativeAssignmentFailureHistory??=[];t.nativeAssignmentFailureHistory.push(t.nativeAssignmentFailures[role]);}
 t.assignmentIds??={};t.assignmentResults??={};t.assignmentCheckpoints??={};
 t.assignmentIds[role]=id;delete t.assignmentResults[role];
 t.assignmentCheckpoints[role]=checkpoint||null;
 if(!t.directoryWork&&role==='engineer'&&scope.implementation(t)||scope.directoryCanEdit(t,role)){
  const checkRole=scope.checkRole(t);
  if(scope.coordinatorReports(t)){
   // Preserve earlier reported checks. A later writer means their relevance to
   // the final work is for the coordinator to judge, not a checkout failure.
   if(t.assignmentIds[checkRole])t.qaSupersededAt=now;
  }else{
   delete t.engineerHandoff;delete t.qaEvidence;delete t.qaFinalCheckpoint;delete t.qaExecutionEvidence;
   if(t.assignmentIds[checkRole]){t.delegations??={};t.delegations[checkRole]='invalidated';}
   if(t.reportsRead)delete t.reportsRead[checkRole];
   delete t.assignmentResults[checkRole];delete t.assignmentIds[checkRole];delete t.assignmentCheckpoints[checkRole];
  }
 }
 if(scope.isCheckRole(t,role)){delete t.qaEvidence;delete t.qaFinalCheckpoint;delete t.qaExecutionEvidence;delete t.qaSupersededAt;}
 for(const r of t.handoverRequests||[])if(r.status==='accepted'&&r.targetRole===role&&!resolved(t,r))r.targetAssignmentId=id;
 if(t.reportsRead)delete t.reportsRead[role];
 t.delegations??={};t.delegations[role]='running';
}
function markDispatchUncertain(t,role,id){
 if(!(scope.nativeV2(t,role)||scope.dynamic(t)&&t.assignmentWorkers?.[role]?.harness==='codex'&&t.assignmentWorkers[role].assignmentId===id)||!ID.test(id||'')||t.assignmentIds?.[role]!==id||
    t.delegations?.[role]!=='running')return false;
 t.delegations[role]='dispatch_uncertain';
 const attempt=t.assignmentAttempts?.find(a=>a.role===role&&a.id===id);
 if(attempt?.status==='dispatched')attempt.status='dispatch_uncertain';
 return true;
}
function requestId(id,i){return crypto.createHash('sha256').update(id+':'+i).digest('hex').slice(0,24);}
function record(t,role,report,checkpoint,now,nativeEvidence){
 if(!scope.dynamic(t))throw new Error('Scoped task required');
 const id=t.assignmentIds?.[role];
 if(!report||report.assignmentId!==id||!ID.test(id||'')||!scope.assignmentIdentityMatches(t,role,id))return false;
 const fixed=scope.fixedQa(t,role),edit=scope.nativeV2Edit(t,role)||scope.nativeDirectoryEdit(t,role),field=fixed?'nativeQaEvidence':edit?'nativeEditEvidence':'nativeReadEvidence';
 const verified=fixed?hasFixedQa(t,role,nativeEvidence)&&report.fixedCheck===nativeEvidence.outcome:
  edit?hasNativeEdit(t,role,nativeEvidence,checkpoint):hasNativeRead(t,role,nativeEvidence);
 const outcome=report.outcome==='completed'&&!verified?'unverified':report.outcome;
 const prior=t.assignmentResults?.[role];
 if(prior){
  if(JSON.stringify(prior.report)!==JSON.stringify(report))throw new Error('Current assignment report changed; preserve evidence and inspect');
  if(prior[field]&&nativeEvidence&&prior[field].receiptHash!==nativeEvidence.receiptHash)
   throw new Error('Current OpenCode receipt changed; preserve prior evidence');
  if(edit&&outcome==='unverified')throw new Error('The current OpenCode edit or its workspace changes cannot be verified');
  if(prior.outcome==='unverified'&&outcome==='completed'){
   prior.outcome=outcome;prior[field]=nativeEvidence;
   if(edit){t.engineerHandoff=checkpoint;t.lastScopedCheckpoint=checkpoint;if(t.directoryWork)prior.finalCheckpoint=checkpoint;}
  }
  return prior.outcome!=='unverified';
 }
 t.handoverRequests??=[];
 if(t.handoverRequests.length+report.requests.length>MAX_REQUESTS)throw new Error('Task assistance request limit reached; owner review required');
 const before=t.assignmentCheckpoints?.[role];
 if(scope.needsCheckpoint(t)){
  if(!scope.sameGitIdentity(t.gitCheckpoint,checkpoint))throw new Error('Checkout identity changed; preserve evidence and inspect');
  if(scope.directoryCanEdit(t,role)){
   if(t.checkoutMode==='in_place'){if(!scope.sameGitIdentity(before,checkpoint)||!before?.manifest||!checkpoint.manifest)throw Error('Git identity or index changed during directory work');}
   else require('../tasks/directory-checkpoint.cjs').verify(before,checkpoint);
  }
  else if(!t.directoryWork&&t.checkoutMode==='plain_folder'&&role==='engineer')require('../tasks/folder-checkpoint.cjs').verifyTask(t,checkpoint,outcome==='completed');
  if(scope.isCheckRole(t,role)){
   if(!scope.baseline(t)?.fingerprint||!scope.qaCompatible(t,checkpoint))throw new Error('Unexpected QA checkout changes or missing authorized baseline');
  }else if(!t.directoryWork&&role==='engineer'&&scope.implementation(t)||scope.directoryCanEdit(t,role)){
   if(outcome==='completed')t.engineerHandoff=checkpoint;
  }else if(!scope.sameCheckout(before,checkpoint))throw new Error('Unexpected checkout changes by inspection-only specialist');
 }
 if(scope.needsCheckpoint(t))t.lastScopedCheckpoint=checkpoint;
 t.assignmentResults??={};
 t.assignmentResults[role]={assignmentId:id,outcome,report,recordedAt:now,...(t.directoryWork&&scope.directoryCanEdit(t,role)&&checkpoint?{finalCheckpoint:checkpoint}:{}),...(nativeEvidence&&verified?{[field]:nativeEvidence}:{})};
 for(const [i,r] of report.requests.entries()){
  const request={id:requestId(id,i),sourceRole:role,sourceAssignmentId:id,...r,status:'pending',createdAt:now};
  if(scope.coordinatorReports(t)&&t.directoryAgentPlan){
   request.sourceAgentId=t.directoryAgentPlan[role]?.id;
   // A report is not authority. Pin an exact eligible ID if supplied, and
   // retain unavailable recommendations for the coordinator without routing them.
   if(r.targetAgentId){const member=eligibleHandoverMembers(t,request).find(a=>a.id===r.targetAgentId);request.targetRole=member?.role||null;}
   else if(r.targetRole){const member=eligibleHandoverMembers(t,request).find(a=>a.role===r.targetRole);request.targetRole=member?.role||null;request.targetAgentId=member?.id||null;}
   else request.targetRole=null;
  }
  t.handoverRequests.push(request);
 }
 if(scope.isCheckRole(t,role)){
  if(report.qa){t.qaEvidence=parseQa('HERDR_QA_RESULT: '+JSON.stringify(report.qa),scope.baseline(t));t.qaEvidence.assignmentId=id;}
  if(report.qa)t.qaFinalCheckpoint=checkpoint; // Failed execution also has a diagnostic checkout; completion still requires a passing report.
 }
 return true;
}
// Only task-owned, completed, collected assignment history can satisfy an
// explicitly accepted ordinary-directory follow-up. No file checkpoint is involved.
function eligibleHandoverMembers(t,r){
 return Object.values(t.directoryAgentPlan||{}).filter(a=>{
  if(a?.role===r.sourceRole||!AGENT_ID.test(a?.id||'')||!scope.allowed(t,a.role))return false;
  if(!r.requestedCapability)return true;
  if(!a.capabilities?.includes(r.requestedCapability))return false;
  // A declared capability is not a different native assignment purpose.
  // Older unpinned records retain their existing compatibility behavior.
  if(t.directoryAssignmentVersion!==1)return true;
  const purpose=scope.assignmentIdentity(t,a.role)?.purpose;
  return purpose===(r.requestedCapability==='test'?'verify':r.requestedCapability);
 });
}
function linkedAttempt(t,r,id){
 if(!ID.test(id||'')||!scope.allowed(t,r.targetRole)||r.targetAgentId&&t.directoryAgentPlan?.[r.targetRole]?.id!==r.targetAgentId)return null;
 const matches=(t.assignmentAttempts||[]).filter(a=>a.id===id&&a.role===r.targetRole);
 if(matches.length!==1)return null;
 const a=matches[0],created=Date.parse(r.createdAt),started=Date.parse(a.startedAt),recorded=Date.parse(a.recordedAt);
 if(!scope.assignmentIdentityMatches(t,r.targetRole,id)||a.status!=='completed'||!Number.isFinite(created)||!Number.isFinite(started)||!Number.isFinite(recorded)||started<created||recorded<started||
    !/^[a-f0-9]{64}$/.test(a.reportSha256||'')||typeof a.reportFile!=='string'||a.reportFile!==require('node:path').basename(a.reportFile)||!a.reportFile.startsWith(r.targetRole+'-read-'))return null;
 return a;
}
function resolved(t,r){
 if(r.status==='accepted'){
  if(scope.coordinatorReports(t)&&linkedAttempt(t,r,r.targetAssignmentId))return true;
  return !!r.targetAssignmentId&&t.assignmentIds?.[r.targetRole]===r.targetAssignmentId&&completed(t,r.targetRole);
 }
 if(r.status==='rejected'&&r.blocking)return t.assignmentIds?.[r.sourceRole]!==r.sourceAssignmentId&&completed(t,r.sourceRole);
 return r.status==='rejected'&&!r.blocking;
}
function decide(t,id,decision,configuredRoles,now,targetAgentId,completedAssignmentId){
 if(!scope.dynamic(t)||!ID.test(id)||!['accept','reject','defer'].includes(decision))throw new Error('Invalid scoped handover decision');
 const r=t.handoverRequests?.find(x=>x.id===id);
 if(!r||!['pending','deferred'].includes(r.status)&&!(scope.coordinatorReports(t)&&t.directoryAgentPlan&&decision==='accept'&&completedAssignmentId&&r.status==='accepted'&&!resolved(t,r)))throw new Error('Unknown or already decided assistance request');
 if(targetAgentId!==undefined&&decision!=='accept')throw Error('Agent ID is only valid when accepting a request');
 if(completedAssignmentId!==undefined&&(!scope.coordinatorReports(t)||!t.directoryAgentPlan||decision!=='accept'||!AGENT_ID.test(targetAgentId||'')||!ID.test(completedAssignmentId)))throw Error('Linking completed work requires an exact agent and assignment ID');
 if(decision==='accept'){
  if(scope.coordinatorReports(t)&&t.directoryAgentPlan){
   const selected=targetAgentId||r.targetAgentId;
   if(!AGENT_ID.test(selected||''))throw Error('Select an eligible agent ID for this follow-up');
   if(r.targetAgentId&&selected!==r.targetAgentId)throw Error('Requested agent ID does not match the selected agent');
   const members=eligibleHandoverMembers(t,r).filter(a=>a.id===selected);
   if(members.length!==1||!configuredRoles.includes(members[0].role))throw Error('Requested agent is outside the approved team or lacks the required capability');
   const target={...r,targetRole:members[0].role,targetAgentId:members[0].id};
   if(completedAssignmentId&&!linkedAttempt(t,target,completedAssignmentId))throw Error('The selected assignment is not a completed collected report for the exact target agent after the request');
   r.targetRole=target.targetRole;r.targetAgentId=target.targetAgentId;
   if(completedAssignmentId)r.targetAssignmentId=completedAssignmentId;
  }else if(targetAgentId!==undefined)throw Error('Agent ID handover requires an approved directory team');
  if(!configuredRoles.includes(r.targetRole))throw new Error('Requested specialist is unavailable');
  scope.assertAllowed(t,r.targetRole);
  // Accepting a suggestion can happen after the coordinator already delegated
  // and collected the requested correction. Link only the unique eligible,
  // current completed target attempt after the request was recorded.
  if(scope.coordinatorReports(t)&&!t.directoryAgentPlan&&completed(t,r.targetRole)){
   const candidates=(t.assignmentAttempts||[]).filter(a=>a.role===r.targetRole&&linkedAttempt(t,r,a.id));
   if(candidates.length===1&&candidates[0].id===t.assignmentIds?.[r.targetRole])r.targetAssignmentId=candidates[0].id;
  }
 }
 r.status={accept:'accepted',reject:'rejected',defer:'deferred'}[decision];r.decidedAt=now;
 return {...r}; // no lifecycle operation is performed here
}
function handoverGaps(t){
 return (t.handoverRequests||[]).filter(r=>(r.status==='accepted'||r.blocking)&&!resolved(t,r)).map(r=>'unresolved assistance request '+r.id);
}
function qaValid(t){
 if(t.taskScope?.verification_policy==='required'&&t.qaSupersededAt)return false;
 const q=t.qaEvidence;
 if(scope.coordinatorReports(t)&&!q)return completed(t,scope.checkRole(t));
 if(!Array.isArray(q?.commands)||!q.commands.every(x=>typeof x==='string'&&x.trim())||!Array.isArray(q.exitCodes))return false;
 if(!scope.dynamic(t))return validQa(t);
 if(scope.coordinatorReports(t)){const V=require('../evidence/execution-receipts.cjs');return completed(t,scope.checkRole(t))&&q.assignmentId===t.assignmentIds?.[scope.checkRole(t)]&&q.passed===true&&q.commands.length>0&&q.exitCodes.length===q.commands.length&&q.exitCodes.every(x=>x===0)&&!(V.current(t)&&t.qaExecutionEvidence.status==='mismatch');}
 return completed(t,scope.checkRole(t))&&q.assignmentId===t.assignmentIds?.[scope.checkRole(t)]&&!!t.qaFinalCheckpoint?.fingerprint&&scope.qaCompatible(t,t.qaFinalCheckpoint)&&validQa({...t,engineerHandoff:scope.baseline(t)});
}
function publicRequests(t){return (t.handoverRequests||[]).map(r=>({id:r.id,source_role:r.sourceRole,requested_role:r.targetRole,...(scope.coordinatorReports(t)&&t.directoryAgentPlan?{source_agent_id:r.sourceAgentId||t.directoryAgentPlan[r.sourceRole]?.id,requested_agent_id:r.targetAgentId||null,requested_capability:r.requestedCapability||null,eligible_agents:eligibleHandoverMembers(t,r).filter(a=>!r.targetAgentId||a.id===r.targetAgentId).map(a=>({agent_id:a.id,name:a.name,capabilities:a.capabilities}))}:{}),kind:r.kind,blocking:r.blocking,status:r.status,resolved:resolved(t,r),...(scope.coordinatorReports(t)&&r.targetAssignmentId?{target_assignment_id:r.targetAssignmentId}:{}),reason:r.reason}));}
module.exports={newId,completed,hasFixedQa,parseReport,parseCapturedReport,assignmentInstruction,start,markDispatchUncertain,record,decide,resolved,handoverGaps,qaValid,publicRequests};
