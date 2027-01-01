'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const temp=fs.realpathSync.native(os.tmpdir()),root=fs.realpathSync.native(fs.mkdtempSync(path.join(temp,'mv-workflow-authority-'))),project=path.join(root,'project');fs.mkdirSync(project);fs.writeFileSync(path.join(project,'requirements.txt'),'Synthetic workflow fixture\n');
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(root,'data');process.env.HSO_CONFIG=path.join(root,'organization.json');process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(root,'mock.json');fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,workspaces:[],panes:[],agents:[],calls:[],fixtureEndpointReady:true}));
const config={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,agents:['ceo','engineer','qa','notetaker'].map(role=>({role,model:'choose-with-codex',effort:'low',instructions:role+'.md'})),projects:[]};fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
const c=require('../src/common.cjs'),manager=require('../src/manager.cjs'),here=require('../src/tasks/current-folder-task.cjs'),a=require('../src/tasks/workflow-authority.cjs'),plans=require('../src/tasks/workflow-plan.cjs');
const sid='workflow_authority_fixture_123';let snapshot,taskId;
test.before(async()=>{await manager.registerSession({session_id:sid,cwd:project});const accepted=await here.workHere(sid,'Implement a bounded synthetic sample and verify its result.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer','qa']);taskId=accepted.task_id;snapshot=c.readState();assert.equal(accepted.state,'queued');});
after(()=>{assert.equal(path.dirname(root),temp);assert.ok(path.basename(root).startsWith('mv-workflow-authority-'));fs.rmSync(root,{recursive:true,force:true});});
const derive=(state=snapshot,cfg=c.config())=>a.derive(state,sid,taskId,cfg,c.localOwnerId());
const clone=()=>structuredClone(snapshot),getTask=state=>state.sessions[sid].tasks.find(t=>t.id===taskId);

test('actual approved directory task derives workflow authority with pinned specialists and required independent checks',()=>{
 const task=getTask(snapshot),authority=derive();assert.equal(authority.taskId,taskId);assert.equal(authority.coordinatorId,task.directoryAgentPlan.ceo.id);assert.deepEqual(authority.allowedCapabilities,['edit','read','test']);assert.deepEqual(authority.requiredCapabilities,['edit','test']);
 assert.deepEqual(authority.requiredAgentIds,[task.directoryAgentPlan.engineer.id,task.directoryAgentPlan.qa.id].sort());assert.equal(authority.members.some(m=>m.id===authority.coordinatorId),false);
 const proposal={schema:1,steps:[{id:'edit',goal:'Edit approved source',capability:'edit',dependsOn:[],agentId:task.directoryAgentPlan.engineer.id},{id:'check',goal:'Check approved changes',capability:'test',dependsOn:['edit'],agentId:task.directoryAgentPlan.qa.id}]};
 assert.equal(plans.create(proposal,authority).steps.length,2);
});

test('foreign owner, changed index, unreviewed or invalid directory scope and substituted checkout fail closed',()=>{
 assert.throws(()=>a.derive(snapshot,sid,taskId,c.config(),'f'.repeat(64)));
 for(const mutate of [s=>s.taskIndex[taskId].sessionId='different',s=>getTask(s).ownerId='f'.repeat(64),s=>getTask(s).approvedAt=null,s=>getTask(s).directoryWork=false,s=>getTask(s).directoryFilePolicy='invalid',s=>getTask(s).soloAgentId='f'.repeat(16),s=>getTask(s).checkoutIdentity.inode='0',s=>getTask(s).directoryAgentPlan.engineer.id=getTask(s).directoryAgentPlan.qa.id]){const altered=clone();mutate(altered);assert.throws(()=>derive(altered));}
});

test('current model, runtime, permission, agent membership and team settings cannot silently widen authority',()=>{
 for(const mutate of [cfg=>cfg.agents.find(x=>x.role==='engineer').model='changed',cfg=>cfg.agents.find(x=>x.role==='engineer').appsEnabled=cfg.agents.find(x=>x.role==='engineer').appsEnabled===false,cfg=>cfg.agents.find(x=>x.role==='notetaker').harness='opencode',cfg=>cfg.agents=cfg.agents.filter(x=>x.role!=='qa'),cfg=>cfg.agents.find(x=>x.role==='engineer').guidance='New unapproved instructions']){const changed=structuredClone(c.config());mutate(changed);assert.throws(()=>derive(snapshot,changed));}
 const before=derive(),cosmetic=structuredClone(c.config());cosmetic.agents.find(x=>x.role==='engineer').displayName='Renamed engineer';assert.deepEqual(derive(snapshot,cosmetic),before);
});

test('scope fingerprint binds original objective and deadline but not mutable report and assignment bookkeeping',()=>{
 const before=derive();const changed=clone(),task=getTask(changed);task.goal='Another objective';assert.notEqual(derive(changed).scopeFingerprint,before.scopeFingerprint);
 const deadline=clone();getTask(deadline).deadlineAt=new Date(Date.parse(getTask(deadline).deadlineAt)+1000).toISOString();assert.notEqual(derive(deadline).scopeFingerprint,before.scopeFingerprint);
 const less=clone();getTask(less).taskScope.required_roles=[];assert.notEqual(derive(less).scopeFingerprint,before.scopeFingerprint);
 const progress=clone();getTask(progress).reportsRead={engineer:new Date().toISOString()};getTask(progress).state='running';assert.deepEqual(derive(progress),before);
});

test('selected saved team can use a different eligible coordinator while keeping its exact specialist IDs',async()=>{
 const catalog=require('../src/config/team-catalog.cjs'),owner=c.localOwnerId(),teamId='1234567890abcdef',lead=catalog.rosterId('notetaker'),writer=catalog.rosterId('engineer'),checker=catalog.rosterId('qa'),folder=path.join(root,'selected-team');fs.mkdirSync(folder);
 await c.withState(state=>{state.dashboardAgentPlans={...state.dashboardAgentPlans,[owner]:{agents:[],teams:[{id:teamId,name:'Synthetic product team',mode:'delegating',agents:[lead,writer,checker],coordinator:lead}]}};});
 const id='workflow_selected_coordinator_123';await manager.registerSession({session_id:id,cwd:folder});
 const accepted=await here.workHere(id,'Implement a bounded sample in the selected team.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer','qa'],teamId);
 const state=c.readState(),authority=a.derive(state,id,accepted.task_id,c.config(),owner);assert.equal(authority.coordinatorId,lead);assert.deepEqual(authority.members.map(m=>m.id).sort(),[writer,checker].sort());
 const changed=structuredClone(state);changed.dashboardAgentPlans[owner].teams[0].coordinator=writer;assert.throws(()=>a.derive(changed,id,accepted.task_id,c.config(),owner));
 const removed=structuredClone(state);removed.dashboardAgentPlans[owner].teams[0].agents=[lead,writer];assert.throws(()=>a.derive(removed,id,accepted.task_id,c.config(),owner));
});

test('an optional checker remains eligible without silently converting it into a required owner gate',async()=>{
 const folder=path.join(root,'optional-checker');fs.mkdirSync(folder);const id='workflow_optional_check_123';await manager.registerSession({session_id:id,cwd:folder});
 const accepted=await here.workHere(id,'Implement a bounded sample without a required checker.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer']);
 const state=c.readState(),authority=a.derive(state,id,accepted.task_id,c.config(),c.localOwnerId());assert.deepEqual(authority.requiredCapabilities,['edit']);assert.ok(authority.allowedCapabilities.includes('test'));
 const writer=state.sessions[id].tasks[0].directoryAgentPlan.engineer.id;assert.equal(plans.create({schema:1,steps:[{id:'edit',goal:'Edit approved sample',capability:'edit',agentId:writer,dependsOn:[]}]},authority).steps.length,1);
 const changed=structuredClone(state);changed.dashboardAgentPlans[c.localOwnerId()].defaultTeamEnabled=false;assert.throws(()=>a.derive(changed,id,accepted.task_id,c.config(),c.localOwnerId()),/Default Team is disabled/);
});

test('initial native workflow candidates cannot disguise a writer or pinned verifier as read-only',async()=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),changed=JSON.parse(original);
 changed.agents.find(x=>x.role==='engineer').capabilities=['edit','read'];
 changed.agents.find(x=>x.role==='qa').capabilities=['test','read'];
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(changed));
 try{
  const folder=path.join(root,'multi-capability');fs.mkdirSync(folder);const id='workflow_native_purpose_123';await manager.registerSession({session_id:id,cwd:folder});
  const accepted=await here.workHere(id,'Implement and verify a bounded synthetic sample.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),['engineer','qa']);
  const state=c.readState(),task=state.sessions[id].tasks[0],authority=a.derive(state,id,accepted.task_id,c.config(),c.localOwnerId());
  const writer=task.directoryAgentPlan.engineer.id,checker=task.directoryAgentPlan.qa.id,reader=task.directoryAgentPlan.notetaker.id;
  assert.deepEqual(authority.members.find(x=>x.id===writer).capabilities,['edit']);
  assert.deepEqual(authority.members.find(x=>x.id===checker).capabilities,['test']);
  assert.deepEqual(authority.members.find(x=>x.id===reader).capabilities,['read']);
  const base=[{id:'write',goal:'Implement sample',capability:'edit',dependsOn:['read'],agentId:writer},{id:'check',goal:'Verify sample',capability:'test',dependsOn:['write'],agentId:checker}];
  for(const agentId of [writer,checker])assert.throws(()=>plans.create({schema:1,steps:[...base,{id:'read',goal:'Read requirements',capability:'read',dependsOn:[],agentId}]},authority),/No eligible specialist/);
  assert.deepEqual(plans.create({schema:1,steps:[...base,{id:'read',goal:'Read requirements',capability:'read',dependsOn:[]}]},authority).steps.find(x=>x.id==='read').candidateAgentIds,[reader]);
 }finally{fs.writeFileSync(process.env.HSO_CONFIG,original);}
});

test('mixed native planning permits a single reviewed OpenCode editor only in the explicit plain-directory lane, with every edit pinned',()=>{
 const cfg=structuredClone(c.config());Object.assign(cfg.agents.find(a=>a.role==='engineer'),{harness:'opencode',model:'localtrial/qwen3-instruct-4b',opencodeReviewed:true,appsEnabled:false});cfg.agents.find(a=>a.role==='notetaker').capabilities=['read','edit'];
 const scope=require('../src/tasks/directory-team-policy.cjs').directoryPlan(cfg,['engineer','qa'],null,{git:false}),id='abcdef1234',fingerprint='a'.repeat(64);
 assert.throws(()=>a.preview(id,fingerprint,cfg,scope,null),/not verified/i); // Default owner admission stays closed until mixed native proof is integrated.
 const p=a.preview(id,fingerprint,cfg,scope,null,{mixed:true,git:false}),writer=p.roster.engineer.id,docs=p.roster.notetaker.id,checker=p.roster.qa.id;
 assert.deepEqual(p.authority.members.find(m=>m.id===writer).capabilities,['edit']);
 assert.throws(()=>a.preview(id,fingerprint,cfg,scope,null,{mixed:true,git:true}),/not verified/i);
 const steps=[{id:'write',goal:'Implement sample code',capability:'edit',dependsOn:[],agentId:writer},{id:'docs',goal:'Write sample documentation',capability:'edit',dependsOn:['write'],agentId:docs},{id:'check',goal:'Run independent checks',capability:'test',dependsOn:['docs'],agentId:checker}],graph=plans.create({schema:1,steps},p.authority);
 assert.doesNotThrow(()=>a.assertNativePlan(graph,p.roster));
 const unpinned=structuredClone(steps);delete unpinned[1].agentId;assert.throws(()=>a.assertNativePlan(plans.create({schema:1,steps:unpinned},p.authority),p.roster),/pin.*edit/i);
 const duplicate=structuredClone(steps);duplicate[1].agentId=writer;assert.throws(()=>a.assertNativePlan(plans.create({schema:1,steps:duplicate},p.authority),p.roster),/one.*OpenCode|OpenCode.*one/i);
});

test('an explicitly selected delegate-capable coordinator and editor work without CEO, Engineer or QA named agents',async()=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(original);
 cfg.agents=[{role:'lead',displayName:'Delivery Lead',capability:'delegate',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'ceo.md',guidance:'Coordinate the reviewed goal'},
  {role:'maker',displayName:'Content Maker',capability:'edit',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'engineer.md'}];
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));
 try{
  const owner=c.localOwnerId(),catalog=require('../src/config/team-catalog.cjs'),lead=catalog.rosterId('lead'),maker=catalog.rosterId('maker'),teamId='abcd1234abcd1234';
  await c.withState(state=>{state.dashboardAgentPlans={...state.dashboardAgentPlans,[owner]:{agents:[],teams:[{id:teamId,name:'Content team',mode:'delegating',agents:[lead,maker],coordinator:lead}],defaultTeamEnabled:false}};});
  const folder=path.join(root,'no-legacy-role-names');fs.mkdirSync(folder);const id='workflow_no_legacy_roles_123';await manager.registerSession({session_id:id,cwd:folder});
  const accepted=await here.workHere(id,'Write the bounded owner-reviewed example content.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),[],teamId);
  assert.equal(accepted.state,'queued');const state=c.readState(),task=state.sessions[id].tasks[0],authority=a.derive(state,id,accepted.task_id,c.config(),owner);
  assert.equal(authority.coordinatorId,lead);assert.deepEqual(authority.members,[{id:maker,capabilities:['edit']}]);assert.deepEqual(authority.requiredCapabilities,['edit']);assert.deepEqual(authority.allowedCapabilities,['edit','read']);
  assert.equal(task.taskScope.testing,false);assert.equal(task.directoryAgentPlan.ceo.id,lead);assert.equal(task.directoryAgentPlan.maker.id,maker);assert.ok(!task.directoryAgentPlan.qa&&!task.directoryAgentPlan.engineer);
  const plan=plans.create({schema:1,steps:[{id:'write',goal:'Write the approved example',capability:'edit',agentId:maker,dependsOn:[]}]},authority);assert.equal(plan.steps.length,1);
  assert.throws(()=>plans.create({schema:1,steps:[{id:'check',goal:'Run unapproved checks',capability:'test',dependsOn:[]}]},authority));
  const renamed=structuredClone(cfg);renamed.agents[0].displayName='New lead';renamed.agents[1].displayName='New maker';assert.deepEqual(a.derive(state,id,accepted.task_id,renamed,owner),authority);
  const changed=structuredClone(cfg);changed.agents[0].model='different';assert.throws(()=>a.derive(state,id,accepted.task_id,changed,owner));
  assert.equal(c.config().agents.some(x=>x.role==='ceo'),false); // transport alias must never rewrite owner configuration
 }finally{fs.writeFileSync(process.env.HSO_CONFIG,original);}
});
test('custom verifier is required only by the reviewed objective and cannot be replaced by the writer',async()=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(original);
 cfg.agents=[{role:'lead',capability:'delegate',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'ceo.md'},
  {role:'maker',capability:'edit',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'engineer.md'},
  {role:'auditor',capability:'test',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'qa.md'}];
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));
 try{
  const owner=c.localOwnerId(),catalog=require('../src/config/team-catalog.cjs'),lead=catalog.rosterId('lead'),maker=catalog.rosterId('maker'),auditor=catalog.rosterId('auditor'),teamId='abcd4321abcd4321';
  await c.withState(state=>{state.dashboardAgentPlans={...state.dashboardAgentPlans,[owner]:{agents:[],teams:[{id:teamId,name:'Verified team',mode:'delegating',agents:[lead,maker,auditor],coordinator:lead}],defaultTeamEnabled:false}};});
  for(const required of [[],[auditor]]){
   const verify=required.length!==0,folder=path.join(root,verify?'custom-required-verifier':'custom-optional-verifier');fs.mkdirSync(folder);const id=verify?'workflow_custom_required_123':'workflow_custom_optional_123';await manager.registerSession({session_id:id,cwd:folder});
   const accepted=await here.workHere(id,'Create the owner-reviewed example content.',async()=>true,async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),required,teamId);
   const state=c.readState(),task=state.sessions[id].tasks[0],authority=a.derive(state,id,accepted.task_id,c.config(),owner);assert.equal(task.taskScope.testing_role,'auditor');assert.deepEqual(authority.requiredCapabilities,verify?['edit','test']:['edit']);
   const edit={id:'edit',goal:'Write the example',capability:'edit',agentId:maker,dependsOn:[]},check={id:'check',goal:'Check the example',capability:'test',agentId:auditor,dependsOn:['edit']};
   if(verify)assert.throws(()=>plans.create({schema:1,steps:[edit]},authority),/omits a required capability/);else assert.doesNotThrow(()=>plans.create({schema:1,steps:[edit]},authority));
   assert.doesNotThrow(()=>plans.create({schema:1,steps:[edit,check]},authority));
   assert.throws(()=>plans.create({schema:1,steps:[edit,{...check,agentId:maker}]},authority),/No eligible specialist/);
   const changed=structuredClone(cfg);changed.agents.find(x=>x.role==='auditor').capability='read';assert.throws(()=>a.derive(state,id,accepted.task_id,changed,owner));
  }
 }finally{fs.writeFileSync(process.env.HSO_CONFIG,original);}
});
test('owner-reviewed current-folder inspection uses only selected read-only agents and private artifacts',async()=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(original);
 cfg.agents=[{role:'lead',capability:'delegate',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'ceo.md'},
  {role:'researcher',capability:'read',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'notetaker.md'},
  {role:'maker',capability:'edit',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'engineer.md'}];
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));
 try{
  const owner=c.localOwnerId(),catalog=require('../src/config/team-catalog.cjs'),lead=catalog.rosterId('lead'),researcher=catalog.rosterId('researcher'),maker=catalog.rosterId('maker'),teamId='ab123456ab123456';
  await c.withState(state=>{state.dashboardAgentPlans={...state.dashboardAgentPlans,[owner]:{agents:[],teams:[{id:teamId,name:'Research team',mode:'delegating',agents:[lead,researcher,maker],coordinator:lead}],defaultTeamEnabled:false}};});
  const folder=path.join(root,'research-directory');fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,'sample.txt'),'Synthetic reference\n');const id='workflow_directory_readonly_123';await manager.registerSession({session_id:id,cwd:folder});
  const models=async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),goal='Inspect the reference and report findings without making changes.';
  const denied=await here.workHere(id,goal,async message=>{assert.match(message,/read.only/i);return false;},models,[researcher],teamId,undefined,undefined,{readOnly:true});
  assert.equal(denied.state,'not_submitted');assert.equal(c.readState().sessions[id].tasks.length,0);
  const accepted=await here.workHere(id,goal,async message=>{assert.match(message,/read.only/i);return true;},models,[researcher],teamId,undefined,undefined,{readOnly:true});
  assert.equal(accepted.state,'queued');const task=c.readState().sessions[id].tasks[0],scope=require('../src/tasks/task-scope.cjs'),profile=require('../src/config/permission-profiles.cjs'),coord=require('../src/config/task-coordinator.cjs'),workspace=require('../src/tasks/task-workspace.cjs');
  assert.equal(task.mode,'read_only');assert.equal(task.allowFileEdits,false);assert.equal(task.artifactStorage,'private_read_only');assert.equal(task.checkoutMode,'direct');assert.ok(task.approvedAt);assert.equal(task.gitCheckpoint,null);
  assert.deepEqual(Object.keys(task.directoryAgentPlan).sort(),['ceo','researcher']);assert.equal(scope.testing(task),false);assert.equal(scope.allowed(task,'maker'),false);assert.deepEqual(scope.assignmentIdentity(task,'researcher'),{agentId:researcher,purpose:'read'});
  const selected=coord.forTask(c.config(),task);for(const role of ['ceo','researcher'])assert.equal(profile.launchSandbox(selected.agents.find(a=>a.role===role),'codex',task.mode,task),'read-only');
  assert.match(scope.scopeText(task),/read.only/i);assert.doesNotMatch(scope.scopeText(task),/Delegate requested creation and edits/);
  assert.equal(workspace.resolve(task).path,folder);assert.ok(!task.artifactPath.startsWith(folder+path.sep));assert.deepEqual(fs.readdirSync(folder),['sample.txt']);assert.equal(fs.readFileSync(path.join(folder,'sample.txt'),'utf8'),'Synthetic reference\n');
  assert.throws(()=>scope.assignmentIdentity(task,'maker'));assert.throws(()=>workspace.resolve({...task,allowFileEdits:true}));
  for(const change of [t=>delete t.taskScope,t=>delete t.directoryReadOnly,t=>t.directoryAgentPlan.researcher.capabilities=['read','edit'],t=>t.directoryCapabilityPlan.researcher=['edit'],t=>t.directoryAgentPlan.researcher.id=t.directoryAgentPlan.ceo.id,t=>t.directoryAgentPlan.researcher.runtime='opencode']){
   const changed=structuredClone(task);change(changed);assert.throws(()=>scope.allowed(changed,'researcher'));assert.throws(()=>workspace.resolve(changed));
  }
  // Parse a disposable synthetic native transcript through the actual evidence
  // collector and report history. No Codex process or tool was launched.
  const A=require('../src/assignments/assignment-evidence.cjs'),T=require('../src/assignments/assignment-attempts.cjs'),M=require('../src/tasks/task-milestones.cjs'),F=require('./execution-fixture.cjs'),R=require('../src/tasks/report-files.cjs'),crypto=require('node:crypto');
  const at=new Date().toISOString(),assignmentId=crypto.randomBytes(12).toString('hex'),worker={name:'synthetic-researcher',paneId:'pane-researcher',workspaceId:'workspace',initializationToken:'ROLE_READY_'+crypto.randomBytes(6).toString('hex'),codexSessionId:crypto.randomUUID(),cwd:folder,agentId:researcher,harness:'codex',phase:'ready',projectIdentity:task.projectIdentity,checkoutIdentity:task.checkoutIdentity,permissionProfileIdentity:task.permissionProfilePlan.researcher,sandboxMode:'read-only'};
  assert.throws(()=>A.start(task,'maker',assignmentId,null,at),/excluded/);
  T.begin(task,'researcher',assignmentId,'delegate',at);A.start(task,'researcher',assignmentId,null,at);task.specialists=['researcher'];task.assignmentWorkers={researcher:{...worker,assignmentId}};
  const final='The reference contains the synthetic sample. No files changed.\nHERDR_ASSIGNMENT_RESULT '+assignmentId+':{"outcome":"completed","requests":[]}',prompt='TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE researcher / MODE read_only\nCURRENT ASSIGNMENT ID: '+assignmentId+'.',codexHome=path.join(root,'read-only-codex-fixture');fs.mkdirSync(codexHome);
  F.write(codexHome,worker,[...F.initial(worker),...F.turn(worker,task,assignmentId,prompt,final,[])]);const captured=require('../src/evidence/qa-transcript.cjs').assignmentFinal(worker,task,'researcher',codexHome);assert.equal(captured,final);
  assert.equal(A.parseCapturedReport(task,'researcher',final.replace('"requests":[]','"requests":[],"qa":{"passed":true,"commands":["node --test"],"exitCodes":[0]}'),null,null),null);
  const report=A.parseCapturedReport(task,'researcher',captured,null,captured);assert.ok(report);const reportFile=R.workerCapture(task,'researcher',captured);task.workerReports={researcher:reportFile};task.reportsRead={researcher:at};task.delegations.researcher='done';assert.equal(A.record(task,'researcher',report,null,at),true);T.record(task,'researcher',report,captured,reportFile,null,at);assert.equal(A.completed(task,'researcher'),true);assert.deepEqual(M.completionGaps(task),[]);assert.equal(M.view(task).rows.find(r=>r.id==='qa_contract').status,'excluded');assert.equal(task.qaEvidence,undefined);assert.deepEqual(fs.readdirSync(folder),['sample.txt']);
 }finally{fs.writeFileSync(process.env.HSO_CONFIG,original);}
});
test('owner-selected verification policy is bound at admission and structured workflow authority, not a named role',async()=>{
 const original=fs.readFileSync(process.env.HSO_CONFIG,'utf8'),cfg=JSON.parse(original);
 cfg.agents=[{role:'lead',capability:'delegate',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'ceo.md'},
  {role:'maker',capability:'edit',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'engineer.md'},
  {role:'auditor',capability:'test',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'qa.md'},
  {role:'reviewer',capability:'test',harness:'codex',model:'choose-with-codex',effort:'low',instructions:'qa.md'}];
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(cfg));
 try{
  const owner=c.localOwnerId(),catalog=require('../src/config/team-catalog.cjs'),lead=catalog.rosterId('lead'),maker=catalog.rosterId('maker'),auditor=catalog.rosterId('auditor'),reviewer=catalog.rosterId('reviewer'),teamId='ab222222ab222222';
  await c.withState(state=>{state.dashboardAgentPlans={...state.dashboardAgentPlans,[owner]:{agents:[],teams:[{id:teamId,name:'Custom verification',mode:'delegating',agents:[lead,maker,auditor,reviewer],coordinator:lead}],defaultTeamEnabled:false}};});
  const models=async()=>({account:'connected',models:[{id:'choose-with-codex'}]}),goal='Create a bounded owner-approved example.',S=require('../src/tasks/task-scope.cjs'),M=require('../src/tasks/task-milestones.cjs');
  for(const verification of ['none','required']){
   const folder=path.join(root,'explicit-'+verification);fs.mkdirSync(folder);const sid='workflow_explicit_'+verification+'_123';await manager.registerSession({session_id:sid,cwd:folder});
   const edit={id:'edit',goal:'Write approved example',capability:'edit',agentId:maker,dependsOn:[]},check={id:'check',goal:'Independently check example',capability:'test',dependsOn:['edit']};
   if(verification==='required')await assert.rejects(here.workHere(sid,goal,async()=>{throw Error('Unexpected owner prompt');},models,[],teamId,undefined,{schema:1,steps:[edit]},{verification}),/omits a required capability/);
   const proposal={schema:1,steps:verification==='none'?[edit]:[edit,check]},accepted=await here.workHere(sid,goal,async message=>{assert.match(message,new RegExp('Independent verification: '+(verification==='none'?'excluded':'required')));return true;},models,[],teamId,undefined,proposal,{verification});
   const state=c.readState(),task=state.sessions[sid].tasks[0],authority=a.derive(state,sid,accepted.task_id,c.config(),owner);assert.equal(task.taskScope.verification_policy,verification);assert.equal(S.testingRequired(task),verification==='required');
   assert.deepEqual(authority.requiredCapabilities,verification==='none'?['edit']:['edit','test']);
   if(verification==='none'){assert.ok(!task.directoryAgentPlan.auditor&&!task.directoryAgentPlan.reviewer);assert.match(S.workerPolicy(task,'maker'),/do not run tests/);assert.throws(()=>plans.create({schema:1,steps:[edit,check]},authority));}
   else{assert.equal(S.checkRole(task),null);assert.deepEqual(task.workflow.ledger.plan.steps.find(s=>s.id==='check').candidateAgentIds,[auditor,reviewer].sort());assert.equal(M.view(task).rows.find(r=>r.id==='qa_contract').gate,true);assert.ok(!M.view(task).rows.some(r=>r.dependencies.includes('role_report:null')));}
  }
 }finally{fs.writeFileSync(process.env.HSO_CONFIG,original);}
});