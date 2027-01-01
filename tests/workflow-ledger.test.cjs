'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const plans=require('../src/tasks/workflow-plan.cjs'),workflow=require('../src/tasks/workflow-ledger.cjs');
const agent={reader:'1111111111111111',other:'2222222222222222',writer:'3333333333333333',qa:'4444444444444444',coordinator:'5555555555555555'};
const authority={taskId:'aa12345678',scopeFingerprint:'a'.repeat(64),coordinatorId:agent.coordinator,allowedCapabilities:['read','edit','test'],requiredCapabilities:['edit','test'],requiredAgentIds:[],members:[{id:agent.reader,capabilities:['read']},{id:agent.other,capabilities:['read']},{id:agent.writer,capabilities:['edit']},{id:agent.qa,capabilities:['test']}]};
const plan=plans.create({schema:1,steps:[{id:'read',goal:'Read requirements',capability:'read',dependsOn:[],agentId:agent.reader},{id:'notes',goal:'Draft notes',capability:'read',dependsOn:[],agentId:agent.other},{id:'edit',goal:'Implement approved changes',capability:'edit',dependsOn:['read']},{id:'check',goal:'Run approved checks',capability:'test',dependsOn:['edit']}]},authority);
let seq=0;const request=()=>`request_${String(++seq).padStart(4,'0')}`;const hex=n=>n.toString(16).padStart(24,'0');
const now='2026-12-31T06:20:00.000Z';
const execContext=({limit=2,externalActive=0,busyAgentIds=[],writerBusy=false}={})=>({now,executionAllowed:true,capacity:{limit,externalActive,busyAgentIds,writerBusy}});
const observe={now};
function fresh(){return workflow.create(plan,authority);}
function cmd(state,kind,fields={}){return {requestId:request(),expectedRevision:state.events.length,kind,...fields};}
function action(state,kind,fields,context=['reserve','retry','dispatch'].includes(kind)?execContext():observe){return workflow.apply(state,authority,cmd(state,kind,fields),context);}
function reserve(state,stepId,agentId,n,kind='reserve',ctx=execContext()){return action(state,kind,{stepId,agentId,attemptId:hex(n)},ctx).ledger;}
function identity(stepId,agentId,n){return {stepId,agentId,attemptId:hex(n),assignmentId:hex(n+1000)};}
function proof(id){return {...id,taskId:plan.taskId,planFingerprint:plan.fingerprint,receiptSha256:'b'.repeat(64)};}
function settleProof(id,outcome,evidenceKind){return {...id,taskId:plan.taskId,planFingerprint:plan.fingerprint,outcome,evidenceKind,reportSha256:'c'.repeat(64),evidenceSha256:'d'.repeat(64)};}
function run(state,stepId,agentId,n,outcome='succeeded',evidenceKind='verified_read_report'){
 const id=identity(stepId,agentId,n);state=reserve(state,stepId,agentId,n);state=action(state,'dispatch',id).ledger;state=action(state,'acknowledge',{proof:proof(id)}).ledger;return action(state,'settle',{proof:settleProof(id,outcome,evidenceKind)}).ledger;
}
const status=(state,id)=>workflow.view(state,authority).steps.find(s=>s.id===id).status;

test('a DAG admits independent eligible steps and gates implementation until exact predecessor success',()=>{
 let state=fresh();assert.deepEqual(workflow.view(state,authority).readyStepIds,['notes','read']);
 assert.throws(()=>reserve(state,'edit',agent.writer,1),/dependencies/i);
 assert.throws(()=>reserve(state,'read',agent.other,1),/eligible/i);
 state=reserve(state,'read',agent.reader,2);
 assert.equal(status(state,'read'),'reserved');assert.throws(()=>reserve(state,'read',agent.reader,3));
 state=reserve(state,'notes',agent.other,4);assert.equal(workflow.view(state,authority).activeCount,2);
 const read=identity('read',agent.reader,2);state=action(state,'dispatch',read).ledger;state=action(state,'acknowledge',{proof:proof(read)}).ledger;
 assert.throws(()=>reserve(state,'edit',agent.writer,5),/dependencies/i);
 state=action(state,'settle',{proof:settleProof(read,'succeeded','verified_read_report')}).ledger;
 assert.equal(status(state,'edit'),'ready');assert.throws(()=>reserve(state,'edit',agent.writer,6,'reserve',execContext({externalActive:1})),/capacity/i);
 assert.throws(()=>reserve(state,'edit',agent.writer,6,'reserve',execContext({writerBusy:true})),/writer/i);
 state=reserve(state,'edit',agent.writer,6);assert.equal(workflow.view(state,authority).activeCount,2);
 const edit=identity('edit',agent.writer,6);state=action(state,'dispatch',edit).ledger;state=action(state,'acknowledge',{proof:proof(edit)}).ledger;
 assert.throws(()=>action(state,'settle',{proof:settleProof(edit,'succeeded','verified_read_report')}),/evidence kind/i);
 state=action(state,'settle',{proof:settleProof(edit,'succeeded','verified_edit_checkpoint')}).ledger;
 assert.equal(status(state,'check'),'ready');state=run(state,'check',agent.qa,7,'succeeded','verified_test_pass');assert.equal(status(state,'check'),'succeeded');
 assert.notEqual(workflow.view(state,authority).status,'completed');const notes=identity('notes',agent.other,4);state=action(state,'dispatch',notes).ledger;state=action(state,'acknowledge',{proof:proof(notes)}).ledger;state=action(state,'settle',{proof:settleProof(notes,'succeeded','verified_read_report')}).ledger;
 assert.equal(workflow.view(state,authority).status,'completed');assert.equal(workflow.view(state,authority).activeCount,0);
});

test('an exact durable request receipt is replayable without repeating a native dispatch intent',()=>{
 let state=reserve(fresh(),'read',agent.reader,1);const command=cmd(state,'dispatch',identity('read',agent.reader,1));
 const first=workflow.apply(state,authority,command,execContext());assert.equal(first.effect.kind,'native_dispatch_pending');assert.equal(first.replayed,false);state=first.ledger;
 const replay=workflow.apply(state,authority,command,execContext());assert.equal(replay.replayed,true);assert.equal(replay.effect,null);assert.deepEqual(replay.receipt,first.receipt);assert.deepEqual(replay.ledger,state);
 assert.throws(()=>workflow.apply(state,authority,{...command,assignmentId:hex(999)},execContext()),/request.*changed/i);
 assert.throws(()=>workflow.apply(state,authority,{...cmd(state,'reserve',{stepId:'notes',agentId:agent.other,attemptId:hex(2)}),expectedRevision:0},execContext()),/revision/i);
 assert.throws(()=>action(state,'dispatch',identity('read',agent.reader,1)),/dispatch/i);
});

test('uncertain delivery retains capacity and cannot resend; exact acknowledgement and evidence reconcile original attempt',()=>{
 const id=identity('read',agent.reader,1);let state=reserve(fresh(),'read',agent.reader,1);state=action(state,'dispatch',id).ledger;state=action(state,'uncertain',id).ledger;
 assert.equal(status(state,'read'),'uncertain');assert.equal(workflow.view(state,authority).activeCount,1);
 assert.throws(()=>reserve(state,'read',agent.reader,2,'retry'));assert.throws(()=>action(state,'dispatch',id));
 assert.throws(()=>action(state,'acknowledge',{proof:{...proof(id),agentId:agent.other}}));assert.throws(()=>action(state,'acknowledge',{proof:{...proof(id),taskId:'bbbbbbbbbb'}}));
 state=action(state,'acknowledge',{proof:proof(id)}).ledger;assert.equal(status(state,'read'),'running');assert.throws(()=>action(state,'settle',{proof:{...settleProof(id,'succeeded','verified_read_report'),assignmentId:hex(77)}}));
 state=action(state,'settle',{proof:settleProof(id,'succeeded','verified_read_report')}).ledger;assert.equal(status(state,'read'),'succeeded');
});

test('only a verified failed attempt permits bounded explicit retry; blocked and cancelled work never launches again',()=>{
 let state=run(fresh(),'read',agent.reader,1,'failed','verified_failed_report');assert.equal(status(state,'read'),'failed');assert.throws(()=>reserve(state,'read',agent.reader,2));
 for(let n=2;n<=3;n++){const id=identity('read',agent.reader,n);state=reserve(state,'read',agent.reader,n,'retry');state=action(state,'dispatch',id).ledger;state=action(state,'acknowledge',{proof:proof(id)}).ledger;state=action(state,'settle',{proof:settleProof(id,'failed','verified_failed_report')}).ledger;}
 assert.throws(()=>reserve(state,'read',agent.reader,4,'retry'),/retry.*limit|attempt.*limit/i);assert.equal(workflow.view(state,authority).attempts.length,3);
 let blocked=run(fresh(),'read',agent.reader,1,'blocked','verified_blocked_report');assert.equal(workflow.view(blocked,authority).activeCount,1);assert.throws(()=>reserve(blocked,'read',agent.reader,2,'retry'));
 blocked=action(blocked,'cancel',{}).ledger;assert.equal(workflow.view(blocked,authority).status,'cancelling');assert.throws(()=>reserve(blocked,'notes',agent.other,2));
 let reserved=reserve(fresh(),'read',agent.reader,1);reserved=action(reserved,'cancel',{}).ledger;assert.equal(status(reserved,'read'),'cancelled');assert.equal(workflow.view(reserved,authority).status,'cancelled');assert.throws(()=>action(reserved,'dispatch',identity('read',agent.reader,1)));
});

test('persisted ledger replay validates exact authority and detects altered events or stale assignment identity',()=>{
 const state=run(fresh(),'read',agent.reader,1);const restored=JSON.parse(JSON.stringify(state));assert.deepEqual(workflow.view(restored,authority),workflow.view(state,authority));
 const altered=structuredClone(state);altered.events[0].command.agentId=agent.other;assert.throws(()=>workflow.view(altered,authority));
 const wrongScope={...authority,scopeFingerprint:'e'.repeat(64)};assert.throws(()=>workflow.view(state,wrongScope));
 assert.throws(()=>workflow.apply(fresh(),authority,cmd(fresh(),'reserve',{stepId:'read',agentId:agent.reader,attemptId:hex(1)}),{...execContext(),executionAllowed:false}));
 assert.throws(()=>reserve(fresh(),'read',agent.reader,1,'reserve',execContext({busyAgentIds:[agent.reader]})),/busy/i);
});

test('cancelled pending dispatch can be reconciled and settled without new effects or dependent work',()=>{
 const id=identity('read',agent.reader,1);let state=reserve(fresh(),'read',agent.reader,1);state=action(state,'dispatch',id).ledger;
 state=action(state,'cancel',{}).ledger;assert.equal(workflow.view(state,authority).status,'cancelling');assert.equal(workflow.view(state,authority).activeCount,1);
 state=action(state,'uncertain',id).ledger;const ack=action(state,'acknowledge',{proof:proof(id)});assert.equal(ack.effect,null);state=ack.ledger;
 state=action(state,'settle',{proof:settleProof(id,'succeeded','verified_read_report')}).ledger;assert.equal(workflow.view(state,authority).status,'cancelled');assert.equal(workflow.view(state,authority).activeCount,0);assert.deepEqual(workflow.view(state,authority).readyStepIds,[]);
});

test('a replay after other steps advanced remains effect-free and returns the original receipt',()=>{
 let state=reserve(fresh(),'read',agent.reader,1);const dispatch=cmd(state,'dispatch',identity('read',agent.reader,1));const first=workflow.apply(state,authority,dispatch,execContext());state=first.ledger;
 state=reserve(state,'notes',agent.other,2);const replay=workflow.apply(state,authority,{...dispatch,expectedRevision:state.events.length},execContext());assert.equal(replay.effect,null);assert.deepEqual(replay.receipt,first.receipt);assert.deepEqual(replay.ledger,state);assert.equal(replay.ledger.events.length,3);
});

test('a reservation is not a permission to dispatch after the trusted current writer or agent becomes busy',()=>{
 let state=run(fresh(),'read',agent.reader,1);state=reserve(state,'edit',agent.writer,2);const id=identity('edit',agent.writer,2);
 assert.throws(()=>action(state,'dispatch',id,execContext({writerBusy:true})),/writer/i);assert.throws(()=>action(state,'dispatch',id,execContext({busyAgentIds:[agent.writer]})),/busy/i);assert.equal(status(state,'edit'),'reserved');
});

test('workflow attempt budget is global as well as per-step and never resets after verified failures',()=>{
 const readAuthority={...authority,allowedCapabilities:['read'],requiredCapabilities:['read']};
 const steps=Array.from({length:24},(_,i)=>({id:'read'+i,goal:'Read '+i,capability:'read',dependsOn:[],agentId:agent.reader}));
 const graph=plans.create({schema:1,steps},readAuthority);let state=workflow.create(graph,readAuthority),n=0;
 const call=(kind,fields,context=['reserve','retry','dispatch'].includes(kind)?execContext({limit:1}):observe)=>{const result=workflow.apply(state,readAuthority,cmd(state,kind,fields),context);state=result.ledger;return result;};
 function complete(stepId,round){const id=identity(stepId,agent.reader,++n);call(round?'retry':'reserve',{stepId,agentId:agent.reader,attemptId:id.attemptId});call('dispatch',id);const binding={...id,taskId:graph.taskId,planFingerprint:graph.fingerprint};call('acknowledge',{proof:{...binding,receiptSha256:'a'.repeat(64)}});call('settle',{proof:{...binding,outcome:'failed',evidenceKind:'verified_failed_report',reportSha256:'b'.repeat(64),evidenceSha256:'c'.repeat(64)}});}
 for(let i=0;i<21;i++)for(let round=0;round<3;round++)complete('read'+i,round);complete('read21',0);
 assert.equal(workflow.view(state,readAuthority).attempts.length,workflow.MAX_ATTEMPTS);assert.equal(workflow.view(state,readAuthority).activeCount,0);
 assert.throws(()=>call('reserve',{stepId:'read22',agentId:agent.reader,attemptId:hex(100)}),/attempt limit/i);assert.equal(workflow.view(state,readAuthority).attempts.length,64);
});

test('exhausted global attempt budget cannot advertise ready work after all current attempts settle',()=>{
 const readAuthority={...authority,allowedCapabilities:['read'],requiredCapabilities:['read']};
 const steps=Array.from({length:24},(_,i)=>({id:'read'+i,goal:'Read task '+i,capability:'read',dependsOn:[],agentId:agent.reader}));
 const graph=plans.create({schema:1,steps},readAuthority);let state=workflow.create(graph,readAuthority),n=0;
 const call=(kind,fields,context=['reserve','retry','dispatch'].includes(kind)?execContext({limit:1}):observe)=>{const result=workflow.apply(state,readAuthority,cmd(state,kind,fields),context);state=result.ledger;return result;};
 function start(stepId,round){const bound=identity(stepId,agent.reader,++n);call(round?'retry':'reserve',{stepId,agentId:agent.reader,attemptId:bound.attemptId});call('dispatch',bound);const proof={...bound,taskId:graph.taskId,planFingerprint:graph.fingerprint};call('acknowledge',{proof:{...proof,receiptSha256:'a'.repeat(64)}});return proof;}
 function settle(proof,success){call('settle',{proof:{...proof,outcome:success?'succeeded':'failed',evidenceKind:success?'verified_read_report':'verified_failed_report',reportSha256:'b'.repeat(64),evidenceSha256:'c'.repeat(64)}});}
 for(let i=0;i<21;i++)for(let round=0;round<3;round++)settle(start('read'+i,round),round===2);
 const final=start('read21',0),running=workflow.view(state,readAuthority);
 assert.equal(running.status,'in_progress');assert.equal(running.activeCount,1);
 assert.deepEqual(running.readyStepIds,[]);assert.equal(running.attemptBudget.remaining,0);
 settle(final,true);
 const saved=structuredClone(state),view=workflow.view(state,readAuthority),owner=require('../src/tasks/workflow-status.cjs').view({id:graph.taskId,state:'running',workflow:{schema:1,authority:readAuthority,ledger:state}});
 assert.equal(view.attempts.length,64);assert.equal(view.activeCount,0);assert.equal(view.status,'needs_attention');
 assert.deepEqual(view.readyStepIds,[]);assert.equal(view.steps.filter(s=>s.status==='succeeded').length,22);
 assert.equal(owner.status,'needs_attention');assert.equal(owner.requires_owner_review,true);assert.match(owner.notice,/attempt budget.*exhausted/i);
 assert.throws(()=>call('reserve',{stepId:'read22',agentId:agent.reader,attemptId:hex(100)}),/attempt limit/i);
 assert.deepEqual(state,saved);
 const earlier=state.events[0].command,replay=workflow.apply(state,readAuthority,{...earlier,expectedRevision:state.events.length},execContext({limit:1}));
 assert.equal(replay.replayed,true);assert.equal(replay.effect,null);assert.deepEqual(replay.ledger,saved);
 call('cancel',{});assert.equal(workflow.view(state,readAuthority).status,'cancelled');
});

test('all verified steps can complete using exactly the final allowed attempt',()=>{
 const readAuthority={...authority,allowedCapabilities:['read'],requiredCapabilities:['read']};
 const steps=Array.from({length:24},(_,i)=>({id:'read'+i,goal:'Read task '+i,capability:'read',dependsOn:[],agentId:agent.reader}));
 const graph=plans.create({schema:1,steps},readAuthority);let state=workflow.create(graph,readAuthority),n=0;
 const call=(kind,fields,context=['reserve','retry','dispatch'].includes(kind)?execContext({limit:1}):observe)=>{state=workflow.apply(state,readAuthority,cmd(state,kind,fields),context).ledger;};
 for(let i=0;i<24;i++)for(let round=0;round<(i<20?3:1);round++){
  const id=identity('read'+i,agent.reader,++n),binding={...id,taskId:graph.taskId,planFingerprint:graph.fingerprint},success=i>=20||round===2;
  call(round?'retry':'reserve',{stepId:id.stepId,agentId:id.agentId,attemptId:id.attemptId});call('dispatch',id);call('acknowledge',{proof:{...binding,receiptSha256:'a'.repeat(64)}});
  call('settle',{proof:{...binding,outcome:success?'succeeded':'failed',evidenceKind:success?'verified_read_report':'verified_failed_report',reportSha256:'b'.repeat(64),evidenceSha256:'c'.repeat(64)}});
 }
 const view=workflow.view(state,readAuthority);assert.equal(view.attemptBudget.remaining,0);assert.equal(view.status,'completed');assert.equal(view.steps.every(s=>s.status==='succeeded'),true);
 assert.equal(require('../src/tasks/workflow-status.cjs').view({id:graph.taskId,state:'running',workflow:{schema:1,authority:readAuthority,ledger:state}}).status,'awaiting_final_verification');
});

// Separate schema-2 fixtures: historic schema-1 DAG replay is unchanged.
const thirdReader='6666666666666666';
const parallelAuthority={...authority,members:[...authority.members,{id:thirdReader,capabilities:['read']}]};
const parallelPlan=plans.create({schema:2,executionPolicy:{mode:'parallel-read-only',maxReaders:2},steps:[
 {id:'read',goal:'Read requirements',capability:'read',dependsOn:[],agentId:agent.reader},
 {id:'notes',goal:'Inspect supporting documentation',capability:'read',dependsOn:[],agentId:agent.other},
 {id:'extra',goal:'Inspect additional reference',capability:'read',dependsOn:[],agentId:thirdReader},
 {id:'edit',goal:'Implement approved changes',capability:'edit',dependsOn:['read'],agentId:agent.writer},
 {id:'check',goal:'Run approved checks',capability:'test',dependsOn:['edit'],agentId:agent.qa}
]},parallelAuthority);
const pFresh=()=>workflow.create(parallelPlan,parallelAuthority);
const pAction=(state,kind,fields,context=['reserve','retry','dispatch'].includes(kind)?execContext({limit:8}):observe)=>workflow.apply(state,parallelAuthority,cmd(state,kind,fields),context);
const pReserve=(state,id,agentId,n,context=execContext({limit:8}))=>pAction(state,'reserve',{stepId:id,agentId,attemptId:hex(n)},context).ledger;
const pView=state=>workflow.view(state,parallelAuthority);
function pAck(state,id){return pAction(state,'acknowledge',{proof:{...proof(id),planFingerprint:parallelPlan.fingerprint}}).ledger;}
function pSettle(state,id,outcome='succeeded',kind='verified_read_report'){return pAction(state,'settle',{proof:{...settleProof(id,outcome,kind),planFingerprint:parallelPlan.fingerprint}}).ledger;}

const pReleaseProof=id=>({...id,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,reportSha256:'c'.repeat(64),releaseReceiptSha256:id.attemptId.padStart(64,'0')});
const pRelease=(state,id)=>pAction(state,'reader_release',{proof:pReleaseProof(id)}).ledger;

test('reviewed parallel policy admits two distinct reads, forbids third and serializes edits and checks',()=>{
 let state=pFresh();
 const read=identity('read',agent.reader,101),notes=identity('notes',agent.other,102),edit=identity('edit',agent.writer,103),extra=identity('extra',thirdReader,104),check=identity('check',agent.qa,105);
 state=pReserve(state,'read',agent.reader,101);state=pReserve(state,'notes',agent.other,102);
 assert.equal(pView(state).activeCount,2);assert.deepEqual(pView(state).readyStepIds,[]);
 assert.throws(()=>pReserve(state,'extra',thirdReader,104),/parallel.*capacity|reader.*limit/i);
 state=pAction(state,'dispatch',read).ledger;
 state=pAction(state,'transport_accept',{proof:{...read,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,transportReceiptSha256:'e'.repeat(64)}}).ledger;
 state=pAction(state,'native_start',{proof:{...read,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,turnId:'reader-first-turn',startedAt:now,startReceiptSha256:'8'.repeat(64)}}).ledger;
 state=pAction(state,'dispatch',notes).ledger;
 state=pAck(state,notes);state=pAck(state,read);
 // Either native final may settle first; the writer still waits for every active reader.
 state=pSettle(state,read);assert.deepEqual(pView(state).readyStepIds,[]);state=pRelease(state,read);assert.deepEqual(pView(state).readyStepIds,['extra']);
 assert.throws(()=>pReserve(state,'edit',agent.writer,103),/parallel|overlap|read/i);
 state=pSettle(state,notes);state=pRelease(state,notes);
 state=pReserve(state,'edit',agent.writer,103);assert.deepEqual(pView(state).readyStepIds,[]);
 assert.throws(()=>pReserve(state,'extra',thirdReader,104),/parallel|overlap|read/i);
 state=pAction(state,'dispatch',edit).ledger;
 assert.throws(()=>pAction(state,'transport_accept',{proof:{...edit,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,transportReceiptSha256:'d'.repeat(64)}}),/read-only/i);
 state=pAck(state,edit);state=pSettle(state,edit,'succeeded','verified_edit_checkpoint');
 state=pReserve(state,'extra',thirdReader,104);
 assert.throws(()=>pReserve(state,'check',agent.qa,105),/parallel|overlap|read/i);
 state=pAction(state,'dispatch',extra).ledger;state=pAck(state,extra);state=pSettle(state,extra);state=pRelease(state,extra);
 state=pReserve(state,'check',agent.qa,105);state=pAction(state,'dispatch',check).ledger;state=pAck(state,check);state=pSettle(state,check,'succeeded','verified_test_pass');
 assert.equal(pView(state).status,'completed');assert.equal(pView(state).activeCount,0);
 assert.deepEqual(pView(JSON.parse(JSON.stringify(state))),pView(state));
});

test('reviewed parallel policy respects fresh global capacity and writer occupancy before reserving or dispatching',()=>{
 let state=pFresh();const read=identity('read',agent.reader,201),notes=identity('notes',agent.other,202);
 assert.throws(()=>pReserve(state,'read',agent.reader,201,execContext({writerBusy:true})),/writer/i);
 state=pReserve(state,'read',agent.reader,201,execContext({limit:2}));
 assert.throws(()=>pReserve(state,'notes',agent.other,202,execContext({limit:1})),/capacity/i);
 state=pReserve(state,'notes',agent.other,202,execContext({limit:2}));
 assert.throws(()=>pAction(state,'dispatch',read,execContext({limit:1})),/capacity/i);
 assert.throws(()=>pAction(state,'dispatch',notes,execContext({limit:2,externalActive:1})),/capacity/i);
 assert.throws(()=>pAction(state,'dispatch',read,execContext({writerBusy:true})),/writer/i);
 assert.throws(()=>pAction(state,'dispatch',read,execContext({busyAgentIds:[agent.reader]})),/busy/i);
 assert.equal(pView(state).attempts.every(a=>a.status==='reserved'),true);
 const command=cmd(state,'dispatch',read),first=workflow.apply(state,parallelAuthority,command,execContext({limit:2}));
 assert.equal(first.effect.kind,'native_dispatch_pending');
 const replay=workflow.apply(first.ledger,parallelAuthority,command,execContext({limit:1,writerBusy:true}));
 assert.equal(replay.replayed,true);assert.equal(replay.effect,null);
 assert.deepEqual(replay.receipt,first.receipt);
});

test('reviewed parallel policy preserves uncertain or blocked reader occupancy and cannot dispatch another reserved read',()=>{
 let state=pFresh();const read=identity('read',agent.reader,301),notes=identity('notes',agent.other,302);
 state=pReserve(state,'read',agent.reader,301);state=pReserve(state,'notes',agent.other,302);
 state=pAction(state,'dispatch',read).ledger;state=pAction(state,'uncertain',read).ledger;assert.deepEqual(pView(state).readyStepIds,[]);
 assert.throws(()=>pAction(state,'dispatch',notes),/uncertain|owner review/i);
 assert.throws(()=>pReserve(state,'extra',thirdReader,303),/uncertain|owner review/i);
 assert.equal(pView(state).activeCount,2);
 state=pAck(state,read);state=pSettle(state,read,'blocked','verified_blocked_report');
 assert.throws(()=>pAction(state,'dispatch',notes),/blocked|owner review/i);
 state=pAction(state,'cancel').ledger;
 assert.equal(pView(state).status,'cancelling');
 assert.equal(pView(state).attempts.find(a=>a.stepId==='notes').status,'cancelled');
 assert.equal(pView(state).attempts.find(a=>a.stepId==='read').status,'blocked');
 assert.equal(pView(state).activeCount,1);
 assert.throws(()=>pReserve(state,'extra',thirdReader,303),/cancelled/i);
});

test('reviewed parallel policy cannot use a specialist twice for distinct reads even with spare slots',()=>{
 const duplicatePlan=plans.create({schema:2,executionPolicy:{mode:'parallel-read-only',maxReaders:2},steps:parallelPlan.steps.map(s=>({id:s.id,goal:s.goal,capability:s.capability,dependsOn:s.dependsOn,agentId:s.id==='notes'?agent.reader:s.agentId}))},parallelAuthority);
 let state=workflow.create(duplicatePlan,parallelAuthority);
 state=workflow.apply(state,parallelAuthority,cmd(state,'reserve',{stepId:'read',agentId:agent.reader,attemptId:hex(401)}),execContext({limit:8})).ledger;
 assert.throws(()=>workflow.apply(state,parallelAuthority,cmd(state,'reserve',{stepId:'notes',agentId:agent.reader,attemptId:hex(402)}),execContext({limit:8})),/already owns/i);
});

test('schema-2 transport receipt is separate from native final and gates the next dispatch',()=>{
 let state=pFresh();const read=identity('read',agent.reader,501),notes=identity('notes',agent.other,502);
 state=pReserve(state,'read',agent.reader,501);state=pReserve(state,'notes',agent.other,502);
 state=pAction(state,'dispatch',read).ledger;
 assert.throws(()=>pAction(state,'dispatch',notes),/transport.*pending|receipt.*pending/i);
 const receipt={...read,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,transportReceiptSha256:'d'.repeat(64)};
 const foreign={...receipt,assignmentId:hex(99)};
 assert.throws(()=>pAction(state,'transport_accept',{proof:foreign}),/identity|assignment/i);
 assert.throws(()=>pAction(state,'transport_accept',{proof:{...proof(read),planFingerprint:parallelPlan.fingerprint}}),/transport.*receipt|evidence/i);
 const accept=cmd(state,'transport_accept',{proof:receipt}),accepted=workflow.apply(state,parallelAuthority,accept,observe);state=accepted.ledger;
 assert.equal(accepted.effect,null);assert.equal(accepted.receipt.status,'transport_accepted');assert.equal(pView(state).activeCount,2);
 const replay=workflow.apply(state,parallelAuthority,accept,observe);assert.equal(replay.replayed,true);assert.equal(replay.effect,null);
 assert.throws(()=>pSettle(state,read),/acknowledgement/i);
 assert.throws(()=>pAction(state,'transport_accept',{proof:receipt}),/pending/i);
 // Herdr accepted writes, not proof that the specific native turn started.
 assert.throws(()=>pAction(state,'dispatch',notes),/native.*start|turn.*proof/i);
 const startProof={...read,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,turnId:'reader-native-turn',startedAt:now,startReceiptSha256:'9'.repeat(64)};
 assert.throws(()=>pAction(state,'native_start',{proof:{...startProof,assignmentId:hex(90)}}),/assignment|identity/i);
 assert.throws(()=>pAction(state,'native_start',{proof:{...startProof,startedAt:'2026-12-31T06:19:59.999Z'}}),/time|start/i);
 const startCommand=cmd(state,'native_start',{proof:startProof}),started=workflow.apply(state,parallelAuthority,startCommand,observe);state=started.ledger;
 assert.equal(started.effect,null);assert.equal(pView(state).activeCount,2);
 const repeated=workflow.apply(state,parallelAuthority,startCommand,observe);assert.equal(repeated.replayed,true);assert.equal(repeated.effect,null);
 assert.throws(()=>pAction(state,'native_start',{proof:startProof}),/start.*pending|already/i);
 state=pAction(state,'dispatch',notes).ledger;
 const final=proof(read);state=pAck(state,read);state=pSettle(state,read);
 assert.equal(pView(state).attempts.find(a=>a.stepId==='read').transportReceiptSha256,receipt.transportReceiptSha256);
 assert.equal(pView(state).attempts.find(a=>a.stepId==='read').acknowledgementSha256,final.receiptSha256);
 assert.equal(pView(state).status,'in_progress');
});

test('schema-2 accepted transport can become uncertain without resending, and legacy cannot acquire a transport receipt',()=>{
 let state=pFresh();const read=identity('read',agent.reader,601),notes=identity('notes',agent.other,602);
 state=pReserve(state,'read',agent.reader,601);state=pReserve(state,'notes',agent.other,602);state=pAction(state,'dispatch',read).ledger;
 state=pAction(state,'transport_accept',{proof:{...read,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,transportReceiptSha256:'d'.repeat(64)}}).ledger;
 state=pAction(state,'uncertain',read).ledger;
 assert.equal(pView(state).attempts.find(a=>a.stepId==='read').status,'uncertain');
 assert.throws(()=>pAction(state,'dispatch',notes),/uncertain/i);
 assert.throws(()=>pAction(state,'dispatch',read),/new exact reservation/i);
 state=pAction(state,'cancel').ledger;assert.equal(pView(state).activeCount,1);
 const old=identity('read',agent.reader,603);let legacy=reserve(fresh(),'read',agent.reader,603);legacy=action(legacy,'dispatch',old).ledger;
 assert.throws(()=>action(legacy,'transport_accept',{proof:{...old,taskId:plan.taskId,planFingerprint:plan.fingerprint,transportReceiptSha256:'d'.repeat(64)}}),/policy|schema/i);
 assert.throws(()=>action(legacy,'native_start',{proof:{...old,taskId:plan.taskId,planFingerprint:plan.fingerprint,turnId:'foreign',startedAt:now,startReceiptSha256:'f'.repeat(64)}}),/policy|schema/i);
});

test('settled parallel readers retain capacity until exact release, and no writer begins the next epoch early',()=>{
 let state=pFresh();const read=identity('read',agent.reader,701),notes=identity('notes',agent.other,702);
 state=pReserve(state,'read',agent.reader,701);state=pReserve(state,'notes',agent.other,702);
 state=pAction(state,'dispatch',read).ledger;state=pAck(state,read);state=pAction(state,'dispatch',notes).ledger;state=pAck(state,notes);
 state=pSettle(state,read);state=pSettle(state,notes);
 assert.equal(pView(state).activeCount,2);assert.deepEqual(pView(state).readyStepIds,[]);
 assert.throws(()=>pReserve(state,'edit',agent.writer,703),/parallel|release|overlap/i);
 const releaseProof=id=>({...id,taskId:parallelPlan.taskId,planFingerprint:parallelPlan.fingerprint,reportSha256:'c'.repeat(64),releaseReceiptSha256:(id.agentId===agent.reader?'a':'f').repeat(64)});
 const command=cmd(state,'reader_release',{proof:releaseProof(read)}),first=workflow.apply(state,parallelAuthority,command,observe);state=first.ledger;
 assert.equal(first.effect,null);assert.equal(pView(state).activeCount,1);
 assert.throws(()=>pReserve(state,'edit',agent.writer,703),/parallel|release|overlap/i);
 const replay=workflow.apply(state,parallelAuthority,command,observe);assert.equal(replay.replayed,true);assert.equal(replay.effect,null);assert.equal(pView(replay.ledger).activeCount,1);
 assert.throws(()=>pAction(state,'reader_release',{proof:{...releaseProof(notes),reportSha256:'d'.repeat(64)}}),/report|release/i);
 assert.throws(()=>pAction(state,'reader_release',{proof:releaseProof(read)}),/release|settled/i);
 state=pAction(state,'reader_release',{proof:releaseProof(notes)}).ledger;assert.equal(pView(state).activeCount,0);
 state=pReserve(state,'edit',agent.writer,703);assert.equal(pView(state).attempts.find(a=>a.stepId==='edit').status,'reserved');
 assert.deepEqual(pView(JSON.parse(JSON.stringify(state))),pView(state));
});

test('schema-2 failed reader retry retains resource until exact release, duplicate receipt cannot release a different reader, and schema-1 rejects release',()=>{
 let state=pFresh();const read=identity('read',agent.reader,801),notes=identity('notes',agent.other,802);
 state=pReserve(state,'read',agent.reader,801);state=pAction(state,'dispatch',read).ledger;state=pAck(state,read);state=pSettle(state,read,'failed','verified_failed_report');
 assert.equal(pView(state).activeCount,1);
 assert.throws(()=>pAction(state,'retry',{stepId:'read',agentId:agent.reader,attemptId:hex(803)}),/release/i);
 state=pRelease(state,read);assert.equal(pView(state).activeCount,0);
 state=pAction(state,'retry',{stepId:'read',agentId:agent.reader,attemptId:hex(803)}).ledger;
 state=pReserve(state,'notes',agent.other,802);state=pAction(state,'dispatch',notes).ledger;state=pAck(state,notes);state=pSettle(state,notes);
 assert.throws(()=>pAction(state,'reader_release',{proof:{...pReleaseProof(notes),releaseReceiptSha256:pReleaseProof(read).releaseReceiptSha256}}),/release/i);
 state=pRelease(state,notes);assert.equal(pView(state).activeCount,1);
 let legacy=run(fresh(),'read',agent.reader,804);const legacyRead=identity('read',agent.reader,804);
 assert.throws(()=>action(legacy,'reader_release',{proof:{...pReleaseProof(legacyRead),planFingerprint:plan.fingerprint}}),/schema-2|policy/i);
});
