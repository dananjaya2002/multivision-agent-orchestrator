'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const policy=require('../src/config/capability-approvals.cjs'),settings=require('../dashboard/role-settings.cjs');
const ceo={role:'ceo',harness:'codex',model:'fixture',effort:'low',ceoBrokerRoutineApprovals:true},qa={role:'qa',harness:'codex',model:'fixture',effort:'low'};
const cfg={useModelOverrides:true,agents:[ceo,qa],projects:[]};
const draft={schema:1,profiles:{read:false,edit:false,test:true,delegate:false},enabledChecks:['npm-test']};
test('existing coordinator Routine preference retained, check catalog empty until owner selects',()=>{
 assert.deepEqual(policy.settings(cfg),{schema:1,profiles:{read:false,edit:false,test:false,delegate:true},enabledChecks:[]});
 assert.equal(policy.plan(cfg),null);
 const view=policy.view(cfg,{canChange:true,revision:'a'.repeat(64)});
 assert.equal(view.profiles.delegate,true);assert.ok(view.checks.every(x=>!x.enabled));assert.equal(view.support.test.includes('no automatic shell approval'),true);
});
test('task approval plan pins exact global check literals and never grants shell or overrides native rules',()=>{
 const organization={...cfg,capabilityApprovals:draft},t={taskScope:{implementation:false,testing:true},routineApprovalPlan:policy.plan(organization)};
 assert.equal(policy.routineFor(t,ceo),false);assert.equal(policy.routineFor(t,qa),true);
 assert.deepEqual(policy.approvedChecks(t,qa).map(c=>c.command),['npm test']);
 for(const argv of [['npm','test','--','evil'],['npm','run','test'],['cmd','/c','npm test'],['npm test'],['npm','test; git push']])assert.equal(policy.allowsExactCheck(t,qa,argv),false);
 assert.equal(policy.allowsExactCheck(t,qa,['npm','test']),true);
 assert.equal(policy.allowsExactCheck(t,ceo,['npm','test']),false);
 assert.equal(policy.allowsExactCheck({...t,taskScope:{implementation:false,testing:false}},qa,['npm','test']),false);
 organization.capabilityApprovals={...draft,enabledChecks:['cargo-test'],profiles:{...draft.profiles,test:false,delegate:true}};
 assert.deepEqual(policy.approvedChecks(t,qa).map(c=>c.command),['npm test']);assert.equal(policy.routineFor(t,ceo),false);
 assert.equal(policy.routineFor({routineApprovalPlan:policy.plan(organization)},ceo),true);
 for(const changed of [{...draft,enabledChecks:['npm test; rm -rf /']},{...draft,enabledChecks:['npm-test','npm-test']},{...draft,profiles:{...draft.profiles,all:true}},{...draft,profiles:{delegate:true}},{...draft,extra:true}])assert.throws(()=>policy.validate(changed),/Invalid capability approval/);
});
test('owner settings update is revisioned and can save future-launch settings without changing active roster or task',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mv-routine-config-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'organization.json');fs.writeFileSync(file,JSON.stringify(cfg));const before=settings.capabilityApprovalStatus(file,true);
 const task={id:'a',state:'running'};const state={sessions:{one:{tasks:[task]}}};
 const body={revision:before.revision,profiles:draft.profiles,enabledChecks:draft.enabledChecks};
 assert.throws(()=>settings.applyCapabilityApprovals(file,{...body,enabledChecks:['bad']},state),{status:422});
 const changed=settings.applyCapabilityApprovals(file,body,state);assert.equal(changed.changed,true);assert.equal(changed.profiles.delegate,false);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents,cfg.agents);assert.deepEqual(task,{id:'a',state:'running'});
 assert.throws(()=>settings.applyCapabilityApprovals(file,body,state),{status:409});
 assert.equal(settings.applyCapabilityApprovals(file,{...body,revision:changed.revision},state).changed,false);
 assert.equal(settings.ceoBrokerApprovalStatus(file,true).enabled,false);
 const legacy=settings.applyCeoBrokerApprovals(file,{enabled:true,revision:changed.revision},state);
 assert.equal(legacy.enabled,true);assert.equal(settings.capabilityApprovalStatus(file,true).checks.find(x=>x.id==='npm-test').enabled,true);
});
