'use strict';
// A dashboard cooperatively closes itself. No process kill, browser token,
// arbitrary command, remote listener or authority over any other resource.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const storage=require('../private-windows-storage.cjs');
const same=storage.samePath;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const modes=new Set(['unbound','overview','edit','preview']);
const pidOk=pid=>Number.isSafeInteger(pid)&&pid>0;
const fail=()=>Error('Dashboard control identity could not be verified; close it manually.');
const changed=()=>Error('Dashboard changed after review or a previous stop was requested; inspect it manually.');
const raw=value=>JSON.stringify(value)+'\n';
const fingerprint=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const identity=stat=>[stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs,stat.nlink].join(':');

// Creation ticks disambiguate a recycled numeric PID. Only this exact local
// Node process is inspected, without command lines or other process details.
function nativeProcessStamp(pid){
 if(process.platform!=='win32'||!pidOk(pid))throw fail();
 const systemRoot=process.env.SystemRoot||process.env.windir;
 if(!systemRoot||!path.isAbsolute(systemRoot))throw fail();
 const script="$ErrorActionPreference='Stop';$p=Get-Process -Id ([int]$env:MV_CONTROL_PID);if($p.ProcessName -ne 'node'){throw 'Unexpected process type'};('{0}:{1}' -f $p.Id,$p.StartTime.ToUniversalTime().Ticks)";
 const result=require('node:child_process').execFileSync(path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
  {env:{...process.env,MV_CONTROL_PID:String(pid)},encoding:'utf8',windowsHide:true,timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
 if(!validStamp(pid,result))throw fail();return result;
}
const validStamp=(pid,value)=>typeof value==='string'&&new RegExp('^'+pid+':\\d{18}$').test(value);
function createDashboardControl({data,root,owner,
 privateDirectory=storage.createPrivateWindowsDirectory,
 privateFile=storage.createPrivateWindowsTarget,verifyPrivate=storage.assertPrivateWindowsAcl,processStamp=nativeProcessStamp}={}){
 if(!path.isAbsolute(data||'')||!path.isAbsolute(root||'')||!/^[a-f0-9]{64}$/.test(owner||''))throw fail();
 const dir=path.join(data,'dashboard-control');
 function verifyDirectory(create=false){
  if(!fs.existsSync(data)||!fs.lstatSync(data).isDirectory()||!same(fs.realpathSync.native(data),data))throw fail();
  if(!fs.existsSync(dir)){
   if(!create)return false;
   try{privateDirectory(dir);}catch(error){if(!fs.existsSync(dir))throw error;}
  }
  const stat=fs.lstatSync(dir,{bigint:true});
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.ino===0n||!same(fs.realpathSync.native(dir),dir))throw fail();
  verifyPrivate(dir);return true;
 }
 function fileFor(id,suffix){
  if(!uuid.test(id)||!['.json','.stop'].includes(suffix))throw fail();
  return path.join(dir,id+suffix);
 }
 function readFile(file){
  if(!verifyDirectory())throw fail();
  const pre=fs.lstatSync(file,{bigint:true});
  if(!pre.isFile()||pre.isSymbolicLink()||pre.nlink!==1n||pre.ino===0n||pre.size>4096n||!same(fs.realpathSync.native(file),file))throw fail();
  verifyPrivate(dir,file);
  const bytes=fs.readFileSync(file),post=fs.lstatSync(file,{bigint:true});
  if(identity(pre)!==identity(post)||!same(fs.realpathSync.native(file),file))throw fail();
  return {value:JSON.parse(bytes),fingerprint:fingerprint(bytes),pin:identity(post)};
 }
 function readRecord(id){
  const item=readFile(fileFor(id,'.json')),r=item.value;
  if(!r||Object.keys(r).sort().join(',')!=='id,mode,owner,pid,processStamp,root,schema,startedAt'||
    r.schema!==1||r.id!==id||r.owner!==owner||!same(r.root||'',root)||!pidOk(r.pid)||!modes.has(r.mode)||
    !validStamp(r.pid,r.processStamp)||typeof r.startedAt!=='string'||!Number.isFinite(Date.parse(r.startedAt)))throw fail();
  return item;
 }
 function review(rows){
  if(!Array.isArray(rows))throw fail();
  const eligible=[],blocked=[],byPid=new Map(),counts=new Map();
  for(const row of rows){
   if(!pidOk(row?.pid)||!['package_path_match','command_line_unavailable'].includes(row.reason))throw fail();
   counts.set(row.pid,(counts.get(row.pid)||0)+1);
  }
  if(verifyDirectory()){
   const names=fs.readdirSync(dir);
   if(names.length>512)throw fail();
   for(const name of names){
    const id=name.endsWith('.json')?name.slice(0,-5):null;
    if(!id||!uuid.test(id))continue;
    try{
     const item=readRecord(id),r=item.value;
     if(!byPid.has(r.pid))byPid.set(r.pid,[]);
     byPid.get(r.pid).push({id,pid:r.pid,mode:r.mode,revision:item.fingerprint,pin:item.pin,processStamp:r.processStamp});
    }catch{/* an unreadable record is never an eligible dashboard */}
   }
  }
  for(const row of rows){
   const matches=byPid.get(row.pid)||[];
   let exact=false;
   if(counts.get(row.pid)===1&&row.reason==='package_path_match'&&matches.length===1){try{exact=processStamp(row.pid)===matches[0].processStamp;}catch{}}
   if(exact&&!fs.existsSync(fileFor(matches[0].id,'.stop')))
    eligible.push(matches[0]);
   else if(!blocked.some(x=>x.pid===row.pid))blocked.push({pid:row.pid,reason:'not_a_verified_enrolled_dashboard'});
  }
  return {eligible,blocked};
 }
 function request(proof,rows){
  const current=review(rows).eligible.find(p=>p.id===proof?.id);
  if(!current||raw(current)!==raw(proof))throw changed();
  const requestFile=fileFor(proof.id,'.stop');
  const signal={schema:1,id:proof.id,revision:proof.revision,pid:proof.pid};
  if(fs.existsSync(requestFile))throw changed();
  try{privateFile(requestFile,raw(signal));}
  catch{throw changed();}
  if(raw(readFile(requestFile).value)!==raw(signal))throw changed();
  return true;
 }
 function register({pid=process.pid,mode,mayClose,close}={}){
  if(!pidOk(pid)||!modes.has(mode)||typeof mayClose!=='function'||typeof close!=='function')throw fail();
  verifyDirectory(true);
  const stamp=processStamp(pid);if(!validStamp(pid,stamp))throw fail();
  const id=crypto.randomUUID(),record={schema:1,id,owner,root,pid,mode,processStamp:stamp,startedAt:new Date().toISOString()};
  const recordFile=fileFor(id,'.json'),requestFile=fileFor(id,'.stop');
  privateFile(recordFile,raw(record));
  const own=readRecord(id);
  if(raw(own.value)!==raw(record))throw fail();
  let attempted=false,disposed=false,signalPin=null;
  const expected={schema:1,id,revision:own.fingerprint,pid};
  function poll(){
   if(attempted||disposed||!fs.existsSync(requestFile))return;
   attempted=true; // No retry, even for an uncertain or busy target.
   try{
    const req=readFile(requestFile),current=readRecord(id);
    if(raw(req.value)!==raw(expected)||current.pin!==own.pin||current.fingerprint!==own.fingerprint)return;
    signalPin=req.pin;
    if(mayClose())close();
   }catch{/* keep uncertain records and require manual inspection */}
  }
  function dispose(){
   if(disposed)return;disposed=true;
   // Never remove a changed file or recursively remove the shared directory.
   try{
    const current=readRecord(id);
    if(current.pin!==own.pin||current.fingerprint!==own.fingerprint)return;
    if(signalPin&&fs.existsSync(requestFile)){
     const req=readFile(requestFile);
     if(req.pin===signalPin&&raw(req.value)===raw(expected))fs.unlinkSync(requestFile);
    }
    fs.unlinkSync(recordFile);
   }catch{/* diagnostics remain protected */}
  }
  return {poll,dispose};
 }
 return {register,review,request};
}
module.exports={createDashboardControl};
