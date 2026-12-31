'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const here=require('../src/tasks/current-folder-task.cjs');
const catalog=require('../src/config/team-catalog.cjs');
const plans=require('../dashboard/agent-teams.cjs');
const agent={role:'writer',displayName:'Solo Writer',harness:'codex',model:'chosen',capability:'edit',soloEnabled:true,directoryOnly:true,appsEnabled:false,mcpServers:{}};
const cfg={useModelOverrides:true,agents:[{role:'ceo',model:'lead',ceoBrokerMcp:true},{role:'engineer',model:'original'},agent]};
const id=catalog.rosterId(agent.role);
test('solo routing pins one explicit editor, outside the unchanged default team',()=>{
 const team=here.selectDirectoryTeam({},'owner',cfg,undefined,id);
 const scope=here.directoryPlan(cfg,[],team);
 assert.deepEqual(scope.required_roles,['writer']);
 assert.equal(scope.testing,false);
 const roster=require('../src/config/agent-identity.cjs').directoryRoster(cfg,scope,team);
 assert.deepEqual(Object.keys(roster),['writer']);
 assert.equal(roster.writer.model,'chosen');
 assert.ok(here.directoryPlan(cfg).excluded_roles.includes('writer'));
 const {availableForTask}=require('../src/config/agent-identity.cjs');
 assert.equal(availableForTask(agent,{}),false);
 assert.equal(availableForTask(agent,{directoryWork:true,directoryAgentPlan:roster}),false);
 assert.equal(availableForTask(agent,{directoryWork:true,directoryAgentPlan:roster,soloAgentId:id,soloRole:'writer'}),true);
 assert.equal(availableForTask(agent,{directoryWork:true,directoryAgentPlan:roster,directoryTeamId:'a'.repeat(16)}),true);
 assert.ok(!plans.view({},'owner',cfg).defaultTeam.agents.includes(id));
 assert.throws(()=>here.selectDirectoryTeam({},'owner',cfg,catalog.DEFAULT_TEAM_ID,id));
 assert.throws(()=>here.selectDirectoryTeam({},'owner',cfg,undefined,catalog.rosterId('engineer')));
 assert.throws(()=>here.selectDirectoryTeam({},'owner',cfg,undefined,'0000000000000000'));
 assert.throws(()=>here.directoryPlan(cfg,['engineer'],team));
 assert.throws(()=>here.selectDirectoryTeam({},'owner',{...cfg,agents:[...cfg.agents,agent]},undefined,id));
});
test('solo mode fails closed for unsupported runtime, capability or unpinned model',()=>{
 for(const override of [{harness:'opencode'},{capability:'read'},{capability:'test'},{soloEnabled:false}]){
  assert.throws(()=>here.selectDirectoryTeam({},'owner',{...cfg,agents:[{...agent,...override}]},undefined,id));
 }
 assert.throws(()=>here.selectDirectoryTeam({},'owner',{...cfg,useModelOverrides:false},undefined,id));
});
test('unlinked records stay inert and removing a team preserves agents and reports',()=>{
 const lead=catalog.rosterId('ceo'),teamId='1'.repeat(16);
 const legacy={id:'2'.repeat(16),name:'Prior writer',runtime:'codex',legacyRole:null,model:'chosen',instructions:'Draft a report.',requiredCapabilities:['edit']};
 const records={agents:[legacy],teams:[{id:teamId,name:'Prior team',agents:[lead,legacy.id],coordinator:lead,mode:'delegating'}]};
 const task={state:'running',directoryTeamId:teamId,reportPath:'past-report'};
 const state={dashboardAgentPlans:{owner:records},sessions:{test:{tasks:[task],workers:{}}}};
 assert.throws(()=>here.selectDirectoryTeam(state,'owner',cfg,teamId),/link/);
 const remove=()=>plans.save(state,'owner',{action:'delete-team',id:teamId,revision:plans.view(state,'owner',cfg).revision},cfg);
 assert.throws(remove,/active task/);
 task.state='reported';
 const view=remove();
 assert.equal(view.teams.length,0);
 assert.deepEqual(state.dashboardAgentPlans.owner.agents,[legacy]);
 assert.equal(task.reportPath,'past-report');
 assert.ok(view.rosterAgents.some(a=>a.id===id));
});
test('shared editor requires an explicit team and cannot inherit solo access after removal',()=>{
 const config={...cfg,agents:[...cfg.agents.slice(0,2),{...agent,soloEnabled:false}]};
 const state={},lead=catalog.rosterId('ceo');
 const save=change=>plans.save(state,'owner',{...change,revision:plans.view(state,'owner',config).revision},config);
 const add=name=>save({action:'save-team',id:null,mode:'delegating',name,agents:[lead,id],coordinator:lead}).teams.at(-1).id;
 const first=add('Release'),second=add('Product');
 const select=team=>here.selectDirectoryTeam(state,'owner',config,team);
 const denied=()=>assert.throws(()=>here.selectDirectoryTeam(state,'owner',config,undefined,id));
 for(const team of [first,second]){
  assert.deepEqual(here.directoryPlan(config,['writer'],select(team)).required_roles,['writer']);
  assert.throws(()=>here.directoryPlan(config,['engineer'],select(team)));
 }
 denied();
 const history={state:'reported',directoryTeamId:first,reportPath:'release.md'};
 state.sessions={sample:{tasks:[history],workers:{}}};
 for(const target of [first,second]){
  save({action:'delete-team',id:target});
  assert.throws(()=>select(target));denied();
 }
 const replacement=add('Release');
 assert.notEqual(replacement,first);
 assert.throws(()=>select(first));
 assert.equal(history.directoryTeamId,first);
 assert.equal(history.reportPath,'release.md');
});
test('legacy solo record is retained without promotion and an opted-in editor needs no team or coordinator',()=>{
 const legacy={id:'3'.repeat(16),name:'Draft',runtime:'codex',legacyRole:null,model:'chosen',instructions:'Draft a report.',requiredCapabilities:['edit']};
 const team={id:'4'.repeat(16),name:'Prior solo',agents:[legacy.id],coordinator:null,mode:'solo'};
 const state={dashboardAgentPlans:{owner:{agents:[legacy],teams:[team]}}},before=structuredClone(state);
 assert.equal(plans.view(state,'owner',cfg).teams[0].directoryReady,false);
 assert.throws(()=>here.selectDirectoryTeam(state,'owner',cfg,team.id));
 assert.throws(()=>here.selectDirectoryTeam(state,'owner',cfg,undefined,legacy.id));
 assert.deepEqual(state,before);
 const single={useModelOverrides:true,agents:[agent]};
 const selected=here.selectDirectoryTeam({},'owner',single,undefined,id);
 assert.deepEqual(here.directoryPlan(single,[],selected).required_roles,['writer']);
});

test('directory policy can resolve selection and binding without loading submission or recovery',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict');const p=require('./src/tasks/directory-team-policy.cjs');for(const name of ['./src/common.cjs','./src/manager.cjs','./src/runner.cjs','./src/team-recovery.cjs','./src/tasks/current-folder-task.cjs'])assert.equal(!!require.cache[require.resolve(name)],false,name);const h=require('./src/tasks/current-folder-task.cjs');for(const name of Object.keys(p))assert.equal(p[name],h[name]);";
 const r=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(r.status,0,r.stderr);
});
