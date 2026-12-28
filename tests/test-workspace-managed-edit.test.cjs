'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {prepare,verify,prompt,target}=require('../dashboard/connections/test-workspace-managed-edit.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const identity={directory:path=>({path,schema:1,device:'1',inode:'2'}),equal:require('../src/project-identity.cjs').equal,samePath:(a,b)=>a===b};
const model='localtrial/qwen3-instruct-4b',ceoModel='gpt-6-luna',owner='synthetic-owner';
const cfg={useModelOverrides:true,agents:[{role:'ceo',harness:'codex',model:ceoModel,ceoBrokerMcp:true,appsEnabled:false,mcpSelectionOnly:true,mcpServers:{}},
 {role:'engineer',harness:'opencode',model,opencodeReviewed:true,appsEnabled:false,mcpServers:{}}]};
const selection=()=>target({cfg,runtime:'opencode',model,fingerprint:'c'.repeat(64)});
const workspace={approved:true,state:'ready',mode:'fixture',workspacePath:'C:\\owned',fixtureFile:'probe.txt',baseline:'Feature status: draft',expectedEdit:'Feature status: ready'};
function fixture(){
 const selected=selection(),plan=prepare(owner,workspace,selected,1000,identity),id='a'.repeat(24),taskId='c'.repeat(10),report='synthetic report';
 const projectIdentity=plan.workspace,checkoutIdentity=plan.workspace,scope={implementation:true,testing:false,required_roles:['engineer'],excluded_roles:[],qa_test_paths:[],
   opencode_edit:{role:'engineer',paths:['probe.txt'],version:'2.5.0',model}};
 const anchored={kind:'plain-folder-edit-v1',head:null,branch:null,indexFingerprint:'plain-folder-edit-v1',dirty:true,
  fingerprint:'before',manifest:{'check-fixture.cjs':sha('fixed check'),'probe.txt':plan.before}};
 const handoff={...anchored,fingerprint:'after',manifest:{...anchored.manifest,'probe.txt':plan.after}};
 const base={name:'engineer-run',paneId:'pane',workspaceId:'work',initializationToken:'assigned',harness:'opencode',projectIdentity,checkoutIdentity,
  opencodeSessionId:'ses_example'};
 const worker={...base,model,phase:'exited',opencodeV2:{taskId,shellPid:43},exitShellPid:43,exitedAt:new Date(3000).toISOString()};
 const t={id:taskId,folderProjectId:taskId,projectKey:'folder-'+taskId,ownerId:owner,projectIdentity,checkoutIdentity,worktreePath:plan.workspace.path,mode:'implementation',
  oneTimeFolder:true,plainFolderEdit:true,plainFolderFiles:['probe.txt'],checkoutMode:'plain_folder',allowFileEdits:true,taskScope:scope,
  createdAt:new Date(2000).toISOString(),approvedAt:new Date(2000).toISOString(),goal:plan.goal,state:'reported',opencodeEditModel:model,ceoDispatched:true,
  assignmentIds:{engineer:id},assignmentWorkers:{engineer:{...base,assignmentId:id,promptHash:'d'.repeat(64),dispatchedNotBefore:2100}},assignmentResults:{engineer:{assignmentId:id,outcome:'completed',
   nativeEditEvidence:{taskId,assignmentId:id,receiptHash:'a'.repeat(64),files:[{path:'probe.txt',beforeHash:plan.before,afterHash:plan.after}]}}},
  reportsRead:{engineer:worker.exitedAt},delegations:{engineer:'idle'},gitCheckpoint:anchored,assignmentCheckpoints:{engineer:anchored},engineerHandoff:handoff,
  assignmentAttempts:[{id,role:'engineer',status:'completed',reportSha256:sha(report)}],
  resourceReleases:[{...base,role:'engineer',assignmentId:id,status:'verified',exitVerifiedAt:worker.exitedAt}]};
 const state={sessions:{one:{projectKey:t.projectKey,ownerId:owner,projectIdentity,ceo:{harness:'codex',model:ceoModel,brokerMcp:{taskId}},workers:{engineer:worker},tasks:[t]}}};
 return {selected,plan,t,worker,state,check:()=>verify(plan,{...workspace,state:'edited'},selected,state,4000,{identity,readArchive:()=>report})};
}
test('only exact configured reviewed OpenCode Engineer and coordinator can prepare a task',()=>{
 assert.ok(selection());
 assert.equal(target({cfg,runtime:'opencode',model:'wrong',fingerprint:'c'.repeat(64)}),null);
 assert.equal(target({cfg,runtime:'opencode',model,fingerprint:'stale'}),null);
 assert.equal(target({cfg,runtime:'codex',model,fingerprint:'c'.repeat(64)}),null);
 assert.equal(prepare(owner,{...workspace,state:'edited'},selection(),1000,identity),null);
 assert.match(prompt(fixture().plan),/existing_files exactly \["probe.txt"\]/);
});
test('verified pass requires exactly one native managed assignment, fixture outcome, and archived worker exit',()=>{
 const f=fixture();assert.deepEqual(f.check(),{status:'passed',reason:'The exact OpenCode Engineer edited only probe.txt through Herdr, and MultiVision verified the native edit and worker exit.',taskId:f.t.id});
 for(const alter of [
  x=>delete x.t.assignmentResults.engineer.nativeEditEvidence,
  x=>x.worker.model='another-model',
  x=>x.worker.phase='ready',
  x=>x.t.resourceReleases[0].status='prepared',
  x=>x.t.resourceReleases[0].opencodeSessionId='ses_other',
  x=>x.t.assignmentAttempts[0].reportSha256='0'.repeat(64),
  x=>x.t.engineerHandoff.manifest['check-fixture.cjs']='wrong',
  x=>x.state.sessions.one.tasks.push({...x.t,id:'aaaaaaaaaa'}),
  x=>x.t.taskScope.testing=true
 ]){
  const x=fixture();alter(x);assert.equal(x.check().status,'unverified');
 }
 assert.equal(verify(f.plan,{...workspace,state:'edited'},{...f.selected,fingerprint:'d'.repeat(64)},f.state,4000,{identity}).status,'unverified');
 assert.equal(verify(f.plan,workspace,f.selected,{sessions:{}},4000,{identity}).status,'awaiting-native');
});
