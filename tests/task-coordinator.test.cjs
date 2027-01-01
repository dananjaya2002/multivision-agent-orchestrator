'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),p=require('node:path');
const root=fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'mv-coordinator-context-'));
const path=p.join(root,'organization.json');
process.env.HSO_CONFIG=path;process.env.HSO_DATA_DIR=p.join(root,'state');
const config={maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,projects:[],agents:[
 {role:'ceo',harness:'codex',model:'default-model',effort:'low',instructions:'ceo.md'},
 {role:'lead-a',harness:'codex',model:'model-a',effort:'medium',capability:'read',instructions:'notetaker.md',guidance:'Plan first'},
 {role:'lead-b',harness:'codex',model:'model-b',effort:'low',capability:'edit',instructions:'engineer.md',guidance:'Plan implementation'},
 {role:'writer',harness:'codex',model:'writer',effort:'low',capability:'edit',instructions:'engineer.md'}
]};
fs.writeFileSync(path,JSON.stringify(config));
const c=require('../src/common.cjs'),coord=require('../src/config/task-coordinator.cjs'),I=require('../src/config/agent-identity.cjs');
function task(role,id){
 const projected=coord.project(config,role),agent=projected.agents.find(a=>a.role==='ceo');
 return {id,directoryWork:true,directoryTeamId:'f'.repeat(16),directoryCoordinatorRole:role,directoryAgentPlan:{ceo:I.binding(agent,projected)}};
}
test('parallel selected teams keep coordinator config and model isolated in asynchronous task contexts',async()=>{
 const a=task('lead-a','task-a'),b=task('lead-b','task-b');
 assert.equal(c.roleForName('ceo').model,'default-model');
 const seen=await Promise.all([a,b].map(t=>c.withTaskCoordinator(t,async()=>{
  await new Promise(resolve=>setTimeout(resolve,t.id==='task-a'?15:5));
  const selected=c.roleForName('ceo');
  assert.equal(selected.coordinatorSourceRole,t.directoryCoordinatorRole);
  assert.deepEqual(require('../src/config/permission-profiles.cjs').capabilitiesFor(selected),['delegate']);
  assert.equal(require('../src/config/permission-profiles.cjs').launchSandbox(selected,'codex','implementation',{directoryWork:true,directoryCapabilityPlan:{ceo:['delegate']}}),'read-only');
  assert.equal(c.roleForName('writer').model,'writer');return selected.model;
 })));
 assert.deepEqual(seen,['model-a','model-b']);assert.equal(c.roleForName('ceo').model,'default-model');
});
test('changed selected agent settings or unbound coordinator claims fail closed',async()=>{
 const t=task('lead-a','task-a');
 assert.throws(()=>coord.forTask(config,{...t,directoryTeamId:undefined}),/invalid/);
 assert.throws(()=>coord.forTask(config,{...t,directoryCoordinatorRole:'lead-b'}),/invalid/);
 const changed=structuredClone(config);changed.agents.find(a=>a.role==='lead-a').guidance='Changed';
 fs.writeFileSync(path,JSON.stringify(changed));
 try{assert.throws(()=>c.withTaskCoordinator(t,()=>c.roleForName('ceo')),/changed since directory approval/);}
 finally{fs.writeFileSync(path,JSON.stringify(config));}
 assert.throws(()=>coord.project({...config,agents:config.agents.map(a=>a.role==='lead-a'?{...a,harness:'opencode'}:a)},'lead-a'),/supported Codex/);
});
test.after(()=>{if(p.dirname(root)===fs.realpathSync.native(os.tmpdir())&&p.basename(root).startsWith('mv-coordinator-context-')&&fs.realpathSync.native(root)===root)fs.rmSync(root,{recursive:true,force:true});});

test('retained sandbox validation uses the live selected coordinator context, not the raw CEO',async()=>{
 const profile=require('../src/config/permission-profiles.cjs');
 const native=require('../src/config/native-sandbox-policy.cjs').createNativeSandboxPolicy({scope:()=>require('../src/tasks/task-scope.cjs'),roleForName:role=>c.roleForName(role)});
 const tasks=[task('lead-a','retained-a'),task('lead-b','retained-b')];
 for(const t of tasks){
  const projected=coord.project(config,t.directoryCoordinatorRole),a=projected.agents.find(x=>x.role==='ceo');
  Object.assign(t,{mode:'implementation',directoryCapabilityPlan:{ceo:['delegate']},permissionProfilePlan:{ceo:profile.identity(a)}});
 }
 const seen=await Promise.all(tasks.map(t=>c.withTaskCoordinator(t,async()=>{
  await new Promise(resolve=>setTimeout(resolve,t.id==='retained-a'?10:1));
  const record={harness:'codex',permissionProfileIdentity:t.permissionProfilePlan.ceo,sandboxMode:'read-only'};
  assert.doesNotThrow(()=>profile.assertRecordedSandbox(t,'ceo',record));
  assert.doesNotThrow(()=>native.assertRecordedSandbox(t,'ceo',record));
  assert.throws(()=>profile.assertRecordedSandbox(t,'ceo',{...record,sandboxMode:'workspace-write'}),/differs from the required native sandbox/);
  assert.throws(()=>native.assertRecordedSandbox(t,'ceo',{...record,sandboxMode:'workspace-write'}),/differs from the required native sandbox/);
  assert.throws(()=>profile.assertRecordedSandbox(t,'ceo',{...record,permissionProfileIdentity:'wrong'}),/differs from the required native sandbox/);
  // Coordinator source identity is enforced separately from the sandbox fingerprint.
  const other=tasks.find(x=>x!==t);
  assert.throws(()=>coord.forTask(config,{...t,directoryAgentPlan:other.directoryAgentPlan}),/invalid|changed since directory approval/);
  return c.roleForName('ceo').model;
 })));
 assert.deepEqual(seen,['model-a','model-b']);
 const changed=structuredClone(config);changed.agents.find(a=>a.role==='lead-a').guidance='Changed after approval';
 fs.writeFileSync(path,JSON.stringify(changed));
 try{assert.throws(()=>c.withTaskCoordinator(tasks[0],()=>native.assertRecordedSandbox(tasks[0],'ceo',{harness:'codex',permissionProfileIdentity:tasks[0].permissionProfilePlan.ceo,sandboxMode:'read-only'})),/changed since directory approval/);}
 finally{fs.writeFileSync(path,JSON.stringify(config));}
});
test('explicit delegate without a default transport role does not gain routine approvals or write authority',()=>{
 const profile=require('../src/config/permission-profiles.cjs'),source={...config.agents[1],role:'studio-lead',capability:'delegate',instructions:'ceo.md',appsEnabled:true,mcpServers:{third_party:true}};
 const custom={...config,agents:[source,config.agents.find(a=>a.role==='writer')]},before=structuredClone(custom),projected=coord.project(custom,source.role),alias=projected.agents.find(a=>a.role==='ceo');
 assert.deepEqual(custom,before);assert.equal(alias.coordinatorSourceRole,source.role);assert.equal(alias.ceoBrokerRoutineApprovals,undefined);assert.equal(alias.appsEnabled,false);assert.deepEqual(alias.mcpServers,{});assert.deepEqual(profile.capabilitiesFor(alias),['delegate']);
 assert.equal(profile.launchSandbox(alias,'codex','implementation',{directoryWork:true,directoryCapabilityPlan:{ceo:['delegate']}}),'read-only');
 assert.throws(()=>coord.project({...custom,agents:[{...source,harness:'opencode'},custom.agents[1]]},source.role),/supported Codex/);
 assert.throws(()=>coord.project({...custom,agents:[...custom.agents,{...config.agents[0]},{...config.agents[0]}]},source.role),/supported Codex/);
});