'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fc=require('fast-check');
const {create,assertCurrent}=require('../src/tasks/workflow-plan.cjs');
const ids={writer:'1111111111111111',reader:'2222222222222222',checker:'3333333333333333',second:'4444444444444444',coordinator:'5555555555555555',foreign:'6666666666666666'};
const authority={taskId:'abcdef1234',scopeFingerprint:'a'.repeat(64),coordinatorId:ids.coordinator,allowedCapabilities:['read','edit','test'],requiredCapabilities:['edit','test'],requiredAgentIds:[ids.reader],members:[{id:ids.writer,capabilities:['read','edit']},{id:ids.reader,capabilities:['read']},{id:ids.checker,capabilities:['test']},{id:ids.second,capabilities:['edit','test']} ]};
const step=(id,capability,dependsOn=[],agentId)=>({id,goal:'Perform '+id,capability,dependsOn,...(agentId?{agentId}:{})});
const proposal={schema:1,steps:[step('read','read',[],ids.reader),step('implement','edit',['read'],ids.writer),step('document','edit',['implement'],ids.second),step('verify','test',['document'])]};
const fresh=()=>structuredClone(proposal),scope=()=>structuredClone(authority);

test('a capability-scoped graph is canonical, binds exact task authority and only lists independent eligible specialists',()=>{
 const draft=fresh(),approved=scope();const plan=create(draft,approved);
 assert.equal(plan.schema,1);assert.equal(plan.taskId,authority.taskId);assert.match(plan.fingerprint,/^[a-f0-9]{64}$/);assert.match(plan.authorityFingerprint,/^[a-f0-9]{64}$/);
 assert.deepEqual(plan.steps.map(s=>s.id),['document','implement','read','verify']);
 assert.deepEqual(plan.steps.find(s=>s.id==='verify').candidateAgentIds,[ids.checker]);assert.deepEqual(plan.steps.find(s=>s.id==='implement').candidateAgentIds,[ids.writer]);
 draft.steps[0].goal='Changed caller object';approved.members[0].capabilities.push('test');assert.equal(plan.steps.find(s=>s.id==='read').goal,'Perform read');assert.equal(assertCurrent(JSON.parse(JSON.stringify(plan)),authority).fingerprint,plan.fingerprint);
 const reordered=fresh();reordered.steps.reverse();const reversed=scope();reversed.members.reverse();reversed.allowedCapabilities.reverse();reversed.requiredCapabilities.reverse();assert.deepEqual(create(reordered,reversed),plan);
});

test('invalid or ambiguous graphs fail rather than inferring missing dependencies or scope',()=>{
 const invalid=[
  p=>p.steps.push({...p.steps[0]}),p=>p.steps[0].id='__proto__',p=>p.steps[0].dependsOn=['not-present'],p=>p.steps[0].dependsOn=['read'],p=>p.steps[0].dependsOn=['verify'],p=>p.steps[1].dependsOn=['read','read'],p=>p.steps[0].goal=' ',p=>p.steps[0].goal='x'.repeat(1001),p=>p.steps[0].command='run arbitrary',p=>p.schema=2,p=>p.steps=[],p=>p.steps=Array.from({length:25},(_,i)=>step('s'+i,'read'))
 ];
 for(const mutate of invalid){const p=fresh();mutate(p);assert.throws(()=>create(p,authority));}
});

test('workflow steps cannot enlarge task scope, select a foreign/coordinator agent or weaken required checks',()=>{
 const forbidden=[p=>p.steps[0].capability='delegate',p=>p.steps[0].agentId=ids.foreign,p=>p.steps[0].agentId=ids.coordinator,p=>p.steps[0].agentId=ids.checker,p=>p.steps[3].agentId=ids.second,p=>delete p.steps[0].agentId,p=>p.steps.pop()];
 for(const mutate of forbidden){const p=fresh();mutate(p);assert.throws(()=>create(p,authority));}
 const noEdits=scope();noEdits.allowedCapabilities=['read','test'];noEdits.requiredCapabilities=['test'];assert.throws(()=>create(proposal,noEdits));
 const duplicate=scope();duplicate.members.push({...duplicate.members[0]});assert.throws(()=>create(proposal,duplicate));
 const coord=scope();coord.members.push({id:ids.coordinator,capabilities:['read']});assert.throws(()=>create(proposal,coord));
 const noIndependent=scope();noIndependent.members=noIndependent.members.filter(m=>m.id!==ids.checker);assert.throws(()=>create(proposal,noIndependent));
});

test('the shared checkout serializes writers and makes independent checks follow every edit',()=>{
 const unordered=fresh();unordered.steps[2].dependsOn=['read'];assert.throws(()=>create(unordered,authority),/ordered/i);
 const stale=fresh();stale.steps[3].dependsOn=['implement'];assert.throws(()=>create(stale,authority),/check.*edit/i);
 const independentRead=fresh();independentRead.steps.push(step('parallel_read','read'));assert.equal(create(independentRead,authority).steps.length,5);
});

test('stored plan and current authority must match exactly; plan edits, membership changes and task substitutions fail closed',()=>{
 const plan=create(proposal,authority);
 for(const change of [p=>p.steps[0].goal='Different work',p=>p.steps[0].dependsOn=[],p=>p.steps[3].candidateAgentIds.push(ids.foreign),p=>p.taskId='bbbbbbbbbb',p=>p.fingerprint='b'.repeat(64),p=>p.extra=true]){const modified=structuredClone(plan);change(modified);assert.throws(()=>assertCurrent(modified,authority));}
 for(const change of [a=>a.taskId='bbbbbbbbbb',a=>a.scopeFingerprint='b'.repeat(64),a=>a.members[0].capabilities=['edit'],a=>a.members.push({id:ids.foreign,capabilities:['read']})]){const changed=scope();change(changed);assert.throws(()=>assertCurrent(plan,changed));}
});

test('generated bounded DAGs retain every predecessor and canonical fingerprint regardless of input order',()=>{
 const readOnly={...scope(),allowedCapabilities:['read'],requiredCapabilities:['read'],requiredAgentIds:[]};
 fc.assert(fc.property(fc.array(fc.array(fc.integer({min:0,max:15}),{maxLength:12}),{minLength:1,maxLength:16}),rows=>{
  const steps=rows.map((raw,i)=>step('s'+i,'read',[...new Set(raw.filter(n=>n<i).map(n=>'s'+n))]));
  const plan=create({schema:1,steps},readOnly);assert.equal(plan.steps.length,steps.length);
  const reversed=steps.map(s=>({...s,dependsOn:[...s.dependsOn].reverse()})).reverse();assert.deepEqual(create({schema:1,steps:reversed},readOnly),plan);
  for(const s of steps)assert.deepEqual(plan.steps.find(p=>p.id===s.id).dependsOn,[...s.dependsOn].sort());
 }),{numRuns:100});
});

test('explicit reviewed schema-2 policy is canonical, limits parallel candidates to read-only, and cannot enter the native serial lane',()=>{
 const legacy=create(fresh(),scope());
 assert.equal(legacy.fingerprint,'7dd615834fae8cfc81588ac11bb8a040080aee0c2ddd7e2f6396c1c36a201e53');
 const draft={...fresh(),schema:2,executionPolicy:{mode:'parallel-read-only',maxReaders:2}},approved=scope();approved.members.push({id:ids.foreign,capabilities:['read']});draft.steps.push(step('notes','read'));
 const plan=create(draft,approved);
 assert.equal(plan.schema,2);assert.deepEqual(plan.executionPolicy,{mode:'parallel-read-only',maxReaders:2});
 assert.deepEqual(plan.steps.find(s=>s.id==='notes').candidateAgentIds,[ids.reader,ids.foreign]);
 assert.deepEqual(assertCurrent(JSON.parse(JSON.stringify(plan)),approved),plan);
 const altered=structuredClone(plan);altered.executionPolicy.maxReaders=1;assert.throws(()=>assertCurrent(altered,approved),/policy|plan/i);
 const missing=structuredClone(draft);delete missing.executionPolicy;assert.throws(()=>create(missing,approved),/policy|proposal/i);
 const tooWide=structuredClone(draft);tooWide.executionPolicy.maxReaders=3;assert.throws(()=>create(tooWide,approved),/policy/i);
 const wrong=structuredClone(draft);wrong.steps.at(-1).agentId=ids.writer;assert.throws(()=>create(wrong,approved),/eligible/i);
 assert.throws(()=>require('../src/tasks/workflow-authority.cjs').assertNativePlan(plan,{}),/native.*policy|native.*schema|native.*serial/i);
});
