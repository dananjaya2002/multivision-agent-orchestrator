'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-state-retry-'));
process.env.HSO_DATA_DIR=root;
const c=require('../src/common.cjs');
after(()=>fs.rmSync(root,{recursive:true,force:true}));
const windows=process.platform==='win32';
const transient=code=>Object.assign(new Error('fixture rename '+code),{code});
function seed(){fs.writeFileSync(c.STATE_PATH,JSON.stringify({version:4,sessions:{},counter:1}));}
function temps(){return fs.readdirSync(root).filter(n=>/^state-.*\.tmp$/.test(n));}
function withRenameFault(fn){const original=fs.renameSync;let calls=0;fs.renameSync=(src,dst)=>{
 if(dst!==c.STATE_PATH)return original(src,dst);
 calls++;assert.equal(fs.existsSync(path.join(root,'.state-lock','owner.txt')),true,'lock must remain held through retries');
 assert.equal(c.readState().counter,1,'old complete state must remain visible until commit');
 return fn({calls,src,dst,original});
};return {calls:()=>calls,restore:()=>{fs.renameSync=original}};}
test('Windows transient atomic rename failure retries same bytes under the state lock', {skip:!windows}, async()=>{
 seed();let mutations=0,firstPath;const f=withRenameFault(({calls,src,dst,original})=>{
  if(calls===1)firstPath=src;assert.equal(src,firstPath,'retry must not regenerate or replay the mutation');
  assert.equal(JSON.parse(fs.readFileSync(src,'utf8')).counter,2);
  if(calls<=2)throw transient(calls===1?'EPERM':'EBUSY');return original(src,dst);
 });try{await c.withState(s=>{mutations++;s.counter++});assert.equal(mutations,1);assert.equal(f.calls(),3);assert.equal(c.readState().counter,2);assert.deepEqual(temps(),[]);}finally{f.restore();}
});
test('persistent Windows rename failure is bounded and preserves original state', {skip:!windows}, async()=>{
 seed();let mutations=0;const f=withRenameFault(()=>{throw transient('EPERM')});try{await assert.rejects(c.withState(s=>{mutations++;s.counter++}),{code:'EPERM'});assert.equal(mutations,1);assert.equal(f.calls(),8);assert.equal(c.readState().counter,1);assert.deepEqual(temps(),[]);assert.equal(fs.existsSync(path.join(root,'.state-lock')),false);}finally{f.restore();}
});
test('unrelated rename errors fail immediately with original state intact',async()=>{
 seed();const f=withRenameFault(()=>{throw transient('ENOENT')});try{await assert.rejects(c.withState(s=>{s.counter++}),{code:'ENOENT'});assert.equal(f.calls(),1);assert.equal(c.readState().counter,1);assert.deepEqual(temps(),[]);}finally{f.restore();}
});
test('non-Windows does not retry Windows-specific EPERM', {skip:windows}, async()=>{
 seed();const f=withRenameFault(()=>{throw transient('EPERM')});try{await assert.rejects(c.withState(s=>{s.counter++}),{code:'EPERM'});assert.equal(f.calls(),1);assert.equal(c.readState().counter,1);assert.deepEqual(temps(),[]);}finally{f.restore();}
});
test('real Windows sharing lock releases and state commits atomically without rerunning mutation',{skip:!windows,timeout:60000},async()=>{
 seed();
 const {startWindowsSharingReader}=require('./helpers/windows-sharing-reader.cjs');
 const reader=startWindowsSharingReader(c.STATE_PATH,path.join(root,'reader-open'),path.join(root,'reader-release'));
 let mutations=0,errors=[];const original=fs.renameSync;
 try{
  await reader.ready();
  fs.renameSync=(src,dst)=>{try{return original(src,dst)}catch(e){if(dst===c.STATE_PATH){errors.push(e.code);if(['EPERM','EACCES','EBUSY'].includes(e.code))reader.release();}throw e}};
  await c.withState(s=>{mutations++;s.counter++});
  assert.equal(mutations,1);assert.ok(errors.some(code=>['EPERM','EACCES','EBUSY'].includes(code)),`expected native sharing violation, observed ${errors}`);
  assert.equal(c.readState().counter,2);assert.deepEqual(temps(),[]);assert.equal((await reader.exited).code,0);
 }finally{fs.renameSync=original;await reader.dispose();}
});
