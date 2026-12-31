'use strict';
// Active-task release command: authenticated, verified retirement and locked persistence.
const crypto=require('node:crypto');
const evidence=require('./resource-evidence.cjs');
const {sameWorker,assignmentWorkerMatches,eligible,archiveReport,readArchive,finalize,publicReceipt}=evidence;
const SETTLED=new Set(['idle','done']);
async function release(session,task,role,args,env){
 const c=require('../common.cjs'),broker=require('../worker-bridge.cjs'),runner=require('../runner.cjs');
 if(args.length!==1||typeof args[0]!=='string'||args[0].trim().length<8||args[0].length>1000)throw new Error('release requires one bounded reason');
 function current(st){
  const {session:s,task:t}=broker.assertCeoCaller(st,env);
  if(s.id!==session.id||t.id!==task.id)throw new Error('Active task changed');
  if(t.cancelRequestedAt||t.background&&Date.now()>=Date.parse(t.deadlineAt))throw new Error('Task cancelled or deadline expired');
  return {s,t,r:s.workers[role]};
 }
 function pending(st,id){const {s,t,r}=current(st),p=t.lifecycleRequest,receipt=(t.resourceReleases||[]).find(x=>x.id===id);if(p?.action!=='release'||p.receiptId!==id||p.role!==role||!receipt||!sameWorker(r,receipt)||t.assignmentIds?.[role]!==receipt.assignmentId||!assignmentWorkerMatches(t,role,r))throw new Error('Release reservation or worker identity changed');return {s,t,r,receipt};}
 const id=await c.withState(async st=>{
  const {s,t,r}=current(st);
  const all=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
  if(!Array.isArray(all))throw new Error('Invalid live roster');
  await broker.validateLive(s,'ceo',all);
  if(t.lifecycleRequest){
   const p=t.lifecycleRequest;if(p.action!=='release'||p.role!==role)throw new Error('Another lifecycle request is active');
   const {receipt}=pending(st,p.receiptId);readArchive(t,receipt);return receipt.id;
  }
  eligible(t,role,r);
  const {live}=await broker.validateLive(s,role,all),adapter=require('../agent-adapters.cjs').forRecord(r);
  if(!SETTLED.has(live.agent_status)||!live.interactive_ready||adapter.interactiveBlocker(await adapter.getReport(r,'visible',30,{timeoutMs:10000})))throw new Error('Specialist is busy, blocked or not interactive; preserve it');
  if((t.resourceReleases||[]).length>=64)throw new Error('Task release history limit reached; owner inspection required');
  const id=crypto.randomBytes(12).toString('hex'),report=archiveReport(t,role,id);
  t.resourceReleases??=[];t.resourceReleases.push({id,role,name:r.name,paneId:r.paneId,workspaceId:r.workspaceId,initializationToken:r.initializationToken,harness:require('../agent-adapters.cjs').forRecord(r).id,...(Object.hasOwn(r,'runtimeContractVersion')?{runtimeContractVersion:r.runtimeContractVersion}:{}),projectIdentity:r.projectIdentity,checkoutIdentity:r.checkoutIdentity,...(r.nativeSessionId?{nativeSessionId:r.nativeSessionId}:{}),...(r.harness==='opencode'?{opencodeSessionId:r.opencodeSessionId}:{}),assignmentId:t.assignmentIds[role],requestedAt:c.ISO(),status:'prepared',report});
  t.lifecycleRequest={action:'release',role,receiptId:id,at:c.ISO()};return id;
 });
 let result;
 try{
  await require('./specialist-lifecycle.cjs').waitForExit(async()=>c.withState(async st=>{
   const {s,t,r,receipt}=pending(st,id);readArchive(t,receipt);
   const all=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
   if(!Array.isArray(all))throw new Error('Invalid live roster');
   await broker.validateLive(s,'ceo',all);
   if(r.phase!=='exited'){
    if(!r.exitRequestedAt)await broker.validateLive(s,role,all);
    await runner.tryRetire(s.id,role,s,all,[]);
   }
   const fresh=s.workers[role];if(!sameWorker(fresh,receipt))throw new Error('Worker identity changed during release');
   if(fresh.phase==='exited'){result=finalize(t,fresh,receipt,c.ISO());return {exited:true,exitRequested:true};}
   if(fresh.exitRequestedAt){receipt.status='exit_pending';receipt.exitRequestedAt=fresh.exitRequestedAt;}
   return {exited:false,exitRequested:!!fresh.exitRequestedAt};
  }));
 }catch(e){
  await c.withState(st=>{
   const s=st.sessions[session.id],t=s?.tasks.find(x=>x.id===task.id),r=s?.workers[role],p=t?.lifecycleRequest,receipt=t?.resourceReleases?.find(x=>x.id===id);
   if(p?.receiptId!==id||!receipt||!sameWorker(r,receipt))return;
   if(r.exitRequestedAt||r.phase==='exited'){receipt.status='exit_pending';receipt.exitRequestedAt=r.exitRequestedAt||null;}
   else{receipt.status='refused';receipt.finishedAt=c.ISO();delete t.lifecycleRequest;}
  });
  const recorded=c.readState().sessions[session.id]?.tasks.find(x=>x.id===task.id)?.resourceReleases?.find(x=>x.id===id);
  if(recorded?.status==='verified')return {role,released:true,receipt:publicReceipt(recorded),notice:'Release already verified; no duplicate exit sent.'};
  throw new Error('Specialist exit not verified; inspect owned worker before allocating a replacement. '+String(e.message).slice(0,240));
 }
 // The registry is authoritative; report metadata is a derived snapshot.
 let metadataUpdated=false;
 try{await c.withState(st=>{const saved=st.sessions[session.id]?.tasks.find(x=>x.id===task.id);if(saved){require('../tasks/report-store.cjs').record(saved);metadataUpdated=true;}});}catch{} // Verified exit and archival evidence already persisted; do not repeat shutdown for a metadata I/O failure.
 return {role,released:true,receipt:result,metadata_updated:metadataUpdated,notice:'Verified graceful exit; capacity freed. Archived report and engineering milestones retained.'+(metadataUpdated?'':' Report metadata snapshot could not be refreshed; inspect authenticated task status.')};
}
module.exports={...evidence,release};
