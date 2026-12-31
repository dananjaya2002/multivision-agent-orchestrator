'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const I=require('../src/config/agent-identity.cjs'),C=require('../src/config/task-coordinator.cjs');
const agent={role:'lead-a',harness:'codex',model:'model-a',effort:'medium',capability:'read',instructions:'notetaker.md',guidance:'Plan first',displayName:'Lead A'};
const config={useModelOverrides:true,agents:[{role:'ceo',ceoBrokerRoutineApprovals:true},agent]};

test('historical agent and coordinator binding payloads retain their exact serialized identities',()=>{
 assert.equal(JSON.stringify(I.binding(agent,config)),'{"id":"891df698b4f541d5","role":"lead-a","name":"Lead A","description":"lead-a","runtime":"codex","model":"model-a","effort":"medium","modelOverride":true,"instructions":"notetaker.md","guidance":"Plan first","capabilities":["read"],"profileIdentity":"8ada97fe759e2e0594ba909db75d3371da38e3d7a3b06fdedfb042f8c6bf152a"}');
 const projected=C.project(config,'lead-a'),alias=projected.agents[0];
 assert.equal(JSON.stringify(I.binding(alias,projected)),'{"id":"891df698b4f541d5","role":"ceo","coordinatorSourceRole":"lead-a","coordinatorSourceIdentity":"2b874d376a762a6b731c049ac0f425f009299b390e9c27073cc1496a9d69c546","name":"Lead A","description":"lead-a","runtime":"codex","model":"model-a","effort":"medium","modelOverride":true,"instructions":"ceo.md","guidance":"Plan first","capabilities":["delegate"],"profileIdentity":"65e3c990aceb53f7022b51339ef71ef5ca3539a61a7ca0a69307ef4a39dbfafd"}');
 const task={directoryWork:true,directoryTeamId:'team',directoryCoordinatorRole:'lead-a',directoryAgentPlan:{ceo:I.binding(alias,projected)}};
 assert.deepEqual(C.forTask(config,task),projected);
 assert.throws(()=>C.forTask({...config,agents:[config.agents[0],{...agent,instructions:'other.md'}]},task),/changed since directory approval/);
 assert.equal(alias.appsEnabled,false);
 assert.deepEqual(alias.mcpServers,{});
});

test('directory binding ignores display metadata, never changes in approved authority',()=>{
 const task={directoryAgentPlan:{'lead-a':{...I.binding(agent,config),id:'catalog-id',name:'Renamed',description:'Updated label'}}};
 assert.doesNotThrow(()=>I.assertBinding(task,{...agent,displayName:'Different name',description:'Different description'},config));
 for(const change of [{model:'other'},{effort:'high'},{instructions:'other.md'},{guidance:'Changed'},{capabilities:['edit']},{appsEnabled:false},{mcpServers:{external:true}},{harness:'opencode'},{coordinatorSourceRole:'different',coordinatorSourceIdentity:'wrong'}])
  assert.throws(()=>I.assertBinding(task,{...agent,...change},config),/changed since directory approval/);
 assert.throws(()=>I.assertBinding(task,agent,{...config,useModelOverrides:false}),/changed since directory approval/);
 assert.throws(()=>I.assertBinding({directoryAgentPlan:{}},agent,config),/changed since directory approval/);
 assert.doesNotThrow(()=>I.assertBinding({},agent,config));
});

test('directory-only agents remain limited to approved solo or team membership',()=>{
 const a={...agent,directoryOnly:true},plan={'lead-a':I.binding(a,config)},base={directoryWork:true,directoryAgentPlan:plan};
 assert.equal(I.availableForTask(agent,{}),true);
 assert.equal(I.availableForTask(a,{}),false);
 assert.equal(I.availableForTask(a,{...base,directoryTeamId:'team'}),true);
 assert.equal(I.availableForTask(a,{...base,soloAgentId:'891df698b4f541d5',soloRole:'lead-a'}),true);
 assert.equal(I.availableForTask(a,{...base,soloAgentId:'wrong',soloRole:'lead-a'}),false);
 assert.equal(I.availableForTask(a,{...base,soloAgentId:'891df698b4f541d5',soloRole:'other'}),false);
 assert.equal(I.availableForTask(a,{directoryWork:true,directoryTeamId:'team',directoryAgentPlan:{}}),false);
 assert.equal(I.availableForTask(a,{approvedTeam:{members:[{role:'lead-a'}]}}),true);
});
test('binding policy can validate approved authority without loading team projection or native runtime',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict');const B=require('./src/config/agent-binding.cjs');const a={role:'engineer'},cfg={};B.assertBinding({directoryAgentPlan:{engineer:B.binding(a,cfg)}},a,cfg);assert.equal(B.availableForTask(a,{}),true);for(const name of ['./src/config/task-coordinator.cjs','./src/config/agent-identity.cjs','./src/config/organization-config.cjs','./src/common.cjs','./src/runtimes/agent-adapters.cjs','./src/config/permission-profiles.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Binding loaded '+name);const I=require('./src/config/agent-identity.cjs');for(const key of Object.keys(B))assert.equal(I[key],B[key],key);";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});