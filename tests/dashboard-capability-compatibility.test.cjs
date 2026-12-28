'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const c=require('../dashboard/connections/capability-compatibility.cjs');
const runtimeFingerprint='d'.repeat(64);
const model='gpt-selected-codex',owner='owner-one',request={runtime:'codex',model,capability:'edit',executionPath:'direct',runtimeFingerprint};
test('catalog presents separate direct and managed evidence lanes, independent of a roster',()=>{
 const provider={id:'codex',models:[{id:model}],codexAccount:'connected',capabilityBindings:{[model]:runtimeFingerprint}};
 const {models:[{checks}]}=c.describeCapabilityCompatibility(provider,true);
 assert.equal(checks.length,8);
 assert.deepEqual(checks.filter(r=>r.runnable).map(r=>[r.capability,r.executionPath]),[
  ['read','direct'],['edit','direct'],['test','direct']]);
 assert.ok(checks.filter(r=>r.executionPath!=='direct').every(r=>!r.runnable));
 assert.ok(c.describeCapabilityCompatibility({...provider,codexAccount:'missing'},true).models[0].checks.every(r=>!r.runnable));
 assert.equal(c.targetCapability({...request,executionPath:'managed-worker'}),null);
 assert.equal(c.targetCapability({...request,capability:'delegate'}),null);
 const withProfile=c.describeCapabilityCompatibility({...provider,managedCodexProfileReady:true},true).models[0].checks;
 const managed=withProfile.filter(r=>r.executionPath!=='direct'&&r.runnable).map(r=>[r.capability,r.executionPath]);
 assert.deepEqual(managed,process.platform==='win32'?[['read','managed-worker'],['delegate','managed-coordinator']]:[]);
 if(process.platform==='win32'){
  const direct=c.targetCapability({...request,capability:'read'});
  const managedRead=c.targetCapability({...request,capability:'read',executionPath:'managed-worker'});
  assert.notEqual(direct.profileIdentity,managedRead.profileIdentity);
 }
});
test('latest attempt and last pass survive rerun independently and are exact evidence',()=>{
 const state={},target=c.targetCapability(request),now=Date.now();
 assert.equal(c.begin(state,owner,target,'1234567890',now),true);
 assert.equal(c.begin(state,owner,target,'2222222222',now),false);
 assert.equal(c.finish(state,'other',target,'1234567890',{result:'passed'},now+10),false);
 assert.equal(c.finish(state,owner,target,'1234567890',{result:'passed',reason:'Verified native receipt'},now+10),true);
 assert.equal(c.begin(state,owner,target,'2222222222',now+20),true);
 let [r]=c.publicResults(state,owner,now+21);
 assert.equal(r.latest.running,true);assert.equal(r.lastPass.taskId,'1234567890');
 assert.equal(c.finish(state,owner,target,'1234567890',{result:'passed'},now+30),false);
 assert.equal(c.finish(state,owner,target,'2222222222',{result:'failed',reason:'No receipt'},now+30),true);
 [r]=c.publicResults(state,owner,now+30);
 assert.equal(r.latest.result,'failed');assert.equal(r.lastPass.taskId,'1234567890');
 for(const changed of [{model:'another'},{executionPath:'managed-worker'},{profileIdentity:'other'},{version:'next'},{runtimeFingerprint:'e'.repeat(64)}])
  assert.equal(c.lookupCapabilityEvidence(state,owner,{...target,...changed}),null);
 assert.deepEqual(c.publicResults(state,'other'),[]);
 state.dashboardCapabilityChecks[0].version='old';
 assert.deepEqual(c.publicResults(state,owner),[]);
});
test('a timed-out native response can never create a pass',()=>{
 const state={},target=c.targetCapability(request),now=Date.now();
 c.begin(state,owner,target,'1234567890',now);
 assert.equal(c.publicResults(state,owner,now+241000)[0].latest.result,'failed');
 c.finish(state,owner,target,'1234567890',{result:'passed',reason:'Late'},now+241000);
 assert.equal(c.publicResults(state,owner,now+241000)[0].lastPass,null);
});

test('native checksum identity changes with OpenCode endpoint, context, or executable fingerprint',()=>{
 const {fingerprint,nativeStamp}=require('../dashboard/connections/runtime-binding.cjs');
 const stamp=nativeStamp(process.execPath);
 const bound={id:'localtrial/probe',provider:'localtrial',nativeId:'probe',context:8192,baseURL:'http://127.0.0.1:18084/v1'};
 const original=fingerprint('opencode',stamp,bound);
 assert.match(original,/^[a-f0-9]{64}$/);
 assert.notEqual(fingerprint('opencode',stamp,{...bound,context:4096}),original);
 assert.notEqual(fingerprint('opencode',stamp,{...bound,baseURL:'http://127.0.0.1:18085/v1'}),original);
 assert.notEqual(fingerprint('opencode',[...stamp,'new-binary'],bound),original);
 assert.equal(fingerprint('opencode',stamp,{...bound,baseURL:'https://model.invalid/v1'}),null);
 assert.equal(fingerprint('opencode',stamp,{id:'localtrial/probe'}),null);
 assert.equal(c.begin({},owner,c.targetCapability({...request,runtimeFingerprint:null}),'1234567890'),false);
});

test('OpenCode managed Edit and fixed QA use distinct approved-fixture lanes; managed read remains unavailable',()=>{
 const model='localtrial/qwen3-instruct-4b';
 const provider={id:'opencode',models:[],directModels:[{id:model}],capabilityBindings:{[model]:runtimeFingerprint}};
 const noProfile=c.describeCapabilityCompatibility(provider,true).models[0].checks;
 assert.equal(noProfile.find(x=>x.capability==='read'&&x.executionPath==='managed-worker').runnable,false);
 const withProfile=c.describeCapabilityCompatibility({...provider,managedCodexProfileReady:true},true).models[0].checks;
 const read=withProfile.find(x=>x.capability==='read'&&x.executionPath==='managed-worker');
 const edit=withProfile.find(x=>x.capability==='edit'&&x.executionPath==='managed-worker');
 const qa=withProfile.find(x=>x.capability==='test'&&x.executionPath==='managed-worker');
 assert.equal(read.runnable,false);
 assert.equal(edit.runnable,process.platform==='win32');
 assert.equal(edit.requiresApprovedWorkspace,process.platform==='win32'?true:undefined);
 assert.equal(qa.runnable,process.platform==='win32');
 if(process.platform==='win32'){
  assert.equal(qa.requiresApprovedWorkspace,true);
  assert.equal(qa.workspacePurpose,'fixed-qa');
  assert.equal(qa.label,'Run fixed check');
  assert.notEqual(qa.profileIdentity,edit.profileIdentity);
 }
 assert.equal(read.profileIdentity,undefined);
 if(process.platform==='win32')assert.match(edit.profileIdentity,/^[a-f0-9]{64}$/);
 else assert.equal(edit.profileIdentity,undefined);
 assert.equal(withProfile.find(x=>x.capability==='read'&&x.executionPath==='direct').runnable,true);
 assert.match(read.reason,/report|cleanup/i);
 assert.equal(c.targetCapability({runtime:'opencode',model:'localtrial/other',capability:'read',executionPath:'managed-worker',runtimeFingerprint}),null);
});