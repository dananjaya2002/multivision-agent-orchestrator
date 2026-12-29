'use strict';

// Unwired diagnostic building block. No agent/server launch or runtime configuration.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const DIRECTORY=/^mv-managed-codex-[a-f0-9]{24}$/;
const FILE='probe.txt';
const TOOL='read_fixture';
const MARKER=/^MV-[A-F0-9]{24}\n$/;
const HASH=/^[a-f0-9]{64}$/;
const sha=value=>createHash('sha256').update(value).digest('hex');
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.nlink===b.nlink&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function sealedFile(directory,expectedHash){
 try{
  if(typeof directory!=='string'||!path.isAbsolute(directory)||!DIRECTORY.test(path.basename(directory))||
     typeof expectedHash!=='string'||!HASH.test(expectedHash))return null;
  const root=fs.lstatSync(directory);
  if(!root.isDirectory()||root.isSymbolicLink()||!samePath(directory,fs.realpathSync.native(directory)))return null;
  const names=fs.readdirSync(directory);
  if(names.length!==1||names[0]!==FILE)return null;
  const target=path.join(directory,FILE),before=fs.lstatSync(target);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==28)return null;
  const handle=fs.openSync(target,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  let bytes,after;
  try{
   const opened=fs.fstatSync(handle);
   if(!opened.isFile()||!sameFile(opened,before)||opened.size!==before.size)return null;
   bytes=Buffer.alloc(before.size);
   if(fs.readSync(handle,bytes,0,bytes.length,0)!==bytes.length)return null;
   after=fs.fstatSync(handle);
   if(!sameFile(opened,after)||after.size!==before.size)return null;
  }finally{fs.closeSync(handle);}
  if(!sameFile(after,fs.lstatSync(target))||!sameFile(root,fs.lstatSync(directory)))return null;
  const marker=bytes.toString('utf8');
  const hash=sha(bytes);
  return MARKER.test(marker)&&hash===expectedHash?{marker:marker.trim(),hash}:null;
 }catch{return null;}
}
function bind(directory,expectedHash){
 if(!sealedFile(directory,expectedHash))throw new Error('The fixed synthetic fixture is invalid or stale.');
 let read=null;
 return Object.freeze({
  call({name,args}={}){
   if(name!==TOOL||!args||Object.getPrototypeOf(args)!==Object.prototype||Object.keys(args).length)
    throw new Error('Only the fixed zero-argument read is available.');
   if(read)throw new Error('The fixed fixture was already read.');
   const found=sealedFile(directory,expectedHash);
   if(!found)throw new Error('The fixed synthetic fixture changed.');
   read=Object.freeze(found);
   return read.marker;
  },
  receipt(){
   if(!read||sealedFile(directory,expectedHash)?.hash!==read.hash)return null;
   return read;
  }
 });
}
const SERVER='mvread';
const NONCE=/^[a-f0-9]{32}$/;
const RECEIPT='managed-codex-read-receipt.json';
const boundKeys=['taskId','sessionId','role','assignmentId','paneId','workspaceId','initializationSha256','fixturePath','fixtureSha256'];
const shape=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const smallIdentity=value=>typeof value==='string'&&value.length>0&&value.length<=256&&!/[\u0000-\u001f\u007f]/.test(value);
const hex=(value,pattern)=>typeof value==='string'&&pattern.test(value);
const payload=marker=>({content:[{type:'text',text:marker}]});
function assignmentBinding(sessionId,task,worker,directory,expectedHash){
 const r=worker,t=task,b=t?.assignmentWorkers?.notetaker,id=t?.assignmentIds?.notetaker;
 if(!smallIdentity(sessionId)||!hex(t?.id,/^[a-f0-9]{10}$/)||t.projectKey!=='codex-probe'||
    t.mode!=='read_only'||t.allowFileEdits!==false||
    typeof t.checkoutIdentity?.path!=='string'||!samePath(t.checkoutIdentity.path,directory)||
    !hex(expectedHash,HASH)||r?.harness!=='codex'||r.sandboxMode!=='read-only'||!hex(id,/^[a-f0-9]{24}$/)||
    b?.assignmentId!==id||b.harness!=='codex'||
    !['name','paneId','workspaceId','initializationToken'].every(key=>smallIdentity(r[key])&&r[key]===b[key]))return null;
 return Object.freeze({taskId:t.id,sessionId,role:'notetaker',assignmentId:id,paneId:r.paneId,
  workspaceId:r.workspaceId,initializationSha256:sha(r.initializationToken),fixturePath:path.join(directory,FILE),fixtureSha256:expectedHash});
}
function receiptPath(directory,statePath){
 if(typeof directory!=='string'||typeof statePath!=='string'||!path.isAbsolute(directory)||!path.isAbsolute(statePath)||
    !DIRECTORY.test(path.basename(directory)))throw Error('Invalid managed rehearsal state path');
 const parent=path.dirname(directory),stateDir=path.join(parent,'state');
 if(!/^mv-managed-ceo-[a-f0-9]{24}$/.test(path.basename(parent))||
    !samePath(statePath,path.join(stateDir,'state.json'))||
    !samePath(stateDir,fs.realpathSync.native(stateDir))||fs.lstatSync(stateDir).isSymbolicLink())
  throw Error('Invalid managed rehearsal state path');
 return path.join(stateDir,RECEIPT);
}
function parseOwned(file,maxSize){
 let handle;
 try{
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>maxSize||
     !samePath(fs.realpathSync.native(file),file))return null;
  handle=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  const opened=fs.fstatSync(handle);
  if(!opened.isFile()||opened.size!==st.size||!sameFile(st,opened))return null;
  const data=Buffer.alloc(st.size);
  if(fs.readSync(handle,data,0,data.length,0)!==data.length||!sameFile(opened,fs.fstatSync(handle)))return null;
  return JSON.parse(data.toString('utf8'));
 }catch{return null;}
 finally{if(handle!==undefined)fs.closeSync(handle);}
}
function assignmentGate(directory,statePath,expectedHash){
 receiptPath(directory,statePath);
 return ()=>{
  const value=parseOwned(statePath,1024*1024);
  if(!value)return null;
  const sessions=Object.entries(value.sessions||{});
  if(sessions.length!==1)return null;
  const [sessionId,s]=sessions[0];
  if(s.id!==sessionId||s.endRequestedAt||!Array.isArray(s.tasks))return null;
  const tasks=s.tasks.filter(t=>['running','awaiting_report'].includes(t.state));
  if(tasks.length!==1)return null;
  const t=tasks[0],r=s.workers?.notetaker;
  if(t.cancelRequestedAt||r?.phase!=='ready'||r.exitRequestedAt||t.delegations?.notetaker!=='running')return null;
  return assignmentBinding(sessionId,t,r,directory,expectedHash);
 };
}
function managedOptions(directory,expectedHash,statePath,nonce){
 if(!hex(nonce,NONCE))throw Error('Invalid managed fixture nonce');
 const file=receiptPath(directory,statePath),authorized=assignmentGate(directory,statePath,expectedHash);
 return {authorized,writeReceipt(binding,marker){
  const current=authorized();
  if(!current||!boundKeys.every(k=>current[k]===binding[k])||!samePath(file,receiptPath(directory,statePath)))
   throw Error('The managed assignment changed.');
  const receipt={schema:1,nonce,binding,markerSha256:sha(marker),resultSha256:sha(JSON.stringify(payload(marker)))};
  fs.writeFileSync(file,JSON.stringify(receipt),{flag:'wx',mode:0o600});
 }};
}
function verifyManagedReadReceipt({directory,statePath,nonce,binding,marker}={}){
 try{
  if(!hex(nonce,NONCE)||!shape(binding,boundKeys)||typeof marker!=='string'||
     binding.fixturePath!==path.join(directory,FILE)||sealedFile(directory,binding.fixtureSha256)?.marker!==marker)return null;
  const receipt=parseOwned(receiptPath(directory,statePath),4096);
  return shape(receipt,['schema','nonce','binding','markerSha256','resultSha256'])&&receipt.schema===1&&receipt.nonce===nonce&&
   shape(receipt.binding,boundKeys)&&boundKeys.every(k=>receipt.binding[k]===binding[k])&&
   receipt.markerSha256===sha(marker)&&receipt.resultSha256===sha(JSON.stringify(payload(marker)))?receipt:null;
 }catch{return null;}
}
function createReadTool(directory,expectedHash,{authorized=()=>true,writeReceipt}={}){
 const fixed=bind(directory,expectedHash);
 return request=>{
  if(request?.jsonrpc!=='2.0'||!Object.hasOwn(request,'id'))return null;
  const reply=value=>({jsonrpc:'2.0',id:request.id,...value});
  switch(request.method){
   case 'initialize':return reply({result:{protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(request.params?.protocolVersion)?request.params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:SERVER,version:'1.0.0'}}});
   case 'ping':return reply({result:{}});
   case 'tools/list':return reply({result:{tools:[{name:TOOL,description:'Read the single bound synthetic fixture. No file path or arguments are accepted.',inputSchema:{type:'object',properties:{},additionalProperties:false}}]}});
   case 'tools/call':{
    try{
     const assignment=authorized();
     if(writeReceipt?!assignment:assignment!==true)return reply({error:{code:-32602,message:'The synthetic read is not armed for an active assignment.'}});
     const args=request.params?.arguments===undefined?{}:request.params.arguments;
     const marker=fixed.call({name:request.params?.name,args});
     if(!fixed.receipt())throw new Error('Invalid fixture receipt');
     if(writeReceipt)writeReceipt(assignment,marker);
     return reply({result:payload(marker)});
    }catch{return reply({error:{code:-32602,message:'The fixed synthetic read is unavailable or already used.'}});}
   }
   default:return reply({error:{code:-32601,message:'Method not available.'}});
  }
 };
}
function serve(args){
 if(![2,4].includes(args.length)){process.exitCode=2;return;}
 let handle;
 try{handle=createReadTool(args[0],args[1],args.length===4?managedOptions(...args):{});}catch{process.exitCode=2;return;}
 const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
 const timer=setTimeout(()=>{lines.close();process.stdin.destroy();},args.length===4?325000:115000);
 timer.unref();
 lines.on('close',()=>clearTimeout(timer));
 lines.on('line',line=>{
  if(line.length>16384){lines.close();process.stdin.destroy();return;}
  try{const response=handle(JSON.parse(line));if(response)process.stdout.write(JSON.stringify(response)+'\n');}catch{}
 });
}
if(require.main===module)serve(process.argv.slice(2));
module.exports={FILE,TOOL,SERVER,bind,createReadTool,assignmentGate,assignmentBinding,managedOptions,verifyManagedReadReceipt};
