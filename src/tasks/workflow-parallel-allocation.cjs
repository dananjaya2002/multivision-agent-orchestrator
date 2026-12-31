'use strict';
// Offline test-only allocator. The native route remains disabled. The injected
// mock may persist a synthetic worker, but only the original committed intent
// can clear its pending lifecycle marker after exact fresh identity validation.
const {AsyncResource}=require('node:async_hooks'),intent=require('./workflow-parallel-intent.cjs');
function createMockAllocator({withState,readConfig,owner,now,startMock}){
 if(process.env.HSO_TEST_MODE!=='1'||[withState,readConfig,owner,now,startMock].some(fn=>typeof fn!=='function'))throw Error('Offline mock workflow allocator requires explicit test-only context');
 return async input=>{
  const request=structuredClone(input),ctx=state=>({state,sessionId:request.sessionId,taskId:request.taskId,config:readConfig(),owner:owner()});
  const staged=await withState(state=>{const result=intent.stageAllocation(ctx(state),request.selected,now()),task=state.sessions[request.sessionId].tasks.find(t=>t.id===request.taskId);return {...result,role:task.lifecycleRequest.role};});
  let initiated=false,promise;const outside=new AsyncResource('MultiVisionOfflineMockStartup');
  try{
   await withState(state=>{
    intent.verifyAllocationBeforeEffect(ctx(state),staged.effect,now());initiated=true;
    try{promise=Promise.resolve(outside.runInAsyncScope(startMock,null,{sessionId:request.sessionId,taskId:request.taskId,role:staged.role,selected:structuredClone(request.selected)})).then(worker=>({worker}),()=>({lost:true}));}catch{promise=Promise.resolve({lost:true});}
   });
   const observed=await promise;if(observed.lost)throw Error('Mock allocation response lost');
   return await withState(state=>intent.completeAllocation(ctx(state),staged.effect,observed.worker,now()));
  }catch(error){if(!initiated)throw error;return {status:'allocation_pending_owner_review',attemptId:staged.effect.attemptId};}
  finally{intent.abandonAllocation(staged.effect);outside.emitDestroy();}
 };
}
module.exports={createMockAllocator};