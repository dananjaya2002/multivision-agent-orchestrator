'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const plans=require('../dashboard/agent-teams.cjs'),{identity}=require('../src/config/permission-profiles.cjs');
const ceo={role:'ceo',harness:'codex',model:'gpt-live',ceoBrokerMcp:true};
const reader={role:'notetaker',harness:'opencode',model:'local/qwen'};
const cfg={agents:[ceo,reader]};
const agent=(name,requiredCapabilities=['read'],overrides={})=>({action:'save-agent',id:null,name,
 instructions:'Review the synthetic input.\nReport factual results only.',runtime:'opencode',model:'local/qwen',requiredCapabilities,legacyRole:'notetaker',...overrides});
const apply=(state,input,options)=>plans.save(state,'fixture',{revision:plans.view(state,'fixture',cfg).revision,...input},cfg,options);

test('agent plans are owner-private, bounded and revisioned; never mutate an existing role',()=>{
 const state={},before=structuredClone(cfg),initial=plans.view(state,'fixture',cfg);
 assert.equal(initial.routing,'planning-only');assert.equal(initial.canEdit,false);
 const saved=apply(state,agent('Documentation Reviewer'));
 assert.equal(saved.agents.length,1);assert.equal(saved.canEdit,true);
 assert.equal(saved.agents[0].name,'Documentation Reviewer');assert.equal(saved.agents[0].eligible,false);
 assert.deepEqual(cfg,before);assert.deepEqual(plans.view(state,'another-owner',cfg).agents,[]);
 assert.throws(()=>plans.save(state,'fixture',{...agent('Old revision'),revision:initial.revision},cfg),/changed/i);
 for(const invalid of [
   agent('Documentation Reviewer'),agent('Unsupported',['shell']),agent('Duplicate',['read','read']),
   agent('HTML <script>'),agent('Bad instructions',['read'],{instructions:'a\u0000b'}),
   agent('Unrecognized role',['read'],{legacyRole:'gone'}),agent('Bad model',['read'],{model:'local/qwen;cmd'}),
   {...agent('Privilege request'),permissions:{edit:true}},
 ])assert.throws(()=>apply(state,invalid));
 assert.deepEqual(cfg,before);
});

test('custom template selects one coordinating agent by capability, not its name or a changed CEO binding',()=>{
 const state={};
 const withLead=apply(state,agent('Producer',['delegate'],{runtime:'codex',model:'gpt-live',legacyRole:'ceo'}));
 const lead=withLead.agents[0].id;
 const withReviewer=apply(state,agent('Render Reviewer',['read']));
 const reviewer=withReviewer.agents[1].id;
 const base={action:'save-team',id:null,name:'Video Editing',mode:'delegating',agents:[lead,reviewer],coordinator:lead};
 assert.throws(()=>apply(state,{...base,coordinator:reviewer}),/Delegate and collect/);
 assert.throws(()=>apply(state,{...base,agents:[reviewer]}),/valid team mode/);
 const team=apply(state,base).teams[0];
 assert.equal(team.coordinatorName,'Producer');assert.equal(team.eligibility,'not-verified');
 assert.equal(cfg.agents[0].role,'ceo');assert.equal(cfg.agents[0].ceoBrokerMcp,true);
 assert.throws(()=>apply(state,agent('Producer',['read'],{id:lead,runtime:'codex',model:'gpt-live',legacyRole:'ceo'})),/coordinator first/);
 assert.throws(()=>apply(state,{action:'delete-agent',id:reviewer}),/each team plan/);
 assert.throws(()=>apply(state,{...base,name:'Unclear solo',mode:'solo',agents:[reviewer]}),/valid team mode/);
 const updated=apply(state,{...base,name:'3D Fixture Review',mode:'solo',agents:[reviewer],coordinator:null});
 assert.equal(updated.teams[1].mode,'solo');assert.equal(updated.teams[1].coordinator,null);
 assert.equal(updated.routing,'planning-only');
});

test('direct proof never authorizes managed work; matching managed profile plus permission are required',()=>{
 const state={};
 let found=apply(state,agent('Review',['read'],{legacyRole:'notetaker'}));
 assert.equal(found.agents[0].exactAssignment,true);
 const directOnly=query=>({lastPass:query.executionPath==='direct'?{result:'passed'}:null,latestAttempt:{result:'passed'}});
 found=plans.view(state,'fixture',cfg,{evidence:directOnly});
 assert.equal(found.agents[0].checks[0].direct.lastPass,true);
 assert.equal(found.agents[0].eligible,false);
 const managed=query=>query.runtime==='opencode'&&query.model==='local/qwen'&&query.role==='notetaker'&&
  query.capability==='read'&&query.executionPath==='managed-worker'&&query.profileIdentity===identity(reader)
  ?{lastPass:{result:'passed'},latestAttempt:{result:'passed'}}:{lastPass:null,latestAttempt:null};
 found=plans.view(state,'fixture',cfg,{evidence:managed});
 assert.equal(found.agents[0].eligible,true);assert.equal(found.routing,'planning-only');
 const staleAttempt=query=>({...managed(query),latestAttempt:{result:'failed'}});
 assert.equal(plans.view(state,'fixture',cfg,{evidence:staleAttempt}).agents[0].eligible,false);
 const switched={agents:[ceo,{...reader,model:'different/model'}]};
 assert.equal(plans.view(state,'fixture',switched,{evidence:managed}).agents[0].eligible,false);
 const forbidden=apply(state,agent('Editor',['edit']));
 assert.equal(forbidden.agents[1].checks[0].permission,'not-established');
 assert.equal(plans.view(state,'fixture',cfg,{evidence:managed}).agents[1].eligible,false);
});

test('Agent Management labels plans separately from current assignment and uses safe text controls',()=>{
 const markup=fs.readFileSync(require.resolve('../dashboard/index.html'),'utf8');
 const script=fs.readFileSync(require.resolve('../dashboard/app.js'),'utf8');
 assert.match(markup,/Agents &amp; Teams/);
 assert.doesNotMatch(markup,/Agent library|Optional starter name|\+ Agent plan/);
 assert.match(markup,/id="default-team"[^>]*open/);
 assert.match(markup,/Agents can belong to multiple teams/);
 assert.match(markup,/id="planned-team-coordinator"/);
 assert.match(markup,/Add a Codex member to coordinate/);
 for(const id of ['read','edit','test','delegate'])assert.match(markup,new RegExp('planned-agent-'+id));
 const helpers=script.slice(script.indexOf('const plannedCapabilities='),script.indexOf('async function loadRoles('));
 assert.match(helpers,/read\('\/api\/agent-teams'/);
 assert.doesNotMatch(helpers,/innerHTML|\/api\/agent-roster|\/api\/role-settings/);
 assert.match(helpers,/read\('\/api\/team-review'/);
 assert.match(helpers,/body:JSON\.stringify\(\{team_review:token\}\)/);
});

test('existing roster agents are stable reusable team members, and team revisions bind their assignments',()=>{
 const state={},initial=plans.view(state,'fixture',cfg);
 assert.equal(initial.defaultTeam.name,'Default Team');
 assert.equal(initial.defaultTeam.builtIn,true);
 assert.equal(initial.rosterAgents.length,2);
 const lead=initial.rosterAgents.find(x=>x.legacyRole==='ceo'),member=initial.rosterAgents.find(x=>x.legacyRole==='notetaker');
 assert.equal(initial.defaultTeam.coordinator,lead.id);
 assert.deepEqual(initial.defaultTeam.agents,[lead.id,member.id]);
 const base={action:'save-team',id:null,name:'Website Team',mode:'delegating',agents:[lead.id,member.id],coordinator:lead.id};
 const first=apply(state,base),second=apply(state,{...base,name:'Video Team'});
 assert.equal(first.teams.length,1);assert.equal(second.teams.length,2);
 assert.deepEqual(second.teams[0].agents,second.teams[1].agents);
 assert.equal(second.agents.length,0,'Do not duplicate the existing roster');
 assert.deepEqual(plans.referencedTeams(state,'fixture',cfg,'notetaker'),['Website Team','Video Team']);
 const selected=plans.select(state,'fixture',second.teams[0].id,cfg);
 assert.equal(selected.agents.find(x=>x.id===lead.id).legacyRole,'ceo');
 const changed={agents:[ceo,{...reader,model:'local/new'}]};
 assert.equal(plans.view(state,'fixture',changed).rosterAgents[1].id,member.id);
 assert.notEqual(plans.view(state,'fixture',changed).revision,second.revision);
 assert.throws(()=>plans.save(state,'fixture',{...base,revision:second.revision},changed),/changed/i);
 const custom={...cfg,agents:[ceo,{...reader,guidance:'Report concisely.'}]};
 assert.equal(plans.view(state,'fixture',custom).rosterAgents[1].id,member.id);
 assert.notEqual(plans.view(state,'fixture',custom).revision,second.revision);
 assert.throws(()=>apply(state,{...base,name:'Default Team'}),/reserved/);
 assert.throws(()=>apply(state,{action:'delete-agent',id:member.id}),/not found/);
});


test('three starter templates reuse reviewed capabilities, preserve existing settings and create a routable named team',()=>{
 const config={agents:[
 {role:'ceo',harness:'codex',model:'gpt-live',ceoBrokerMcp:true},
 {role:'designer',capability:'edit',harness:'codex',model:'gpt-live',capabilities:['edit','read']},
 {role:'documentation',capability:'edit',harness:'opencode',model:'local/qwen',capabilities:['edit','read'],opencodeReviewed:true,appsEnabled:false,mcpServers:{}},
 {role:'inspector',capability:'test',harness:'codex',model:'gpt-live'}
 ]};
 const original=structuredClone(config),state={},owner='template-owner',here=require('../src/tasks/current-folder-task.cjs');
 const initial=plans.view(state,owner,config,{canEdit:true});
 assert.deepEqual(initial.templates.map(x=>x.id),['quick-build','build-verify','demo-studio']);
 const quick=initial.templates[0],build=initial.templates[1],demo=initial.templates[2];
 assert(quick.available&&build.available&&demo.available);
 assert.equal(quick.members.length,2);assert.equal(build.members.length,3);assert.equal(demo.members.length,4);
 assert(demo.members.some(a=>a.runtime==='opencode'&&a.capabilities.includes('edit')));
 assert(!quick.members.some(a=>a.capabilities.includes('test')));
 const add=id=>plans.save(state,owner,{action:'apply-template',revision:plans.view(state,owner,config).revision,id:null,template:id},config);
 const result=add('demo-studio'),team=result.teams[0];
 assert.equal(team.name,'Product Delivery Team');assert.equal(team.directoryReady,true);assert.equal(result.agents.length,0);
 assert.deepEqual(team.agents,demo.members.map(a=>a.id));
 const selected=here.selectDirectoryTeam(state,owner,config,team.id);
 assert.equal(here.directoryPlan(config,[],selected).testing_role,'inspector');
 assert.deepEqual(config,original);assert.deepEqual(plans.view(state,'another-owner',config).teams,[]);
 assert.throws(()=>add('demo-studio'),/Already saved/);
 assert.throws(()=>plans.save(state,owner,{action:'apply-template',revision:initial.revision,id:null,template:'quick-build'},config),/changed/);
 const quickTeam=add('quick-build').teams.find(t=>t.name==='Development Team');
 assert.equal(here.directoryPlan(config,[],here.selectDirectoryTeam(state,owner,config,quickTeam.id)).testing,false);
 const buildTeam=add('build-verify').teams.find(t=>t.name==='Engineering QA Team');
 assert.equal(buildTeam.directoryReady,true);
 assert.equal(plans.view(state,owner,config).teams.length,3);
 // Old template names are ordinary saved user data, not migration targets.
 const legacy=plans.save(state,owner,{action:'save-team',id:null,revision:plans.view(state,owner,config).revision,
  name:'Quick Build',mode:'delegating',agents:quickTeam.agents,coordinator:quickTeam.coordinator},config);
 assert.deepEqual(legacy.teams.map(t=>t.name).sort(),['Development Team','Engineering QA Team','Product Delivery Team','Quick Build']);
 assert.throws(()=>plans.save(state,owner,{action:'apply-template',revision:plans.view(state,owner,config).revision,id:null,template:'unknown'},config),/Unknown/);
 assert.deepEqual(config,original);
});
test('starter templates do not add missing capabilities or unreviewed workers',()=>{
 const config={agents:[ceo,{role:'builder',capability:'edit',harness:'codex',model:'gpt-live'},{
 role:'unreviewed',capability:'edit',harness:'opencode',model:'local/qwen',appsEnabled:false,mcpServers:{}
 }]};
 const state={},v=plans.view(state,'fixture',config);
 assert.equal(v.templates[0].available,true);
 assert.equal(v.templates[1].available,false);assert.match(v.templates[1].reason,/Run checks to an independent Codex agent/);
 assert.equal(v.templates[2].available,false);assert.match(v.templates[2].reason,/2 distinct Edit/);
 assert.throws(()=>plans.save(state,'fixture',{action:'apply-template',revision:v.revision,id:null,template:'demo-studio'},config),/2 distinct Edit/);
 assert.deepEqual(state,{});
});
test('default team enablement is an owner-private, revisioned admission control',()=>{
 const here=require('../src/tasks/current-folder-task.cjs');
 const state={sessions:{active:{tasks:[{id:'existing-task',state:'running'}],workers:{}}}};
 const original=structuredClone(state.sessions),first=plans.view(state,'fixture',cfg);
 assert.equal(first.defaultTeam.enabled,true);
 const [lead,member]=first.defaultTeam.agents;
 const withTeam=apply(state,{action:'save-team',id:null,name:'Alternative',mode:'delegating',agents:[lead,member],coordinator:lead});
 const team=withTeam.teams[0];
 const disabled=apply(state,{action:'set-default-team-enabled',id:first.defaultTeam.id,enabled:false});
 assert.equal(disabled.defaultTeam.enabled,false);
 assert.throws(()=>apply(state,{action:'delete-team',id:first.defaultTeam.id}),/Default Team cannot be removed/);
 assert.deepEqual(disabled.defaultTeam.agents,first.defaultTeam.agents);
 assert.deepEqual(state.sessions,original);
 assert.equal(plans.view(state,'other-owner',cfg).defaultTeam.enabled,true);
 assert.equal(disabled.teams[0].id,team.id);
 assert.notEqual(withTeam.revision,disabled.revision);
 assert.throws(()=>plans.save(state,'fixture',{action:'set-default-team-enabled',id:first.defaultTeam.id,revision:withTeam.revision,enabled:true},cfg),/changed/);
 for(const id of [undefined,null,first.defaultTeam.id])assert.throws(()=>here.selectDirectoryTeam(state,'fixture',cfg,id),/disabled/i);
 assert.equal(here.selectDirectoryTeam(state,'fixture',cfg,team.id).id,team.id);
 assert.throws(()=>apply(state,{action:'set-default-team-enabled',id:team.id,enabled:true}),/Default Team/);
 assert.throws(()=>apply(state,{action:'set-default-team-enabled',id:first.defaultTeam.id,enabled:'true'}));
 const enabled=apply(state,{action:'set-default-team-enabled',id:first.defaultTeam.id,enabled:true});
 assert.equal(enabled.defaultTeam.enabled,true);
 assert.equal(here.selectDirectoryTeam(state,'fixture',cfg,first.defaultTeam.id),null);
});

test('any supported Codex team member can coordinate in its own task without changing global capabilities',()=>{
 const config={useModelOverrides:true,agents:[
  {role:'ceo',harness:'codex',model:'default-model',effort:'low',instructions:'ceo.md',ceoBrokerMcp:true},
  {role:'product-lead',displayName:'Product Lead',capability:'read',harness:'codex',model:'lead-model',effort:'medium',guidance:'Plan product delivery',instructions:'notetaker.md'},
  {role:'builder',capability:'edit',harness:'codex',model:'writer-model',effort:'low',instructions:'engineer.md'},
  {role:'checker',capability:'test',harness:'codex',model:'qa-model',effort:'low',instructions:'qa.md'}
 ]},state={},owner='fixture',original=structuredClone(config);
 const roster=require('../src/config/team-catalog.cjs').rosterAgents(config),lead=roster.find(a=>a.legacyRole==='product-lead'),writer=roster.find(a=>a.legacyRole==='builder'),check=roster.find(a=>a.legacyRole==='checker');
 const saved=plans.save(state,owner,{action:'save-team',id:null,revision:plans.view(state,owner,config).revision,name:'Product Team',mode:'delegating',agents:[lead.id,writer.id,check.id],coordinator:lead.id},config);
 assert.equal(saved.teams[0].directoryReady,true);
 const here=require('../src/tasks/current-folder-task.cjs'),selected=here.selectDirectoryTeam(state,owner,config,saved.teams[0].id),scope=here.directoryPlan(config,[],selected);
 assert.equal(selected.coordinatorRole,'product-lead');assert.ok(scope.excluded_roles.includes('product-lead'));assert.equal(scope.testing_role,'checker');
 const task={id:'fixture-task',directoryWork:true,directoryTeamId:selected.id,directoryCoordinatorRole:selected.coordinatorRole,directoryAgentPlan:require('../src/config/agent-identity.cjs').directoryRoster(config,scope,selected)};
 const projected=require('../src/config/task-coordinator.cjs').forTask(config,task),coordinator=projected.agents.find(a=>a.role==='ceo');
 assert.equal(coordinator.model,'lead-model');assert.equal(coordinator.effort,'medium');assert.equal(coordinator.guidance,'Plan product delivery');assert.deepEqual(require('../src/config/permission-profiles.cjs').capabilitiesFor(coordinator),['delegate']);
 assert.equal(coordinator.appsEnabled,false);assert.deepEqual(coordinator.mcpServers,{});assert.equal(coordinator.instructions,'ceo.md');
 assert.equal(task.directoryAgentPlan.ceo.id,lead.id);assert.throws(()=>require('../src/config/task-coordinator.cjs').forTask({...config,agents:config.agents.map(a=>a.role==='product-lead'?{...a,model:'changed'}:a)},task),/changed since directory approval/);
 assert.deepEqual(config,original);
});

test('starter development template uses a unique explicitly delegate-capable coordinator without a CEO-named agent',()=>{
 const config={useModelOverrides:true,agents:[
  {role:'lead',displayName:'Studio Lead',capability:'delegate',harness:'codex',model:'lead',effort:'low',instructions:'ceo.md'},
  {role:'maker',capability:'edit',harness:'codex',model:'maker',effort:'low',instructions:'engineer.md'},
  {role:'auditor',capability:'test',harness:'codex',model:'auditor',effort:'low',instructions:'qa.md'}
 ]},state={},owner='fixture';
 const view=plans.view(state,owner,config),lead=plans.rosterId('lead'),maker=plans.rosterId('maker'),auditor=plans.rosterId('auditor');
 const development=view.templates.find(t=>t.id==='quick-build'),verify=view.templates.find(t=>t.id==='build-verify');
 assert.equal(development.available,true);assert.equal(development.coordinator,lead);assert.deepEqual(development.members.map(a=>a.id),[lead,maker]);
 assert.equal(verify.available,true);assert.deepEqual(verify.members.map(a=>a.id),[lead,maker,auditor]);
 const saved=plans.save(state,owner,{action:'save-team',revision:view.revision,id:null,name:'Custom delivery',mode:'delegating',agents:development.members.map(a=>a.id),coordinator:development.coordinator},config);
 assert.equal(saved.teams[0].directoryReady,true);assert.equal(saved.teams[0].eligibility,'not-verified'); // a compatible lane is not live proof
 const ambiguous={...config,agents:[...config.agents,{...config.agents[0],role:'other-lead'}]};
 assert.equal(plans.view({},owner,ambiguous).templates.find(t=>t.id==='quick-build').available,false);
});
test('saved research team is compatible for read-only inspection even without a writer',()=>{
 const config={useModelOverrides:true,agents:[{role:'lead',capability:'delegate',harness:'codex',model:'lead',effort:'low',instructions:'ceo.md'},{role:'investigator',capability:'read',harness:'codex',model:'reader',effort:'low',instructions:'notetaker.md'}]},state={},owner='fixture',lead=plans.rosterId('lead'),reader=plans.rosterId('investigator');
 const saved=plans.save(state,owner,{action:'save-team',revision:plans.view(state,owner,config).revision,id:null,name:'Research group',mode:'delegating',agents:[lead,reader],coordinator:lead},config);
 assert.equal(saved.teams[0].directoryReady,false);assert.equal(saved.teams[0].readOnlyReady,true);assert.equal(saved.teams[0].eligibility,'not-verified');
});test('fixed runtime diagnostic passes are distinct from exact role profile evidence',()=>{
 const state={},fixedRuntime=query=>({lastPass:{result:'passed'},latestAttempt:{result:'passed'}});
 const shown=plans.view(state,'fixture',cfg,{runtimeEvidence:fixedRuntime});
 const row=shown.rosterAgents.find(x=>x.legacyRole==='notetaker').checks[0];
 assert.deepEqual(row.runtimeDiagnostics,{direct:{lastPass:true,latest:'passed'},managed:{lastPass:true,latest:'passed'}});
 assert.deepEqual(row.managed,{lastPass:false,latest:null});
 assert.equal(row.eligible,false);
 assert.equal(shown.rosterAgents.find(x=>x.legacyRole==='notetaker').eligible,false);
});
