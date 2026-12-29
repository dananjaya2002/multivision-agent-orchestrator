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
