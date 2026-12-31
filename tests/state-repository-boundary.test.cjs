'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-state-seam-'));
process.env.HSO_DATA_DIR=root;
process.env.HSO_TEST_MODE='1';
const c=require('../src/common.cjs');
const sid='fixture_pending_end_123';
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const seed=state=>fs.writeFileSync(c.STATE_PATH,JSON.stringify(state));

test('facade retains durable nested writes, shared state and lock ownership',async()=>{
 seed({version:4,sessions:{},counter:0});
 await c.withState(async outer=>{
  assert.ok(fs.existsSync(path.join(root,'.state-lock','owner.txt')));
  outer.counter=1;
  assert.equal(c.readState().counter,0);
  const answer=await c.withState(async inner=>{
   assert.equal(inner,outer);
   inner.counter=2;
   return 'nested';
  });
  assert.equal(answer,'nested');
  assert.equal(c.readState().counter,2);
  assert.ok(fs.existsSync(path.join(root,'.state-lock','owner.txt')));
  outer.counter=3;
 });
 assert.equal(c.readState().counter,3);
 assert.equal(fs.existsSync(path.join(root,'.state-lock')),false);
});

test('failed outer write without nested commit preserves previous state and releases lock',async()=>{
 seed({version:4,sessions:{},counter:1});
 await assert.rejects(c.withState(state=>{state.counter=2;throw Error('fixture failure');}),/fixture failure/);
 assert.equal(c.readState().counter,1);
 assert.equal(fs.existsSync(path.join(root,'.state-lock')),false);
});

test('pending parent-end intent arriving during a mutation is applied before persistence',async()=>{
 const task={id:'synthetic',state:'queued'};
 seed({version:4,sessions:{[sid]:{id:sid,status:'active',tasks:[task]}}});
 const marker=c.pendingEndPath(sid);
 try{
  await c.withState(state=>{
   assert.equal(state.sessions[sid].tasks[0].state,'queued');
   fs.writeFileSync(marker,'hook\n');
  });
  const session=c.readState().sessions[sid];
  assert.equal(session.status,'ending');
  assert.ok(session.parentEndedAt);
  assert.ok(session.endRequestedAt);
  assert.equal(session.tasks[0].state,'cancelled');
  assert.equal(session.tasks[0].error,'Parent Codex session ended before starting');
 }finally{fs.rmSync(marker,{force:true});}
});

test('pending background intent does not cancel an eligible background run',async()=>{
 seed({version:4,sessions:{[sid]:{id:sid,status:'active',tasks:[{id:'synthetic',state:'queued',background:true}]}}});
 const marker=c.pendingEndPath(sid);
 try{
  fs.writeFileSync(marker,'hook-background\n');
  await c.withState(state=>{
   const session=state.sessions[sid];
   assert.equal(session.status,'active');
   assert.ok(session.parentEndedAt);
   assert.ok(session.detachedAt);
   assert.equal(session.tasks[0].state,'queued');
  });
  const session=c.readState().sessions[sid];
  assert.equal(session.status,'active');
  assert.equal(session.endRequestedAt,undefined);
  assert.equal(session.tasks[0].state,'queued');
 }finally{fs.rmSync(marker,{force:true});}
});
