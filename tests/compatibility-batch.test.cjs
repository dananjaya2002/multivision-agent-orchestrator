'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),p=require('node:path');
const {create,normalize,busy}=require('../dashboard/connections/compatibility-batch.cjs');
const a='a'.repeat(64),b='b'.repeat(64),f='f'.repeat(64),owner='only-owner',dir=p.resolve('owned-synthetic');
const review={action:'review',runtime:'codex',model:'selected-model',fingerprint:a,workspaceRevision:f};
const newFixture=()=>({approved:true,mode:'fixture',state:'ready',revision:f,workspacePath:dir,fixtures:[{path:'probe.txt'},{path:'check-fixture.cjs'}]});
const missing={status:'unavailable',code:'scoped_lane_unavailable'};
const pass={status:'passed',code:'verified_native_read',proofSha256:a};
const stages={read:pass,edit:missing,test:missing,delegate:{status:'blocked',code:'native_owner_action'}};
function context({run=async()=>({stages,cleanup:'verified'}),at=0}={}){
 const s={};let modelHash=a,fixture=newFixture(),active=at,job,runs=0,counter=0;
 const api=create({data:dir,readState:()=>s,withState:async cb=>cb(s),binding:()=>modelHash,
  afterBinding:async()=>modelHash,workspace:()=>fixture,now:()=>active,
  random:size=>Buffer.alloc(size,++counter),observe:x=>{job=x;},
  providers:{codex:{team:r=>[{role:'ceo',model:r.model},{role:'notetaker',model:r.model}],
   supports:()=>true,run:async x=>{runs++;return run(x);}}}});
 return {s,api,job:()=>job,runs:()=>runs,setHash:x=>{modelHash=x;},setFixture:x=>{fixture=x;},jump:t=>{active=t;}};
}
test('one exact review, four independent receipts, native block not a failed check; compact commitment before deferred removal',async()=>{
 let c,cleaned=false;
 c=context({run:async({fixture,selection,ownerId,batchId})=>{
  assert.equal(ownerId,owner);assert.equal(selection.model,review.model);assert.equal(fixture.revision,f);
  assert.equal(c.api.listing(owner)[0].status,'running');assert.equal(busy(c.s),true);
  return {stages,cleanup:'verified',removeOwnedScratch:()=>{const row=c.api.listing(owner).find(r=>r.batchId===batchId);
   assert.equal(row.cleanup,'pending');assert.equal(row.stages.read.status,'passed');cleaned=true;return true;}};
 }});
 const {review:r}=await c.api.action(owner,review);
 assert.equal(c.runs(),0);assert.equal(r.approval,'Routine (temporary team only)');
 assert.deepEqual(r.team.map(x=>x.model),['selected-model','selected-model']);
 await assert.rejects(()=>c.api.action('not-owner',{action:'run',reviewId:r.id}),/Review the selected/);
 const {batchId}=await c.api.action(owner,{action:'run',reviewId:r.id});
 await assert.rejects(()=>c.api.action(owner,{action:'run',reviewId:r.id}),/Review the selected/);
 await c.job();
 const row=c.api.listing(owner)[0];assert.equal(row.batchId,batchId);
 assert.equal(row.stages.read.status,'passed');assert.equal(row.stages.delegate.status,'blocked');assert.equal(row.stages.edit.status,'unavailable');
 assert.equal(row.cleanup,'verified');assert.equal(cleaned,true);
 assert.deepEqual(c.api.listing('other'),[]);
});
test('workspace/revision, lease, model, extra arguments, and owner verification are enforced',async()=>{
 const c=context();
 await assert.rejects(()=>c.api.action(owner,{...review,workspacePath:dir}),/Extra options/);
 const r=(await c.api.action(owner,review)).review;
 c.setFixture({...newFixture(),revision:'0'.repeat(64)});
 await assert.rejects(()=>c.api.action(owner,{action:'run',reviewId:r.id}),/changed/);
 assert.equal(c.runs(),0);
 c.setFixture(newFixture());
 const r2=(await c.api.action(owner,review)).review;
 c.setHash(b);
 await assert.rejects(()=>c.api.action(owner,{action:'run',reviewId:r2.id}),/changed/);
 c.setHash(a);const r3=(await c.api.action(owner,review)).review;
 c.jump(120001);await assert.rejects(()=>c.api.action(owner,{action:'run',reviewId:r3.id}),/Review the selected/);
 await assert.rejects(()=>c.api.action(owner,review,()=>false),/owner could not be verified/);
 assert.equal(c.runs(),0);
});
test('malformed provider proof cannot leak output or score as passed; unknown cleanup stays reserved',async()=>{
 const x=normalize({read:{...pass,rawTranscript:'never expose'},delegate:{...pass,proofSha256:'no'},test:{status:'passed',code:'verified_native_fixed_check',proofSha256:a}});
 assert.equal(x.read.status,'failed');assert.equal(x.delegate.status,'failed');assert.equal(x.test.status,'passed');
 assert.doesNotMatch(JSON.stringify(x),/rawTranscript|never expose/);
 const c=context({run:async()=>({stages,cleanup:'retained',removeOwnedScratch:()=>{throw Error('Must not execute');}})});
 const r=(await c.api.action(owner,review)).review;
 await c.api.action(owner,{action:'run',reviewId:r.id});await c.job();
 assert.equal(c.api.listing(owner)[0].cleanup,'retained');assert.equal(busy(c.s),true);
 await assert.rejects(()=>c.api.action(owner,review),/needs cleanup review/);
});
test('an interrupted native turn retains a fixed blocked reason and never exposes raw error text',()=>{
 const x=normalize({edit:{status:'blocked',code:'native_turn_interrupted'}});
 assert.equal(x.edit.status,'blocked');
 assert.match(x.edit.reason,/interrupted/);
 assert.equal(normalize({edit:{status:'passed',code:'native_turn_interrupted',proofSha256:a}}).edit.status,'failed');
 assert.equal(normalize({edit:{status:'blocked',code:'native_turn_interrupted',error:'private output'}}).edit.status,'failed');
});
test('retained native work awaiting verified exit is visible without exposing the private pane',async()=>{
 const c=context({run:async()=>({stages:{...stages,edit:{status:'blocked',code:'generation_blocked'}},cleanup:'retained',cleanupReason:'native_work_exit_unverified'})});
 const r=(await c.api.action(owner,review)).review;
 await c.api.action(owner,{action:'run',reviewId:r.id});await c.job();
 const result=c.api.listing(owner)[0];
 assert.equal(result.cleanup,'retained');assert.equal(result.cleanupReason,'native_work_exit_unverified');
 assert.match(result.cleanupDetail,/may still be running/);
 assert.equal(busy(c.s),true);
});
test('compact receipt exposes only the fixed native pane identity diagnostic',async()=>{
 const blocked={status:'blocked',code:'native_pane_identity_mismatch',identityReason:'shell_pid_changed'};
 const c=context({run:async()=>({stages:{...stages,delegate:blocked},cleanup:'verified'})});
 const r=(await c.api.action(owner,review)).review;
 await c.api.action(owner,{action:'run',reviewId:r.id});await c.job();
 const saved=c.api.listing(owner)[0].stages.delegate;
 assert.equal(saved.status,'blocked');assert.equal(saved.code,blocked.code);assert.equal(saved.identityReason,blocked.identityReason);
 assert.match(saved.reason,/pinned PowerShell process changed/);
 const normalized=normalize({...stages,read:{...blocked,identityReason:'raw secret'},delegate:{...blocked,rawOutput:'raw secret'}});
 assert.equal(normalized.read.status,'failed');assert.equal(normalized.delegate.status,'failed');
 assert.doesNotMatch(JSON.stringify(normalized),/raw secret/);
});
test('a changed runtime invalidates saved success without blocking cleanup of stopped disposable files',async()=>{
 let c; c=context({run:async()=>{c.setHash(b);return {stages,cleanup:'verified'};}});
 const r=(await c.api.action(owner,review)).review;
 await c.api.action(owner,{action:'run',reviewId:r.id});await c.job();
 const saved=c.api.listing(owner)[0];
 assert.equal(saved.stale,true);assert.equal(saved.stages.read.code,'runtime_changed');
 assert.equal(saved.stages.test.status,'unavailable');assert.equal(saved.cleanup,'verified');
});

test('compact cleanup records only whitelisted provider reasons after preserving scores',async()=>{
 for(const reason of ['scratch_windows_busy','untrusted text with raw absolute path']){
  const c=context({run:async()=>({stages,cleanup:'verified',removeOwnedScratch:async()=>({removed:false,reason})})});
  const r=(await c.api.action(owner,review)).review;
  await c.api.action(owner,{action:'run',reviewId:r.id});await c.job();
  const record=c.s.dashboardCompatibilityBatches[0];
  assert.equal(record.cleanup,'retained');assert.equal(record.stages.read.status,'passed');
  assert.equal(record.cleanupReason,reason==='scratch_windows_busy'?reason:undefined);
  const listed=c.api.listing(owner)[0];
  if(reason==='scratch_windows_busy')assert.match(listed.cleanupDetail,/Windows still held files/);
  else assert.equal(listed.cleanupDetail,undefined);
  assert.doesNotMatch(JSON.stringify(c.s),/untrusted text/);
 }
});

test('owner may open only the current published batch and never expose endpoint data',async()=>{
 const s={};let job,release,started,opens=0;
 const wait=new Promise(r=>release=r),ready=new Promise(r=>started=r);
 const descriptor={socket:'private-socket',binary:'private-executable',pid:123};
 const api=create({data:dir,readState:()=>s,withState:async cb=>cb(s),binding:()=>a,afterBinding:async()=>a,
  workspace:newFixture,now:()=>123,observe:x=>job=x,random:n=>Buffer.alloc(n,1),
  liveViewer:{bind:input=>input===descriptor?descriptor:null,open:async(b,still)=>{assert.equal(b,descriptor);assert.equal(still(),true);opens++;return {opened:true,reason:'Opened'};}},
  providers:{codex:{team:()=>[],supports:()=>true,run:async({publishLive,reportPhase})=>{
   publishLive(descriptor);reportPhase('read_delegate');reportPhase('read_delegate');reportPhase('private-socket');started();await wait;
   publishLive(null);return {stages,cleanup:'verified'};
  }}}});
 const r=(await api.action(owner,review)).review;
 const {batchId}=await api.action(owner,{action:'run',reviewId:r.id});await ready;
 assert.equal(api.listing(owner)[0].liveAvailable,true);
 assert.deepEqual(api.listing(owner)[0].activity.map(x=>x.phase),['starting','session_ready','read_delegate']);
 assert.doesNotMatch(JSON.stringify(api.listing(owner)),/private-socket|private-executable/);
 assert.equal((await api.action('other',{action:'open-live',batchId})).opened,false);
 assert.equal((await api.action(owner,{action:'open-live',batchId:'abcdef0123'})).opened,false);
 await assert.rejects(()=>api.action(owner,{action:'open-live',batchId,socket:'foreign'}),/exact running/);
 assert.equal((await api.action(owner,{action:'open-live',batchId})).opened,true);
 release();await job;
 assert.equal((await api.action(owner,{action:'open-live',batchId})).opened,false);
 assert.equal(api.listing(owner)[0].liveAvailable,false);assert.equal(opens,1);
 assert.deepEqual(api.listing(owner)[0].activity.map(x=>x.phase),['starting','session_ready','read_delegate','cleanup','finished']);
});

test('initialization and dependent-stage reasons stay distinct and never score a pass',()=>{
 for(const code of ['native_initialization_mismatch','native_initialization_unverified','native_initialization_interrupted','native_previous_worker_unverified']){
  const valid=normalize({edit:{status:'blocked',code}}).edit;
  assert.equal(valid.status,'blocked');assert.equal(valid.code,code);
  assert.match(valid.reason,/initialization|previous specialist/);
  assert.equal(normalize({edit:{status:'passed',code,proofSha256:a}}).edit.status,'failed');
  assert.equal(normalize({edit:{status:'blocked',code,error:'private output'}}).edit.status,'failed');
 }
});
