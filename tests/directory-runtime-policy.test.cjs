'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const p=require('../src/tasks/directory-team-policy.cjs');
const ceo={role:'ceo',harness:'codex',model:'lead',effort:'low',instructions:'ceo.md'},engineer={role:'engineer',harness:'codex',model:'writer',effort:'low',instructions:'engineer.md'},qa={role:'qa',harness:'codex',model:'checker',effort:'low',instructions:'qa.md'},reader={role:'notetaker',harness:'codex',model:'reader',effort:'low',instructions:'notetaker.md'};
const open={role:'local-editor',harness:'opencode',model:'localtrial/qwen3-instruct-4b',effort:'low',instructions:'engineer.md',capability:'edit',opencodeReviewed:true,appsEnabled:false,mcpServers:{}};
const base=[ceo,engineer,qa,reader],variants=[base,[...base,open],[ceo,qa,reader,open],[...base,open,{...open,role:'second-editor'}],[...base,{...open,appsEnabled:true}],[...base,{...open,harness:'unknown'}],[ceo,engineer,{...qa,harness:'opencode',model:open.model},reader],[...base,{...qa,role:'reviewer',capability:'test'}],[{...ceo,harness:'opencode',model:open.model},engineer,qa,open]];
test('normal directory admission and exact approval bindings preserve the existing 90-case policy matrix',()=>{
 const rows=[];
 for(let i=0;i<variants.length;i++)for(const git of [false,true])for(const required of [[],['local-editor'],['qa'],['reviewer'],['engineer','qa']]){
  const config={agents:variants[i],useModelOverrides:true,projects:[]};
  const run=fn=>{try{return {value:fn()};}catch(e){return {error:e.message};}};
  rows.push([i,git,required,run(()=>p.directoryPlan(config,required,null,{git})),run(()=>p.directoryBinding(config,required,null,{git}))]);
 }
 assert.equal(rows.length,90);
 assert.equal(crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex'),'44848489d22b873081986bb5d583a5af4eca4e7b10a56b992912cfeec5d0093b');
});
test('reviewed directory runtime lanes never infer solo, coordinator or native QA rights from detection',()=>{
 const r=require('../src/runtimes/directory-runtime-policy.cjs'),config={agents:[...base,open],useModelOverrides:true};
 assert.equal(r.supports(config,open,{git:false}),true);assert.equal(r.supports(config,open,{git:true}),false);
 assert.equal(r.canCoordinate(open),false);assert.equal(r.soloEditor(open),false);assert.equal(r.independentChecker(open),false);
 assert.equal(r.canCoordinate(ceo),true);assert.equal(r.canCoordinate(reader),true);assert.equal(r.soloEditor(engineer),true);assert.equal(r.soloEditor(ceo),false);
 assert.equal(r.independentChecker(qa),true);assert.equal(r.independentChecker({...qa,capabilities:['test','edit']}),false);
 assert.equal(r.supports(config,{...engineer,harness:undefined}),true);
 for(const harness of ['unknown','copilot','constructor','__proto__',null,'',{},['codex']]){
  const bad={...engineer,harness};
  assert.equal(r.supports(config,bad),false);assert.equal(r.soloEditor(bad),false);assert.equal(r.independentChecker(bad),false);assert.equal(r.canCoordinate(bad),false);
 }
 assert.throws(()=>r.assertLimits([open,{...open,role:'second-editor'}]),/at most one reviewed OpenCode/);
 assert.doesNotThrow(()=>r.assertLimits([ceo,engineer,qa,open]));
});

test('explicit read-only directory scope can select a team without an editor and never includes test or edit authority',()=>{
 const lead={...ceo,role:'lead',capability:'delegate'},researcher={...reader,role:'researcher',capability:'read'},config={agents:[lead,researcher,engineer,qa],useModelOverrides:true};
 const team={id:'abcdef1234567890',coordinatorRole:'lead',members:[{role:'ceo'},{role:'researcher'}]};
 assert.throws(()=>p.directoryPlan(config,[],team),/no supported edit-capable/); // preserve ordinary delivery behavior
 const scope=p.directoryPlan(config,['researcher'],team,{readOnly:true}),normalized=require('../src/tasks/task-scope-syntax.cjs').normalize(scope,false,config.agents.map(a=>a.role));
 assert.equal(normalized.directory_work,true);assert.equal(normalized.implementation,false);assert.equal(normalized.testing,false);assert.deepEqual(normalized.required_roles,['researcher']);assert.ok(normalized.excluded_roles.includes('engineer')&&normalized.excluded_roles.includes('qa'));
 assert.throws(()=>p.directoryPlan(config,['engineer'],team,{readOnly:true}));
 assert.throws(()=>require('../src/tasks/task-scope-syntax.cjs').normalize({...scope,testing:true},false));
 assert.throws(()=>require('../src/tasks/task-scope-syntax.cjs').normalize(scope,true));
 assert.notEqual(p.directoryBinding(config,[],{...team,members:[...team.members,{role:'engineer'}]},{readOnly:true}),p.directoryBinding(config,[],{...team,members:[...team.members,{role:'engineer'}]}));
});