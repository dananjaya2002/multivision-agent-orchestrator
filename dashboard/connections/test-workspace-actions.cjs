'use strict';
// Owner-scoped controller; the HTTP route must authenticate/revalidate owner
// and retain the browser-key / same-origin checks for every action.
const crypto=require('node:crypto');
const workspace=require('../../src/setup/capability-test-workspace.cjs');
const identity=require('../../src/project-identity.cjs');
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
const ownedProgress=value=>['waiting_for_owner','coordinator_blocked'].includes(value?.state)&&typeof value?.reason==='string';
const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};
function create({data,backend=workspace,terminal,managedTerminal,batchActive=()=>false,verifyIdle=async()=>false,terminalContext=async()=>null,platform=process.platform,now=()=>Date.now()}={}){
 let pending;
 const get=ownerId=>backend.status({data,ownerId});
 const fixtures=s=>(s.fixtures||[]).map(x=>x.path).filter(x=>typeof x==="string");
 async function view(ownerId){
  const raw=get(ownerId);
  const approved=raw.approved===true;
  const result={status:raw.state==='not-created'?'missing':approved?'approved':'invalid',
   ...(typeof raw.workspacePath==='string'?{path:raw.workspacePath}:{}),
   fixtures:fixtures(raw),canReset:approved&&raw.canReset===true,canOpenTerminal:false,
   canOpenNativeReview:approved&&platform==='win32'&&typeof terminal?.openNativeReview==='function',
   reason:raw.reason||(approved?'The synthetic workspace is owner-approved. Native folder trust and runtime approval are separate; no managed capability check has run in this workspace.':
    'Create a dedicated synthetic workspace to review before running managed tests.')};
  const isolated=approved&&platform==='win32'?managedTerminal?.status(ownerId):null;
  if(!isolated&&approved&&typeof terminal?.status==='function'){
   const context=await terminalContext(ownerId,raw.workspacePath);
   if(context){
    const native=await terminal.status(context);
    if(native?.state==='waiting_for_owner'){
     result.status='blocked';result.reason=native.reason;result.canOpenTerminal=native.canOpenTerminal===true;result.canOpenNativeReview=false;result.canReset=false;
    }
   }
  }
  if(isolated){
   result.canOpenNativeReview=false;result.canOpenTerminal=false;result.canReset=false;
   const progress=await managedTerminal.progress?.(ownerId,isolated.runId);
   if(ownedProgress(progress)&&managedTerminal.status(ownerId)?.runId===isolated.runId){
    result.status=progress.state==='waiting_for_owner'?'blocked':'coordinator-blocked';result.reason=progress.reason;
   }
  }
  const runningBatch=batchActive(ownerId);
  if(runningBatch){result.canReset=false;result.canOpenNativeReview=false;result.canOpenTerminal=false;}
  return {workspace:result,canCreate:!runningBatch&&raw.canCreate===true,...(isolated?{managedTerminal:{runId:isolated.runId}}:{}),
   ...(approved&&raw.state==='ready'&&typeof raw.revision==='string'?{managedEditReview:{path:raw.workspacePath,fixture:raw.fixtureFile,revision:raw.revision}}:{}),
   ...(approved&&raw.mode==='fixture'&&['ready','edited'].includes(raw.state)&&typeof raw.revision==='string'?{managedQaReview:{path:raw.workspacePath,fixture:raw.fixtureFile,revision:raw.revision}}:{})};
 }
 async function action(ownerId,body){
  if(!body||typeof body!=='object'||Array.isArray(body))fail('Choose a supported workspace action.',400);
  const current=get(ownerId);
  if(batchActive(ownerId)&&['review-create','review-reset','apply','open-native-review','open-terminal'].includes(body.action))
   fail('The test workspace is in use by a compatibility test. View the running test or wait for results.');
  if(['review-create','review-reset'].includes(body.action)){
   if(!exact(body,['action']))fail('Workspace reviews do not accept arbitrary paths or commands.',400);
   pending=undefined;
   const action=body.action==='review-create'?'create':'reset';
   const plan=backend.review({data,ownerId,action,mode:'fixture'});
   pending={ownerId,id:crypto.randomBytes(20).toString('hex'),plan,expires:Math.min(plan.expiresAt,now()+120000)};
   return {review:{id:pending.id,action,path:plan.workspacePath,fixtures:action==='reset'?[current.fixtureFile]:fixtures(current),
    reason:action==='create'?'Create only the listed synthetic sample and dependency-free check. No project, runtime, Git, or native trust settings are changed.':
     'Close any session using this workspace before confirming. Only the verified owned synthetic sample is reset; other files are preserved.'}};
  }
  if(body.action==='apply'){
   if(!exact(body,['action','reviewId'])||typeof body.reviewId!=='string')fail('Confirm a current exact workspace review.',400);
   const review=pending;
   if(!review||review.ownerId!==ownerId||review.id!==body.reviewId||now()>=review.expires)fail('Review the workspace again before applying.');
   pending=undefined;
   const idle=review.plan.action==='reset'?await verifyIdle(review.plan.workspacePath,ownerId):false;
   if(review.plan.action==='reset'&&idle!==true)fail('Close any test workspace session and verify that the workspace is idle before resetting.');
   if(batchActive(ownerId))fail('The test workspace is in use by a compatibility test. View the running test or wait for results.');
   backend.apply({data,ownerId,plan:review.plan,isIdle:target=>idle===true&&identity.samePath(target,review.plan.workspacePath)});
   return view(ownerId);
  }
  if(body.action==='open-managed-test-terminal'){
   if(!exact(body,['action','runId'])||typeof body.runId!=='string'||!/^[a-f0-9]{10}$/.test(body.runId))
    fail('Choose the exact active test run; this action does not accept terminal arguments.',400);
   if(!current.approved||platform!=='win32'||managedTerminal?.status(ownerId)?.runId!==body.runId)
    fail('The isolated test terminal is no longer verified.');
   const result=await managedTerminal.open(ownerId,body.runId);
   return {...await view(ownerId),managedTerminalAction:{opened:result?.opened===true,reason:typeof result?.reason==='string'?result.reason:undefined,
    ...(typeof result?.manualCommand==='string'?{manualCommand:result.manualCommand}:{})}};
  }
  if(body.action==='open-native-review'){
   if(!exact(body,['action','runtime'])||!['codex','opencode'].includes(body.runtime))fail('Choose Codex or OpenCode for native review.',400);
   if(!current.approved||!current.workspacePath||platform!=='win32'||typeof terminal?.openNativeReview!=='function'||!(await view(ownerId)).workspace.canOpenNativeReview)
    fail('Create and review an owned test workspace before opening a native terminal.');
   const binding=identity.directory(current.workspacePath);
   const fresh=get(ownerId);
   if(!fresh.approved||!identity.samePath(fresh.workspacePath,binding.path)||!identity.equal(binding,identity.directory(fresh.workspacePath)))
    fail('The approved test workspace changed. Review it again.');
   const result=await terminal.openNativeReview({workspaceIdentity:binding,runtime:body.runtime});
   return {...await view(ownerId),nativeReview:{opened:result?.opened===true,reason:typeof result?.reason==='string'?result.reason:undefined,
    ...(typeof result?.manualCommand==='string'?{manualCommand:result.manualCommand}:{})}};
  }
  if(body.action==='open-terminal'){
   if(!exact(body,['action']))fail('This action does not accept terminal or path arguments.',400);
   if(!current.approved||typeof terminal?.openTerminal!=='function')fail('No verified pending native approval is available.');
   const context=await terminalContext(ownerId,current.workspacePath);
   if(!context)fail('No verified pending native approval is available.');
   const state=await terminal.status(context);
   if(state?.state!=='waiting_for_owner'||state.canOpenTerminal!==true)fail('The pending native approval is no longer verified.');
   const result=await terminal.openTerminal(context);
   return {...await view(ownerId),terminal:{opened:result?.opened===true,reason:typeof result?.reason==='string'?result.reason:undefined}};
  }
  fail('Choose a supported workspace action.',400);
 }
 return {view,action};
}
module.exports={create};
