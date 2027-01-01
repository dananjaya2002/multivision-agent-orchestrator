'use strict';
// Offline test-only composition of the durable transaction and one mock effect.
// Native route remains disabled. No Herdr adapter or public command is wired.
const {isDeepStrictEqual}=require('node:util'),{AsyncResource}=require('node:async_hooks');
const intent=require('./workflow-parallel-intent.cjs'),authority=require('./workflow-authority.cjs'),ledger=require('./workflow-ledger.cjs'),receipts=require('./workflow-receipts.cjs');
const directory=require('./directory-checkpoint.cjs'),{observe}=require('./workflow-checkpoint.cjs'),{parallelRead}=require('../assignments/worker-turn-instruction.cjs');
const transport=require('./workflow-transport-receipt.cjs'),workerProof=require('./workflow-native-worker.cjs'),{dispatchEvent}=require('./workflow-transport-history.cjs'),A=require('../assignments/assignment-evidence.cjs');
const fail=msg=>{throw Error(msg);};
function find(state,request){
 const session=state.sessions?.[request.sessionId],matches=(session?.tasks||[]).filter(t=>t.id===request.taskId);
 if(matches.length!==1)fail('Parallel workflow exact task identity is unavailable');
 return {session,task:matches[0]};
}
function pending(state,request,prepared){
 const {session,task}=find(state,request),workflow=task.workflow,e=prepared.effect;
 if(session.ownerId!==prepared.owner||task.ownerId!==prepared.owner||workflow?.schema!==1||workflow.ledger?.plan?.fingerprint!==e.planFingerprint||task.id!==e.taskId||!isDeepStrictEqual(workflow.authority,prepared.authority)||task.assignmentIds?.[prepared.role]!==e.assignmentId||!isDeepStrictEqual(task.assignmentWorkers?.[prepared.role],prepared.record))fail('Parallel workflow pending intent identity changed');
 const view=ledger.view(workflow.ledger,workflow.authority),a=view.attempts.find(row=>row.attemptId===e.attemptId);
 if(!a||a.stepId!==e.stepId||a.agentId!==e.agentId||a.assignmentId!==e.assignmentId||a.status!=='dispatch_pending'||dispatchEvent(workflow,a).fingerprint!==prepared.receipt.eventFingerprint)fail('Parallel workflow original pending intent changed; do not resend');
 return {session,task,workflow,view};
}
function replace(session,task,next){session.tasks[session.tasks.indexOf(task)]=next;}
function createMockDispatcher({withState,readConfig,owner,now,sendMock}){
 if(process.env.HSO_TEST_MODE!=='1'||[withState,readConfig,owner,now,sendMock].some(fn=>typeof fn!=='function'))fail('Offline mock workflow dispatcher requires the explicit test-only context');
 return async input=>{
  const request=structuredClone(input),ctx=state=>({state,sessionId:request.sessionId,taskId:request.taskId,config:readConfig(),owner:owner()});
  const prepared=await withState(state=>{
   const {session,task}=find(state,request),selected=request.selected,step=task.workflow?.ledger?.plan?.steps.find(s=>s.id===selected?.stepId),roles=Object.entries(task.directoryAgentPlan||{}).filter(([,a])=>a.id===selected?.agentId);
   if(roles.length!==1||!step)fail('Parallel workflow exact selected reservation is unavailable');
   const role=roles[0][0],worker=session.workers?.[role],before=directory.inspect(task.worktreePath),prompt=parallelRead(task,role,worker,step,selected.assignmentId),context=ctx(state);
   const result=intent.begin(context,selected,step.goal,before,prompt,now()),staged=find(state,request).task;
   return {...result,owner:context.owner,role,prompt,authority:structuredClone(staged.workflow.authority),record:structuredClone(staged.assignmentWorkers[role])};
  });
  // The original dispatch was committed before this lock. Invoke the mock
  // immediately after the single-use verification; do not await I/O in the lock.
  // Create the async resource outside the transaction so its callback does not
  // inherit this lock's AsyncLocalStorage context.
  const outside=new AsyncResource('MultiVisionOfflineMockTransport');let responsePromise,initiated=false;
  const markUncertain=async()=>{
   try{return await withState(state=>{
    const {session,task,workflow,view}=pending(state,request,prepared);if(owner()!==prepared.owner)fail('Parallel workflow owner changed');
    const e=prepared.effect,next=structuredClone(task),result=ledger.apply(workflow.ledger,workflow.authority,{kind:'uncertain',requestId:'uncertain-'+e.assignmentId,expectedRevision:view.revision,stepId:e.stepId,agentId:e.agentId,attemptId:e.attemptId,assignmentId:e.assignmentId},{now:now()});
    if(result.replayed||result.effect||!A.markDispatchUncertain(next,prepared.role,e.assignmentId))fail('Parallel workflow assignment uncertainty could not be recorded');
    next.workflow={...next.workflow,ledger:result.ledger};replace(session,task,next);return {status:'uncertain',assignmentId:e.assignmentId};
   });}catch{return {status:'dispatch_pending_owner_review',assignmentId:prepared.effect.assignmentId};}
  };
  try{
   await withState(state=>{
    intent.verifyBeforeEffect(ctx(state),prepared.effect,prepared.prompt,now());
    const {session}=pending(state,request,prepared),worker=structuredClone(session.workers[prepared.role]);
    initiated=true;
    try{responsePromise=Promise.resolve(outside.runInAsyncScope(sendMock,null,{effect:prepared.effect,prompt:prepared.prompt,worker})).then(response=>({response}),()=>({lost:true}));}
    catch{responsePromise=Promise.resolve({lost:true});}
   });
   const observed=await responsePromise;if(observed.lost)return markUncertain();
   return await withState(state=>{
    const {session,task,workflow,view}=pending(state,request,prepared),e=prepared.effect,context=ctx(state),clock=now();
    if(context.owner!==prepared.owner||session.status!=='active'||session.endRequestedAt||session.parentEndedAt&&!task.background||!['running','awaiting_report'].includes(task.state)||task.cancelRequestedAt||task.scopeViolation||task.lifecycleRequest||task.ceoStatus==='blocked'||Date.parse(clock)>=Date.parse(task.deadlineAt)||view.revision!==prepared.receipt.revision||!isDeepStrictEqual(authority.derive(state,request.sessionId,request.taskId,context.config,context.owner),prepared.authority))fail('Parallel workflow current authority changed after mock dispatch');
    const worker=session.workers?.[prepared.role],record=workerProof.assertBound(task,prepared.role,worker,e.agentId,e.assignmentId,'read'),step=workflow.ledger.plan.steps.find(s=>s.id===e.stepId);
    if(worker.role!==prepared.role||worker.model!==record.model||worker.nativeSessionId!==record.nativeSessionId||worker.codexSessionId!==record.codexSessionId||worker.allocationTerminalId!==record.allocationTerminalId||parallelRead(task,prepared.role,worker,step,e.assignmentId)!==prepared.prompt)fail('Parallel workflow worker changed after mock dispatch');
    if(intent.assertMockAllocation(task,e,prepared.role,worker,clock).fingerprint!==prepared.allocationFingerprint)fail('Parallel workflow allocation receipt changed after mock dispatch');
    const actual=directory.inspect(task.worktreePath);observe(task,'read',task.assignmentCheckpoints?.[prepared.role],actual);receipts.verify(task,prepared.authority,actual);
    const next=structuredClone(task),result=transport.record(next,prepared.authority,prepared.role,worker,e,prepared.prompt,observed.response,clock);
    replace(session,task,next);return {status:'transport_accepted',assignmentId:e.assignmentId,receipt:result.receipt};
   });
  }catch(error){if(!initiated)throw error;return markUncertain();}
  finally{outside.emitDestroy();}
 };
}
module.exports={createMockDispatcher};
