'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const w=require('../src/setup/capability-test-workspace.cjs');
function make(t){
 const home=fs.realpathSync.native(os.tmpdir()),data=fs.mkdtempSync(path.join(home,'mv-workspace-test-'));
 t.after(()=>{
  if(path.dirname(data)===home&&fs.realpathSync.native(data)===data)fs.rmSync(data,{recursive:true,force:true});
 });
 return {data,ownerId:'synthetic-owner'};
}
test('creates a dedicated fixture only after exact owner review, checks expected QA behavior and resets only owned known content',t=>{
 const args=make(t),initial=w.status(args),create=w.review({...args,action:'create'});
 assert.equal(initial.canCreate,true);
 assert.equal(initial.workspacePath,create.workspacePath);
 assert.equal(fs.existsSync(create.workspacePath),false);
 assert.throws(()=>w.apply({...args,plan:{...create,workspacePath:args.data}}),/review expired or changed/);
 const ready=w.apply({...args,plan:create});
 const old=create.issuedAt-130000;
 assert.throws(()=>w.apply({...args,plan:{...create,issuedAt:old,expiresAt:old+120000}}),/review expired or changed/);
 assert.equal(ready.state,'ready');assert.equal(ready.approved,true);assert.equal(ready.canReset,false);
 assert.deepEqual(fs.readdirSync(ready.workspacePath).sort(),['check-fixture.cjs','probe.txt']);
 const denied=w.status({...args,ownerId:'not-owner'});
 assert.equal(denied.state,'invalid');assert.equal(Object.hasOwn(denied,'workspacePath'),false);
 const probe=path.join(ready.workspacePath,'probe.txt'),check=path.join(ready.workspacePath,'check-fixture.cjs');
 assert.equal(spawnSync(process.execPath,[check],{cwd:ready.workspacePath,windowsHide:true}).status,1);
 fs.writeFileSync(probe,ready.expectedEdit+'\n');
 assert.equal(spawnSync(process.execPath,[check],{cwd:ready.workspacePath,windowsHide:true}).status,0);
 const reset=w.review({...args,action:'reset'});
 assert.equal(w.status(args).canReset,true);
 assert.throws(()=>w.apply({...args,plan:reset,isIdle:()=>false}),/verified idle/);
 const foreign=path.join(ready.workspacePath,'foreign.txt');fs.writeFileSync(foreign,'preserve');
 assert.equal(w.status(args).canReset,false);
 assert.throws(()=>w.apply({...args,plan:reset,isIdle:()=>true}),/Unexpected entries/);
 assert.equal(fs.readFileSync(foreign,'utf8'),'preserve');
 fs.unlinkSync(foreign);
 const result=w.apply({...args,plan:reset,isIdle:dir=>dir===ready.workspacePath});
 assert.equal(result.state,'ready');
 assert.equal(fs.readFileSync(probe,'utf8'),ready.baseline+'\n');
 assert.throws(()=>w.apply({...args,plan:reset,isIdle:()=>true}),/reviewed test workspace changed/);
 fs.writeFileSync(probe,ready.expectedEdit+'\n');
 const stale=w.review({...args,action:'reset'});
 fs.appendFileSync(check,'// unknown change');
 assert.equal(w.status(args).canReset,false);
 assert.throws(()=>w.apply({...args,plan:stale,isIdle:()=>true}),/approved synthetic files/);
 assert.equal(fs.readFileSync(probe,'utf8'),ready.expectedEdit+'\n');
});
test('empty option never adds files, initializes Git, or allows reset',t=>{
 const args=make(t),plan=w.review({...args,action:'create',mode:'empty'});
 const result=w.apply({...args,plan});
 assert.equal(result.state,'empty');assert.equal(result.canReset,false);
 assert.deepEqual(fs.readdirSync(result.workspacePath),[]);
 assert.throws(()=>w.review({...args,action:'reset'}),/not available/);
});
test('existing foreign location cannot be adopted after review',t=>{
 const args=make(t),plan=w.review({...args,action:'create'});
 fs.mkdirSync(path.dirname(plan.workspacePath));
 fs.writeFileSync(path.join(path.dirname(plan.workspacePath),'foreign.txt'),'keep');
 assert.throws(()=>w.apply({...args,plan}),/permissions changed|not verified|Unowned/);
 assert.equal(fs.readFileSync(path.join(path.dirname(plan.workspacePath),'foreign.txt'),'utf8'),'keep');
});

test('failed first creation does not poison the canonical workspace or prevent a review retry',t=>{
 const args=make(t),plan=w.review({...args,action:'create'}),write=fs.writeFileSync;
 const failure=t.mock.method(fs,'writeFileSync',(file,...rest)=>{
  if(path.basename(file)==='probe.txt')throw Object.assign(Error('synthetic disk failure'),{code:'ENOSPC'});
  return write(file,...rest);
 });
 assert.throws(()=>w.apply({...args,plan}),/Test workspace creation/);
 failure.mock.restore();
 assert.equal(fs.existsSync(path.dirname(plan.workspacePath)),false);
 assert.equal(w.status(args).canCreate,true);
 const retry=w.review({...args,action:'create'});
 assert.equal(w.apply({...args,plan:retry}).state,'ready');
});

test('Windows missing path volume metadata does not block approved workspace create or reset', {skip:process.platform!=='win32'},t=>{
 const args=make(t),lstat=fs.lstatSync;
 const mocked=t.mock.method(fs,'lstatSync',(file,opts)=>{
  const st=lstat(file,opts);
  if(opts?.bigint===true&&(st?.isFile()||st?.isDirectory())&&typeof file==='string'&&file.startsWith(args.data+path.sep))st.dev=0n;
  return st;
 });
 const ready=w.apply({...args,plan:w.review({...args,action:'create'})});assert.equal(ready.state,'ready');
 mocked.mock.restore();
 assert.equal(w.status(args).revision,ready.revision,'same verified workspace remains approved when path metadata is available');
 const probe=path.join(ready.workspacePath,'probe.txt');fs.writeFileSync(probe,'Feature status: ready\n');
 assert.equal(w.status(args).state,'edited');
 assert.equal(w.apply({...args,plan:w.review({...args,action:'reset'}),isIdle:()=>true}).state,'ready');
});
