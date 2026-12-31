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
