'use strict';
// One reviewed batch, one immutable model/fixture and one provider-owned team.
const crypto=require('node:crypto'),p=require('node:path');
const VERSION='model-compatibility-batch-v1',CAPABILITIES=Object.freeze(['read','edit','test','delegate']);
const HASH=/^[0-9a-f]{64}$/,ID=/^[0-9a-f]{10}$/,MODEL=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const reasons=Object.freeze({
 verified_native_read:'The exact managed worker read the synthetic fixture and exited.',
 verified_native_delegation:'The same coordinator collected the actual scoped worker result.',
 fixture_unverified:'The reviewed synthetic fixture could not be verified.',
 runtime_unverified:'The selected native runtime or model could not be verified.',
 generation_blocked:'The isolated model turn did not complete. No capability pass was inferred.',
 native_proof_missing:'The exact native capability evidence was not verified.',
 native_duplicate_tool_calls:'The selected model repeated the one-time native request. No duplicate action was accepted.',
 native_output_truncated:'The selected model reached its output limit before producing valid native evidence.',
 native_patch_receipt_missing:'The exact native Codex patch receipt could not be verified.',
 native_initialization_mismatch:'The isolated specialist completed initialization but returned an incorrect acknowledgement twice. No assignment was sent.',
 native_initialization_unverified:'The isolated specialist initialization could not be verified. No assignment was sent.',
 native_initialization_interrupted:'The isolated specialist initialization was interrupted. No assignment was sent.',
 native_previous_worker_unverified:'Skipped because the previous specialist exit could not be verified.',
 native_turn_interrupted:'The exact native Codex turn was interrupted. No capability pass was inferred.',
 native_fixed_receipt_missing:'The exact native Codex fixed check receipt could not be verified.' ,
 scoped_lane_unavailable:'This managed capability is not yet available for the selected runtime.',
 cleanup_unverified:'Disposable cleanup could not be verified. Nothing outside the owned scratch was changed.',
 native_owner_action:'The isolated native runtime stopped for owner review. No approval was supplied.',
 native_pane_identity_mismatch:'The exact test pane identity could not be verified.',
 native_shell_not_ready:'The test PowerShell did not become ready in time.',
 native_executable_mismatch:'The test pane did not resolve the reviewed OpenCode executable and version.',
 native_version_probe_failed:'The test pane could not run the reviewed OpenCode version check.',
 native_version_probe_timeout:'The test pane did not confirm its OpenCode version in time.',
 runtime_changed:'The selected native runtime or model changed during this run.',
 unexpected_failure:'The isolated compatibility run could not finish.'
});
const verified=new Map([['read','verified_native_read'],['delegate','verified_native_delegation'],
 ['edit','verified_native_edit'],['test','verified_native_fixed_check']]);
const moreReasons={verified_native_edit:'The exact managed worker applied the approved synthetic edit and exited.',
 verified_native_fixed_check:'The exact managed worker ran the approved fixed synthetic check and exited.'};
const pass=(stage,code)=>verified.get(stage)===code;
const reason=code=>reasons[code]||moreReasons[code];
const statuses=['passed','failed','blocked','unavailable'];
const cleanupDetails=Object.freeze({
 native_shutdown_unverified:'The exact named Herdr endpoint could not be confirmed stopped.',
 native_work_exit_unverified:'The isolated native assignment may still be running. Review its retained test session before another run.',
 native_server_exit_unverified:'The named endpoint stopped, but its owned native server process exit was not confirmed.',
 native_runner_exit_unverified:'The isolated task runner exit was not confirmed.',
 scratch_owner_unverified:'The disposable scratch ownership or inventory could not be verified.',
 scratch_windows_busy:'Windows still held files in the verified disposable scratch.',
 scratch_removal_failed:'The verified disposable scratch could not be removed.'
});
const own=(o,k)=>o&&Object.hasOwn(o,k);
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===keys;
const failure=(status,code)=>Object.freeze({status,code,reason:reason(code)});
const noEvidence=()=>failure('failed','native_proof_missing');
const modelKey=x=>['codex','opencode'].includes(x?.runtime)&&typeof x.model==='string'&&MODEL.test(x.model)&&
 typeof x.fingerprint==='string'&&HASH.test(x.fingerprint);
function normalize(stages){
 return Object.fromEntries(CAPABILITIES.map(k=>{
  const value=own(stages,k)?stages[k]:null;
  if(!value||!statuses.includes(value.status)||typeof value.code!=='string'||
    !(own(reasons,value.code)||own(moreReasons,value.code)))return [k,noEvidence()];
  if(value.status==='passed')return [k,exact(value,'code,proofSha256,status')&&pass(k,value.code)&&HASH.test(value.proofSha256||'')?
   {...failure(value.status,value.code),proofSha256:value.proofSha256}:noEvidence()];
  // The native preflight may attach one fixed identity category, never raw pane output.
  if(value.code==='native_pane_identity_mismatch'&&value.status==='blocked'&&exact(value,'code,identityReason,status')){
   const categories=require('../../src/setup/compatibility-opencode-native.cjs').identityReasons;
   if(typeof value.identityReason==='string'&&own(categories,value.identityReason))return [k,{...failure(value.status,value.code),
    identityReason:value.identityReason,reason:reason(value.code)+' '+categories[value.identityReason]}];
  }
  return [k,exact(value,'code,status')&&!own(moreReasons,value.code)&&!value.code.startsWith('verified_')?
   failure(value.status,value.code):noEvidence()];
 }));
}
function records(state){return Array.isArray(state.dashboardCompatibilityBatches)?state.dashboardCompatibilityBatches:[];}
const busy=state=>records(state).some(r=>r.status==='running'||r.cleanup==='pending'||r.cleanup==='retained');
function view(state,ownerId,match=()=>true){
 return records(state).filter(r=>r.ownerId===ownerId&&r.contract===VERSION&&ID.test(r.batchId||'')).map(r=>({
  batchId:r.batchId,contract:r.contract,selection:r.selection,createdAt:r.createdAt,finishedAt:r.finishedAt??null,
  status:r.status,cleanup:r.cleanup,stale:!match(r.selection),
  ...(Array.isArray(r.activity)?{activity:r.activity.filter(x=>phases.includes(x?.phase)&&Number.isFinite(x.at)).slice(-7).map(({phase,at})=>({phase,at}))}:{}),
  ...(r.cleanup==='retained'&&own(cleanupDetails,r.cleanupReason)?{cleanupReason:r.cleanupReason,cleanupDetail:cleanupDetails[r.cleanupReason]}:{}),
  ...(r.stages?{stages:r.stages}:{})
 }));
}
const problem=(message,status=409)=>Object.assign(Error(message),{status});
const REVIEW_MS=120000;
const phases=['starting','session_ready','read_delegate','edit','test','cleanup','finished'];
function create({data,readState,withState,binding,afterBinding=binding,workspace,providers,now=Date.now,
 random=crypto.randomBytes,conflicting=(s,t)=>s.dashboardCapabilityChecks?.some(r=>!r.latest?.finishedAt&&r.latest?.deadline>t)||
  s.dashboardDirectRoleTests?.some(r=>!r.finishedAt&&r.deadline>t),
 observe=promise=>{void promise.catch(()=>undefined);},liveViewer=require('../../src/setup/compatibility-live-view.cjs')
 }={}){
 // Scalar synchronous selectors re-check inside the state lock; actual runtime
 // discovery is supplied by the owner route before/after a run.
 let pending,active,opening=false;
 const fixtureOf=(ownerId,revision)=>{
  const w=workspace(ownerId);
  if(!w?.approved||w.mode!=='fixture'||!['ready','edited'].includes(w.state)||w.revision!==revision||
   !HASH.test(revision||'')||typeof w.workspacePath!=='string'||!p.isAbsolute(w.workspacePath)||
   w.fixtures?.map(x=>x.path).sort().join(',')!=='check-fixture.cjs,probe.txt')return null;
  return Object.freeze({path:w.workspacePath,revision});
 };
 const selectionOf=x=>Object.freeze({runtime:x.runtime,model:x.model,fingerprint:x.fingerprint});
 const lookup=selection=>modelKey(selection)&&binding(selection.runtime,selection.model)===selection.fingerprint;
 const listing=ownerId=>view(readState(),ownerId,lookup).map(row=>{
  const current=active?.ownerId===ownerId&&active.batchId===row.batchId?active:null;
  return {...row,liveAvailable:row.status==='running'&&!!current?.binding,
   activity:current?.activity.slice()||row.activity||[]};
 });
 async function action(ownerId,body,verify=()=>true){
  if(typeof ownerId!=='string'||!ownerId||!verify(readState()))throw problem('Dashboard owner could not be verified.',403);
  if(body?.action==='open-live'){
   if(!exact(body,'action,batchId')||!ID.test(body.batchId||''))throw problem('Choose one exact running compatibility test.',400);
   const selected=active,binding=selected?.binding;
   const still=()=>active===selected&&selected?.ownerId===ownerId&&selected.batchId===body.batchId&&!!binding&&selected.binding===binding&&
    records(readState()).some(r=>r.ownerId===ownerId&&r.batchId===body.batchId&&r.status==='running')&&verify(readState());
   if(opening||!still())return {opened:false,reason:'The running test session is not ready or has finished. Refresh results.'};
   opening=true;
   try{return await liveViewer.open(binding,still);}finally{opening=false;}
  }
  if(body?.action==='review'){
   if(!exact(body,'action,fingerprint,model,runtime,workspaceRevision')||!modelKey(body)||!HASH.test(body.workspaceRevision||''))
    throw problem('Choose one reviewed model and synthetic workspace. Extra options are not accepted.',400);
   pending=undefined;
   if(busy(readState())||conflicting(readState(),now()))throw problem('A compatibility diagnostic is running or needs cleanup review.');
   const selection=selectionOf(body),fixture=fixtureOf(ownerId,body.workspaceRevision),provider=providers?.[selection.runtime];
   if(!lookup(selection))throw problem('Refresh Connections. The selected runtime or model changed.');
   if(!fixture)throw problem('Create or refresh the owner-approved synthetic workspace.');
   if(!provider?.supports(selection,data))throw problem('A shared managed compatibility test is not available for this runtime and model.');
   const id=random(20).toString('hex'),expires=now()+REVIEW_MS;
   pending={id,expires,ownerId,selection,fixture,provider};
   return {review:{id,expires,selection,fixture,approval:'Routine (temporary team only)',capabilities:CAPABILITIES,
    team:provider.team(selection),scope:selection.runtime==='codex'?
     'One synthetic workspace and one temporary team. Routine covers the scoped coordinator tools and the fixed read and check only. Shell and patch approvals stay native. Live roles and settings do not change.':
     'One synthetic workspace and one temporary team. Native approvals stay with you. Live roles and settings do not change.'}};
  }
  if(!exact(body,'action,reviewId')||body.action!=='run'||typeof body.reviewId!=='string')
   throw problem('Confirm an exact compatibility review. Extra options are not accepted.',400);
  const plan=pending;
  if(!plan||body.reviewId!==plan.id||ownerId!==plan.ownerId||now()>=plan.expires)
   throw problem('Review the selected compatibility run again.');
  pending=undefined;
  const {selection,fixture,provider}=plan,batchId=random(5).toString('hex');
  if(!lookup(selection)||await afterBinding(selection.runtime,selection.model)!==selection.fingerprint)
   throw problem('The selected model or workspace changed. Review it again.');
  await withState(state=>{
   const current=fixtureOf(ownerId,fixture.revision),at=now();
   if(!verify(state))throw problem('Dashboard owner could not be verified.',403);
   if(busy(state)||conflicting(state,at))throw problem('A compatibility diagnostic is running or needs cleanup review.');
   if(!lookup(selection)||!current||current.path!==fixture.path||!provider.supports(selection,data)||
      records(state).some(r=>r.batchId===batchId))throw problem('The selected model or workspace changed. Review it again.');
   state.dashboardCompatibilityBatches=[...records(state).slice(-29),{
    ownerId,batchId,selection,contract:VERSION,fixtureRevision:fixture.revision,createdAt:at,status:'running',cleanup:'pending'}];
  });
  const find=state=>records(state).find(r=>r.batchId===batchId&&r.ownerId===ownerId&&r.contract===VERSION&&
   r.selection.runtime===selection.runtime&&r.selection.model===selection.model&&r.selection.fingerprint===selection.fingerprint&&r.fixtureRevision===fixture.revision);
  const finish=async()=>{
   let output,afterValid=false;
   const current={ownerId,batchId,binding:null,closed:false,activity:[{phase:'starting',at:now()}]};
   active=current;
   const live=()=>active===current&&find(readState())?.status==='running';
   const reportPhase=phase=>{
    if(!live()||!phases.includes(phase)||current.activity.some(r=>r.phase===phase))return;
    current.activity.push({phase,at:now()});
   };
   const publishLive=value=>{
    if(!live())return;
    if(value===null){current.binding=null;current.closed=true;return;}
    if(current.closed||current.binding)return;
    try{current.binding=liveViewer.bind(value,{runtime:selection.runtime,batchId,data});}catch{return;}
    if(current.binding)reportPhase('session_ready');
   };
   try{output=await provider.run({data,selection,fixture,batchId,ownerId,publishLive,reportPhase});}catch{output=null;}
   publishLive(null);reportPhase('cleanup');
   try{afterValid=lookup(selection)&&await afterBinding(selection.runtime,selection.model)===selection.fingerprint;}catch{}
   let stages=normalize(output?.stages);
   if(!output)stages=Object.fromEntries(CAPABILITIES.map(k=>[k,failure('blocked','unexpected_failure')]));
   if(!afterValid)stages=Object.fromEntries(CAPABILITIES.map(k=>[k,stages[k].status==='unavailable'?stages[k]:failure('blocked','runtime_changed')]));
   await withState(state=>{
    const record=find(state);
    if(!record||record.status!=='running'||record.cleanup!=='pending')throw problem('The compatibility run identity changed.');
    Object.assign(record,{stages,status:'finished',finishedAt:now(),activity:current.activity.slice()});
   });
   // Verified resource shutdown precedes this function; only the provider may
   // remove its exact scratch. The compact receipt is already committed.
   let clean=false,cleanupReason=output?.cleanupReason;
   if(output?.cleanup==='verified'){
    try{
     const result=typeof output.removeOwnedScratch==='function'?await output.removeOwnedScratch():true;
     clean=result===true||result?.removed===true&&result.reason==='verified';
     if(!clean)cleanupReason=result?.reason;
    }catch{}
   }
   await withState(state=>{
    const record=find(state);
    if(record?.status==='finished'&&record.cleanup==='pending'){
     record.cleanup=clean?'verified':'retained';
     current.activity.push({phase:'finished',at:now()});record.activity=current.activity.slice();
     if(!clean&&own(cleanupDetails,cleanupReason))record.cleanupReason=cleanupReason;
    }
   });
   if(active===current)active=null;
  };
  observe(Promise.resolve().then(finish));
  return {batchId};
 }
 return {listing,action};
}
function passedCapabilities(state,ownerId,provider){
 const result=Object.create(null);
 if(!ownerId||!provider||!['codex','opencode'].includes(provider.id)||provider.cached)return result;
 for(const [model,fingerprint] of Object.entries(provider.capabilityBindings||{})){
  if(!MODEL.test(model)||!HASH.test(fingerprint||''))continue;
  const last=records(state||{}).filter(r=>r.ownerId===ownerId&&r.contract===VERSION&&ID.test(r.batchId||'')&&r.selection?.runtime===provider.id&&r.selection.model===model&&r.selection.fingerprint===fingerprint).at(-1);
  result[model]=last?.status==='finished'&&last.cleanup==='verified'?CAPABILITIES.filter(k=>{
   const stage=last.stages?.[k];return stage?.status==='passed'&&pass(k,stage.code)&&HASH.test(stage.proofSha256||'');
  }):[];
 }
 return result;
}
module.exports={VERSION,CAPABILITIES,normalize,view,busy,create,passedCapabilities};