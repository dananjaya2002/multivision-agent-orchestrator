'use strict';
// The same exact-file verifier is embedded in the generated standalone QA fixture.
// On Windows a path stat may omit the volume serial (dev=0) while a handle
// exposes it. Never equate different real volumes or compare rounded file IDs.
function createVerifier(fs,path,platform){
 const windows=platform==='win32', opts={bigint:true};
 const matchesPath=(a,b)=>windows?a.toLowerCase()===b.toLowerCase():a===b;
 const valid=s=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.ino!==0n;
 const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.ctimeNs,s.mtimeNs];
 const equal=(a,b)=>a.every((x,i)=>x===b[i]);
 const exact=(a,b)=>valid(a)&&valid(b)&&equal(stamp(a),stamp(b));
 const compatible=(a,b)=>exact(a,b)&&(!windows||b.dev!==0n)||(windows&&valid(a)&&valid(b)&&a.dev===0n&&b.dev!==0n&&equal(stamp(a).slice(1),stamp(b).slice(1)));
 const fail=()=>{throw Error('The exact file identity could not be verified.');};
 const pathInfo=file=>{
  const st=fs.lstatSync(file,opts);
  if(!valid(st)||!matchesPath(fs.realpathSync.native(file),file))fail();
  return st;
 };
 const handleInfo=descriptor=>fs.fstatSync(descriptor,opts);
 const flags=fs.constants.O_NOFOLLOW||0;
 function verifyOpen(opened){
  const {file,descriptor,pathStat,handleStat}=opened;
  if(!exact(pathInfo(file),pathStat)||!exact(handleInfo(descriptor),handleStat)||!compatible(pathStat,handleStat))fail();
  if(pathStat.dev!==handleStat.dev){
   // Independently resolve the same path to another handle. Real handle volume
   // and full-width inode must agree, not just the metadata from lstat.
   const second=fs.openSync(file,fs.constants.O_RDONLY|flags);
   try{
    if(!exact(handleInfo(second),handleStat)||!exact(pathInfo(file),pathStat)||!exact(handleInfo(second),handleStat))fail();
   }finally{fs.closeSync(second);}
  }
  if(!exact(pathInfo(file),pathStat)||!exact(handleInfo(descriptor),handleStat))fail();
  return true;
 }
 function openVerified(file,{write=false,maxBytes=8192}={}){
  if(typeof file!=='string'||!Number.isSafeInteger(maxBytes)||maxBytes<0)fail();
  file=path.resolve(file);
  const pathStat=pathInfo(file);
  if(pathStat.size<0n||pathStat.size>BigInt(maxBytes))fail();
  const descriptor=fs.openSync(file,(write?fs.constants.O_RDWR:fs.constants.O_RDONLY)|flags);
  try{
   const handleStat=handleInfo(descriptor);
   if(!compatible(pathStat,handleStat))fail();
   const bytes=Buffer.alloc(Number(pathStat.size));
   const opened={file,descriptor,bytes,pathStat,handleStat};
   if(fs.readSync(descriptor,bytes,0,bytes.length,0)!==bytes.length)fail();
   verifyOpen(opened);
   return opened;
  }catch(error){fs.closeSync(descriptor);throw error;}
 }
 function readVerified(file,options){
  const {descriptor,bytes,pathStat,handleStat}=openVerified(file,options);
  try{return {bytes,pathStat,handleStat};}finally{fs.closeSync(descriptor);}
 }
 // The native transcript is append-only while the CEO turn runs. Verify a
 // stable prefix rather than requiring an immutable size/timestamp snapshot.
 function readVerifiedPrefix(file,{maxBytes=16*1024*1024}={}){
  if(typeof file!=='string'||!Number.isSafeInteger(maxBytes)||maxBytes<0)fail();
  file=path.resolve(file);
  const initial=pathInfo(file), limit=BigInt(maxBytes);
  if(initial.size<0n||initial.size>limit)fail();
  const identity=(a,b,allowMissing=false)=>valid(a)&&valid(b)&&a.ino===b.ino&&
   (a.dev===b.dev||allowMissing&&windows&&a.dev===0n&&b.dev!==0n);
  const grows=(old,current)=>current.size>=old.size&&current.size<=limit&&current.ctimeNs>=old.ctimeNs&&current.mtimeNs>=old.mtimeNs;
  const descriptor=fs.openSync(file,fs.constants.O_RDONLY|flags);
  try{
   const first=handleInfo(descriptor);
   if(windows&&first.dev===0n||!identity(initial,first,true)||!grows(initial,first))fail();
   const bytes=Buffer.alloc(Number(initial.size));
   if(fs.readSync(descriptor,bytes,0,bytes.length,0)!==bytes.length)fail();
   const currentPath=pathInfo(file), currentHandle=handleInfo(descriptor);
   if(!identity(initial,currentPath)||!identity(first,currentHandle)||!grows(initial,currentPath)||!grows(first,currentHandle))fail();
   if(initial.dev!==first.dev){
    const second=fs.openSync(file,fs.constants.O_RDONLY|flags);
    try{const st=handleInfo(second);if(!identity(first,st)||!grows(first,st))fail();}
    finally{fs.closeSync(second);}
   }
   // If a writer changed metadata during the read, confirm the complete prefix
   // is still identical. A partial trailing record is discarded by the caller.
   if(!exact(initial,currentPath)||!exact(first,currentHandle)||initial.size!==first.size){
    const confirm=Buffer.alloc(bytes.length);
    if(fs.readSync(descriptor,confirm,0,confirm.length,0)!==confirm.length||!confirm.equals(bytes))fail();
   }
   const finalPath=pathInfo(file),finalHandle=handleInfo(descriptor);
   if(!identity(currentPath,finalPath)||!identity(currentHandle,finalHandle)||!grows(currentPath,finalPath)||!grows(currentHandle,finalHandle))fail();
   return bytes;
  }finally{fs.closeSync(descriptor);}
 }
 return {readVerified,openVerified,verifyOpen,readVerifiedPrefix};
}
// New synthetic directory receipts also need a stable volume when the owner
// switches runtimes. Unlike a historical path-only stamp, a new handle-bound
// stamp can be compared strictly after upgrading Node.js.
function directoryIdentity(file){
 const fs=require('node:fs'),path=require('node:path'),windows=process.platform==='win32',opts={bigint:true};
 const same=(a,b)=>windows?a.toLowerCase()===b.toLowerCase():a===b;
 const fail=()=>{throw Error('The exact directory identity could not be verified.');};
 const valid=s=>s.isDirectory()&&!s.isSymbolicLink()&&s.ino!==0n;
 const inspect=()=>{const s=fs.lstatSync(file,opts);if(!valid(s)||!same(fs.realpathSync.native(file),file))fail();return s;};
 const identity=(a,b,missing=false)=>valid(a)&&valid(b)&&a.ino===b.ino&&(a.dev===b.dev||missing&&windows&&a.dev===0n&&b.dev!==0n);
 if(typeof file!=='string'||!path.isAbsolute(file))fail();
 const first=inspect(),fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  const opened=fs.fstatSync(fd,opts);
  if(windows&&opened.dev===0n||!identity(first,opened,true)||!identity(first,inspect()))fail();
  if(first.dev!==opened.dev){
   const second=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
   try{if(!identity(opened,fs.fstatSync(second,opts))||!identity(first,inspect()))fail();}
   finally{fs.closeSync(second);}
  }
  if(!identity(opened,fs.fstatSync(fd,opts))||!identity(first,inspect()))fail();
  return {path:[String(first.dev),String(first.ino)],handle:[String(opened.dev),String(opened.ino)]};
 }finally{fs.closeSync(fd);}
}
module.exports={createVerifier,directoryIdentity,...createVerifier(require('node:fs'),require('node:path'),process.platform)};
