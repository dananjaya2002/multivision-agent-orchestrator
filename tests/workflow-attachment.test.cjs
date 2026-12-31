'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const temp=fs.realpathSync.native(os.tmpdir()),root=fs.realpathSync.native(fs.mkdtempSync(path.join(temp,'mv-workflow-attachment-')));
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(root,'data');process.env.HSO_CONFIG=path.join(root,'organization.json');process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(root,'mock.json');fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,workspaces:[],panes:[],agents:[],calls:[],fixtureEndpointReady:true}));
const config={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,agents:['ceo','engineer','qa','notetaker'].map(role=>({role,model:'choose-with-codex',effort:'low',instructions:role+'.md'})),projects:[]};fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
const c=require('../src/common.cjs'),manager=require('../src/manager.cjs'),here=require('../src/tasks/current-folder-task.cjs'),attachment=require('../src/tasks/workflow-attachment.cjs'),ledger=require('../src/tasks/workflow-ledger.cjs');const owner=c.localOwnerId();let counter=0;
const getTask=({sid,id})=>c.readState().sessions[sid].tasks.find(t=>t.id===id);
async function fixture(){const n=++counter,project=path.join(root,'sample-'+n),sid='workflow_attachment_fixture_'+n;fs.mkdirSync(project);await manager.registerSession({session_id:sid,cwd:project});const accepted=await here.workHere(sid,'Implement a synthetic sample and verify its actual result.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer','qa']);const f={sid,id:accepted.task_id},t=getTask(f);f.proposal={schema:1,steps:[{id:'write',goal:'Implement sample',capability:'edit',agentId:t.directoryAgentPlan.engineer.id,dependsOn:[]},{id:'check',goal:'Run approved verification',capability:'test',agentId:t.directoryAgentPlan.qa.id,dependsOn:['write']}]};return f;}
const review=f=>attachment.review(f.sid,f.id,f.proposal,owner);
const apply=grant=>attachment.apply(grant,owner);
after(()=>{assert.equal(path.dirname(root),temp);assert.ok(path.basename(root).startsWith('mv-workflow-attachment-'));fs.rmSync(root,{recursive:true,force:true});});

test('owner review is read-only, private/one-use, and atomically attaches the exact canonical plan without launching or modifying unrelated task history',async()=>{
 const f=await fixture(),before=getTask(f),first=review(f),second=review(f);assert.deepEqual(getTask(f),before);assert.equal(JSON.stringify(first.grant),'{}');assert.equal(first.preview.taskId,f.id);assert.match(first.preview.fingerprint,/^[a-f0-9]{64}$/);const originalGoal=first.preview.steps.find(s=>s.id==='write').goal;first.preview.steps.find(s=>s.id==='write').goal='Unreviewed change';
 await assert.rejects(apply({}),/review/i);const result=await apply(first.grant),current=getTask(f);
 assert.equal(result.taskId,f.id);assert.equal(current.workflow.ledger.plan.steps.find(s=>s.id==='write').goal,originalGoal);assert.equal(current.workflow.ledger.events.length,0);assert.equal(ledger.view(current.workflow.ledger,current.workflow.authority).status,'ready');assert.equal(current.state,'queued');assert.equal(c.readState().sessions[f.sid].runnerPid,null);
 await assert.rejects(apply(first.grant),/consumed|review/i);await assert.rejects(apply(second.grant),/already|existing/i);assert.equal(getTask(f).workflow.ledger.plan.fingerprint,result.fingerprint);
});

test('changed authority, different owner, deadline and new work invalidate a reviewed grant before mutation',async()=>{
 const f=await fixture(),r=review(f);await c.withState(state=>{state.sessions[f.sid].tasks[0].goal='Different owner task objective';});await assert.rejects(apply(r.grant),/changed|review/i);assert.equal(getTask(f).workflow,undefined);
 const f2=await fixture(),r2=review(f2);await assert.rejects(attachment.apply(r2.grant,'f'.repeat(64)),/owner/i);assert.equal(getTask(f2).workflow,undefined);await assert.rejects(apply(r2.grant),/consumed|review/i);
 const f3=await fixture(),r3=review(f3);await c.withState(state=>{state.sessions[f3.sid].tasks[0].assignmentIds={engineer:'a'.repeat(24)};});await assert.rejects(apply(r3.grant),/assignment|work/i);assert.equal(getTask(f3).workflow,undefined);
 const f4=await fixture(),r4=review(f4);await c.withState(state=>{state.sessions[f4.sid].tasks[0].deadlineAt=new Date(0).toISOString();});await assert.rejects(apply(r4.grant),/expired|deadline/i);assert.equal(getTask(f4).workflow,undefined);
});

test('expired or cancelled review and multiple independent verification steps in the first lane cannot be applied',async t=>{
 const f=await fixture(),r=review(f),realNow=Date.now;const clock=t.mock.method(Date,'now',()=>realNow()+121000);await assert.rejects(apply(r.grant),/expired/i);clock.mock.restore();assert.equal(getTask(f).workflow,undefined);
 const f2=await fixture(),r2=review(f2);await c.withState(state=>{state.sessions[f2.sid].tasks[0].cancelRequestedAt=c.ISO();});await assert.rejects(apply(r2.grant),/cancel/i);assert.equal(getTask(f2).workflow,undefined);
 const f3=await fixture();f3.proposal.steps.push({id:'second_check',goal:'Another independent check',capability:'test',dependsOn:['write'],agentId:f3.proposal.steps[1].agentId});assert.throws(()=>review(f3),/one independent verification/i);assert.equal(getTask(f3).workflow,undefined);
 const f4=await fixture();f4.proposal.steps[0].goal='Edit';assert.throws(()=>review(f4),/native.*goal/i);assert.equal(getTask(f4).workflow,undefined);
 const f5=await fixture(),preview=review(f5);await c.withState(state=>{state.sessions[f5.sid].tasks[0].state='starting';});await assert.rejects(apply(preview.grant),/queued|startup/i);assert.throws(()=>review(f5),/queued|startup/i);assert.equal(getTask(f5).workflow,undefined);
});

test('two simultaneous reviewed apply requests attach at most one workflow plan under the actual state lock',async()=>{
 const f=await fixture(),left=review(f),right=review(f);const result=await Promise.allSettled([apply(left.grant),apply(right.grant)]);
 assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(result.filter(r=>r.status==='rejected').length,1);assert.equal(getTask(f).workflow.ledger.events.length,0);assert.equal(c.readState().sessions[f.sid].runnerPid,null);
});

test('a reviewed workflow cannot fall through legacy coordinator delegation or task completion while the native workflow adapter is not enabled',async()=>{
 const f=await fixture(),r=review(f);await apply(r.grant);const state=c.readState(),session=state.sessions[f.sid],task=session.tasks[0];task.state='running';session.ceo={phase:'ready',paneId:'synthetic-pane',workspaceId:'synthetic-workspace',projectIdentity:task.projectIdentity,checkoutIdentity:task.checkoutIdentity,cwd:task.worktreePath};
 const env={HERDR_ENV:'1',HERDR_PANE_ID:'synthetic-pane',HERDR_WORKSPACE_ID:'synthetic-workspace'};
 assert.throws(()=>require('../src/worker-bridge.cjs').assertCeoCaller(state,env),/workflow/i);
 assert.ok(require('../src/tasks/task-milestones.cjs').completionGaps(task).some(gap=>/workflow/i.test(gap)));
 await assert.rejects(manager.resumeTask(f.sid,f.id),/workflow/i);
 const history=require('../src/tasks/task-history.cjs');assert.equal(history.status(f.sid,f.id).task_id,f.id);await assert.rejects(history.resume(f.sid,f.id),/workflow/i);
 await assert.rejects(manager.requestTask({session_id:f.sid,workflowPlan:f.proposal}),/private dashboard approval/);
});

test('blocked admission is consistently visible without claiming that a ready graph has started',async()=>{
 const f=await fixture();await apply(review(f).grant);
 const history=require('../src/tasks/task-history.cjs'),admission=require('../src/tasks/task-admission.cjs');
 const before=history.status(f.sid,f.id);
 assert.equal(before.workflow.status,'ready');assert.equal(before.workflow.requires_owner_review,false);
 assert.equal(before.monitoring.blockers.some(b=>b.code==='task_launch_blocked'),false);
 await c.withState(state=>{const task=state.sessions[f.sid].tasks[0];assert.equal(admission.block(task,task.admission.id,'runner_launch_failed'),true);});
 const saved=getTask(f),view=history.status(f.sid,f.id),listed=history.list(f.sid).tasks.find(t=>t.task_id===f.id);
 assert.equal(view.state,'queued');assert.equal(view.launch_status,'blocked');assert.equal(view.owner_action_required,true);
 assert.equal(view.workflow.graph_status,'ready');assert.equal(view.workflow.status,'needs_attention');
 assert.equal(view.workflow.requires_owner_review,true);assert.equal(view.workflow.active_attempts,0);
 assert.match(view.workflow.notice,/startup.*blocked/i);
 assert.equal(listed.workflow_summary.status,'needs_attention');assert.equal(listed.workflow_summary.requires_owner_review,true);
 assert.deepEqual(history.dashboardDetails(f.sid,f.id,c.readState()).attention,{kind:'owner_review',roles:[]});
 assert.ok(view.monitoring.blockers.some(b=>b.code==='task_launch_blocked'&&b.role===null));
 assert.deepEqual(getTask(f),saved);assert.equal(saved.workflow.ledger.events.length,0);
 await assert.rejects(manager.resumeTask(f.sid,f.id),/workflow/i);
});
test('schema-2 reviewed policy is purely offline and cannot attach to the native serial workflow',async()=>{
 const f=await fixture(),before=getTask(f);
 f.proposal={...f.proposal,schema:2,executionPolicy:{mode:'parallel-read-only',maxReaders:2}};
 assert.throws(()=>review(f),/native.*policy|native.*serial/i);
 assert.deepEqual(getTask(f),before);
 assert.equal(c.readState().sessions[f.sid].runnerPid,null);
});
