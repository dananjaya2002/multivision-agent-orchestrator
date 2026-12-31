'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {snapshot}=require('../tools/architecture-regression.cjs');
const {evaluateMigration}=require('../tools/architecture-migration.cjs');

const cycleA=[['a','b'],['b','a']];
const cycleB=[['x','y'],['y','x']];
const removedCycle=[['p','q'],['q','p']];
const graph=(edges,violations=[])=>({
 modules:[...new Set(edges.flat())].map(source=>({source,dependencies:edges.filter(e=>e[0]===source).map(e=>({resolved:e[1]}))})),
 summary:{violations}
});
const strict=snapshot(graph(cycleA));
const initial={revision:'original',baselineSha256:'original-hash',originalBaseline:strict,
 observed:snapshot(graph([...cycleA,...cycleB,...removedCycle]))};
const checkpoint={originalRevision:'original',originalStrictBaselineSha256:'original-hash',
 observed:snapshot(graph([...cycleA,...cycleB]))};
const evaluate=(edges,violations=[])=>evaluateMigration(graph(edges,violations),strict,initial,checkpoint);

test('migration passes known debt but keeps a separate failed strict result',()=>{
 const result=evaluate([...cycleA,...cycleB], [{rule:{name:'no-new-cycles',severity:'error'},from:'x',to:'y'}]);
 assert.deepEqual(result.migrationErrors,[]);
 assert.ok(result.strictErrors.some(error=>error.includes('x -> y')));
 assert.equal(result.current.edges.length,4);
 assert.deepEqual(evaluate(cycleA).removedFromCheckpoint,cycleB);
 assert.deepEqual(evaluate(cycleA).strictErrors,[]);
});

test('reintroducing a removed cycle fails even when the cyclic edge count falls or is unchanged',()=>{
 const result=evaluate(removedCycle);
 assert.ok(result.migrationErrors.some(error=>error.includes('p -> q')));
 assert.equal(result.current.edges.length,2);
});

test('new cyclic edges, expanded or merged components and self-loops fail',()=>{
 for(const edges of [
  [...cycleA,['b','c'],['c','a']],
  [...cycleA,...cycleB,['b','x'],['y','a']],
  [...cycleA,['a','a']],
  [['new','self'],['self','new']]
 ])assert.notDeepEqual(evaluate(edges).migrationErrors,[]);
});

test('non-cycle dependency errors block migration and strict; warnings remain visible',()=>{
 const result=evaluate(cycleA,[
  {rule:{name:'no-forbidden-import',severity:'error'},from:'a',to:'b'},
  {rule:{name:'warn-on-import',severity:'warn'},from:'b',to:'a'}
 ]);
 assert.ok(result.migrationErrors.includes('error no-forbidden-import: a -> b'));
 assert.ok(result.strictErrors.includes('error no-forbidden-import: a -> b'));
 assert.deepEqual(result.warnings,['warn warn-on-import: b -> a']);
});

test('an inconsistent checkpoint or changed strict baseline cannot grant new allowances',()=>{
 assert.throws(()=>evaluateMigration(graph(cycleA),strict,initial,{...checkpoint,originalRevision:'other'}),/checkpoint/i);
 assert.throws(()=>evaluateMigration(graph(cycleA),strict,initial,{...checkpoint,observed:snapshot(graph([['new','new']]))}),/checkpoint/i);
 assert.throws(()=>evaluateMigration(graph(cycleA),checkpoint.observed,initial,checkpoint),/strict baseline/i);
});


test('uncommitted checkpoint edits cannot change the accepted observation',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mv-migration-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const git=(...args)=>{
  const result=spawnSync('git',args,{cwd:dir,encoding:'utf8',windowsHide:true});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
 };
 git('init','-q','--template=');
 const relative='checkpoint.json',file=path.join(dir,relative);
 fs.writeFileSync(file,JSON.stringify(checkpoint));
 git('add','--',relative);
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=.git/hooks','commit','-qm','accepted fixture');
 fs.writeFileSync(file,JSON.stringify({...checkpoint,observed:initial.observed}));
 const {readAccepted}=require('../tools/architecture-migration.cjs');
 assert.deepEqual(readAccepted(dir,relative),checkpoint);
});
