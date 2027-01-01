'use strict';
// Derive engineering milestones from durable, owner-scoped task records.
// The ledger is a read model, not an authority: cached status cannot pass a gate.
// Do not infer owner exclusions or grant permissions from a free-text goal.
const scope=require('./task-scope.cjs');
const {latestReleased}=require('../lifecycle/resource-release-records.cjs');
const {sameWorker}=require('../lifecycle/worker-record-binding.cjs');
const assignments=require('../assignments/assignment-evidence.cjs');
const verification=require('../evidence/execution-receipts.cjs'),attempts=require('../assignments/assignment-attempts.cjs');
const SCHEMA=1;
const SETTLED=new Set(['idle','done']);
const ROLE=/^[a-z][a-z0-9_-]{0,23}$/;
const TERMINAL=new Set(['completed','reported','needs_review','incomplete','needs_attention','failed','cancelled']);
const editTask=scope.implementation;
const roleRead=assignments.completed;
const iso=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const fingerprint=t=>typeof t.engineerHandoff?.fingerprint==='string'&&t.engineerHandoff.fingerprint.length>0&&t.engineerHandoff.fingerprint.length<=128?t.engineerHandoff.fingerprint:null;
const directoryFlexible=t=>t.directoryWork===true&&t.taskScope?.directory_work===true;
const writerRoles=t=>directoryFlexible(t)?scope.requiredRoles(t).filter(role=>scope.directoryCanEdit(t,role)):['engineer'];
const handoffReady=t=>writerRoles(t).some(role=>roleRead(t,role))&&(scope.coordinatorReports(t)||!!fingerprint(t));
// Persisted legacy data may be incomplete; malformed evidence must fail closed.
const qaValid=assignments.qaValid;

// Preserve the legacy contract and diagnostics for tasks without taskScope.
// The explicit owner-scoped contract drives milestones for newer tasks.
function completionGaps(task){return gapsWithWorkflowSeal(task,()=>require('./workflow-completion.cjs').valid(task));}
// Private projection helper: only the current synchronous projection may reuse its own freshly verified seal.
function gapsWithWorkflowSeal(task,workflowVerified){
 const gaps=Object.entries(task.delegations||{}).filter(([role])=>!roleRead(task,role)).map(([role])=>role);
 if(task.lifecycleRequest)gaps.push('pending broker lifecycle request');
 if(task.harnessPlan?.ceo==='opencode'&&(!task.ceoPromptHash||task.ceoNativeEvidence?.promptHash!==task.ceoPromptHash||!/^[a-f0-9]{64}$/.test(task.ceoNativeEvidence?.reportSha256||'')))gaps.push('verified OpenCode CEO final for the current turn');
 if(scope.dynamic(task)){
  for(const role of scope.requiredRoles(task)){
   if(!scope.allowed(task,role))gaps.push(role+' excluded by owner');
   else if(!roleRead(task,role))gaps.push(role+' required assignment report');
  }
  const pilot=scope.nativeV2(task);
  if(pilot&&(!pilot.directory||scope.requiredRoles(task).includes(pilot.role))){
   const bound=task.assignmentWorkers?.[pilot.role];
   const released=latestReleased(task,pilot.role);
   if(!bound||!released||released.assignmentId!==task.assignmentIds?.[pilot.role]||!released.exitVerifiedAt||
      !sameWorker(bound,released))gaps.push(pilot.role+' verified OpenCode 2.5 worker exit');
  }
  if(scope.coordinatorReports(task)){if(!scope.requiredRoles(task).some(role=>roleRead(task,role)))gaps.push('at least one collected specialist report');}
  else if(editTask(task)&&!handoffReady(task))gaps.push((task.plainFolderEdit||task.directoryWork)?'verified implementation file handoff':'verified Engineer Git handoff');
  if(scope.testingRequired(task)&&!qaValid(task))gaps.push(scope.coordinatorReports(task)?'passing current specialist check report':'passing QA evidence for authorized checkout');
  if(scope.testingRequired(task)&&verification.required(task)&&!scope.coordinatorReports(task)&&!verification.passed(task))gaps.push('corroborated current QA execution evidence');
  gaps.push(...assignments.handoverGaps(task));
 }else if(editTask(task)){
  for(const role of ['engineer','qa'])if(!roleRead(task,role))gaps.push(role+' mandatory completion/report');
  if(!handoffReady(task))gaps.push('verified Engineer Git handoff');
  if(!qaValid(task))gaps.push('passing QA execution evidence for current handoff');
 }
 if(task.scopeViolation)gaps.push('unexpected checkout changes require owner inspection');
 if(Object.hasOwn(task,'workflow')&&!workflowVerified())gaps.push(task.workflow?.completionFailure||'reviewed workflow native evidence and worker release gate pending');
 return [...new Set(gaps)];
}
function row(id,label,role,dependencies,status,reason,evidence=[],observedAt=null,gate=false){
 return {id,label,role,dependencies,status,reason,evidence,observed_at:iso(observedAt),gate};
}
function roleRow(t,role,edit){
 const status=t.delegations?.[role];
 let state='pending',reason='No bounded delegation recorded';
 if(scope.dynamic(t)&&!scope.allowed(t,role)){state='excluded';reason='Explicitly excluded by owner; not passed';}
 else if(attempts.freshAssignmentRequired(t,role)){state='invalidated';reason='A later edit invalidated the old check; delegate a fresh check on the current checkout';}
 else if(roleRead(t,role)){state='passed';reason='Delegation settled and owned report retrieved; work claims are not independently verified';}
 else if(scope.dynamic(t)&&t.assignmentResults?.[role]?.outcome==='failed'){state='failed';reason='Specialist reported failure';}
 else if(scope.dynamic(t)&&t.assignmentResults?.[role]?.outcome==='blocked'){state='blocked';reason='Specialist reported a blocker; inspect assistance requests';}
 else if(status==='blocked'){state='blocked';reason='Worker is awaiting owner action';}
 else if(status==='dispatch_uncertain'){state=TERMINAL.has(t.state)?'blocked':'running';reason='Dispatch uncertain. Wait for the existing worker and its native report. Do not resend.';}
 else if(status==='running'||status==='working'){state=TERMINAL.has(t.state)?'blocked':'running';reason=TERMINAL.has(t.state)?'Task settled before the delegation was verified':'Delegation is in progress';}
 else if(SETTLED.has(status)){state=TERMINAL.has(t.state)||scope.dynamic(t)&&t.reportsRead?.[role]?'blocked':'pending';reason=scope.dynamic(t)&&t.reportsRead?.[role]?'Current structured assignment report is missing or stale':'Worker settled; completed report has not been retrieved';}
 else if(status){state='blocked';reason='Worker state is uncertain; inspect the owned agent';}
 const deps=!scope.coordinatorReports(t)&&scope.isCheckRole(t,role)&&(edit||scope.dynamic(t)&&scope.testing(t))?[edit?'git_handoff':'qa_baseline']:['owner_scope'];
 const evidence=roleRead(t,role)?[{kind:'owned_worker_report',ref:'workerReports.'+role,read_at:iso(t.reportsRead?.[role]),assurance:'report_retrieved'}]:[];
 return row('role_report:'+role,role+' report',role,deps,state,reason,evidence,t.reportsRead?.[role],state!=='excluded');
}
function deriveLegacy(task){
 const edit=editTask(task),roles=new Set(edit?['engineer','qa']:[]);
 // Preferences are not assignments. Additional required report gates appear
 // only for actual delegations, not because a role is in the catalog.
 for(const r of Object.keys(task.delegations||{}))if(ROLE.test(r)&&r!=='ceo')roles.add(r);
 const rows=[row('owner_scope','Owner task scope recorded','ceo',[],task.createdAt&&task.projectKey?'passed':'pending',task.createdAt&&task.projectKey?'Scoped task registration exists':'No recorded task scope',task.createdAt&&task.projectKey?[{kind:'task_registration',ref:'createdAt',assurance:'registered_scope'}]:[],task.createdAt)];
 if(edit){
  rows.push(roleRow(task,'engineer',true));
  const h=handoffReady(task);
  rows.push(row('git_handoff','Engineer Git checkpoint recorded','orchestrator',['role_report:engineer'],h?'passed':'pending',h?'Recorded checkout fingerprint; does not prove implementation correctness':'Await a completed Engineer report and recorded checkpoint',h?[{kind:'git_checkpoint',ref:'engineerHandoff',fingerprint:fingerprint(task),assurance:'checkpoint_recorded'}]:[],task.engineerHandoff?.recordedAt,true));
  rows.push(roleRow(task,'qa',true));
  const q=task.qaEvidence,read=roleRead(task,'qa'),current=!!q&&!!fingerprint(task)&&q.handoffFingerprint===fingerprint(task);
  let state='pending',reason='Await a completed QA report with current-handoff evidence';
  if(read&&h&&qaValid(task)){state='passed';reason='Structured QA report contract passed for the current handoff; command execution is not independently verified';}
  else if(q&&fingerprint(task)&&!current){state='invalidated';reason='QA evidence refers to a different Engineer checkpoint';}
  else if(read&&current&&(q.passed===false||Array.isArray(q.exitCodes)&&q.exitCodes.some(x=>Number.isInteger(x)&&x!==0))){state='failed';reason='QA reported failure or a nonzero command exit code';}
  else if(read&&h){state='blocked';reason='QA report is missing valid current-handoff evidence';}
  else if(task.delegations?.qa==='blocked'){state='blocked';reason='QA is awaiting owner action';}
  else if(['running','working'].includes(task.delegations?.qa)&&!TERMINAL.has(task.state)){state='running';reason='QA delegation is in progress';}
  const evidence=read&&current?[{kind:'reported_qa_result',ref:'qaEvidence',handoff_fingerprint:fingerprint(task),reported_command_count:Array.isArray(q.commands)?q.commands.length:null,reported_exit_codes:Array.isArray(q.exitCodes)?q.exitCodes.filter(Number.isInteger).slice(0,32):[],assurance:'reported_contract_only'}]:[];
  rows.push(row('qa_contract','QA evidence contract','qa',['git_handoff','role_report:qa'],state,reason,evidence,task.reportsRead?.qa,true));
 }else{
  rows.push(row('git_handoff','Implementation Git checkpoint','orchestrator',[],'not_required','Legacy inspection profile has no mandatory implementation handoff'));
  rows.push(row('qa_contract','Implementation QA evidence contract','qa',[],'not_required','Legacy inspection profile has no mandatory implementation QA gate; this does not mean tests passed'));
 }
 for(const role of [...roles].sort())if(!edit||!['engineer','qa'].includes(role))rows.push(roleRow(task,role,edit));
 const gaps=completionGaps(task);
 if(task.lifecycleRequest)rows.push(row('lifecycle_request','Pending specialist lifecycle request','orchestrator',[],'running','A broker allocation, replacement or release is still pending',[],task.lifecycleRequest.at,true));
 rows.push(row('report_recorded','Persistent report recorded','orchestrator',[],task.reportPath?'passed':TERMINAL.has(task.state)?'blocked':'pending',task.reportPath?'Report path recorded; report contents and test claims still require review':'No persistent report path recorded',task.reportPath?[{kind:'report_reference',ref:'reportPath',assurance:'path_recorded'}]:[],task.settledAt));
 const ready=task.state==='needs_review'&&SETTLED.has(task.ceoStatus)&&!gaps.length&&!!task.reportPath;
 rows.push(row('owner_review','Ready for owner review','owner',[...rows.filter(r=>r.gate).map(r=>r.id),'report_recorded'],ready?'passed':['completed','reported'].includes(task.state)?'excluded':requiresOwnerReview(task)||TERMINAL.has(task.state)?'blocked':'pending',['completed','reported'].includes(task.state)?'No owner review is pending':ready?'Existing completion contract satisfied; owner review is still required':'Required evidence, report or settled CEO state is not yet confirmed',[],ready?task.settledAt:null));
 return {rows,gaps};
}
function deriveScoped(task){
 const plan=scope.get(task),edit=plan.implementation,test=scope.testingRequired(task),fixed=scope.fixedQa(task),checkRole=scope.checkRole(task);
 const rows=[row('owner_scope','Owner task scope recorded','ceo',[],task.createdAt&&task.projectKey?'passed':'pending',task.createdAt&&task.projectKey?'Structured owner scope recorded':'Missing registered scope',task.createdAt&&task.projectKey?[{kind:'task_registration',ref:'taskScope',assurance:'registered_scope'}]:[],task.createdAt)];
 if(task.harnessPlan?.ceo==='opencode'){
  const valid=!!task.ceoPromptHash&&task.ceoNativeEvidence?.promptHash===task.ceoPromptHash&&/^[a-f0-9]{64}$/.test(task.ceoNativeEvidence?.reportSha256||'');
  rows.push(row('ceo_native_final','OpenCode CEO native final','ceo',['owner_scope'],valid?'passed':TERMINAL.has(task.state)?'blocked':'pending',valid?'Current owned native final retrieved; work claims still require review':'Await current native CEO final',valid?[{kind:'native_final',ref:'ceoNativeEvidence',sha256:task.ceoNativeEvidence.reportSha256,assurance:'native_report_retrieved'}]:[],task.ceoNativeEvidence?.observedAt,true));
 }
 const allRoles=new Set([...scope.requiredRoles(task),...plan.excluded_roles]);
 if(!test&&!plan.testing_optional&&!directoryFlexible(task))allRoles.add(checkRole);
 if(test&&plan.verification_policy==='required'&&checkRole)allRoles.add(checkRole);
 if(edit&&!directoryFlexible(task))allRoles.add('engineer');
 for(const role of [...allRoles].sort())if(role!=='ceo'&&ROLE.test(role))rows.push(roleRow(task,role,edit));
 const h=handoffReady(task),base=scope.baseline(task),fp=base?.fingerprint;
 if(!scope.coordinatorReports(task))rows.push(row('git_handoff',directoryFlexible(task)?'Implementation file checkpoint':(task.plainFolderEdit||task.directoryWork)?'Engineer file checkpoint':'Engineer Git checkpoint','orchestrator',edit?writerRoles(task).map(role=>'role_report:'+role):[],!edit?'excluded':h?'passed':'pending',!edit?'Source implementation excluded by owner':h?'Recorded Engineer checkpoint; not proof of correctness':(task.plainFolderEdit||task.directoryWork)?'Await current Engineer assignment report and file checkpoint':'Await current Engineer assignment report and Git checkpoint',edit&&h?[{kind:'git_checkpoint',ref:'engineerHandoff',fingerprint:fingerprint(task),assurance:'checkpoint_recorded'}]:[],task.engineerHandoff?.recordedAt,edit));
 if(!scope.coordinatorReports(task)&&test&&!edit)rows.push(row('qa_baseline','Existing checkout baseline','orchestrator',['owner_scope'],fp?'passed':'pending',fp?'QA uses the owner-approved initial checkout, not an Engineer handoff':'No recorded testing baseline',fp?[{kind:'git_checkpoint',ref:'gitCheckpoint',fingerprint:fp,assurance:'checkpoint_recorded'}]:[],base?.recordedAt,true));
 let state=test?'pending':'excluded',reason=fixed?'Shell checks are excluded; only the fixed synthetic QA tool is authorized.':test?'Await current QA assignment evidence':directoryFlexible(task)?'No independent verification assignment; no independently verified result claimed':plan.testing_optional?'No QA assignment requested; no tests are claimed passed':'Testing explicitly excluded by owner; no tests are claimed passed';
 const q=task.qaEvidence,read=roleRead(task,checkRole),current=!!q&&(scope.coordinatorReports(task)||!!fp&&q.handoffFingerprint===fp)&&q.assignmentId===task.assignmentIds?.[checkRole];
 if(test){
  if(plan.verification_policy==='required'&&task.qaSupersededAt){state='invalidated';reason='Later edits require a fresh independent verifier report';}
  else if(plan.verification_policy==='required'&&!checkRole){state='pending';reason='Choose an eligible independent verifier';}
  else if(scope.coordinatorReports(task)&&read&&!q){state='not_required';reason='Specialist review report collected; no command results recorded, no test pass claimed';}
  else if(scope.coordinatorReports(task)&&task.qaSupersededAt&&qaValid(task)){state='invalidated';reason='Earlier check report retained; later work may need a fresh review at the coordinator’s discretion';}
  else if(qaValid(task)){state='passed';reason=scope.coordinatorReports(task)?'Current specialist reported passing checks; see observed execution separately':'Reported QA evidence matches the current assignment and checkout baseline; execution is not independently verified';}
  else if(q&&!current){state='invalidated';reason='QA evidence belongs to an older assignment or checkout';}
  else if(q&&(q.passed===false||Array.isArray(q.exitCodes)&&q.exitCodes.some(x=>Number.isInteger(x)&&x!==0))){state='failed';reason='QA reported failed checks';}
  else if(task.assignmentResults?.[checkRole]?.outcome==='failed'){state='failed';reason='QA reported assignment failure';}
  else if(read||task.assignmentResults?.[checkRole]?.outcome==='blocked'||task.delegations?.[checkRole]==='blocked'){state='blocked';reason='QA report lacks valid passing evidence or is blocked';}
  else if(['running','working'].includes(task.delegations?.[checkRole])&&!TERMINAL.has(task.state)){state='running';reason='QA assignment is running';}
 }
 rows.push(row('qa_contract',fixed?'Shell QA evidence contract':'QA evidence contract',checkRole,test?[...(scope.coordinatorReports(task)?[]:[edit?'git_handoff':'qa_baseline']),...(checkRole?['role_report:'+checkRole]:[])]:[],state,reason,test&&current?[{kind:'reported_qa_result',ref:'qaEvidence',handoff_fingerprint:fp,reported_command_count:q.commands?.length||0,assurance:'reported_contract_only'}]:[],task.reportsRead?.[checkRole],test&&!(scope.coordinatorReports(task)&&qaValid(task)&&(!q||task.qaSupersededAt))));
 if(fixed){
  const proof=task.assignmentResults?.qa?.nativeQaEvidence;
  const verified=assignments.completed(task,'qa')&&assignments.hasFixedQa(task,'qa',proof);
  const exit=latestReleased(task,'qa');
  const bound=task.assignmentWorkers?.qa;
  const exited=!!(exit&&bound&&exit.assignmentId===task.assignmentIds?.qa&&exit.exitVerifiedAt&&sameWorker(bound,exit));
  const final=verified&&exited;
  rows.push(row('fixed_qa','Fixed synthetic QA check','qa',['role_report:qa'],final?proof.outcome:TERMINAL.has(task.state)?'blocked':'pending',
   final?'Verified fixed fixture check and owned worker exit. No shell command ran.':'Await the native fixture receipt and verified exit of the same QA worker.',
   final?[{kind:'fixed_qa_receipt',ref:'assignmentResults.qa.nativeQaEvidence',assurance:'native_fixed_check_and_worker_exit'}]:[],task.reportsRead?.qa,true));
 }
 if(!fixed&&verification.required(task)){
  const v=verification.publicView(task);
  const vstate=!test?'excluded':scope.coordinatorReports(task)&&task.qaSupersededAt?'invalidated':verification.passed(task)?'passed':verification.verified(task)?'failed':scope.coordinatorReports(task)?'not_required':q||read||TERMINAL.has(task.state)?'blocked':['running','working'].includes(task.delegations?.[checkRole])?'running':'pending';
  rows.push(row('qa_execution','Corroborated QA execution','orchestrator',test?['qa_contract']:[],vstate,!test?(directoryFlexible(task)?'No independent verification assignment':plan.testing_optional?'No QA assignment requested':'Testing excluded by owner'):vstate==='passed'?'Native execution receipts corroborate the reported commands and zero exit codes':vstate==='failed'?'Observed commands include a reported failure':vstate==='invalidated'?'Earlier native check result retained; later editing occurred':scope.coordinatorReports(task)?'Native command corroboration not available; consult the specialist report':'Await matching native execution evidence for the current QA assignment',vstate==='passed'||vstate==='failed'?[{kind:'harness_execution_receipts',ref:'qaExecutionEvidence',assurance:'native_event_corroboration',command_count:v.verified_command_count}]:[],task.qaExecutionEvidence?.observedAt,test&&!scope.coordinatorReports(task)));
 }
 for(const r of task.handoverRequests||[]){
  const done=assignments.resolved(task,r),required=r.blocking||r.status==='accepted';
  rows.push(row('handover:'+r.id,'Specialist assistance: '+r.sourceRole+' to '+r.targetRole,'ceo',[],done?'passed':r.status==='accepted'?'running':required?'blocked':'pending',done?'Decision or assigned follow-up resolved':r.status==='accepted'?'Await new target assignment report':'CEO decision: '+r.status,[{kind:'assistance_request',ref:r.id,assurance:'request_recorded'}],r.decidedAt||r.createdAt,required));
 }
 if(task.lifecycleRequest)rows.push(row('lifecycle_request','Pending specialist lifecycle request','orchestrator',[],'running','A broker allocation, replacement or release is still pending',[],task.lifecycleRequest.at,true));
 if(task.scopeViolation)rows.push(row('scope_integrity','Checkout integrity','orchestrator',[],'blocked','Unexpected checkout changes require owner inspection',[],null,true));
 const sealed=Object.hasOwn(task,'workflow')&&require('./workflow-completion.cjs').valid(task);
 if(task.workflow){rows.push(row('workflow_verified','Reviewed workflow evidence and releases','orchestrator',[],sealed?'passed':TERMINAL.has(task.state)?'blocked':'pending',sealed?'Exact native step receipts, final checkout and verified worker exits recorded at settlement; not proof of correctness':task.workflow.completionFailure||'Await final workflow evidence and verified exits',sealed?[{kind:'workflow_completion',ref:'workflow.completion',fingerprint:task.workflow.completion.fingerprint,assurance:'native_receipts_and_final_checkout'}]:[],task.workflow.completion?.verifiedAt,true));}
 const gaps=gapsWithWorkflowSeal(task,()=>sealed);
 rows.push(row('report_recorded','Persistent report recorded','orchestrator',[],task.reportPath?'passed':TERMINAL.has(task.state)?'blocked':'pending',task.reportPath?'Report path recorded; claims still require review':'No persistent report path recorded',task.reportPath?[{kind:'report_reference',ref:'reportPath',assurance:'path_recorded'}]:[],task.settledAt));
 const ready=task.state==='needs_review'&&SETTLED.has(task.ceoStatus)&&!gaps.length&&!!task.reportPath;
 rows.push(row('owner_review','Ready for owner review','owner',[...rows.filter(r=>r.gate).map(r=>r.id),'report_recorded'],ready?'passed':['completed','reported'].includes(task.state)?'excluded':requiresOwnerReview(task)||TERMINAL.has(task.state)?'blocked':'pending',['completed','reported'].includes(task.state)?'No owner review is pending':ready?'Required scoped evidence recorded; owner review remains separate':'Required scoped evidence or report is incomplete',[],ready?task.settledAt:null));
 return {rows,gaps};
}
function requiresOwnerReview(task){
 return task.state==='awaiting_owner_approval'||(task.state==='awaiting_report'&&task.ceoStatus==='blocked'&&!task.cancelRequestedAt);
}
function derive(task){return scope.dynamic(task)?deriveScoped(task):deriveLegacy(task);}

function priorRows(task){
 if(task.milestoneLedger?.schema!==SCHEMA||!Array.isArray(task.milestoneLedger.rows))return new Map();
 return new Map(task.milestoneLedger.rows.map(r=>[r.id,r]));
}
// Compare only server-derived content. Persist bounded transition metadata, not
// an unbounded duplicate event log or an agent-supplied pass/fail flag.
function materializeRows(task,now=null){
 const {rows,gaps}=derive(task),previous=priorRows(task);
 const result=rows.map(r=>{
  const old=previous.get(r.id);
  const ever=old?.ever_passed===true||r.status==='passed';
  // A cleared handoff/report after Engineer revision is explicitly stale.
  // A genuinely running retry or observed blocker is shown as such.
  if(ever&&r.status==='pending'&&r.gate){r.status='invalidated';r.reason='Previously recorded evidence is no longer current; fresh evidence required';}
  const unchanged=old&&['status','reason','observed_at','gate'].every(k=>old[k]===r[k])&&JSON.stringify(old.evidence)===JSON.stringify(r.evidence)&&JSON.stringify(old.dependencies)===JSON.stringify(r.dependencies);
  const changed=unchanged?old.changed_at||null:now||r.observed_at||null;
  const started=old?.started_at||(['running','passed','failed','blocked','invalidated'].includes(r.status)?r.observed_at||now:null);
  return {...r,ever_passed:ever,started_at:started||null,changed_at:changed,transitions:unchanged?old.transitions||1:(old?.transitions||0)+1};
 });
 return {rows:result,gaps};
}
function materialize(task,now=null){
 const {rows,gaps}=materializeRows(task,now);
 return {schema:SCHEMA,tracked:task.milestoneSchema===SCHEMA,profile:scope.dynamic(task)?'owner_scoped':editTask(task)?'legacy_implementation':'legacy_inspection',required_gaps:gaps,rows,
  ...(scope.dynamic(task)?{scope:scope.publicScope(task),handover_requests:assignments.publicRequests(task)}:{}),
  ...(verification.required(task)?{execution_verification:verification.publicView(task),assignment_attempts:attempts.view(task)}:{}),
  note:scope.coordinatorReports(task)?'Coordinator evaluates collected specialist reports. Native execution corroboration is shown when available; it is not a file-checkpoint gate. No unrun checks are claimed passed.':verification.required(task)?'New scoped testing requires matching native execution receipts as well as the reported QA contract. This corroborates claimed commands, not independent reruns or test coverage. Excluded work is not passed.':scope.dynamic(task)?'Required milestones follow explicit owner scope. Excluded work is not passed. Reported QA evidence is not independent proof of command execution.':'Milestones reflect recorded engineering evidence, not independent proof of every claim. Legacy role requirements are unchanged.'};
}
function syncTrackedTasks(state,now=new Date().toISOString()){
 for(const s of Object.values(state.sessions||{}))for(const t of s.tasks||[]){
  if(t.milestoneSchema!==SCHEMA)continue; // leave old historical records untouched
  if(t.workflow)require('./workflow-status.cjs').reconcileCancellation(t,now);
  const {rows}=materializeRows(t,now);
  t.milestoneLedger={schema:SCHEMA,rows};
 }
}
function view(task){return materialize(task);}
function summary(task){
 const {rows,gaps}=materializeRows(task),counts={};
 for(const r of rows)counts[r.status]=(counts[r.status]||0)+1;
 return {schema:SCHEMA,tracked:task.milestoneSchema===SCHEMA,counts,required_gaps:gaps};
}
function markdown(task){
 const v=view(task);
 return ['## Engineering milestones (capture snapshot)','',
  '| Milestone | State | Evidence / limitation |','| --- | --- | --- |',
  ...v.rows.map(r=>`| ${r.label} | ${r.status} | ${r.reason} |`),'',v.note,'',
  ...(v.assignment_attempts?['## Assignment attempt history','', '| Role | Assignment | Kind | Outcome | Execution evidence | Saved report |','| --- | --- | --- | --- | --- | --- |',...v.assignment_attempts.attempts.map(a=>`| ${a.role} | ${a.assignment_id} | ${a.kind} | ${a.status}${a.invalidated_at?' (superseded)':''} | ${a.verification||'not recorded'} | ${a.report_file||'pending'} |`),'']:[]),
  'The final persisted status is available through the authenticated task-status API.',''].join('\n');
}
module.exports={SCHEMA,completionGaps,requiresOwnerReview,syncTrackedTasks,view,summary,markdown};
