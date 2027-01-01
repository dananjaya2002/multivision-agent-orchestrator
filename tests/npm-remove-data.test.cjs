'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {reviewData,deleteData}=require('../src/setup/npm-remove-data.cjs');
function fixture(t){
 const parent=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-remove-data-')));
 t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const root=path.join(parent,'HerdrSessionOrchestrator');
 fs.mkdirSync(root);fs.mkdirSync(path.join(root,'setup'));fs.mkdirSync(path.join(root,'worktrees'));
 fs.writeFileSync(path.join(root,'setup','config.json'),'settings');
 fs.writeFileSync(path.join(root,'state.json'),'history');
 fs.writeFileSync(path.join(root,'worktrees','owner.txt'),'project');
 fs.writeFileSync(path.join(root,'unrecognized.txt'),'foreign');
 const opts={root,localAppData:parent,verifyPrivate:()=>{}};
 return {parent,root,opts};
}
test('reviewed deletion makes app state fresh without deleting worktrees or unknown files',async t=>{
 const {root,opts}=fixture(t),plan=reviewData(opts);
 assert.deepEqual(plan.selected,['setup','state.json']);
 assert.deepEqual(plan.preserved,['unrecognized.txt','worktrees']);
 await deleteData(plan,{...opts,ensureIdle:async()=>{}});
 assert.equal(fs.existsSync(path.join(root,'setup')),false);
 assert.equal(fs.existsSync(path.join(root,'state.json')),false);
 assert.equal(fs.readFileSync(path.join(root,'worktrees','owner.txt'),'utf8'),'project');
 assert.equal(fs.readFileSync(path.join(root,'unrecognized.txt'),'utf8'),'foreign');
});
test('changed review, active work and unexpected root fail closed before deletion',async t=>{
 const {root,opts}=fixture(t),plan=reviewData(opts);
 await assert.rejects(deleteData(plan,{...opts,ensureIdle:async()=>{throw Error('busy');}}),/busy/);
 fs.writeFileSync(path.join(root,'setup','new.json'),'new');
 await assert.rejects(deleteData(plan,{...opts,ensureIdle:async()=>{}}),/changed/);
 assert.ok(fs.existsSync(path.join(root,'state.json')));
 assert.throws(()=>reviewData({...opts,root:opts.localAppData}),/normal|verify/i);
});
test('hard links in selected data are never deleted',t=>{
 const {root,opts,parent}=fixture(t);
 const outside=path.join(parent,'outside.txt');fs.writeFileSync(outside,'unrelated');
 fs.linkSync(outside,path.join(root,'setup','foreign-link'));
 assert.throws(()=>reviewData(opts),/verify/i);
 assert.equal(fs.readFileSync(outside,'utf8'),'unrelated');
});


test('configured project paths inside application data are never deleted',async t=>{
 const {root,opts}=fixture(t);
 fs.mkdirSync(path.join(root,'reports'));
 const project=path.join(root,'reports','owner-project');fs.mkdirSync(project);
 fs.writeFileSync(path.join(project,'index.html'),'keep');
 const protectedOpts={...opts,protectedPaths:[project]};
 const plan=reviewData(protectedOpts);
 assert.ok(plan.preserved.includes('reports'));
 await deleteData(plan,{...protectedOpts,ensureIdle:async()=>{}});
 assert.equal(fs.readFileSync(path.join(project,'index.html'),'utf8'),'keep');
});
test('directory links in selected data are rejected, outside content preserved',t=>{
 const {root,opts,parent}=fixture(t);
 const outside=path.join(parent,'outside');fs.mkdirSync(outside);
 fs.writeFileSync(path.join(outside,'project.txt'),'keep');
 fs.symlinkSync(outside,path.join(root,'setup','redirect'),process.platform==='win32'?'junction':'dir');
 assert.throws(()=>reviewData(opts),/verify/i);
 assert.equal(fs.readFileSync(path.join(outside,'project.txt'),'utf8'),'keep');
});


test('unexpected entry introduced during staging prevents all permanent deletion',async t=>{
 const {root,opts,parent}=fixture(t),plan=reviewData(opts);
 let stage;
 await assert.rejects(deleteData(plan,{...opts,ensureIdle:async()=>{},move:(from,to)=>{
  fs.renameSync(from,to);stage=path.dirname(to);
  if(path.basename(to)==='setup')fs.writeFileSync(path.join(to,'introduced.txt'),'keep');
 }}),/staged files were kept/);
 assert.equal(path.dirname(stage),parent);
 assert.equal(fs.readFileSync(path.join(stage,'setup','config.json'),'utf8'),'settings');
 assert.equal(fs.readFileSync(path.join(stage,'setup','introduced.txt'),'utf8'),'keep');
 assert.equal(fs.readFileSync(path.join(stage,'state.json'),'utf8'),'history');
 assert.equal(fs.readFileSync(path.join(root,'worktrees','owner.txt'),'utf8'),'project');
});

test('dashboard-control is eligible only for reviewed application-data deletion, with unexpected entries preserved',async t=>{
 const id='00000000-0000-4000-8000-000000000001';
 for(const unknown of [false,true]){
  const {root,opts}=fixture(t),dir=path.join(root,'dashboard-control');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,id+'.json'),'registration');
  fs.writeFileSync(path.join(dir,id+'.stop'),'request');
  if(unknown)fs.writeFileSync(path.join(dir,'owner-project.txt'),'retain');
  const plan=reviewData(opts);
  assert.equal(plan.selected.includes('dashboard-control'),!unknown);
  assert.equal(plan.preserved.includes('dashboard-control'),unknown);
  if(!unknown)await assert.rejects(deleteData(plan,{...opts,ensureIdle:async()=>{throw Error('dashboard still active');}}),/active/);
  assert.equal(fs.readFileSync(path.join(dir,id+'.json'),'utf8'),'registration');
  await deleteData(plan,{...opts,ensureIdle:async()=>{}});
  assert.equal(fs.existsSync(dir),unknown);
  if(unknown)assert.equal(fs.readFileSync(path.join(dir,'owner-project.txt'),'utf8'),'retain');
 }
});


test('known background receipts are reviewed application data but unknown files are preserved',async t=>{
 const key='a'.repeat(64);
 for(const unknown of [false,true]){
  const {root,opts}=fixture(t),dir=path.join(root,'dashboard-background');fs.mkdirSync(dir);
  for(const kind of ['launch','ready','stop','outcome'])fs.writeFileSync(path.join(dir,key+'.'+kind+'.json'),'fixture');
  if(unknown)fs.writeFileSync(path.join(dir,'other.txt'),'retain');
  const plan=reviewData(opts);assert.equal(plan.selected.includes('dashboard-background'),!unknown);
  if(!unknown)await assert.rejects(deleteData(plan,{...opts,ensureIdle:async()=>{throw Error('active');}}),/active/);
  await deleteData(plan,{...opts,ensureIdle:async()=>{}});assert.equal(fs.existsSync(dir),unknown);
 }
});
