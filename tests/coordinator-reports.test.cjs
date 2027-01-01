const test=require('node:test'),assert=require('node:assert/strict');
const S=require('../src/tasks/task-scope.cjs'),A=require('../src/assignments/assignment-evidence.cjs'),M=require('../src/tasks/task-milestones.cjs'),V=require('../src/evidence/execution-verification.cjs');
const now='2026-12-26T10:00:00Z',writer='a'.repeat(24),checker='b'.repeat(24),unrelated='c'.repeat(24);
function task(){return {id:'1234567890',directoryWork:true,directoryReportPolicy:'coordinator-v1',allowFileEdits:true,mode:'implementation',approvedAt:now,createdAt:now,evidenceSchema:1,projectKey:'test',taskScope:S.normalize({implementation:true,testing:true,testing_optional:true,directory_work:true,testing_role:'checker'},true,['writer','checker']),directoryCapabilityPlan:{writer:['read','edit'],checker:['read','test']},specialists:['writer','checker'],delegations:{},assignmentAttempts:[],reportsRead:{}};}
function finish(t,role,id,qa){A.start(t,role,id,null,now);t.delegations[role]='done';t.reportsRead[role]=now;const r={assignmentId:id,outcome:'completed',requests:[],qa:qa||null};assert.equal(A.record(t,role,r,null,now),true);}
test('ordinary directory tasks collect reports without scanning or matching project file hashes',()=>{const t=task();
 assert(S.coordinatorReports(t));assert(!S.needsCheckpoint(t));
 finish(t,'writer',writer);
 t.gitCheckpoint={fingerprint:'old',manifest:Object.fromEntries(Array.from({length:50},(_,i)=>['src/component'+i+'/index.js','old']))};
 finish(t,'checker',checker,{passed:true,commands:['npm.cmd test'],exitCodes:[0]});
 assert.deepEqual(M.completionGaps(t),[]);assert.equal(V.passed(t),false);assert.equal(A.qaValid(t),true);
 assert.equal(M.view(t).rows.some(r=>r.id==='git_handoff'),false);
 assert.equal(M.view(t).rows.find(r=>r.id==='qa_execution').gate,false);
 A.start(t,'writer',unrelated,null,now);assert(t.qaSupersededAt);assert(M.completionGaps(t).length>0);
 t.delegations.writer='done';t.reportsRead.writer=now;A.record(t,'writer',{assignmentId:unrelated,outcome:'completed',requests:[],qa:null},null,now);
 assert.deepEqual(M.completionGaps(t),[]);assert.equal(V.passed(t),false);assert.equal(M.view(t).rows.find(r=>r.id==='qa_contract').status,'invalidated');
 finish(t,'checker','d'.repeat(24),{passed:true,commands:['npm.cmd test'],exitCodes:[0]});assert.equal(t.qaSupersededAt,undefined);assert.equal(A.qaValid(t),true);
});
test('no automatic success for missing or failed reports; strict older contracts remain strict',()=>{const t=task();
 assert(M.completionGaps(t).length>0);finish(t,'writer',writer);
 finish(t,'checker',checker,{passed:false,commands:['npm.cmd test'],exitCodes:[1]});
 assert(A.qaValid(t)===false);assert(M.completionGaps(t).length>0);
 delete t.directoryReportPolicy;assert(S.needsCheckpoint(t));
});
test('an excluded agent cannot be dispatched and a pending assignment cannot be duplicated',()=>{const t=task();
 assert.throws(()=>A.start(t,'outsider',unrelated,null,now),/excluded/);
 A.start(t,'writer',writer,null,now);assert.throws(()=>A.start(t,'checker',checker,null,now),/not settled/);
});

test('ordinary OpenCode writer can report honestly with a simple status line instead of raw JSON',()=>{
 const t=task();Object.assign(t,{oneTimeFolder:true,checkoutMode:'plain_folder',opencodeDirectoryEditRole:'writer',opencodeDirectoryEditModel:'localtrial/qwen3-instruct-4b',harnessPlan:{writer:'opencode',checker:'codex'}});A.start(t,'writer',writer,null,now);
 const text='Updated 50 files.\nStatus: completed';
 const proof={taskId:t.id,assignmentId:writer,kind:'native_assignment_report',receiptHash:'d'.repeat(64)};
 const r=A.parseCapturedReport(t,'writer',text,null,{text,evidence:proof});
 assert.equal(r?.outcome,'completed');assert.equal(r?.source,'native_assignment_report');
 assert.equal(A.parseCapturedReport(t,'writer',text,null,{text,evidence:{...proof,assignmentId:unrelated}}),null);
 const bad='Some work remains.\nStatus: blocked';const blocked=A.parseCapturedReport(t,'writer',bad,null,{text:bad,evidence:proof});
 assert.equal(blocked?.outcome,'blocked');
 t.delegations.writer='done';t.reportsRead.writer=now;assert(A.record(t,'writer',r,null,now,proof));assert(A.completed(t,'writer'));
});

test('qualitative specialist review completes without inventing shell check evidence',()=>{const t=task();finish(t,'writer',writer);finish(t,'checker',checker);
 const msg='Reviewed the actual page.\nHERDR_ASSIGNMENT_RESULT '+checker+':{"outcome":"completed","requests":[]}';
 assert(A.parseCapturedReport(t,'checker',msg,null,msg));assert.equal(A.parseReport(msg,checker,'checker',true),null);
 assert.deepEqual(M.completionGaps(t),[]);assert.equal(V.passed(t),false);assert.equal(M.view(t).rows.find(r=>r.id==='qa_contract').status,'not_required');});

function correctionFixture(){
 const t=task(),at='2026-12-26T10:01:00Z',req='f'.repeat(24);
 finish(t,'writer',writer);
 t.handoverRequests=[{id:req,sourceRole:'checker',sourceAssignmentId:checker,targetRole:'writer',kind:'handover',blocking:false,status:'pending',createdAt:at,reason:'Correct guide location'}];
 t.assignmentAttempts=[{id:writer,role:'writer',startedAt:now,recordedAt:now,status:'completed',reportFile:'writer-read-1.txt',reportSha256:'1'.repeat(64)}];
 return {t,req,at};
}
function correct(t,id,at,status='completed'){
 A.start(t,'writer',id,null,at);t.delegations.writer='done';t.reportsRead.writer=at;
 A.record(t,'writer',{assignmentId:id,outcome:status,requests:[],qa:null},null,at);
 t.assignmentAttempts.push({id,role:'writer',startedAt:at,recordedAt:at,status,reportFile:'writer-read-2.txt',reportSha256:'2'.repeat(64)});
}
test('late acceptance binds the exact collected corrective assignment and stays resolved after later work',()=>{
 const {t,req}=correctionFixture(),at='2026-12-26T10:02:00Z';correct(t,unrelated,at);
 const result=A.decide(t,req,'accept',['writer','checker'],at);
 assert.equal(result.targetAssignmentId,unrelated);assert(A.resolved(t,t.handoverRequests[0]));assert.deepEqual(A.handoverGaps(t),[]);
 correct(t,'d'.repeat(24),'2026-12-26T10:03:00Z');assert(A.resolved(t,t.handoverRequests[0]));assert.equal(t.handoverRequests[0].targetAssignmentId,unrelated);
});
test('late acceptance does not link earlier, failed, uncollected, wrong-role or ambiguous work',()=>{
 for(const kind of ['earlier','failed','uncollected','wrong-role','ambiguous','missing-receipt']){
  const {t,req}=correctionFixture(),at='2026-12-26T10:02:00Z';
  if(kind!=='earlier')correct(t,unrelated,at,kind==='failed'?'failed':'completed');
  if(kind==='uncollected')delete t.reportsRead.writer;
  if(kind==='wrong-role')t.assignmentAttempts.at(-1).role='checker';
  if(kind==='ambiguous')t.assignmentAttempts.push({...t.assignmentAttempts.at(-1),id:'e'.repeat(24)});
  if(kind==='missing-receipt')delete t.assignmentAttempts.at(-1).reportSha256;
  const r=A.decide(t,req,'accept',['writer','checker'],at);
  assert.equal(r.targetAssignmentId,undefined,kind);assert(!A.resolved(t,t.handoverRequests[0]),kind);
 }
});
test('ordinary acceptance before dispatch still links the new assignment and strict legacy acceptance is unchanged',()=>{
 const {t,req}=correctionFixture(),at='2026-12-26T10:02:00Z';
 A.decide(t,req,'accept',['writer','checker'],at);assert(!A.resolved(t,t.handoverRequests[0]));
 correct(t,unrelated,at);assert.equal(t.handoverRequests[0].targetAssignmentId,unrelated);assert(A.resolved(t,t.handoverRequests[0]));
 const old=correctionFixture();correct(old.t,unrelated,at);delete old.t.directoryReportPolicy;assert.equal(A.decide(old.t,old.req,'accept',['writer','checker'],at).targetAssignmentId,undefined);
});

function pinned(){
 const t=task();t.directoryAgentPlan={writer:{role:'writer',id:'1'.repeat(16),name:'QA',capabilities:['read','edit']},checker:{role:'checker',id:'2'.repeat(16),name:'Reviewer',capabilities:['read','test']}};
 const R=require('../src/tasks/task-team.cjs');return {t,R,w:t.directoryAgentPlan.writer.id,c:t.directoryAgentPlan.checker.id};
}
function makeAdvice(t,field,token,blocking=true){
 A.start(t,'checker',checker,null,now);t.delegations.checker='done';t.reportsRead.checker=now;
 const text='QA review\nHERDR_ASSIGNMENT_RESULT '+checker+':'+JSON.stringify({outcome:'failed',requests:[{kind:'handover',[field]:token,reason:'Correct content',blocking}],qa:{passed:false,commands:['npm.cmd test'],exitCodes:[0]}});
 const parsed=A.parseCapturedReport(t,'checker',text,null,text);assert(parsed);
 assert(A.record(t,'checker',parsed,null,now));return t.handoverRequests[0];
}
test('exact agent ID survives renaming and routes to pinned capability, never a display-name collision',()=>{
 const {t,R,w,c}=pinned();const rec=makeAdvice(t,'requested_agent_id',w);
 assert.equal(rec.targetRole,'writer');assert.equal(rec.targetAgentId,w);t.directoryAgentPlan.writer.name='New title';t.directoryAgentPlan.checker.name='QA';
 assert.equal(R.resolveBrokerAgent(t,w,r=>S.allowed(t,r)),'writer');assert.throws(()=>R.resolveBrokerAgent(t,'QA',r=>S.allowed(t,r)),/pinned agent ID/);assert.throws(()=>R.resolveBrokerAgent(t,'9'.repeat(16),r=>S.allowed(t,r)),/pinned team/);
 assert.throws(()=>A.decide(t,rec.id,'accept',['writer','checker'],now,c),/does not match/);
 assert.equal(A.decide(t,rec.id,'accept',['writer','checker'],now,w).targetRole,'writer');
});
test('capability recommendation requires an explicit eligible agent ID chosen by the coordinator',()=>{
 const {t,w,c}=pinned();const rec=makeAdvice(t,'requested_capability','edit');
 assert.equal(rec.targetRole,null);const x=A.publicRequests(t)[0];assert.deepEqual(x.eligible_agents.map(a=>a.agent_id),[w]);
 assert.throws(()=>A.decide(t,rec.id,'accept',['writer','checker'],now),/agent ID/);
 assert.throws(()=>A.decide(t,rec.id,'accept',['writer','checker'],now,c),/outside the approved team or lacks/);
 assert.throws(()=>A.decide(t,rec.id,'accept',['writer','checker'],now,'9'.repeat(16)),/outside the approved team or lacks/);
 assert.equal(A.decide(t,rec.id,'accept',['writer','checker'],now,w).targetAgentId,w);
 A.start(t,'writer',writer,null,now);assert.equal(rec.targetAssignmentId,writer);
});
test('out-of-team and self recommendations retain the report but cannot authorize dispatch',()=>{
 for(const token of ['9'.repeat(16),'2'.repeat(16)]){const {t}=pinned();const rec=makeAdvice(t,'requested_agent_id',token);
 assert.equal(t.assignmentResults.checker.outcome,'failed');assert.equal(rec.targetRole,null);
 assert.throws(()=>A.decide(t,rec.id,'accept',['writer','checker'],now),/outside the approved team/);assert.equal(rec.status,'pending');}
});

test('pinned handover never guesses from a newer unrelated assignment; explicit completed ID links the identified correction',()=>{
 const {t,w,c}=pinned(),req='f'.repeat(24),at='2026-12-26T10:02:00Z',later='2026-12-26T10:03:00Z';
 finish(t,'writer',writer);
 t.handoverRequests=[{id:req,sourceRole:'checker',sourceAgentId:c,sourceAssignmentId:checker,targetRole:'writer',targetAgentId:w,kind:'handover',blocking:true,status:'pending',createdAt:'2026-12-26T10:01:00Z',reason:'Correct factual guide'}];
 correct(t,unrelated,at);
 correct(t,'d'.repeat(24),later);
 const rec=t.handoverRequests[0];A.decide(t,req,'accept',['writer','checker'],later,w);
 assert.equal(rec.targetAssignmentId,undefined);assert.equal(A.resolved(t,rec),false);
 assert.throws(()=>A.decide(t,req,'accept',['writer','checker'],later,c,unrelated),/does not match/);
 assert.throws(()=>A.decide(t,req,'accept',['writer','checker'],later,w,'e'.repeat(24)),/not a completed/);
 A.decide(t,req,'accept',['writer','checker'],later,w,unrelated);
 assert.equal(rec.targetAssignmentId,unrelated);assert.equal(A.resolved(t,rec),true);
});

test('unsupported native OpenCode edit claims cannot become completed report receipts',()=>{
 const t=task();Object.assign(t,{oneTimeFolder:true,checkoutMode:'plain_folder',opencodeDirectoryEditRole:'writer',opencodeDirectoryEditModel:'localtrial/qwen3-instruct-4b',harnessPlan:{writer:'opencode',checker:'codex'}});A.start(t,'writer',writer,null,now);
 const text='New file created: docs/guide.md\nStatus: completed';
 const evidence={taskId:t.id,assignmentId:writer,kind:'native_assignment_report',receiptHash:'d'.repeat(64)};
 for(const status of ['unconfirmed_claim','evidence_unavailable']){
  const r=A.parseCapturedReport(t,'writer',text,null,{text,evidence:{...evidence,writeStatus:status}});
  assert.equal(r?.outcome,'blocked');assert.equal(r?.nativeWriteStatus,status);
  const marker=text+'\nHERDR_ASSIGNMENT_RESULT '+writer+':{"outcome":"completed","requests":[]}';
  assert.equal(A.parseCapturedReport(t,'writer',marker,null,{text:marker,evidence:{...evidence,writeStatus:status}})?.outcome,'blocked');
 }
 for(const status of ['observed_write','reported_no_change'])assert.equal(A.parseCapturedReport(t,'writer',text,null,{text,evidence:{...evidence,writeStatus:status}})?.outcome,'completed');
});
test('a completed QA report with a corroborated nonzero check is a verified failed check, not successful work',()=>{
 const T=require('../src/assignments/assignment-attempts.cjs'),t=task();
 finish(t,'writer',writer);finish(t,'checker',checker,{passed:false,commands:['npm.cmd test'],exitCodes:[1]});
 const result=V.compare(t.qaEvidence,[{id:'native-check',command:'npm.cmd test',exitCode:1}]);
 t.qaExecutionEvidence={schema:1,assignmentId:checker,source:'codex',status:result.status,claimSha256:V.claimDigest(t.qaEvidence),sourceSha256:'e'.repeat(64),checks:result.checks,observedAt:now};
 assert.equal(V.verified(t),true);assert.equal(V.passed(t),false);
 assert.equal(t.assignmentResults.checker.outcome,'completed');
 assert.equal(A.qaValid(t),false);assert.ok(M.completionGaps(t).length);
 assert.equal(T.repairAdvice(t)?.next_action,'delegate_corrective_edit');
 for(const blocked of [{cancelRequestedAt:now},{scopeViolation:true},{lifecycleRequest:{action:'release'}},{qaSupersededAt:now}]){
  assert.equal(T.repairAdvice({...t,...blocked}),null);
 }
 assert.equal(T.repairAdvice({...t,delegations:{...t.delegations,checker:'dispatch_uncertain'}}),null);
 t.assignmentAttempts=[{id:checker,role:'checker',status:'completed',verification:'verified',executionReceipt:structuredClone(t.qaExecutionEvidence)}];
 const exhausted=structuredClone(t);exhausted.assignmentAttempts.unshift({...exhausted.assignmentAttempts[0],id:'d'.repeat(24),invalidatedAt:now},{...exhausted.assignmentAttempts[0],id:'f'.repeat(24),invalidatedAt:now});
 assert.equal(T.repairAdvice(exhausted)?.next_action,'owner_review');
 assert.throws(()=>T.begin(exhausted,'writer',unrelated,'delegate',now),/Two corrective rounds/);
 T.begin(t,'writer',unrelated,'delegate',now);A.start(t,'writer',unrelated,null,now);
 assert.equal(T.repairAdvice(t),null);assert.equal(T.freshAssignmentRequired(t,'checker'),true);
 assert.equal(T.continuation(t)[0].next_action,'delegate_worker');
 assert.throws(()=>T.begin(t,'checker','d'.repeat(24),'retry',now),/invalidated/);
 assert.equal(t.assignmentAttempts.find(a=>a.id===checker).executionReceipt.checks[0].exit_code,1);
});

test('a blocked or unsupported QA check receives explicit evidence guidance rather than corrective-edit advice',()=>{
 const T=require('../src/assignments/assignment-attempts.cjs'),t=task();
 finish(t,'writer',writer);A.start(t,'checker',checker,null,now);
 t.delegations.checker='done';t.reportsRead.checker=now;
 A.record(t,'checker',{assignmentId:checker,outcome:'blocked',requests:[],qa:null},null,now);
 assert.equal(T.repairAdvice(t),null);
 const follow=T.checkFollowUp(t);assert.equal(follow.next_action,'owner_review');assert.match(follow.reason,/did not establish a completed check|not executed/);
 assert.deepEqual(T.continuation(t),[follow]);
 assert.equal(T.checkFollowUp({...t,delegations:{...t.delegations,checker:'dispatch_uncertain'}}),null);
 assert.equal(T.checkFollowUp({...t,cancelRequestedAt:now}),null);
 const v=task();finish(v,'writer',writer);finish(v,'checker',checker,{passed:false,commands:['npm.cmd test'],exitCodes:[1]});
 assert.equal(T.repairAdvice(v),null);
 const unverified=T.checkFollowUp(v);
 assert.equal(unverified.next_action,'owner_review');assert.match(unverified.reason,/not corroborated|unverified/i);
 const p=task();finish(p,'writer',writer);finish(p,'checker',checker);
 assert.equal(A.qaValid(p),true);assert.equal(T.checkFollowUp(p),null);
});

test('explicit required independent verification cannot finish before the editor or rely on evidence superseded by later edits',()=>{
 const t=task(),guard=require('../src/assignments/assignment-review-policy.cjs');
 t.taskScope=S.normalize({implementation:true,testing:true,directory_work:true,verification_policy:'required',testing_role:'checker'},true,['writer','checker']);
 assert.throws(()=>guard.requireEngineerForReview(t,'checker'),/edit.*report/i);
 finish(t,'writer',writer);assert.doesNotThrow(()=>guard.requireEngineerForReview(t,'checker'));
 finish(t,'checker',checker);assert(A.qaValid(t));assert.deepEqual(M.completionGaps(t),[]); // qualitative report, not a shell-test pass
 finish(t,'writer',unrelated);assert.ok(t.qaSupersededAt);assert.equal(A.qaValid(t),false);assert.ok(M.completionGaps(t).some(g=>g.includes('check report')));assert.equal(M.view(t).rows.find(r=>r.id==='qa_contract').status,'invalidated');
 finish(t,'checker','d'.repeat(24));assert.equal(t.qaSupersededAt,undefined);assert.equal(A.qaValid(t),true);assert.deepEqual(M.completionGaps(t),[]);assert.equal(V.passed(t),false);
});
test('capability handover suggestions match the pinned assignment purpose and explicit verification exclusions',()=>{
 const t=task(),ids={source:'1'.repeat(16),writer:'2'.repeat(16),checker:'3'.repeat(16),reader:'4'.repeat(16)};
 t.directoryAssignmentVersion=1;t.directoryAgentPlan=Object.fromEntries(Object.entries(ids).map(([role,id])=>[role,{role,id,name:role,capabilities:role==='writer'?['read','edit','test']:role==='checker'?['read','test']:['read']} ]));
 t.directoryCapabilityPlan=Object.fromEntries(Object.entries(t.directoryAgentPlan).map(([role,a])=>[role,a.capabilities]));
 t.taskScope=S.normalize({implementation:true,testing:true,directory_work:true,verification_policy:'required',testing_role:'checker'},true,Object.keys(ids));
 t.handoverRequests=[{id:'a'.repeat(24),sourceRole:'source',sourceAgentId:ids.source,requestedCapability:'test',status:'pending',reason:'Independent review',kind:'assistance',blocking:true}];
 assert.deepEqual(A.publicRequests(t)[0].eligible_agents.map(a=>a.agent_id),[ids.checker]);
 t.handoverRequests[0].requestedCapability='read';assert.deepEqual(A.publicRequests(t)[0].eligible_agents.map(a=>a.agent_id),[ids.reader]);
 t.taskScope=S.normalize({implementation:true,testing:false,directory_work:true,verification_policy:'none',excluded_roles:['checker']},true,Object.keys(ids));
 t.handoverRequests[0].requestedCapability='test';assert.deepEqual(A.publicRequests(t)[0].eligible_agents,[]);
 assert.throws(()=>A.decide(t,t.handoverRequests[0].id,'accept',Object.keys(ids),now,ids.writer),/outside the approved team or lacks/);
});