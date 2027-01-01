'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {describeRoleCompatibility}=require('../dashboard/connections/role-compatibility.cjs');

const qwen={id:'localtrial/qwen',name:'Qwen'},other={id:'localtrial/other'};
const agents=[
 {role:'ceo',harness:'codex',model:'codex-model'},
 {role:'engineer',harness:'opencode',model:qwen.id},
 {role:'qa',harness:'codex',model:'codex-model'},
 {role:'notetaker',harness:'opencode',model:other.id},
 {role:'custom-reviewer',harness:'codex',model:'codex-model'}
];
const provider={id:'opencode',models:[{id:'reported/not-reviewed'}],pilotModels:[qwen,other],
 pilotRoles:['notetaker'],canRunRead:true,canRunEdit:true,
 assignment:{roles:['engineer','notetaker'],models:[qwen,other]}};
const rows=model=>Object.fromEntries(model.roles.map(entry=>[entry.role,entry]));

test('OpenCode readiness is specific to the configured role, model and supported workflow',()=>{
 const {models}=describeRoleCompatibility(agents,provider);
 assert.deepEqual(models.map(model=>model.id),[qwen.id,other.id]);
 const primary=rows(models[0]),secondary=rows(models[1]);
 assert.deepEqual(Object.keys(primary),agents.map(a=>a.role));
 assert.equal(primary.engineer.status,'not-run');
 assert.equal(primary.engineer.workflow,'edit');
 assert.equal(secondary.engineer.status,'setup-needed');
 assert.equal(secondary.engineer.workflow,null);
 assert.equal(primary.notetaker.workflow,null);
 assert.equal(secondary.notetaker.status,'not-run');
 assert.equal(secondary.notetaker.workflow,'read');
 assert.equal(primary['custom-reviewer'].capability,'read');
 assert.equal(primary['custom-reviewer'].status,'setup-needed');
 for(const item of models.flatMap(model=>model.roles).filter(r=>['qa','ceo'].includes(r.role))){
  assert.equal(item.status,'unsupported');
  assert.equal(item.workflow,null);
 }
});

test('preview mode and report-only model discovery cannot imply checks passed or runnable',()=>{
 const input={...provider,canRunRead:false,canRunEdit:false};
 for(const item of describeRoleCompatibility(agents,input).models.flatMap(m=>m.roles)){
  assert.notEqual(item.status,'verified');
  assert.equal(item.workflow,null);
 }
 assert.deepEqual(describeRoleCompatibility(agents,{id:'opencode',models:[qwen]}),{models:[]});
});

test('direct OpenCode diagnostics offer each supported workflow without assigning a model',()=>{
 const direct={...provider,canRunDirectRead:true,canRunDirectEdit:true,canRunDirectTest:true};
 const [model,unassigned]=describeRoleCompatibility(agents,direct).models;
 const same=rows(model),otherModel=rows(unassigned);
 assert.equal(same.ceo.direct,undefined);assert.equal(same.ceo.workflow,null);
 assert.equal(same.engineer.direct,true);assert.equal(same.engineer.workflow,'edit');assert.equal(same.engineer.manualEdit,true);
 assert.equal(otherModel.engineer.direct,true);assert.equal(otherModel.engineer.manualEdit,false);
 assert.equal(otherModel.qa.direct,true);assert.equal(otherModel.qa.workflow,'test');
 assert.equal(same.notetaker.direct,true);assert.equal(same.notetaker.workflow,'read');
 assert.equal(same['custom-reviewer'].direct,true);
});

test('Codex eligibility is not verification; Copilot is unsupported',()=>{
 const model={id:'codex-model'};
 const codex={id:'codex',readiness:'ready',models:[model],assignment:{roles:['ceo'],models:[model]}};
 const codexRows=rows(describeRoleCompatibility(agents,codex).models[0]);
 assert.equal(codexRows.ceo.status,'unsupported');
 assert.equal(codexRows.ceo.workflow,null);
 assert.match(codexRows.ceo.reason,/real isolated Herdr delegation/);
 assert.equal(codexRows.ceo.capability,'delegate');
 assert.equal(codexRows.qa.status,'setup-needed');
 for(const item of describeRoleCompatibility(agents,{id:'copilot',models:[model]}).models[0].roles){
  assert.equal(item.status,'unsupported');
  assert.equal(item.workflow,null);
 }
});

test('Codex exposes exact native Engineer and QA probes independently of the current roster harness',()=>{
 const catalog={id:'codex',readiness:'ready',models:[{id:'selected-model'}],canRunCodexText:true,canRunCodexWork:true};
 const observed=rows(describeRoleCompatibility(agents,catalog).models[0]);
 assert.equal(observed.engineer.direct,true);assert.equal(observed.engineer.workflow,'edit');
 assert.equal(observed.qa.direct,true);assert.equal(observed.qa.workflow,'test');
 assert.equal(observed.ceo.workflow,null);assert.equal(observed.ceo.status,'unsupported');
 assert.equal(observed.notetaker.workflow,'read');
 const unavailable=rows(describeRoleCompatibility(agents,{...catalog,canRunCodexWork:false}).models[0]);
 assert.equal(unavailable.engineer.workflow,null);assert.equal(unavailable.qa.workflow,null);
});
test('direct role diagnostics follow assigned capabilities, never legacy role labels',()=>{
 const {directRoleCapability}=require('../dashboard/connections/role-compatibility.cjs');
 const roster=[{role:'maker',harness:'codex',capability:'edit',model:'gpt-fixture'},
  {role:'verifier',harness:'codex',capability:'test',model:'gpt-fixture'},
  {role:'engineer',harness:'codex',capabilities:['test'],model:'gpt-fixture'},
  {role:'reader',harness:'codex',capability:'read',capabilities:['edit'],model:'gpt-fixture'},
  {role:'combined',harness:'codex',capability:'read',capabilities:['read','test'],model:'gpt-fixture'},
  {role:'invalid',harness:'codex',capability:'unknown',model:'gpt-fixture'}];
 const catalog={id:'codex',readiness:'ready',models:[{id:'gpt-fixture'}],canRunCodexText:true,canRunCodexWork:true};
 const projected=describeRoleCompatibility(roster,catalog).models[0].roles;
 assert.deepEqual(projected.map(x=>[x.role,x.capability,x.workflow]),[
  ['maker','edit','edit'],['verifier','test','test'],['engineer','test','test'],['reader','edit','edit'],
  ['combined','read','read'],['combined','test','test']]);
 assert.equal(directRoleCapability(roster[0],'codex'),'edit');
 assert.equal(directRoleCapability(roster[0],'codex','delegate'),null);
 assert.equal(directRoleCapability(roster[3],'codex','read'),null);
 assert.equal(directRoleCapability(roster[4],'codex'),null);
 assert.equal(directRoleCapability(roster[4],'codex','test'),'test');
 assert.equal(directRoleCapability(roster[4],'copilot','test'),null);
 assert.equal(directRoleCapability(roster[5],'codex'),null);
 assert.equal(directRoleCapability({role:'lead',harness:'codex',capability:'delegate'},'opencode','delegate'),null);
});
