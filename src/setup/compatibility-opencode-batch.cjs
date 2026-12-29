'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ev=require('./compatibility-opencode-evidence.cjs'),ids=require('../project-identity.cjs');
const REV=/^[a-f0-9]{64}$/, feature=/^Feature status: (?:draft|ready)\n$/;
const blocked=(code='generation_blocked')=>Object.assign(Error('The scoped native diagnostic could not finish.'),{code});
const label=(status,code,proofSha256)=>({status,code,...(proofSha256?{proofSha256}:{})});
const initial=()=>({read:label('blocked','native_proof_missing'),edit:label('unavailable','scoped_lane_unavailable'),
 test:label('unavailable','scoped_lane_unavailable'),delegate:label('blocked','native_proof_missing')});
const nonce=()=>crypto.randomBytes(12).toString('hex');
function approved(input,{workspace=require('./capability-test-workspace.cjs').status}={}){
 const {fixture,batchId,ownerId}=input;
 if(!ev.BATCH.test(batchId||'')||!REV.test(ownerId||'')||!REV.test(fixture?.revision||'')||
  typeof fixture.path!=='string'||!path.isAbsolute(fixture.path))throw blocked('fixture_unverified');
 const actual=ids.directory(fixture.path),data=path.dirname(path.dirname(actual.path));
 if(!ids.samePath(actual.path,path.join(data,'capability-test-workspace','workspace')))throw blocked('fixture_unverified');
 const status=()=>workspace({data,ownerId});
 const snap=status();
 if(!snap?.approved||snap.mode!=='fixture'||!['ready','edited'].includes(snap.state)||snap.revision!==fixture.revision||
    !ids.equal(actual,ids.directory(snap.workspacePath)))throw blocked('fixture_unverified');
 const stable=()=>{
  const current=status();
  return current.approved===true&&current.revision===fixture.revision&&ids.equal(actual,ids.directory(current.workspacePath));
 };
 const files={};
 for(const name of ['check-fixture.cjs','probe.txt']){
  const dest=path.join(actual.path,name),before=fs.lstatSync(dest,{bigint:true});
  if(!before.isFile()||before.nlink!==1n||before.isSymbolicLink()||before.size>8192n||
     !ids.samePath(fs.realpathSync.native(dest),dest))throw blocked('fixture_unverified');
  const descriptor=fs.openSync(dest,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
   const stamp=x=>[x.dev,x.ino,x.nlink,x.size,x.ctimeNs,x.mtimeNs].join(':');
   const bytes=Buffer.alloc(Number(before.size));
   if(stamp(fs.fstatSync(descriptor,{bigint:true}))!==stamp(before)||fs.readSync(descriptor,bytes,0,bytes.length,0)!==bytes.length||
      stamp(fs.fstatSync(descriptor,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(dest,{bigint:true}))!==stamp(before))throw blocked('fixture_unverified');
   files[name]=bytes;
  }finally{fs.closeSync(descriptor);}
 }
 const probe=files['probe.txt'].toString('utf8');
 if(!feature.test(probe)||!stable())throw blocked('fixture_unverified');
 return {data,files,stable,feature:probe.trim(),fileHash:ev.sha(files['probe.txt'])};
}
async function runIsolated(input,{open,approve=approved,now=Date.now,nonceToken=nonce,supportsAllStages=false}={}){
 const stages=initial(),id=input.batchId,model=input.selection?.model,wholeDeadline=now()+420000;
 const limits=new Set(['fixture_unverified','runtime_unverified','generation_blocked','native_proof_missing',...ev.generationCodes,...native().preflightCodes]);
 const code=e=>limits.has(e?.code)?e.code:'native_proof_missing';
 const blockedStage=e=>({...label('blocked',code(e)),...(code(e)==='native_pane_identity_mismatch'&&
  typeof e?.identityReason==='string'&&Object.hasOwn(native().identityReasons,e.identityReason)?{identityReason:e.identityReason}:{})});
 // Native four-stage applicability is known before any pane initialization.
 const markExtended=()=>{stages.edit=label('blocked','generation_blocked');stages.test=label('blocked','generation_blocked');};
 if(supportsAllStages)markExtended();
 let source,team,coordinator,cleanup='verified',cleanupReason,removeOwnedScratch,opening=false,slotSafe=true,delegation=null,readiness;
 try{
  source=approve(input);
  if(input.selection?.runtime!=='opencode'||!REV.test(input.selection.fingerprint||'')||!model)throw blocked('runtime_unverified');
  const assignmentId=nonceToken(),ticket=nonceToken();
  if(!ev.TOKEN.test(assignmentId)||!ev.TOKEN.test(ticket))throw blocked('runtime_unverified');
  opening=true;team=await open({input,source,assignmentId,ticket});
  const scope=b=>({id:b.id,cwd:b.cwd,model:b.model});
  // Optional, fixed signals in private scratch only; never award a pass.
  const note=(phase,reason)=>{try{team.note?.(phase,reason);}catch{}};
  const checkRole=b=>b&&b.group===team.id&&b.endpoint===team.endpoint&&b.model===model;
  const checkSource=()=>{if(!source.stable()||!team.unchanged())throw blocked('fixture_unverified');};
  const canGenerate=async()=>{if(now()>=wholeDeadline||!slotSafe||!await team.idle(coordinator))throw blocked();};
  const perform=async (target,kind,aid,phaseDetails={})=>{
   if(now()>=wholeDeadline)throw blocked();
   const snapshot=await team.snapshot(target),binding=scope(target),baseline=ev.prior(snapshot,binding);
   if(!baseline||target===coordinator&&!ev.retainsReadiness(snapshot,binding,readiness))
    throw blocked('native_proof_missing');
   const prompt=ev.instruction(kind,id,aid),notBefore=now(),deadline=Math.min(wholeDeadline,notBefore+65000);
   if(Object.hasOwn(ev.REQUESTS,kind)||['collect','check'].includes(kind))
    await team.arm(target,{batchId:id,assignmentId:aid,ticket:kind==='request'?ticket:nonceToken(),
     nativeId:target.id,model:target.model,stage:kind,expires:deadline,...phaseDetails});
   const raw=await team.turn(target,prompt,{deadline});
   if(now()>deadline||!await team.idle(target))throw blocked();
   return {raw,expected:{prompt,baseline,notBefore,deadline,batchId:id,assignmentId:aid}};
  };
  const request=async(kind,aid)=>{
   await canGenerate();checkSource();
   const out=await perform(coordinator,kind,aid);
   const expected={...out.expected,phase:kind,sidecar:await team.receipt(kind)};
   const intent=ev.intent(out.raw,scope(coordinator),expected);
   if(!intent)throw blocked(ev.generationFailure(out.raw,scope(coordinator),expected)||'native_proof_missing');
   if(!await team.idle(coordinator))throw blocked();
   return intent;
  };
  async function runWorker({role,kind,aid,requestIdle,verify,arm={}}){
   let worker,proof,error,at=now();
   try{
    await canGenerate();slotSafe=false;
    worker=await team.launch(role);
    if(!checkRole(worker)||!ev.sameGroup(coordinator,worker)||!await team.idle(coordinator))throw blocked('runtime_unverified');
    const out=await perform(worker,kind,aid,arm);
    proof=await verify(out,scope(worker),requestIdle);
    checkSource();
    if(!proof)throw blocked(ev.generationFailure(out.raw,scope(worker),{...out.expected,phase:kind})||'native_proof_missing');
   }catch(e){error=e;}
   let exited;
   if(worker)try{
    if(await team.idle(worker))exited=ev.exitReceipt(worker,await team.stop(worker),proof?.nativeIdle??at);
    if(exited)slotSafe=true;
   }catch{}
   if(error)throw error;
   if(!exited)throw blocked('native_proof_missing');
   return {...proof,exit:exited};
  }
  const extended=typeof team.validFixture==='function';
  if(extended)markExtended();
  coordinator=await team.launch('coordinator');
  if(!checkRole(coordinator))throw blocked('runtime_unverified');
  // Match managed OpenCode startup: a verified, clean no-tool native turn in
  // the same selected coordinator session, before any phase is armed.
  await canGenerate();checkSource();
  if(typeof team.unarmed!=='function'||!await team.unarmed())throw blocked('native_proof_missing');
  const seed=nonceToken(),binding=scope(coordinator),baseline=ev.prior(await team.snapshot(coordinator),binding);
  if(!ev.TOKEN.test(seed)||baseline?.count!==0)throw blocked('native_proof_missing');
  const token='ROLE_READY_'+seed.slice(0,12),prompt=ev.readinessInstruction(token),notBefore=now(),deadline=Math.min(wholeDeadline,notBefore+25000);
  const acknowledgment=await team.turn(coordinator,prompt,{deadline});
  if(now()>deadline||!await team.idle(coordinator))throw blocked();
  checkSource();
  readiness=ev.verifyReadiness(acknowledgment,binding,{prompt,token,baseline,notBefore,deadline});
  if(!readiness||!await team.unarmed())throw blocked('native_proof_missing');
  try{
   input.reportPhase?.('read_delegate');
   const intent=await request('request',assignmentId);
   const read=await runWorker({role:'reader',kind:'read',aid:assignmentId,requestIdle:intent.nativeIdle,
    verify:({raw,expected},b,requestIdle)=>ev.workerRead(raw,b,{...expected,fileHash:source.fileHash,feature:source.feature,requestIdle})});
   stages.read=label('passed','verified_native_read',ev.sha(JSON.stringify([read.receiptHash,read.exit.digest,input.selection.fingerprint])));
   await canGenerate();checkSource();
   let done;
   try{done=await perform(coordinator,'collect',assignmentId,{workerProof:read.receiptHash,reportHash:ev.sha(read.report),report:read.report});}
   catch(e){note('collect','turn_did_not_settle');throw e;}
   const wanted={...done.expected,phase:'collect',sidecar:await team.receipt('collect'),worker:{...read,exitedAt:read.exit.at}};
   const checked=ev.inspectIntent(done.raw,scope(coordinator),wanted),collect=checked.proof;
   note('collect',checked.reason);
   if(!collect)throw blocked(ev.generationFailure(done.raw,scope(coordinator),wanted)||'native_proof_missing');
   checkSource();delegation={intent,collect};
  }catch(e){
   if(stages.read.status!=='passed'||code(e)==='fixture_unverified')stages.read=blockedStage(e);
   stages.delegate=blockedStage(e);
  }
  if(extended){
   try{
    input.reportPhase?.('edit');
    if(!team.validFixture('editor','draft'))throw blocked('fixture_unverified');
    const aid=nonceToken(),asked=await request('request-edit',aid);
    const patch=await runWorker({role:'editor',kind:'edit',aid,requestIdle:asked.nativeIdle,verify:({raw,expected},b,requestIdle)=>{
     if(!team.validFixture('editor','ready'))return null;
     return ev.editor(raw,b,{...expected,requestIdle,beforeHash:ev.sha('Feature status: draft\n'),afterHash:ev.sha('Feature status: ready\n')});
    }});
    if(!team.validFixture('editor','ready'))throw blocked('fixture_unverified');
    stages.edit=label('passed','verified_native_edit',ev.sha(JSON.stringify([asked.receiptHash,patch.receiptHash,patch.exit.digest,input.selection.fingerprint])));
   }catch(e){stages.edit=blockedStage(e);}
   try{
    input.reportPhase?.('test');
    if(!team.validFixture('qa','ready'))throw blocked('fixture_unverified');
    const aid=nonceToken(),asked=await request('request-check',aid);
    const probeHash=ev.sha('Feature status: ready\n'),checkHash=ev.sha(source.files['check-fixture.cjs']);
    const run=await runWorker({role:'qa',kind:'check',aid,requestIdle:asked.nativeIdle,arm:{probeHash,checkHash},
     verify:async ({raw,expected},b,requestIdle)=>{
      if(!team.validFixture('qa','ready'))return null;
      return ev.fixedQa(raw,b,{...expected,requestIdle,probeHash,checkHash,sidecar:await team.receipt('check')});
     }});
    if(!team.validFixture('qa','ready'))throw blocked('fixture_unverified');
    stages.test=label('passed','verified_native_fixed_check',ev.sha(JSON.stringify([asked.receiptHash,run.receiptHash,run.exit.digest,input.selection.fingerprint])));
   }catch(e){stages.test=blockedStage(e);}
  }
  try{
   if(await team.idle(coordinator)){
    const gone=ev.exitReceipt(coordinator,await team.stop(coordinator),delegation?.collect.nativeIdle??0);
    note('coordinator-exit',gone?'verified':'original_shell_unverified');
    if(gone&&delegation)stages.delegate=label('passed','verified_native_delegation',ev.sha(JSON.stringify([
     delegation.intent.receiptHash,stages.read.proofSha256,delegation.collect.receiptHash,gone.digest])));
   }else note('coordinator-exit','coordinator_not_idle');
  }catch(e){note('coordinator-exit','verification_unavailable');throw e;}
 }catch(error){
  for(const k of Object.keys(stages))if(!['passed','unavailable'].includes(stages[k].status))stages[k]=blockedStage(error);
  if(coordinator)try{if(await team.idle(coordinator))await team.stop(coordinator);}catch{}
 }finally{
  if(team){
   if(typeof team.targetStillCurrent==='function'&&Object.values(stages).some(s=>s.status==='passed')){
    let current=false;try{current=await team.targetStillCurrent()&&source.stable();}catch{}
    if(!current)for(const k of Object.keys(stages))if(stages[k].status==='passed')stages[k]=label('blocked','runtime_unverified');
   }
   try{
    const report=await team.cleanup(stages);
    cleanup=report?.status==='verified'?'verified':'retained';
    if(cleanup==='retained')cleanupReason=native().cleanupCodes.includes(report?.reason)?report.reason:'native_shutdown_unverified';
    if(cleanup==='verified'&&report.ticket&&typeof team.removeOwnedScratch==='function')
     removeOwnedScratch=async()=>team.removeOwnedScratch(report.ticket)===true;
   }catch{cleanup='retained';cleanupReason='native_shutdown_unverified';}
  }else if(opening){cleanup='retained';cleanupReason='native_shutdown_unverified';}
 }
 // The controller gates restart and complete success on cleanup separately.
 // Preserve exact stage receipts and causes instead of masking all with shutdown.
 return {stages,cleanup,...(cleanupReason?{cleanupReason}:{}),...(removeOwnedScratch?{removeOwnedScratch}:{})};
}
function native(){return require('./compatibility-opencode-native.cjs');}
function supports(selection){
 try{return native().supports(selection)===true;}catch{return false;}
}
async function run(input){
 if(!supports(input?.selection)){
  const stages=initial();
  stages.read=label('unavailable','runtime_unverified');stages.delegate=label('unavailable','runtime_unverified');
  return {stages,cleanup:'verified'};
 }
 return runIsolated(input,{open:native().open,supportsAllStages:true});
}
function team(selection){return ['coordinator','reader','editor','qa'].map(role=>({role,runtime:'opencode',model:selection.model}));}
module.exports={supports,team,run,runIsolated,approved};
