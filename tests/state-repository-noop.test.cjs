'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const temp=fs.realpathSync(os.tmpdir()),root=fs.realpathSync(fs.mkdtempSync(path.join(temp,'mv-state-noop-')));
process.env.HSO_DATA_DIR=root;
const {STATE_PATH}=require('../src/data-paths.cjs');
const {createStateRepository}=require('../src/state-repository.cjs');
after(()=>{assert.equal(path.dirname(root),temp);assert.ok(path.basename(root).startsWith('mv-state-noop-'));fs.rmSync(root,{recursive:true,force:true});});
const initial={version:4,sessions:{},counter:1};
function seed(){fs.writeFileSync(STATE_PATH,JSON.stringify(initial,null,2));}
function observe(t){const rename=fs.renameSync;let writes=0;const mock=t.mock.method(fs,'renameSync',(from,to)=>{if(to===STATE_PATH)writes++;return rename(from,to);});return {writes:()=>writes,restore:()=>mock.mock.restore()};}
function repo(overrides={}){return createStateRepository({applyPendingEnds:()=>{},beforeWrite:()=>{},...overrides});}

test('identical canonical no-op updates keep original state bytes without rewriting the file',async t=>{
 seed();const before=fs.readFileSync(STATE_PATH);let policy=0;const r=repo({beforeWrite:()=>policy++}),o=observe(t);
 assert.equal(await r.withState(()=>42),42);assert.equal(policy,1);assert.equal(o.writes(),0);assert.deepEqual(fs.readFileSync(STATE_PATH),before);
});
test('missing state is created and real changes are committed exactly once',async t=>{
 fs.rmSync(STATE_PATH,{force:true});const r=repo(),o=observe(t);
 await r.withState(()=>{});assert.equal(o.writes(),1);assert.equal(fs.existsSync(STATE_PATH),true);
 await r.withState(s=>{s.counter=1;});assert.equal(o.writes(),2);assert.equal(r.readState().counter,1);
 await r.withState(s=>{s.counter=1;});assert.equal(o.writes(),2);
});
test('pending end and pre-write policies still persist their effects on no-op callbacks',async t=>{
 seed();let pending=true;const r=repo({applyPendingEnds:s=>{if(pending)s.endRequested=true;},beforeWrite:s=>{if(s.endRequested)s.ledger='derived';}}),o=observe(t);
 await r.withState(()=>{});assert.equal(o.writes(),1);assert.equal(r.readState().endRequested,true);assert.equal(r.readState().ledger,'derived');
 pending=false;await r.withState(()=>{});assert.equal(o.writes(),1);
});
test('nested transactions retain immediate durability without rewriting identical outer state',async t=>{
 seed();const r=repo(),o=observe(t);
 await r.withState(async s=>{s.counter=2;await r.withState(inner=>{assert.equal(inner,s);inner.counter=3;});assert.equal(r.readState().counter,3);await r.withState(()=>{});assert.equal(o.writes(),1);});
 assert.equal(r.readState().counter,3);assert.equal(o.writes(),1);
 await r.withState(async s=>{await r.withState(inner=>{inner.counter=4;});assert.equal(r.readState().counter,4);s.counter=5;});assert.equal(r.readState().counter,5);assert.equal(o.writes(),3);
});
test('pre-write validation errors remain visible and never rewrite the original',async t=>{
 seed();const r=repo({beforeWrite:()=>{throw Error('fixture validation failure');}}),o=observe(t);
 await assert.rejects(r.withState(()=>{}),/fixture validation failure/);assert.equal(o.writes(),0);assert.equal(r.readState().counter,1);
});

test('an asynchronous callback inherited from a finished transaction must acquire fresh state',async t=>{
 seed();const r=repo(),o=observe(t);let resume;const release=new Promise(resolve=>{resume=resolve;});let later;
 await r.withState(s=>{s.counter=2;later=release.then(()=>r.withState(fresh=>{assert.equal(fresh.counter,3);fresh.counter=4;}));});
 await r.withState(s=>{s.counter=3;});resume();await later;
 assert.equal(r.readState().counter,4);assert.equal(o.writes(),3);
});

test('an unawaited nested operation that reaches commit after its parent released the lock cannot overwrite later state',async t=>{
 seed();const r=repo(),o=observe(t);let resume;const release=new Promise(resolve=>{resume=resolve;});let later;
 await r.withState(s=>{s.counter=2;later=r.withState(async inner=>{await release;inner.counter=9;});});
 await r.withState(s=>{s.counter=3;});resume();await assert.rejects(later,/State transaction finished before nested commit/);
 assert.equal(r.readState().counter,3);assert.equal(o.writes(),2);
});

test('legacy formatting is retained on a no-op; the next real mutation atomically writes compact JSON',async t=>{
 const original=' { "version" : 4, "sessions" : {}, "counter" : 1, "text" : "line\\n雪 { } \\"quoted\\"" }\n';
 fs.writeFileSync(STATE_PATH,original,'utf8');const before=fs.readFileSync(STATE_PATH),r=repo(),o=observe(t);
 await r.withState(()=>{});assert.equal(o.writes(),0);assert.deepEqual(fs.readFileSync(STATE_PATH),before);
 const expected=JSON.parse(original);expected.counter=2;
 await r.withState(s=>{s.counter=2;});assert.equal(o.writes(),1);
 assert.equal(fs.readFileSync(STATE_PATH,'utf8'),JSON.stringify(expected));assert.deepEqual(r.readState(),expected);
 await r.withState(()=>{});assert.equal(o.writes(),1);
});
test('a new external state snapshot always wins even when its compact byte length is identical',async t=>{
 seed();const r=repo(),o=observe(t);await r.withState(s=>{s.counter=2;});
 const changed=JSON.stringify({...initial,counter:7});assert.equal(Buffer.byteLength(changed),fs.statSync(STATE_PATH).size);
 fs.writeFileSync(STATE_PATH,changed,'utf8');
 await r.withState(s=>{assert.equal(s.counter,7);});assert.equal(o.writes(),1);
 await r.withState(s=>{s.counter++;});assert.equal(r.readState().counter,8);assert.equal(o.writes(),2);
});
