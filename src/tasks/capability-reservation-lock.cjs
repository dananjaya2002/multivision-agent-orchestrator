'use strict';
// Shared private capability reservation storage, not owner approval or task authorization.
const fs=require('node:fs'),path=require('node:path');
const KEY='capability-edit-run.lock';
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const fail=()=>{throw Object.assign(Error('The exact synthetic Edit approval expired or changed. Review again.'),{status:409});};
const lockRoot=data=>path.join(data,'capability-edit-lock');
const lockFile=data=>path.join(lockRoot(data),KEY);
function ensurePrivate(data,create=false){
 const dir=lockRoot(data);
 if(create&&!fs.existsSync(dir)){
  if(process.platform==='win32')require('../private-windows-storage.cjs').createPrivateWindowsDirectory(dir);
  else fs.mkdirSync(dir,{mode:0o700});
 }
 const stat=fs.lstatSync(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink()||!same(fs.realpathSync.native(dir),dir))fail();
 if(process.platform==='win32')require('../private-windows-storage.cjs').assertPrivateWindowsAcl(dir);
 else if(stat.mode&0o077)fail();
}
const pathFor=data=>path.join(data,'capability-test-workspace','workspace');
const {samePath:same}=require('../path-comparison.cjs');
function readLock(data){
 try{
  const f=lockFile(data),st=fs.lstatSync(f);
  ensurePrivate(data);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>2048||!same(fs.realpathSync.native(f),f))return {invalid:true};
  return JSON.parse(fs.readFileSync(f,'utf8'));
 }catch(e){return e.code==='ENOENT'?null:{invalid:true};}
}
function held(data,saved,now=Date.now()){
 const current=readLock(data);
 return !!current&&!current.invalid&&hex(saved?.nonce,48)&&JSON.stringify(current)===JSON.stringify(saved)&&now<saved.expires;
}
function activeReservation(data,ownerId,now=Date.now()){
 const saved=readLock(data);
 if(!saved||saved.invalid||saved.schema!==1||!hex(saved.runId,10)||!hex(saved.nonce,48)||saved.ownerId!==ownerId||
    saved.plan?.ownerId!==ownerId||!same(saved.plan?.workspace?.path,pathFor(data))||
    !Number.isSafeInteger(saved.expires)||now>=saved.expires)return null;
 return saved;
}
function release(data,saved){
 if(!held(data,saved,0))return false;
 fs.unlinkSync(lockFile(data));return true;
}
function blocked(data,dir){
 return same(dir,pathFor(data))&&!!readLock(data);
}
module.exports={hex,fail,lockRoot,lockFile,pathFor,ensurePrivate,held,activeReservation,release,blocked};
