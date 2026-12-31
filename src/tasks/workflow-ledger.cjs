'use strict';
// Pure, bounded step event ledger. Only a trusted adapter may supply capacity,
// execution authorization and native evidence. Persist before issuing effects.
const {createHash}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const plans=require('./workflow-plan.cjs');
const SCHEMA=1,MAX_ATTEMPTS=64,MAX_STEP_ATTEMPTS=3,MAX_EVENTS=384,PARALLEL_MAX_EVENTS=576;
const ACTIVE=new Set(['reserved','dispatch_pending','transport_accepted','running','uncertain','blocked']);
const EXEC=new Set(['reserve','retry','dispatch']);
const hex=(value,n)=>typeof value==='string'&&value.length===n&&/^[a-f0-9]+$/.test(value);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=message=>{throw Error(message);};
const plain=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const exact=(value,keys)=>plain(value)&&Reflect.ownKeys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const stepId=value=>typeof value==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(value);
const requestId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{8,64}$/.test(value);
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const integer=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;
const identityKeys=['stepId','agentId','attemptId','assignmentId'];
const proofKeys=[...identityKeys,'taskId','planFingerprint'];

function identity(value,assignment=true){
 if(!stepId(value.stepId)||!hex(value.agentId,16)||!hex(value.attemptId,24)||assignment&&!hex(value.assignmentId,24))fail('Invalid workflow step attempt identity');
 return {stepId:value.stepId,agentId:value.agentId,attemptId:value.attemptId,...(assignment?{assignmentId:value.assignmentId}:{})};
}
function normalizeProof(value,settlement){
 const extra=settlement?['outcome','evidenceKind','reportSha256','evidenceSha256']:['receiptSha256'];
 if(!exact(value,[...proofKeys,...extra])||!hex(value.taskId,10)||!hex(value.planFingerprint,64))fail('Invalid workflow evidence identity');
 const bound={...identity(value),taskId:value.taskId,planFingerprint:value.planFingerprint};
 if(!settlement){if(!hex(value.receiptSha256,64))fail('Invalid native acknowledgement receipt');return {...bound,receiptSha256:value.receiptSha256};}
 if(!['succeeded','failed','blocked'].includes(value.outcome)||typeof value.evidenceKind!=='string'||!hex(value.reportSha256,64)||!hex(value.evidenceSha256,64))fail('Invalid verified workflow report receipt');
 return {...bound,outcome:value.outcome,evidenceKind:value.evidenceKind,reportSha256:value.reportSha256,evidenceSha256:value.evidenceSha256};
}
function normalizeTransportProof(value){
 if(!exact(value,[...proofKeys,'transportReceiptSha256'])||!hex(value.taskId,10)||!hex(value.planFingerprint,64)||!hex(value.transportReceiptSha256,64))fail('Invalid workflow transport receipt');
 return {...identity(value),taskId:value.taskId,planFingerprint:value.planFingerprint,transportReceiptSha256:value.transportReceiptSha256};
}
function normalizeReleaseProof(value){
 if(!exact(value,[...proofKeys,'reportSha256','releaseReceiptSha256'])||!hex(value.taskId,10)||!hex(value.planFingerprint,64)||!hex(value.reportSha256,64)||!hex(value.releaseReceiptSha256,64))fail('Invalid workflow reader release receipt');
 return {...identity(value),taskId:value.taskId,planFingerprint:value.planFingerprint,reportSha256:value.reportSha256,releaseReceiptSha256:value.releaseReceiptSha256};
}
function normalizeStartProof(value){
 if(!exact(value,[...proofKeys,'turnId','startedAt','startReceiptSha256'])||!hex(value.taskId,10)||!hex(value.planFingerprint,64)||typeof value.turnId!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(value.turnId)||!timestamp(value.startedAt)||!hex(value.startReceiptSha256,64))fail('Invalid workflow native start proof');
 return {...identity(value),taskId:value.taskId,planFingerprint:value.planFingerprint,turnId:value.turnId,startedAt:value.startedAt,startReceiptSha256:value.startReceiptSha256};
}
function normalizeCommand(input,withRevision=false){
 if(!plain(input)||!requestId(input.requestId))fail('Invalid workflow request identity');
 const kind=input.kind,base=['requestId','kind',...(withRevision?['expectedRevision']:[])];
 let fields;
 if(kind==='reserve'||kind==='retry')fields=identityKeys.slice(0,3);
 else if(kind==='dispatch'||kind==='uncertain')fields=identityKeys;
 else if(kind==='acknowledge'||kind==='settle'||kind==='transport_accept'||kind==='reader_release'||kind==='native_start')fields=['proof'];
 else if(kind==='cancel')fields=[];
 else fail('Unknown workflow command');
 if(!exact(input,[...base,...fields])||withRevision&&!integer(input.expectedRevision,0,PARALLEL_MAX_EVENTS))fail('Malformed workflow command or revision');
 const command={requestId:input.requestId,kind};
 if(fields[0]==='stepId')return {...command,...identity(input,fields.length===4)};
 if(fields[0]==='proof')return {...command,proof:kind==='transport_accept'?normalizeTransportProof(input.proof):kind==='reader_release'?normalizeReleaseProof(input.proof):kind==='native_start'?normalizeStartProof(input.proof):normalizeProof(input.proof,kind==='settle')};
 return command;
}
function normalizeContext(kind,context){
 if(!timestamp(context?.now))fail('Invalid trusted workflow clock');
 if(!EXEC.has(kind)){if(!exact(context,['now']))fail('Unexpected workflow observation context');return {now:context.now};}
 const c=context.capacity;
 if(!exact(context,['now','executionAllowed','capacity'])||context.executionAllowed!==true||!exact(c,['limit','externalActive','busyAgentIds','writerBusy'])||!integer(c.limit,1,8)||!integer(c.externalActive,0,64)||typeof c.writerBusy!=='boolean'||!Array.isArray(c.busyAgentIds)||c.busyAgentIds.length>64||[...c.busyAgentIds].some(id=>!hex(id,16))||new Set(c.busyAgentIds).size!==c.busyAgentIds.length)fail('Workflow execution or capacity is not authorized');
 return {now:context.now,executionAllowed:true,capacity:{limit:c.limit,externalActive:c.externalActive,busyAgentIds:[...c.busyAgentIds].sort(),writerBusy:c.writerBusy}};
}
function projection(plan){return {plan,steps:new Map(plan.steps.map(step=>[step.id,step])),latest:new Map(),attempts:new Map(),assignments:new Set(),requests:new Map(),cancelledAt:null};}
function readReleasePending(p,a){return !!p.plan.executionPolicy&&p.steps.get(a.stepId)?.capability==='read'&&!!a.assignmentId&&['succeeded','failed'].includes(a.status)&&!a.releaseReceiptSha256;}
function active(p){return [...p.attempts.values()].filter(a=>ACTIVE.has(a.status)||readReleasePending(p,a));}
function satisfied(p,step){return step.dependsOn.every(id=>p.latest.get(id)?.status==='succeeded');}
function bound(p,id,assignment=true){
 const attempt=p.latest.get(id.stepId);
 if(!attempt||attempt.attemptId!==id.attemptId||attempt.agentId!==id.agentId||assignment&&attempt.assignmentId!==id.assignmentId)fail('Workflow step is not the current exact assignment attempt');
 return attempt;
}
function approvedProof(p,proof){
 if(proof.taskId!==p.plan.taskId||proof.planFingerprint!==p.plan.fingerprint)fail('Workflow evidence belongs to another task or plan');return bound(p,proof);
}
function checkExternal(p,step,agent,c){
 if(c.busyAgentIds.includes(agent))fail('Workflow specialist is busy outside this attempt');
 if(['edit','test'].includes(step.capability)&&c.writerBusy)fail('Shared-checkout writer is not verified idle');
 if(step.capability==='edit'&&active(p).some(a=>a.stepId!==step.id&&p.steps.get(a.stepId).capability==='edit'))fail('Another workflow writer is active');
}
function parallelBlock(p,step,others){
 const policy=p.plan.executionPolicy;if(!policy)return null;
 if(others.some(a=>['uncertain','blocked'].includes(a.status)))return 'Parallel workflow has an uncertain or blocked attempt; owner review required';
 if(others.length&&(step.capability!=='read'||others.some(a=>p.steps.get(a.stepId).capability!=='read')))return 'Parallel workflow overlap permits only independent read-only steps';
 if(others.length+1>policy.maxReaders)return 'Parallel workflow reader limit reached';
 return null;
}
function checkParallel(p,step,c,attemptId=null){
 // Only the exact reviewed schema-2 plan enters this policy. Old stored
 // schema-1 events must replay with their original transition semantics.
 if(!p.plan.executionPolicy)return;
 const others=active(p).filter(a=>a.attemptId!==attemptId);
 const blocked=parallelBlock(p,step,others);if(blocked)fail(blocked);
 if(attemptId!==null&&others.some(a=>a.status==='dispatch_pending'))fail('Parallel workflow transport receipt pending; do not dispatch another step');
 if(attemptId!==null&&others.some(a=>a.status==='transport_accepted'&&!a.startReceiptSha256))fail('Parallel workflow native start proof pending; do not dispatch another step');
 if(c.writerBusy)fail('Shared-checkout writer is not verified idle');
 if(others.length+1+c.externalActive>c.limit)fail('Workflow specialist capacity exhausted');
}
function outcome(p){
 const current=p.plan.steps.map(step=>p.latest.get(step.id));
 if(p.cancelledAt)return active(p).length?'cancelling':'cancelled';
 if(current.every(a=>a?.status==='succeeded'))return active(p).length?'in_progress':'completed';
 if(current.some(a=>['failed','blocked','uncertain'].includes(a?.status)))return 'needs_attention';
 return active(p).length?'in_progress':p.attempts.size>=MAX_ATTEMPTS?'needs_attention':'ready';
}
function transition(p,command,context){
 const {kind}=command,at=context.now;
 if(kind==='cancel'){
  if(p.cancelledAt||outcome(p)==='completed')fail('Workflow cannot be cancelled again or after completion');
  p.cancelledAt=at;
  // A reserved unsent attempt has no workflow dispatch; native resource
  // ownership is still tracked separately by the existing lifecycle layer.
  for(const a of active(p))if(a.status==='reserved'){a.status='cancelled';a.settledAt=at;}
  return {status:outcome(p)};
 }
 if(kind==='reserve'||kind==='retry'){
  if(p.cancelledAt)fail('Workflow was cancelled');
  const step=p.steps.get(command.stepId);if(!step)fail('Unknown workflow step');
  const previous=p.latest.get(step.id);
  if(kind==='reserve'?!!previous:previous?.status!=='failed')fail('Workflow retry requires a current verified failed attempt; do not replay');
  if(!satisfied(p,step))fail('Workflow step dependencies are not verified complete');
  if(previous&&readReleasePending(p,previous))fail('Prior reader release must be verified before retry');
  if(!step.candidateAgentIds.includes(command.agentId))fail('Specialist is not eligible for the approved workflow step');
  if(p.attempts.has(command.attemptId))fail('Workflow attempt identity already exists');
  if(p.attempts.size>=MAX_ATTEMPTS||[...p.attempts.values()].filter(a=>a.stepId===step.id).length>=MAX_STEP_ATTEMPTS)fail('Workflow retry attempt limit reached');
  const c=context.capacity,current=active(p);
  if(current.length+c.externalActive>=c.limit)fail('Workflow specialist capacity exhausted');
  if(current.some(a=>a.agentId===command.agentId))fail('Workflow specialist already owns an active attempt');
  checkExternal(p,step,command.agentId,c);checkParallel(p,step,c);
  const a={stepId:step.id,agentId:command.agentId,attemptId:command.attemptId,assignmentId:null,previousAttemptId:previous?.attemptId||null,status:'reserved',createdAt:at};
  p.attempts.set(a.attemptId,a);p.latest.set(step.id,a);return a;
 }
 if(kind==='dispatch'){
  if(p.cancelledAt)fail('Workflow was cancelled');
  const a=bound(p,command,false);
  if(a.status!=='reserved'||p.assignments.has(command.assignmentId))fail('Workflow dispatch is not a new exact reservation');
  checkExternal(p,p.steps.get(a.stepId),a.agentId,context.capacity);checkParallel(p,p.steps.get(a.stepId),context.capacity,a.attemptId);
  a.assignmentId=command.assignmentId;a.status='dispatch_pending';a.dispatchedAt=at;p.assignments.add(a.assignmentId);return a;
 }
 if(kind==='reader_release'){
  if(!p.plan.executionPolicy)fail('Reader release requires the reviewed schema-2 workflow policy');
  const proof=command.proof,a=approvedProof(p,proof);
  if(!readReleasePending(p,a)||a.reportSha256!==proof.reportSha256||[...p.attempts.values()].some(x=>x.releaseReceiptSha256===proof.releaseReceiptSha256))fail('Reader release requires the exact unsettled resource and verified report receipt');
  a.releaseReceiptSha256=proof.releaseReceiptSha256;a.releasedAt=at;return {...a,status:'released'};
 }
 if(kind==='transport_accept'){
  if(!p.plan.executionPolicy)fail('Transport receipt requires the reviewed schema-2 workflow policy');
  const proof=command.proof,a=approvedProof(p,proof);
  if(a.status!=='dispatch_pending'||p.steps.get(a.stepId).capability!=='read')fail('Transport receipt requires the exact pending read-only dispatch');
  // Transport acceptance is not final/native assignment acknowledgement and
  // never satisfies a predecessor or permits settlement.
  a.transportReceiptSha256=proof.transportReceiptSha256;a.status='transport_accepted';a.transportAcceptedAt=at;return a;
 }
 if(kind==='native_start'){
  if(!p.plan.executionPolicy)fail('Native start proof requires the reviewed schema-2 workflow policy');
  const proof=command.proof,a=approvedProof(p,proof);
  if(a.status!=='transport_accepted'||a.startReceiptSha256||p.steps.get(a.stepId).capability!=='read')fail('Native start proof requires an exact pending turn, not an already observed one');
  if(Date.parse(proof.startedAt)<Date.parse(a.dispatchedAt)||Date.parse(proof.startedAt)>Date.parse(at)||[...p.attempts.values()].some(x=>x.startReceiptSha256===proof.startReceiptSha256||x.nativeTurnId===proof.turnId))fail('Native start proof time or identity changed');
  a.startReceiptSha256=proof.startReceiptSha256;a.nativeTurnId=proof.turnId;a.nativeStartedAt=proof.startedAt;return {...a,status:'native_started'};
 }
 if(kind==='uncertain'){
  const a=bound(p,command);if(a.status!=='dispatch_pending'&&!(p.plan.executionPolicy&&a.status==='transport_accepted'))fail('Only a pending or transport-accepted workflow dispatch may become uncertain');a.status='uncertain';a.uncertainAt=at;return a;
 }
 if(kind==='acknowledge'){
  const proof=command.proof,a=approvedProof(p,proof);
  if(!['dispatch_pending','uncertain','transport_accepted'].includes(a.status))fail('No pending or uncertain native workflow dispatch to acknowledge');
  a.acknowledgementSha256=proof.receiptSha256;a.status='running';a.acknowledgedAt=at;return a;
 }
 const proof=command.proof,a=approvedProof(p,proof),cap=p.steps.get(a.stepId).capability;
 if(a.status!=='running')fail('Workflow settlement requires a verified current native acknowledgement');
 const expected=proof.outcome==='succeeded'?{read:'verified_read_report',edit:'verified_edit_checkpoint',test:'verified_test_pass'}[cap]:proof.outcome==='blocked'?'verified_blocked_report':cap==='test'?'verified_test_failure':'verified_failed_report';
 if(proof.evidenceKind!==expected)fail('Workflow evidence kind does not satisfy the step outcome');
 a.status=proof.outcome;a.reportSha256=proof.reportSha256;a.evidenceSha256=proof.evidenceSha256;a.evidenceKind=proof.evidenceKind;a.settledAt=at;return a;
}
function receipt(event,result){return {requestId:event.command.requestId,revision:event.revision,kind:event.command.kind,...(result.stepId?{stepId:result.stepId,attemptId:result.attemptId,agentId:result.agentId,assignmentId:result.assignmentId}:{}),status:result.status,eventFingerprint:event.fingerprint};}
function replay(ledger,authority){
 if(!exact(ledger,['schema','plan','events'])||ledger.schema!==SCHEMA||!Array.isArray(ledger.events)||ledger.events.length>(ledger.plan?.schema===2?PARALLEL_MAX_EVENTS:MAX_EVENTS))fail('Invalid stored workflow ledger');
 const plan=plans.assertCurrent(ledger.plan,authority),p=projection(plan);let previous=plan.fingerprint;
 for(const event of ledger.events){
  if(!exact(event,['revision','previousFingerprint','command','context','fingerprint'])||event.revision!==p.requests.size+1||event.previousFingerprint!==previous||!hex(event.fingerprint,64))fail('Workflow event history is invalid');
  const command=normalizeCommand(event.command),context=normalizeContext(command.kind,event.context);
  if(!isDeepStrictEqual(command,event.command)||!isDeepStrictEqual(context,event.context)||p.requests.has(command.requestId)||digest({revision:event.revision,previousFingerprint:previous,command,context})!==event.fingerprint)fail('Workflow event fingerprint or request history changed');
  const result=transition(p,command,context);p.requests.set(command.requestId,{command,receipt:receipt(event,result)});previous=event.fingerprint;
 }
 return p;
}
function create(plan,authority){return {schema:SCHEMA,plan:plans.assertCurrent(plan,authority),events:[]};}
function apply(ledger,authority,input,trustedContext){
 const p=replay(ledger,authority),command=normalizeCommand(input,true),seen=p.requests.get(command.requestId);
 if(seen){if(!isDeepStrictEqual(seen.command,command))fail('Workflow request ID reused with changed payload');return {ledger,receipt:seen.receipt,replayed:true,effect:null};}
 if(input.expectedRevision!==ledger.events.length)fail('Workflow revision changed; inspect current state');
 if(ledger.events.length>=(p.plan.executionPolicy?PARALLEL_MAX_EVENTS:MAX_EVENTS))fail('Workflow event history limit reached; owner review required');
 const context=normalizeContext(command.kind,trustedContext),previousFingerprint=ledger.events.at(-1)?.fingerprint||p.plan.fingerprint;
 const result=transition(p,command,context),body={revision:ledger.events.length+1,previousFingerprint,command,context},event={...body,fingerprint:digest(body)};
 const next={schema:SCHEMA,plan:p.plan,events:[...ledger.events,event]};
 // The caller must durably commit next before acting; a replay never emits an effect.
 const effect=command.kind==='dispatch'?{kind:'native_dispatch_pending',taskId:p.plan.taskId,planFingerprint:p.plan.fingerprint,...identity(command)}:null;
 return {ledger:next,receipt:receipt(event,result),replayed:false,effect};
}
function view(ledger,authority){
 const p=replay(ledger,authority),steps=p.plan.steps.map(step=>{
  const a=p.latest.get(step.id);
  return {id:step.id,capability:step.capability,dependsOn:[...step.dependsOn],candidateAgentIds:[...step.candidateAgentIds],status:a?.status||(p.cancelledAt?'cancelled':satisfied(p,step)?'ready':'waiting'),attemptId:a?.attemptId||null,agentId:a?.agentId||null};
 });
 const attemptBudget={used:p.attempts.size,maximum:MAX_ATTEMPTS,remaining:MAX_ATTEMPTS-p.attempts.size};
 const occupied=active(p);
 // Ready IDs describe local schedulability, never a fresh global capacity
 // guarantee. Preserve legacy graph-only readiness for schema 1.
 const ready=step=>step.status==='ready'&&(!p.plan.executionPolicy||!parallelBlock(p,step,occupied)&&step.candidateAgentIds.some(id=>!occupied.some(a=>a.agentId===id)));
 return {revision:ledger.events.length,status:outcome(p),activeCount:occupied.length,attemptBudget,readyStepIds:attemptBudget.remaining?steps.filter(ready).map(step=>step.id):[],steps,attempts:[...p.attempts.values()].map(a=>({...a}))};
}
function activeReservations(ledger,authority){
 const p=replay(ledger,authority);
 return active(p).map(a=>({agentId:a.agentId,attemptId:a.attemptId,status:readReleasePending(p,a)?'release_pending':a.status}));
}
module.exports={create,apply,view,activeReservations,MAX_ATTEMPTS,MAX_STEP_ATTEMPTS,MAX_EVENTS};
