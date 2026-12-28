'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-bg-history-')),proj=path.join(tmp,'repository');
fs.mkdirSync(proj);
const git=(...args)=>{const r=cp.spawnSync('git',['-C',proj,...args],{encoding:'utf8'});if(r.status!==0)throw Error(r.stderr||r.stdout);return r.stdout.trim();};
git('init');git('config','user.name','Test');git('config','user.email','test@example.invalid');
fs.writeFileSync(path.join(proj,'math.cjs'),'module.exports={add:(a,b)=>a+b};\n');
fs.writeFileSync(path.join(proj,'.gitignore'),'/.multivision-artifacts/\n');git('add','.gitignore');git('add','math.cjs');git('commit','-m','initial');
const isolated=path.join(tmp,'isolated');git('worktree','add','-b','task',isolated);
const approval={path:isolated,baseline:git('rev-parse','HEAD')};
const config={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,
 backgroundTasks:{enabled:true,maxExecutionMinutes:180,idleWorkerMinutes:30,persistReports:true,reportRetentionDays:null,autoResumeInterruptedTasks:false},
 agents:['ceo','engineer','qa'].map(role=>({role,model:'gpt-6.1-sol',effort:'low'})),
 projects:[{key:'test',label:'Test',path:proj}]};
process.env.HSO_CONFIG=path.join(tmp,'organization.json');
process.env.HSO_DATA_DIR=path.join(tmp,'state');
process.env.HSO_TEST_MODE='1';
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');
process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
const c=require('../src/common.cjs'),m=require('../src/manager.cjs'),runner=require('../src/runner.cjs');
const history=require('../src/tasks/task-history.cjs'),store=require('../src/tasks/report-store.cjs');
const sid='history_original_owner_123',fresh='history_returning_owner_456';
const readState=()=>c.readState().sessions[sid];
let taskId;
test('direct task submission is immediate, scoped and stores a Git checkpoint without second approval',async()=>{
 await m.registerSession({session_id:sid,cwd:proj});
 const accepted=await m.requestTask({session_id:sid,project_key:'test',allow_file_edits:true,task_workspace:approval,
  specialists:['engineer','qa'],goal:'Implement one bounded arithmetic feature in the checkout'});
 assert.equal(accepted.state,'queued');
 assert.equal(accepted.background,true);
 assert.equal(accepted.allow_file_edits,true);
 taskId=accepted.task_id;
 const task=readState().tasks[0];
 assert.equal(task.approvedAt,task.createdAt);
 assert.equal(task.gitCheckpoint.head,git('rev-parse','HEAD'));
 assert.deepEqual(task.preferredRoles,['engineer','qa']);
 assert.equal(task.worktreePath,require('../src/project-identity.cjs').directory(isolated).path);
 assert.equal(accepted.milestones.tracked,true);
 assert.equal(task.milestoneSchema,1);
 assert.deepEqual(task.milestoneLedger.rows,accepted.milestones.rows);
 assert.equal(accepted.milestones.rows.find(r=>r.id==='qa_contract').status,'pending');
 const initialMeta=JSON.parse(fs.readFileSync(path.join(store.directory(task),'metadata.json'),'utf8'));
 assert.deepEqual(initialMeta.milestones.rows,accepted.milestones.rows);
 assert.match(store.directory(task),/reports[/\\]test[/\\]\d{4}[/\\]\d{2}[/\\]\d{2}[/\\]\d{6}Z-[a-f0-9]{10}$/);
 assert.ok(fs.existsSync(path.join(store.directory(task),'metadata.json')));
 assert.ok(fs.existsSync(path.join(store.directory(task),'git-state.json')));
 await assert.rejects(m.approveTask(taskId,true),/removed/);
});
test('parent SessionEnd does not cancel the accepted task or erase its history',async()=>{
 const result=await m.markSessionEnd(sid,'hook');
 assert.equal(result.background_preserved,true);
 assert.ok(readState().parentEndedAt);
 assert.equal(readState().endRequestedAt,null);
 assert.equal(readState().tasks[0].state,'queued');
 await assert.rejects(m.requestTask({session_id:sid,project_key:'test',goal:'Start another task despite ended parent'}),/conversation ended/);
});
test('detached task completes and persistent report is accessible after agents exit',async()=>{
 await runner.runSession(sid);
 const mockCalls=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8')).calls;
 const ceoTaskPrompt=mockCalls.find(args=>args[0]==='agent'&&args[1]==='prompt'&&
  args[3].includes('OWNER GOAL:'));
 assert.ok(ceoTaskPrompt,'The real CEO task prompt must be sent through Herdr');
 assert.ok(ceoTaskPrompt.includes('--wait'),'Detached runner must await CEO completion to avoid premature task settlement');
 const remaining=Number(ceoTaskPrompt[ceoTaskPrompt.indexOf('--timeout')+1]);
 assert.ok(Number.isInteger(remaining)&&remaining>0&&remaining<=1200000,'Detached wait uses the remaining bounded owner deadline');
 assert.match(ceoTaskPrompt[3],/CURRENTLY ALLOCATED SPECIALISTS: none/);
 assert.match(ceoTaskPrompt[3],/request engineer through the broker/);
 const current=readState(),task=current.tasks[0];
 assert.equal(task.state,'incomplete');
 assert.ok(fs.existsSync(task.reportPath));
 assert.equal(path.dirname(task.reportPath),store.directory(task));
 assert.equal(git('log','-1','--format=%s'),'initial');
 const reportFile=task.reportPath;
 // The original session has ended. A fresh authenticated conversation can
 // access history without starting CEO or specialists.
 await m.registerSession({session_id:fresh,cwd:proj});
 const listing=history.list(fresh,{project_key:'test'});
 assert.equal(listing.tasks[0].task_id,taskId);
 assert.equal(history.status(fresh,taskId).state,'incomplete');
 const progress=history.status(fresh,taskId).milestones;
 assert.equal(progress.tracked,true);
 assert.equal(progress.rows.find(r=>r.id==='owner_review').status,'blocked');
 assert.equal(progress.rows.find(r=>r.id==='report_recorded').status,'passed');
 assert.ok(progress.required_gaps.includes('qa mandatory completion/report'));
 assert.deepEqual(listing.tasks[0].milestone_summary.required_gaps,progress.required_gaps);
 const finalMeta=JSON.parse(fs.readFileSync(path.join(store.directory(task),'metadata.json'),'utf8'));
 assert.equal(finalMeta.status,'incomplete');
 assert.deepEqual(finalMeta.milestones.rows,progress.rows);
 assert.match(fs.readFileSync(task.reportPath,'utf8'),/Engineering milestones \(capture snapshot\)/);
 assert.equal(history.report(fresh,taskId).report_available,true);
 assert.match(history.report(fresh,taskId).report_excerpt,/Herdr orchestration report/);
 const original=c.localOwnerId;
 try{c.localOwnerId=()=>('0'.repeat(64));assert.throws(()=>history.report(fresh,taskId),/authenticated local-owner/);}
 finally{c.localOwnerId=original;}
 for(let i=0;i<4;i++)await runner.sweep();
 assert.equal(readState().status,'closed');
 assert.ok(fs.existsSync(reportFile));
 assert.match(history.report(fresh,taskId).report_excerpt,/Herdr orchestration report/);
});
test('explicit queued cancellation survives parent shutdown and never runs an agent',async()=>{
 const out=await m.requestTask({session_id:fresh,project_key:'test',goal:'Inspect one file only without changing anything'});
 const answer=await history.cancel(fresh,out.task_id);
 assert.equal(answer.state,'cancel_requested');
 const task=c.readState().sessions[fresh].tasks.find(t=>t.id===out.task_id);
 assert.equal(task.state,'cancelled');
 assert.equal(task.cancelRequestedAt!==undefined,true);
 assert.equal(history.status(fresh,out.task_id).milestones.rows.find(r=>r.id==='owner_review').status,'blocked');
});
test('expired queued background task is marked attention-required without starting agents',async()=>{
 const out=await m.requestTask({session_id:fresh,project_key:'test',goal:'Evaluate this file against current acceptance requirements'});
 await c.withState(st=>{
  const t=st.sessions[fresh].tasks.find(t=>t.id===out.task_id);
  t.deadlineAt=new Date(Date.now()-1000).toISOString();
 });
 await runner.runSession(fresh);
 assert.equal(history.status(fresh,out.task_id).state,'needs_attention');
 const task=c.readState().sessions[fresh].tasks.find(t=>t.id===out.task_id);
 const meta=JSON.parse(fs.readFileSync(path.join(store.directory(task),'metadata.json'),'utf8'));
 assert.equal(meta.status,'needs_attention');
 assert.equal(meta.milestones.rows.find(r=>r.id==='owner_review').status,'blocked');
});
test('cross-session report retrieval refuses a missing task without creating agents',()=>{
 assert.throws(()=>history.report(fresh,'aaaaaaaaaa'),/Task not found/);
 assert.throws(()=>history.list('unknown_owner_session_999'),/authenticated local-owner/);
});
test('resuming a queued task fails without changing its persisted history',async()=>{
 const created=await m.requestTask({session_id:fresh,project_key:'test',goal:'Inspect the queued task without changing files'});
 const before=c.readState();
 await assert.rejects(history.resume(fresh,created.task_id),/Only interrupted, failed or attention-required tasks can be resumed/);
 assert.deepEqual(c.readState(),before);
 const task=c.readState().sessions[fresh].tasks.find(t=>t.id===created.task_id);
 assert.equal(task.state,'queued');assert.equal(task.resumeOf,undefined);
});
