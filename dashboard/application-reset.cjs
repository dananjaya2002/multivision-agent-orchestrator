'use strict';
const crypto=require('node:crypto');
const exact=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).sort().join(',')===[...keys].sort().join(',');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status});};
function safeSessionError(error){
 const message=String(error?.message||'');
 return /^(This dashboard did not start|Session has open workspaces or agents|A session pane is active|A Herdr client remains open|An idle-looking shell has child processes|Pending work or running task runner|Herdr session ownership changed|Herdr shutdown was not verified)/.test(message)
  ?message.slice(0,280):'The exact idle default Herdr session could not be verified. Review Workspaces & sessions first.';
}
function createDependencies({lifecycle,readState,processCount=require('../src/setup/npm-remove.cjs').herdrProcessCount,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),createFinder=()=>require('./herdr-sessions.cjs').createSessionFinder()}){
 async function review(){
  const count=await processCount();
  if(count===0)return null;
  if(count!==1)fail('Other Herdr sessions or clients may be running. Stop them separately in Workspaces & sessions before resetting.');
  if(typeof lifecycle?.reviewOwnedReset==='function')try{
   return await lifecycle.reviewOwnedReset(readState());
  }catch(error){
   // Only a server not owned by this launch takes the separate, explicit
   // native review route. An owned but changed or active server fails closed.
   if(!/^This dashboard did not start the verified running Herdr session\./.test(String(error?.message||'')))fail(safeSessionError(error));
  }
  try{
   const finder=createFinder(),proof=await finder.review('default',readState());
   if(proof?.name!=='default'||proof.default!==true||typeof proof.socket!=='string'||typeof proof.stamp!=='string'||
      !Number.isSafeInteger(proof.workspaceCount)||proof.workspaceCount<0||!Array.isArray(proof.idlePanes))fail('The exact idle default Herdr session could not be verified.');
   return {existing:true,finder,proof};
  }catch(error){fail(safeSessionError(error));}
 }
 function display(dependency){
  if(!dependency)return [];
  const {proof}=dependency;
  return [{name:'Default Herdr session',workspaceCount:proof.workspaceCount,shellCount:proof.idlePanes.filter(row=>row[5]!==null).length,existing:dependency.existing===true}];
 }
 async function apply(dependency,verifyOwner){
  const count=await processCount();
  if(!dependency){if(count!==0)fail('Herdr started after the reset review. Review reset again.');return;}
  if(count!==1)fail('Herdr sessions changed after the reset review. Review reset again.');
  try{
   verifyOwner();
   if(dependency.existing===true){
    const result=await dependency.finder.apply(dependency.proof,readState());
    if(result?.state!=='stopped')fail('Herdr shutdown was not verified. Settings were not reset.');
   }else await lifecycle.applyOwnedReset(dependency,readState(),verifyOwner);
  }catch(error){fail(safeSessionError(error));}
  // Endpoint stop and process exit are distinct. Only bounded read-only waits.
  for(let attempt=0;attempt<10;attempt++){
   if(await processCount()===0)return;
   if(attempt<9)await sleep(500);
  }
  fail('The reviewed Herdr session stop did not finish. No settings were reset. Review again after it exits.');
 }
 return {review,display,apply};
}
function create({backend=require('../src/setup/application-reset.cjs'),context,ensureIdle,ensureBefore=ensureIdle,dependencies,lock,now=Date.now}){
 let pending;
 async function action(owner,body,verifyOwner){
  verifyOwner();
  if(exact(body,['action'])&&body.action==='review'){
   pending=undefined;
   const ctx=context(),plan=await backend.review(ctx,{ensureIdle:ensureBefore});
   const dependency=dependencies?await dependencies.review():null;
   verifyOwner();
   if(!plan.count)fail('No MultiVision settings or history are available to reset.');
   const token=crypto.randomBytes(20).toString('hex');
   pending={owner,ctx,plan,dependency,token,expires:now()+120000};
   return {review:token,items:plan.items,groups:plan.groups,count:plan.count,dependencies:dependencies?dependencies.display(dependency):[]};
  }
  if(!(exact(body,['action','review','groups'])||exact(body,['action','review']))||body.action!=='apply'||typeof body.review!=='string')
   fail('Choose a current application reset review.',400);
  const current=pending;
  if(!current||current.owner!==owner||current.token!==body.review||now()>=current.expires)fail('Review the application reset again.');
  const groups=body.groups;
  if(current.plan.groups&&(!Array.isArray(groups)||!groups.length||new Set(groups).size!==groups.length||groups.some(id=>!current.plan.groups.some(group=>group.id===id))))
   fail('Select at least one reviewed reset category.',400);
  pending=undefined;
  const fresh=context();
  if(fresh.data!==current.ctx.data||fresh.config!==current.ctx.config)fail('Reset location changed after review.');
  return backend.apply(fresh,current.plan,{ensureIdle,ensureBefore,beforeReset:async()=>{if(dependencies)await dependencies.apply(current.dependency,verifyOwner);},lock,verifyOwner,selection:groups});
 }
 return {action};
}
module.exports={create,createDependencies};
