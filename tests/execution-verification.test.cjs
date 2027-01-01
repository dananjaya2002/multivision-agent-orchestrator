'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const A=require('../src/assignments/assignment-evidence.cjs'),V=require('../src/evidence/execution-verification.cjs'),T=require('../src/assignments/assignment-attempts.cjs'),S=require('../src/tasks/task-scope.cjs'),M=require('../src/tasks/task-milestones.cjs'),E=require('../src/evidence/codex-execution-evidence.cjs'),F=require('./execution-fixture.cjs');
const now='2026-11-27T10:00:00.000Z',id='a'.repeat(24),id2='b'.repeat(24),command='node --test';
function fixture(fn,{implementation=false,exitCode=0}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hso-verify-'));
 try{
  const cp={branch:'main',head:'head',indexFingerprint:'index',fingerprint:'checkout',manifest:{'app.cjs':'digest'},recordedAt:now};
  const task={id:'abc1234567',projectKey:'test',createdAt:now,mode:implementation?'implementation':'read_only',state:'running',allowFileEdits:implementation,approvedAt:implementation?now:null,evidenceSchema:1,milestoneSchema:1,taskScope:S.normalize({implementation,testing:true},implementation,['engineer','qa','cto']),gitCheckpoint:cp,lastScopedCheckpoint:cp,specialists:['qa'],delegations:{qa:'done'},reportsRead:{qa:now},assignmentIds:{qa:id},assignmentResults:{},assignmentCheckpoints:{qa:cp},assignmentAttempts:[],handoverRequests:[]};
  if(implementation){task.engineerHandoff=cp;task.specialists.push('engineer');task.assignmentIds.engineer=id2;task.delegations.engineer='done';task.reportsRead.engineer=now;task.assignmentResults.engineer={assignmentId:id2,outcome:'completed'};}
  const record={codexSessionId:crypto.randomUUID(),cwd:dir,initializationToken:'ROLE_READY_abcdef123456'};
  const claim={passed:exitCode===0,commands:[command],exitCodes:[exitCode]};
  const reportText='Fixture report\nHERDR_ASSIGNMENT_RESULT '+id+': '+JSON.stringify({outcome:exitCode===0?'completed':'failed',requests:[],qa:claim});
  const report=A.parseReport(reportText,id,'qa');
  const prompt='TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE qa / MODE '+task.mode+'\nCURRENT ASSIGNMENT ID: '+id+'.';
  const checks=[{command,argv:['node','--test'],exitCode}];
  const rows=[...F.initial(record),...F.turn(record,task,id,prompt,reportText,checks)];
  const result=E.extract(rows,record,task,report);
  const match=V.compare(claim,result.commands);
  A.record(task,'qa',report,cp,now);
  task.qaExecutionEvidence={schema:1,assignmentId:id,source:'codex_native_events',status:match.status,claimSha256:V.claimDigest(claim),handoffFingerprint:cp.fingerprint,checkoutFingerprint:cp.fingerprint,indexFingerprint:cp.indexFingerprint,observedAt:now,checks:match.checks,sourceSha256:'1'.repeat(64)};
  task.assignmentAttempts.push({id,role:'qa',kind:'initial',previous:null,startedAt:now,status:report.outcome});
  fn({dir,cp,task,record,claim,report,reportText,prompt,checks,rows,result});
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
test('native MCP receipt plus prose final still requires independently observed QA commands',()=>fixture(f=>{
 const R=require('../src/assignments/report-tool.cjs'),record={...f.record,reportTool:true};
 const rows=structuredClone(f.rows),turn_id=rows.find(r=>r.payload?.type==='task_started').payload.turn_id;
 const at=rows.findIndex(r=>r.payload?.phase==='final_answer');
 rows[at].payload.content[0].text='The requested check passed.';
 const receipt=F.event('item_completed',{thread_id:record.codexSessionId,turn_id,started_at_ms:100,completed_at_ms:101,item:{type:'McpToolCall',id:'report-1',server:R.NAME,tool:R.TOOL,status:'completed',arguments:{assignment_id:id,outcome:'completed',requests:[],qa:f.claim},result:{content:[{type:'text',text:R.ACK}]}}});
 rows.splice(at,0,receipt);
 assert.equal(V.compare(f.claim,E.extract(rows,record,f.task,f.report).commands).status,'verified');
 const home=path.join(f.dir,'native-home');F.write(home,record,rows);
 const projected=require('../src/evidence/qa-transcript.cjs').assignmentFinal(record,f.task,'qa',home);
 assert.equal(A.parseReport(projected,id,'qa').outcome,'completed');
 const forged=structuredClone(rows);forged[at].payload.item.arguments.qa.exitCodes=[1];
 assert.equal(E.extract(forged,record,f.task,f.report).status,'final_mismatch');
 const withoutChecks=rows.filter(r=>r.payload?.type!=='exec_command_end'&&r.payload?.type!=='function_call');
 assert.notEqual(V.compare(f.claim,E.extract(withoutChecks,record,f.task,f.report).commands).status,'verified');
}));
test('legacy and typed command completions corroborate the same claim without double counting',()=>fixture(f=>{
 for(const format of ['legacy','item','both']){
  const rows=[...F.initial(f.record),...F.turn(f.record,f.task,id,f.prompt,f.reportText,f.checks,{format})];
  const result=E.extract(rows,f.record,f.task,f.report);
  assert.equal(result.status,'observed');assert.equal(result.commands.length,1);
  assert.equal(V.compare(f.claim,result.commands).status,'verified');
 }
 assert(V.passed(f.task));assert.deepEqual(M.completionGaps(f.task),[]);
}));
test('current Codex code mode corroborates native command items scoped to the exact QA turn',()=>fixture(f=>{
 const make=()=>{const rows=structuredClone(f.rows),at=rows.findIndex(r=>r.payload?.type==='function_call'),old=rows[at+1].payload,call={type:'response_item',payload:{type:'custom_tool_call',name:'exec',status:'completed',call_id:'outer',input:'const r = await tools.exec_command(...)'}},done=F.event('item_completed',{thread_id:f.record.codexSessionId,turn_id:old.turn_id,started_at_ms:100,completed_at_ms:101,item:{type:'CommandExecution',id:'native-item',source:'unified_exec_startup',status:'completed',exit_code:0,command:['pwsh.exe','-Command',command],cwd:f.record.cwd}}),output={type:'response_item',payload:{type:'custom_tool_call_output',call_id:'outer',output:'untrusted text'}};rows.splice(at,2,call,done,output);return {rows,at,call,done,output};};
 const run=m=>{const x=make();m?.(x);return E.extract(x.rows,f.record,f.task,f.report);};
 assert.equal(V.compare(f.claim,run().commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.done.payload.thread_id='wrong').commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.done.payload.turn_id='wrong').commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.done.payload.item.cwd=os.tmpdir()).commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.done.payload.item.command=['echo','node --test']).commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.done.payload.item.source='other').commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.rows.splice(x.at+1,0,structuredClone(x.done))).commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.output.payload.call_id='other').commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>x.rows.splice(x.at+2,1)).commands).status,'verified');
 assert.notEqual(V.compare(f.claim,run(x=>{x.done.payload.item.exit_code=1;x.done.payload.item.status='failed';}).commands).status,'verified');
}));
test('reported success without native event evidence remains blocked',()=>fixture(({task})=>{
 delete task.qaExecutionEvidence;
 assert.equal(V.passed(task),false);assert(M.completionGaps(task).includes('corroborated current QA execution evidence'));
 assert.equal(M.view(task).rows.find(x=>x.id==='qa_execution').status,'blocked');
}));
test('wrong session, missing initialization, wrong turn, duplicate assignment and incomplete turn are rejected',()=>fixture(f=>{
 const extract=rows=>E.extract(rows,f.record,f.task,f.report);
 let rows=structuredClone(f.rows);rows[0].payload.id=crypto.randomUUID();assert.equal(extract(rows).status,'identity_unverified');
 rows=structuredClone(f.rows);rows.splice(1,1);assert.equal(extract(rows).status,'identity_unverified');
 rows=structuredClone(f.rows);rows.at(-1).payload.turn_id='another-turn';assert.equal(extract(rows).status,'turn_unverified');
 rows=structuredClone(f.rows);rows.splice(4,0,structuredClone(rows[3]));assert.equal(extract(rows).status,'assignment_unverified');
 rows=structuredClone(f.rows);rows.pop();assert.equal(extract(rows).status,'turn_unverified');
}));
test('duplicate, conflicting and spoofed command events cannot count as a passing execution',()=>fixture(f=>{
 const run=rows=>E.extract(rows,f.record,f.task,f.report);
 let rows=structuredClone(f.rows),i=rows.findIndex(r=>r.payload?.type==='exec_command_end');
 rows.splice(i+1,0,structuredClone(rows[i]));assert.equal(run(rows).status,'ambiguous_events');
 rows=structuredClone(f.rows);i=rows.findIndex(r=>r.payload?.type==='exec_command_end');
 rows.splice(i+1,0,F.event('item_completed',{turn_id:rows[i].payload.turn_id,item:{...rows[i].payload,id:rows[i].payload.call_id,type:'CommandExecution',exit_code:1,status:'failed'}}));assert.equal(run(rows).status,'ambiguous_events');
 rows=structuredClone(f.rows);i=rows.findIndex(r=>r.payload?.type==='exec_command_end');rows[i].payload.command=['echo','node --test'];assert.equal(run(rows).commands.length,0);
 rows=structuredClone(f.rows);i=rows.findIndex(r=>r.payload?.type==='exec_command_end');rows[i].payload.cwd=os.tmpdir();assert.equal(run(rows).commands.length,0);
 rows=structuredClone(f.rows);i=rows.findIndex(r=>r.payload?.type==='exec_command_end');rows[i].payload.turn_id='old-turn';assert.equal(run(rows).commands.length,0);
 rows=structuredClone(f.rows);i=rows.findIndex(r=>r.payload?.type==='exec_command_end');rows.splice(i,1);assert.equal(run(rows).commands.length,0);
}));
test('native final must agree with the structured assignment report',()=>fixture(f=>{
 const rows=structuredClone(f.rows);const final=rows.find(r=>r.payload?.phase==='final_answer');
 final.payload.content[0].text=f.reportText.replace('"passed":true','"passed":false');
 assert.equal(E.extract(rows,f.record,f.task,f.report).status,'final_mismatch');
}));
test('receipt matching preserves repeated executions and refuses mismatched codes and omitted repeats',()=>fixture(f=>{
 assert.equal(V.compare(f.claim,[{id:'one',command,exitCode:1}]).status,'mismatch');
 assert.equal(V.compare(f.claim,[{id:'one',command,exitCode:0},{id:'two',command,exitCode:0}]).status,'missing_or_ambiguous');
 assert.equal(V.compare({passed:false,commands:[command,command],exitCodes:[1,0]},[{id:'one',command,exitCode:1},{id:'two',command,exitCode:0}]).status,'verified');
 assert.equal(V.compare({passed:true,commands:[command,command],exitCodes:[1,0]},[{id:'one',command,exitCode:1},{id:'two',command,exitCode:0}]).status,'mismatch');
 assert.equal(V.compare(f.claim,[null]).status,'unavailable');
}));
test('read exact owned local JSONL and reject an ambiguous second transcript',()=>fixture(f=>{
 const file=F.write(f.dir,f.record,f.rows);
 const observed=E.observe(f.record,f.task,f.report,f.dir);
 assert.equal(observed.status,'observed');assert.match(observed.sourceSha256,/^[a-f0-9]{64}$/);
 fs.copyFileSync(file,path.join(path.dirname(file),'duplicate-'+f.record.codexSessionId+'.jsonl'));
 assert.equal(E.observe(f.record,f.task,f.report,f.dir).status,'identity_unverified');
}));
test('verified failure is still a failed gate; same-role retry is explicit and bounded',()=>fixture(({task})=>{
 assert(V.verified(task));assert(!V.passed(task));assert(T.needsRetry(task,'qa'));
 assert.throws(()=>T.begin(task,'qa',id2,'delegate',now),/explicit retry/);
 T.begin(task,'qa',id2,'retry',now);
 T.begin(task,'qa','c'.repeat(24),'retry',now);
 assert.throws(()=>T.begin(task,'qa','d'.repeat(24),'retry',now),/retry limit/);
 assert.equal(M.view(task).rows.find(x=>x.id==='qa_execution').status,'failed');
},{exitCode:1}));
test('Routine rejects a third retry across roles without changing history; Standard remains per-role',()=>fixture(({task})=>{
 const ceo={brokerMcp:{routineApprovals:true}};
 assert.equal(T.routineRetryEnabled(task,ceo),true);assert.equal(T.routineRetryEnabled(task,{brokerMcp:{routineApprovals:false}}),false);
 const profiles={read:false,edit:false,test:false,delegate:true};
 assert.equal(T.routineRetryEnabled({...task,routineApprovalPlan:{schema:1,profiles,enabledChecks:[]}},ceo),true,'preserve schema-one retry consent');
 assert.equal(T.routineRetryEnabled({...task,routineApprovalPlan:{schema:2,profiles,enabledChecks:[]}},ceo),false,'new scoped Auto-review must not grant routine retries');
 assert.equal(T.routineRetryEnabled({...task,approvedTeam:{}},ceo),false);
 assert.equal(T.routineRetryEnabled({...task,evidenceSchema:undefined},ceo),false);
 task.assignmentIds.cto='f'.repeat(24);task.assignmentResults.cto={assignmentId:task.assignmentIds.cto,outcome:'failed'};task.reportsRead.cto=now;task.delegations.cto='done';
 T.begin(task,'qa',id2,'retry',now,{routineRetry:true});
 T.begin(task,'cto','c'.repeat(24),'retry',now,{routineRetry:true});
 const saved=structuredClone(task);
 assert.throws(()=>T.begin(task,'qa','d'.repeat(24),'retry',now,{routineRetry:true}),/Routine retry budget exhausted/);
 assert.deepEqual(task,saved);
 T.begin(task,'qa','d'.repeat(24),'retry',now);
 assert.throws(()=>T.begin(task,'qa','e'.repeat(24),'retry',now),/Specialist retry limit/);
},{exitCode:1}));
test('pending assistance and unconfirmed worker settlement cannot authorize retry',()=>fixture(({task})=>{
 delete task.qaExecutionEvidence;task.handoverRequests=[{id:id2,sourceRole:'qa',targetRole:'cto',sourceAssignmentId:id,status:'accepted',blocking:false}];
 assert.throws(()=>T.begin(task,'qa',id2,'retry',now),/Resolve required assistance/);
 task.handoverRequests=[];task.delegations.qa='working';
 assert.throws(()=>T.begin(task,'qa',id2,'retry',now),/settled current/);
}));
test('Engineer revision invalidates current QA evidence without removing the earlier attempt',()=>fixture(({task,cp})=>{
 T.begin(task,'engineer','c'.repeat(24),'delegate',now);
 A.start(task,'engineer','c'.repeat(24),cp,now);
 assert.equal(task.qaExecutionEvidence,undefined);assert.equal(task.qaEvidence,undefined);
 assert.equal(task.assignmentAttempts[0].id,id);assert.equal(task.assignmentAttempts[0].invalidatedAt,now);
 assert(M.completionGaps(task).includes('corroborated current QA execution evidence'));
},{implementation:true}));
test('stale checkout, index, assignment or altered claim cannot pass current receipt',()=>fixture(({task})=>{
 for(const mutate of [t=>t.qaFinalCheckpoint={...t.qaFinalCheckpoint,indexFingerprint:'other'},t=>t.qaFinalCheckpoint={...t.qaFinalCheckpoint,fingerprint:'other'},t=>t.assignmentIds.qa=id2,t=>t.qaEvidence.commands=['different command'],t=>t.qaExecutionEvidence.checks=[null]]){
  const t=structuredClone(task);mutate(t);assert.equal(V.passed(t),false);
 }
 const legacy=structuredClone(task);delete legacy.evidenceSchema;delete legacy.qaExecutionEvidence;assert.deepEqual(M.completionGaps(legacy),[]);
}));
test('invalidated QA requires a fresh assignment, not retry, and preserves previous attempt',()=>fixture(({task,cp})=>{
 const writer='c'.repeat(24),fresh='d'.repeat(24);
 const oldAttempt=structuredClone(task.assignmentAttempts[0]);
 assert.equal(T.continuation(task).length,0);
 T.begin(task,'engineer',writer,'delegate',now);
 A.start(task,'engineer',writer,cp,now);
 assert.equal(task.delegations.qa,'invalidated');
 assert.equal(task.assignmentIds.qa,undefined);
 assert.equal(T.freshAssignmentRequired(task,'qa'),true);
 assert.equal(T.continuation(task)[0].next_action,'delegate_worker');
 assert.equal(M.view(task).rows.find(r=>r.id==='role_report:qa').status,'invalidated');
 // Older installations retained done as a pane status, but must still expose the new delegation action.
 task.delegations.qa='done';
 assert.equal(T.freshAssignmentRequired(task,'qa'),true);
 const before=structuredClone(task);
 assert.throws(()=>T.begin(task,'qa',fresh,'retry',now),/delegate a fresh assignment/);
 assert.deepEqual(task,before);
 A.record(task,'engineer',{assignmentId:writer,outcome:'completed',requests:[],qa:null},cp,now);
 task.delegations.engineer='done';task.reportsRead.engineer=now;
 T.begin(task,'qa',fresh,'delegate',now);
 A.start(task,'qa',fresh,cp,now);
 assert.equal(task.assignmentIds.qa,fresh);
 assert.equal(task.delegations.qa,'running');
 assert.equal(T.continuation(task).length,0);
 assert.equal(task.assignmentAttempts.at(-1).kind,'followup');
 assert.equal(task.assignmentAttempts.at(-1).previous,id);
 assert.deepEqual(task.assignmentAttempts[0],{...oldAttempt,invalidatedAt:now});
 assert.equal(task.assignmentResults.engineer.outcome,'completed');
 assert.equal(task.assignmentAttempts.filter(a=>a.kind==='retry').length,0);
 assert.equal(V.passed(task),false);
},{implementation:true,exitCode:1}));

test('a native command startup failure with sentinel exit -1 is never a verified test failure',()=>fixture(f=>{
 const claim=f.claim;assert.equal(claim.exitCodes[0],-1);
 const rows=structuredClone(f.rows),at=rows.findIndex(r=>r.payload?.type==='function_call'),old=rows[at+1].payload;
 rows.splice(at,2,{type:'response_item',payload:{type:'custom_tool_call',name:'exec',status:'completed',call_id:'startup-outer',input:'const r = await tools.exec_command(...)'}},F.event('item_completed',{thread_id:f.record.codexSessionId,turn_id:old.turn_id,started_at_ms:100,completed_at_ms:100,item:{type:'CommandExecution',id:'startup-failure',source:'unified_exec_startup',status:'failed',exit_code:-1,command:['pwsh.exe','-Command',command],cwd:f.record.cwd,aggregated_output:'Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback'}}),{type:'response_item',payload:{type:'custom_tool_call_output',call_id:'startup-outer',output:'Script failed'}});
 const observed=E.extract(rows,f.record,f.task,f.report);assert.equal(observed.status,'command_not_executed');assert.deepEqual(observed.commands,[]);
 assert.notEqual(V.compare(claim,[{id:'startup-failure',command,exitCode:-1}]).status,'verified');
 assert.equal(V.verified(f.task),false);assert.equal(V.passed(f.task),false);
 assert.deepEqual(E.extract(f.rows,f.record,f.task,f.report).commands,[]);
 const R=require('../src/assignments/report-tool.cjs');
 assert.equal(R.projectResult({assignment_id:id,outcome:'failed',requests:[],qa:claim},'qa',id,true),null);
 assert.equal(R.projectResult({assignment_id:id,outcome:'blocked',requests:[]},'qa',id,true).report.outcome,'blocked');
 const guidance=A.assignmentInstruction(id,'qa',true,'codex',true,[]);
 assert.match(guidance,/if the command did not actually execute/i);assert.match(guidance,/outcome blocked, requests: \[\], and omit qa/i);assert.match(guidance,/exit -1/i);
},{exitCode:-1}));