'use strict';
// Offline-only reviewed parallel-read transaction. The embedding native
// route still refuses schema-2; this module does not request or prompt a worker.
// Its caller must hold the state lock before passing the current registry.
const {isDeepStrictEqual}=require('node:util'),{createHash}=require('node:crypto');
const authority=require('./workflow-authority.cjs'),ledger=require('./workflow-ledger.cjs'),receipts=require('./workflow-receipts.cjs'),scope=require('./task-scope.cjs'),workerProof=require('./workflow-native-worker.cjs');
const {context:capacityContext}=require('./workflow-parallel-capacity.cjs'),{observe}=require('./workflow-checkpoint.cjs'),directory=require('./directory-checkpoint.cjs');
const {workerBindingDigest}=require('../lifecycle/resource-reader-exit.cjs');
const {parallelRead}=require('../assignments/worker-turn-instruction.cjs');
const A=require('../assignments/assignment-evidence.cjs'),T=require('../assignments/assignment-attempts.cjs'),grant=require('../assignments/workflow-parallel-grant.cjs'),{samePath}=require('../path-comparison.cjs');
const fail=msg=>{throw Error(msg);};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const text=v=>typeof v==='string'&&v.length>0;
function pendingRoles(task,role){return Object.keys(task.assignmentIds||{}).filter(r=>r!==role&&(!['idle','done'].includes(task.delegations?.[r])||!task.reportsRead?.[r]||task.assignmentResults?.[r]?.assignmentId!==task.assignmentIds?.[r]));}
// The exact in-process return value cannot be reconstructed after a crash.
// This offline gate neither sends input nor replays a recovered dispatch.
const pendingEffects=new WeakMap();
function current({state,sessionId,taskId,config,owner},now,allocation=null){
 const session=state?.sessions?.[sessionId],matches=(session?.tasks||[]).filter(t=>t.id===taskId),task=matches[0],workflow=task?.workflow,plan=workflow?.ledger?.plan;
 if(task&&(allocation?!isDeepStrictEqual(task.lifecycleRequest,allocation):task.lifecycleRequest))fail('Parallel workflow allocation or lifecycle request already active or changed');
 if(matches.length!==1||!session||session.status!=='active'||session.endRequestedAt||session.parentEndedAt&&!task.background||!['running','awaiting_report'].includes(task.state)||task.checkoutMode!=='plain_folder'||task.cancelRequestedAt||task.scopeViolation||task.ceoStatus==='blocked'||!Number.isFinite(Date.parse(now))||!Number.isFinite(Date.parse(task.deadlineAt))||Date.parse(now)>=Date.parse(task.deadlineAt))fail('Parallel workflow owner task or checkout cannot start another read');
 if(process.env.HSO_TEST_MODE!=='1'||workflow?.schema!==1||workflow.offlineParallel!==true||plan?.schema!==2||plan.executionPolicy?.mode!=='parallel-read-only'||plan.taskId!==taskId||workflow.nativePolicy)fail('Reviewed parallel read policy is unavailable');
 const pinned=authority.derive(state,sessionId,taskId,config,owner);
 if(!isDeepStrictEqual(pinned,workflow.authority))fail('Parallel workflow current owner authority changed');
 const view=ledger.view(workflow.ledger,pinned);return {session,task,workflow,plan,pinned,view};
}
function checkPeers({session,task,workflow,plan,pinned,view},role,actual){
 const checked=new Set(pendingRoles(task,role));
 // A settled read that still holds its native resource must remain bound.
 for(const a of ledger.activeReservations(workflow.ledger,pinned))if(a.status==='release_pending'){
  const roles=Object.entries(task.directoryAgentPlan||{}).filter(([,agent])=>agent.id===a.agentId);
  if(roles.length!==1)fail('Parallel workflow held reader identity is ambiguous');
  if(roles[0][0]!==role)checked.add(roles[0][0]);
 }
 for(const otherRole of checked){
  const otherAgent=task.directoryAgentPlan[otherRole],otherAssignment=task.assignmentIds[otherRole];
  const peers=view.attempts.filter(a=>a.assignmentId===otherAssignment),peer=peers[0],peerStep=plan.steps.find(s=>s.id===peer?.stepId);
  if(peers.length!==1||!peer.startReceiptSha256||!['transport_accepted','running','succeeded','failed'].includes(peer.status)||peerStep?.capability!=='read'||peer.agentId!==otherAgent?.id||!isDeepStrictEqual(otherAgent.capabilities,['read'])||otherAgent.runtime!=='codex')fail('Parallel workflow peer has no exact verified started read; preserve its current assignment');
  const live=session.workers?.[otherRole],record=workerProof.assertBound(task,otherRole,live,peer.agentId,otherAssignment,'read');
  const starts=(workflow.nativeStartReceipts||[]).filter(r=>r.assignmentId===otherAssignment),start=starts[0];
  if(starts.length!==1||start.fingerprint!==peer.startReceiptSha256||start.role!==otherRole||start.agentId!==peer.agentId||live.role!==otherRole||live.model!==otherAgent.model||record.model!==start.model||live.model!==start.model||live.sandboxMode!=='read-only'||record.sandboxMode!=='read-only'||live.nativeSessionId!==start.sessionId||live.codexSessionId!==start.sessionId||record.nativeSessionId!==start.sessionId||record.codexSessionId!==start.sessionId||live.allocationTerminalId!==start.terminalId||record.allocationTerminalId!==start.terminalId||record.promptHash!==start.promptSha256||!samePath(live.cwd,task.worktreePath)||!samePath(record.cwd,task.worktreePath)||workerBindingDigest(live,start.terminalId,start.sessionId,live.permissionProfileIdentity)!==start.workerSha256||workerBindingDigest(record,start.terminalId,start.sessionId,record.permissionProfileIdentity)!==start.workerSha256)fail('Parallel workflow peer current worker differs from exact native start proof');
  observe(task,'read',task.assignmentCheckpoints?.[otherRole],actual);
 }
}
function reserve(ctx,request,now){
 const {session,task,workflow,plan,pinned,view}=current(ctx,now);
 if(!request||typeof request!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(request))||Reflect.ownKeys(request).length!==4||!['kind','requestId','stepId','agentId'].every(k=>Object.hasOwn(request,k))||request.kind!=='reserve'||typeof request.requestId!=='string'||!/^[A-Za-z0-9_-]{8,64}$/.test(request.requestId))fail('Parallel workflow requires an exact new read reserve request');
 const {kind,requestId,stepId,agentId}=request,step=plan.steps.find(s=>s.id===stepId),roles=Object.entries(task.directoryAgentPlan||{}).filter(([,a])=>a.id===agentId);
 if(step?.capability!=='read'||!step.candidateAgentIds.includes(agentId)||roles.length!==1||roles[0][0]==='ceo')fail('Parallel workflow requires an eligible reviewed read specialist');
 const [role,agent]=roles[0];
 if(agent.runtime!=='codex'||!isDeepStrictEqual(agent.capabilities,['read'])||agent.modelOverride!==true||!text(agent.model)||agent.model==='choose-with-codex'||scope.assignmentIdentity(task,role)?.purpose!=='read')fail('Parallel workflow specialist read permission or model is unverified');
 const attemptId=createHash('sha256').update(JSON.stringify({taskId:task.id,planFingerprint:plan.fingerprint,kind,requestId,stepId,agentId})).digest('hex').slice(0,24),command={kind,requestId,stepId,agentId,attemptId,expectedRevision:view.revision};
 const actual=directory.inspect(task.worktreePath);receipts.verify(task,pinned,actual);
 if(workflow.ledger.events.some(e=>e.command.requestId===requestId)){
  const replay=ledger.apply(workflow.ledger,pinned,command,{now});return {receipt:replay.receipt,replayed:true,effect:null,role,goal:step.goal};
 }
 if(task.assignmentIds?.[role]||task.specialists?.includes(role)||session.workers?.[role]&&session.workers[role].phase!=='exited')fail('Parallel workflow specialist already has a native reservation or assignment');
 const result=ledger.apply(workflow.ledger,pinned,command,capacityContext({...ctx,authority:pinned},now));
 task.workflow={...workflow,ledger:result.ledger};return {receipt:result.receipt,replayed:false,effect:null,role,goal:step.goal};
}
// Allocation is distinct from dispatch. The test-only consumer may initiate one
// simulated startup after this exact durable lifecycle reservation. No native
// runner call or public route is introduced by these state transitions.
const pendingAllocations=new WeakMap(),startedAllocations=new WeakMap();
function allocationSelection(ctx,selected,now,existing=null,ready=false){
 const cur=current(ctx,now,existing),{session,task,workflow,plan,pinned,view}=cur;
 if(!selected||typeof selected!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(selected))||Reflect.ownKeys(selected).length!==3||!['stepId','agentId','attemptId'].every(k=>Object.hasOwn(selected,k)))fail('Parallel workflow requires an exact read allocation reservation');
 const attempt=view.attempts.find(a=>a.attemptId===selected.attemptId),step=plan.steps.find(s=>s.id===selected.stepId),roles=Object.entries(task.directoryAgentPlan||{}).filter(([,a])=>a.id===selected.agentId);
 if(!attempt||attempt.status!=='reserved'||attempt.stepId!==selected.stepId||attempt.agentId!==selected.agentId||step?.capability!=='read'||!step.candidateAgentIds.includes(selected.agentId)||roles.length!==1||roles[0][0]==='ceo')fail('Parallel workflow requires an exact reviewed read reservation for allocation');
 const [role,agent]=roles[0],worker=session.workers?.[role];
 if(agent.runtime!=='codex'||!isDeepStrictEqual(agent.capabilities,['read'])||agent.modelOverride!==true||!text(agent.model)||agent.model==='choose-with-codex'||scope.assignmentIdentity(task,role)?.purpose!=='read'||task.assignmentIds?.[role]||(!ready&&worker&&worker.phase!=='exited')||(existing?!task.specialists?.includes(role):task.specialists?.includes(role)))fail('Parallel workflow read allocation identity or existing reservation changed');
 const actual=directory.inspect(task.worktreePath);receipts.verify(task,pinned,actual);checkPeers(cur,role,actual);
 const {capacity}=capacityContext({...ctx,authority:pinned},now),active=ledger.activeReservations(workflow.ledger,pinned);
 if(capacity.writerBusy||capacity.busyAgentIds.includes(agent.id)||active.length+capacity.externalActive>capacity.limit||active.length>plan.executionPolicy.maxReaders||active.some(a=>['uncertain','blocked','dispatch_pending'].includes(a.status)||plan.steps.find(s=>s.id===view.attempts.find(v=>v.attemptId===a.attemptId)?.stepId)?.capability!=='read'))fail('Parallel workflow allocation capacity, peer or writer state is unverified');
 require('./task-reservations.cjs').createReservationPolicy(()=>ctx.config).assertCapacity(ctx.state,ctx.sessionId,[role]);
 const reserveEvent=workflow.ledger.events.find(e=>e.command.kind==='reserve'&&e.command.attemptId===attempt.attemptId);
 if(!reserveEvent)fail('Parallel workflow allocation reservation event is absent');
 return {...cur,role,worker,step,attempt,reserveEvent};
}
function stageAllocation(ctx,selected,now){
 const {task,plan,view,role,worker,step,attempt,reserveEvent}=allocationSelection(ctx,selected,now);
 const lifecycle={action:'parallel_read_allocate',role,replacement:null,reason:step.goal,at:now,workflowAttemptId:attempt.attemptId,workflowPlanFingerprint:plan.fingerprint,workflowReservationFingerprint:reserveEvent.fingerprint};
 // Reuse the existing specialist reservation and pending lifecycle slot; a
 // failed or interrupted startup cannot free or duplicate it on its own.
 task.specialists=[...task.specialists,role];task.lifecycleRequest=lifecycle;
 const effect=Object.freeze({kind:'native_reader_allocation_pending',taskId:task.id,planFingerprint:plan.fingerprint,stepId:step.id,agentId:attempt.agentId,attemptId:attempt.attemptId});
 pendingAllocations.set(effect,{sessionId:ctx.sessionId,owner:ctx.owner,revision:view.revision,lifecycle:structuredClone(lifecycle),previousWorker:structuredClone(worker)});
 return {effect};
}
function verifyAllocationBeforeEffect(ctx,effect,now){
 const bound=pendingAllocations.get(effect);if(!bound)fail('Parallel workflow allocation effect is not the original single-use intent');
 pendingAllocations.delete(effect);
 const cur=allocationSelection(ctx,{stepId:effect.stepId,agentId:effect.agentId,attemptId:effect.attemptId},now,bound.lifecycle);
 if(ctx.sessionId!==bound.sessionId||ctx.owner!==bound.owner||cur.task.id!==effect.taskId||cur.plan.fingerprint!==effect.planFingerprint||cur.view.revision!==bound.revision||cur.role!==bound.lifecycle.role||cur.reserveEvent.fingerprint!==bound.lifecycle.workflowReservationFingerprint||!isDeepStrictEqual(cur.worker,bound.previousWorker)||Date.parse(now)<Date.parse(bound.lifecycle.at))fail('Parallel workflow committed allocation intent changed; no startup');
 startedAllocations.set(effect,bound);return true;
}
function abandonAllocation(effect){startedAllocations.delete(effect);}
function completeAllocation(ctx,effect,result,now){
 const bound=startedAllocations.get(effect);if(!bound)fail('Parallel workflow allocation result lacks the original started intent');startedAllocations.delete(effect);
 const cur=allocationSelection(ctx,{stepId:effect.stepId,agentId:effect.agentId,attemptId:effect.attemptId},now,bound.lifecycle,true),{task,session,role,worker}=cur,agent=task.directoryAgentPlan[role],previous=bound.previousWorker;
 if(ctx.sessionId!==bound.sessionId||ctx.owner!==bound.owner||task.id!==effect.taskId||cur.plan.fingerprint!==effect.planFingerprint||cur.view.revision!==bound.revision||role!==bound.lifecycle.role||cur.reserveEvent.fingerprint!==bound.lifecycle.workflowReservationFingerprint||Date.parse(now)<Date.parse(bound.lifecycle.at))fail('Parallel workflow allocation authority changed after startup');
 const {equal}=require('../project-identity-comparison.cjs');
 if(!worker||!isDeepStrictEqual(worker,result)||worker.role!==role||worker.agentId!==agent.id||worker.name!==require('../session-identity.cjs').agentName(session,role)||worker.harness!=='codex'||worker.model!==agent.model||worker.sandboxMode!=='read-only'||worker.phase!=='ready'||worker.initialized!==true||worker.exitRequestedAt||!text(worker.paneId)||!text(worker.workspaceId)||!text(worker.allocationTerminalId)||!text(worker.nativeSessionId)||worker.codexSessionId!==worker.nativeSessionId||!text(worker.initializationToken)||!samePath(worker.cwd,task.worktreePath)||!equal(worker.projectIdentity,task.projectIdentity)||!equal(worker.checkoutIdentity,task.checkoutIdentity)||!hex(task.permissionProfilePlan?.[role],64)||worker.permissionProfileIdentity!==task.permissionProfilePlan[role]||require('../runtimes/runtime-contract.cjs').recordVersion(worker)!==1||previous&&(previous.initializationToken===worker.initializationToken||previous.nativeSessionId===worker.nativeSessionId))fail('Parallel workflow exact allocated worker identity or readiness is unverified');
 for(const [sid,otherSession] of Object.entries(ctx.state.sessions))for(const [otherRole,other] of [['ceo',otherSession.ceo],...Object.entries(otherSession.workers||{})]){
  if(!other||other.phase==='exited'||sid===ctx.sessionId&&otherRole===role)continue;
  if(other.name===worker.name||other.paneId===worker.paneId||other.allocationTerminalId===worker.allocationTerminalId||other.nativeSessionId===worker.nativeSessionId||other.initializationToken===worker.initializationToken)fail('Parallel workflow allocated worker collides with an existing owned resource');
 }
 const previousReceipts=task.workflow.mockAllocationReceipts??[];
 if(process.env.HSO_TEST_MODE!=='1'||!Array.isArray(previousReceipts)||previousReceipts.length>=ledger.MAX_ATTEMPTS||previousReceipts.some(r=>r.attemptId===effect.attemptId))fail('Parallel workflow mock allocation receipt cannot be repeated');
 const body={schema:1,source:'offline_mock',taskId:task.id,planFingerprint:cur.plan.fingerprint,scopeFingerprint:cur.pinned.scopeFingerprint,stepId:effect.stepId,agentId:effect.agentId,attemptId:effect.attemptId,role,reservationFingerprint:cur.reserveEvent.fingerprint,allocatedAt:now,workerSha256:allocationDigest(worker)};
 task.workflow={...task.workflow,mockAllocationReceipts:[...previousReceipts,{...body,fingerprint:digest(body)}]};
 delete task.lifecycleRequest;
 return {status:'ready',role,attemptId:effect.attemptId};
}
function allocationDigest(worker){
 return digest({binding:workerBindingDigest(worker,worker.allocationTerminalId,worker.nativeSessionId,worker.permissionProfileIdentity),role:worker.role,agentId:worker.agentId,harness:worker.harness,model:worker.model,sandboxMode:worker.sandboxMode,cwd:worker.cwd,projectIdentity:worker.projectIdentity,checkoutIdentity:worker.checkoutIdentity,runtimeContractVersion:require('../runtimes/runtime-contract.cjs').recordVersion(worker),initialized:worker.initialized,codexSessionId:worker.codexSessionId});
}
function assertMockAllocation(task,selected,role,worker,now){
 if(process.env.HSO_TEST_MODE!=='1')fail('Parallel workflow allocation proof is offline-only');
 const workflow=task.workflow,rows=workflow.mockAllocationReceipts,found=Array.isArray(rows)&&rows.filter(r=>r.attemptId===selected.attemptId),receipt=found&&found[0],reserve=workflow.ledger.events.find(e=>e.command.kind==='reserve'&&e.command.attemptId===selected.attemptId),agent=task.directoryAgentPlan?.[role];
 if(!receipt||found.length!==1||rows.length>ledger.MAX_ATTEMPTS||!reserve||!worker||worker.phase!=='ready'||worker.initialized!==true||worker.exitRequestedAt||worker.role!==role||worker.harness!=='codex'||worker.agentId!==agent?.id||worker.model!==agent?.model||worker.sandboxMode!=='read-only'||worker.permissionProfileIdentity!==task.permissionProfilePlan?.[role]||!text(worker.nativeSessionId)||worker.nativeSessionId!==worker.codexSessionId||!text(worker.allocationTerminalId)||!samePath(worker.cwd,task.worktreePath)||worker.agentId!==selected.agentId)fail('Parallel workflow exact mock allocation receipt or ready worker is missing');
 const {fingerprint,...body}=receipt;
 if(!hex(fingerprint,64)||digest(body)!==fingerprint||!isDeepStrictEqual(body,{schema:1,source:'offline_mock',taskId:task.id,planFingerprint:workflow.ledger.plan.fingerprint,scopeFingerprint:workflow.authority.scopeFingerprint,stepId:selected.stepId,agentId:selected.agentId,attemptId:selected.attemptId,role,reservationFingerprint:reserve.fingerprint,allocatedAt:receipt.allocatedAt,workerSha256:allocationDigest(worker)})||!Number.isFinite(Date.parse(receipt.allocatedAt))||Date.parse(receipt.allocatedAt)<Date.parse(reserve.context.now)||Date.parse(receipt.allocatedAt)>Date.parse(now))fail('Parallel workflow exact mock allocation receipt differs from the reviewed worker or reservation');
 return receipt;
}
function begin(ctx,selected,goal,before,prompt,now){
 const {state,sessionId,taskId,config}=ctx,{session,task,workflow,plan,pinned,view}=current(ctx,now),step=plan.steps.find(s=>s.id===selected?.stepId),attempt=view.attempts.find(a=>a.attemptId===selected?.attemptId);
 if(!attempt||attempt.status!=='reserved'||attempt.stepId!==selected.stepId||attempt.agentId!==selected.agentId||!hex(selected.assignmentId,24)||step?.capability!=='read'||!step.candidateAgentIds.includes(selected.agentId))fail('Parallel workflow requires an exact new read reservation; no duplicate attempt');
 if(goal!==step.goal)fail('Parallel workflow goal differs from owner review');
 const roles=Object.entries(task.directoryAgentPlan||{}).filter(([,a])=>a.id===selected.agentId);
 if(roles.length!==1||roles[0][0]==='ceo'||roles[0][1].runtime!=='codex'||!isDeepStrictEqual(roles[0][1].capabilities,['read'])||roles[0][1].modelOverride!==true||!text(roles[0][1].model)||roles[0][1].model==='choose-with-codex')fail('Parallel workflow specialist read permission or model is unverified');
 const [role,agent]=roles[0],worker=session.workers?.[role];
 if(scope.assignmentIdentity(task,role)?.purpose!=='read'||!task.specialists?.includes(role)||task.assignmentIds?.[role]||!worker||worker.role!==role||worker.harness!=='codex'||worker.agentId!==agent.id||worker.model!==agent.model||worker.sandboxMode!=='read-only'||worker.phase!=='ready'||worker.exitRequestedAt||!text(worker.nativeSessionId)||worker.codexSessionId!==worker.nativeSessionId||!text(worker.allocationTerminalId)||!samePath(worker.cwd,task.worktreePath))fail('Parallel workflow worker identity or permission is unverified');
 const allocation=assertMockAllocation(task,selected,role,worker,now);
 const prefix='TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+role+' / MODE '+task.mode,marker='CURRENT ASSIGNMENT ID: '+selected.assignmentId+'.';
 if(typeof prompt!=='string'||prompt.length>120000||!prompt.startsWith(prefix)||prompt.split(marker).length!==2||prompt!==parallelRead(task,role,worker,step,selected.assignmentId))fail('Parallel workflow prompt differs from the exact reviewed goal or assignment');
 const actual=directory.inspect(task.worktreePath);observe(task,'read',before,actual);receipts.verify(task,pinned,actual);
 const pending=pendingRoles(task,role);
 checkPeers({session,task,workflow,plan,pinned,view},role,actual);
 const command={kind:'dispatch',requestId:'dispatch-'+selected.assignmentId,stepId:selected.stepId,agentId:selected.agentId,attemptId:selected.attemptId,assignmentId:selected.assignmentId,expectedRevision:view.revision};
 const result=ledger.apply(workflow.ledger,pinned,command,capacityContext({state,sessionId,taskId,config,authority:pinned},now));
 if(result.replayed||!result.effect)fail('Parallel workflow dispatch attempt already exists');
 // Stage on a detached exact task. A failed lower guard cannot modify the
 // registry even if the embedding mock caller lacks automatic rollback.
 const next=structuredClone(task);T.begin(next,role,selected.assignmentId,'delegate',now);
 const token=grant.issue(next,role,selected.assignmentId,actual,pending,now);
 A.start(next,role,selected.assignmentId,actual,now,{parallelReadGrant:token});
 next.assignmentWorkers??={};next.assignmentWorkers[role]={assignmentId:selected.assignmentId,agentId:worker.agentId,name:worker.name,paneId:worker.paneId,workspaceId:worker.workspaceId,initializationToken:worker.initializationToken,harness:'codex',...(Object.hasOwn(worker,'runtimeContractVersion')?{runtimeContractVersion:worker.runtimeContractVersion}:{}),projectIdentity:worker.projectIdentity,checkoutIdentity:worker.checkoutIdentity,cwd:worker.cwd,nativeSessionId:worker.nativeSessionId,codexSessionId:worker.codexSessionId,allocationTerminalId:worker.allocationTerminalId,model:worker.model,sandboxMode:worker.sandboxMode,permissionProfileIdentity:worker.permissionProfileIdentity,promptHash:createHash('sha256').update(prompt).digest('hex'),dispatchedNotBefore:Date.parse(now)};
 workerProof.assertBound(next,role,worker,selected.agentId,selected.assignmentId,'read');
 next.workflow={...next.workflow,ledger:result.ledger};
 session.tasks[session.tasks.indexOf(task)]=next;
 const effect=Object.freeze(result.effect);pendingEffects.set(effect,{sessionId,owner:ctx.owner,role,revision:result.receipt.revision,eventFingerprint:result.receipt.eventFingerprint,record:structuredClone(next.assignmentWorkers[role]),allocationFingerprint:allocation.fingerprint});
 return {receipt:result.receipt,effect,allocationFingerprint:allocation.fingerprint};
}
function verifyBeforeEffect(ctx,effect,prompt,now){
 const bound=pendingEffects.get(effect);if(!bound)fail('Parallel workflow pending effect is not the original single-use intent');
 pendingEffects.delete(effect); // also consume on refusal; never reauthorize an uncertain send
 const {session,task,workflow,plan,pinned,view}=current(ctx,now),{stepId,agentId,attemptId,assignmentId}=effect,role=bound.role;
 const attempt=view.attempts.find(a=>a.attemptId===attemptId),event=workflow.ledger.events.at(-1),step=plan.steps.find(s=>s.id===stepId),agent=task.directoryAgentPlan?.[role];
 if(ctx.sessionId!==bound.sessionId||ctx.owner!==bound.owner||effect.taskId!==task.id||effect.planFingerprint!==plan.fingerprint||view.revision!==bound.revision||event?.fingerprint!==bound.eventFingerprint||event.command.kind!=='dispatch'||event.command.assignmentId!==assignmentId||!attempt||attempt.status!=='dispatch_pending'||attempt.stepId!==stepId||attempt.agentId!==agentId||attempt.assignmentId!==assignmentId||step?.capability!=='read'||agent?.id!==agentId||scope.assignmentIdentity(task,role)?.purpose!=='read'||!task.specialists?.includes(role))fail('Parallel workflow committed dispatch intent changed; no send');
 const worker=session.workers?.[role],record=workerProof.assertBound(task,role,worker,agentId,assignmentId,'read');
 if(!isDeepStrictEqual(record,bound.record)||Date.parse(now)<record.dispatchedNotBefore||worker.role!==role||worker.model!==record.model||worker.nativeSessionId!==record.nativeSessionId||worker.codexSessionId!==record.codexSessionId||worker.allocationTerminalId!==record.allocationTerminalId||!samePath(worker.cwd,task.worktreePath)||typeof prompt!=='string'||createHash('sha256').update(prompt).digest('hex')!==record.promptHash||prompt!==parallelRead(task,role,worker,step,assignmentId))fail('Parallel workflow current selected worker or exact prompt changed; no send');
 if(assertMockAllocation(task,{stepId,agentId,attemptId},role,worker,now).fingerprint!==bound.allocationFingerprint)fail('Parallel workflow original allocation receipt changed; no send');
 const actual=directory.inspect(task.worktreePath);observe(task,'read',task.assignmentCheckpoints?.[role],actual);receipts.verify(task,pinned,actual);checkPeers({session,task,workflow,plan,pinned,view},role,actual);
 const {capacity}=capacityContext({...ctx,authority:pinned},now),active=ledger.activeReservations(workflow.ledger,pinned);
 if(capacity.writerBusy||active.length+capacity.externalActive>capacity.limit||active.length>plan.executionPolicy.maxReaders||capacity.busyAgentIds.includes(agentId))fail('Parallel workflow current capacity or writer state changed; no send');
 return true;
}
module.exports={reserve,stageAllocation,verifyAllocationBeforeEffect,completeAllocation,abandonAllocation,assertMockAllocation,begin,verifyBeforeEffect};
