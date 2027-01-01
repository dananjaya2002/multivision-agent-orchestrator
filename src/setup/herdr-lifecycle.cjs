'use strict';
const path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {runCommand}=require('../process-command.cjs');
const {findExecutable}=require('../executable-discovery.cjs');
const {managedHerdrExecutable}=require('./herdr-path.cjs');

function binary(){
 if(process.env.HSO_MOCK_HERDR)return null; // Never fall through from a fixture to real Herdr.
 const file=process.env.HSO_HERDR_BIN||findExecutable(['herdr.exe'])||managedHerdrExecutable();
 return file&&path.isAbsolute(file)&&/\.exe$/i.test(file)?file:null;
}
const alive=child=>child&&child.exitCode==null&&child.signalCode==null;

function ready(child,socket,timeout=12000){
 // Herdr 0.9.5 emits these two lines only after this process binds both listeners.
 // Seeing a socket answer, by itself, cannot distinguish a concurrent launcher.
 return new Promise((resolve,reject)=>{
  let buffer='';
  const timer=setTimeout(()=>finish(false),timeout);
  function finish(ok){
   clearTimeout(timer);
   child.stderr.off('data',onData);
   child.stderr.resume();
   child.off('exit',onExit);
   if(ok)resolve();
   else reject(new Error('Herdr did not confirm startup. Check Settings or run herdr in a separate terminal.'));
  }
  function onExit(){finish(false);}
  function onData(chunk){
   buffer=(buffer+chunk).slice(-8192);
   const lines=buffer.split(/\r?\n/).slice(0,-1);
   const i=lines.indexOf('herdr server running; you can use any herdr CLI command in another terminal.');
   if(i>=0&&lines[i+1]==='api socket: '+socket)finish(true);
  }
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',onData);
  child.once('exit',onExit);
  child.once('error',onExit);
 });
}

function createHerdrLifecycle({platform=process.platform,env=process.env,find=binary,run=runCommand,launch=spawn,waitReady=ready,
 lock=fn=>require('../state-repository.cjs').withStateLock(fn),
 ensureIdle=()=>require('./setup-lifecycle.cjs').ensureIdle(),readState=()=>require('../common.cjs').readState(),
 createFinder=options=>require('../../dashboard/herdr-sessions.cjs').createSessionFinder(options)}={}){
 let pending,ownership,closing=false;
 const available=platform==='win32';
 const invoke=(exe,args,environment)=>run(exe,args,{env:environment,cwd:os.homedir(),timeoutMs:4000});
 async function probe(exe,environment){
  const status=JSON.parse(await invoke(exe,['status','server','--json'],environment));
  if(!status||typeof status.socket!=='string'||!path.isAbsolute(status.socket)||
     (platform==='win32'&&!/^[A-Za-z]:[\\/]/.test(status.socket))||/[\x00-\x1f]/.test(status.socket))
   throw new Error('Could not verify the local Herdr endpoint.');
  return status;
 }
 const running=s=>s.status==='running'&&s.running===true&&s.compatible===true&&s.endpoint_compatible===true&&s.restart_needed!==true;
 async function startOnce(){
  const exe=available&&find();
  if(!exe)return {action:'unavailable'};
  const before=await probe(exe,env);
  if(running(before))return {action:'already-running'};
  if(before.status!=='not_running'||before.running!==false)
   throw new Error('Herdr status is unavailable or incompatible. No server was started.');
  if(closing)return {action:'unavailable'};
  const pinned={...env,HERDR_SOCKET_PATH:before.socket};
  const child=launch(exe,['server'],{env:pinned,cwd:os.homedir(),windowsHide:true,detached:true,stdio:['ignore','ignore','pipe']});
  child.on('error',()=>{}); // Keep delayed spawn errors from crashing the dashboard.
  child.unref();
  child.stderr.unref?.();
  try{
   await waitReady(child,before.socket);
  }catch(error){
   // A different launch may have won; reuse it but never claim it.
   if(!alive(child)){
    const other=await probe(exe,pinned).catch(()=>null);
    if(other&&running(other)&&other.socket===before.socket)return {action:'already-running'};
   }
   throw error;
  }
  const after=await probe(exe,pinned);
  if(!alive(child)||!running(after)||after.socket!==before.socket)
   throw new Error('Herdr startup could not be verified. Check Settings before retrying.');
  ownership={child,exe,pinned,socket:before.socket};
  return {action:'started'};
 }
 function start(){
  if(closing)return Promise.resolve({action:'unavailable'});
  if(!pending)pending=startOnce().finally(()=>{pending=null;});
  return pending;
 }
 async function stopOwnedIdle({verifyNativeOwner=false}={}){
  const owned=ownership;
  if(!owned||!alive(owned.child)||closing){
   // This is a read-only status check, not authority to stop another server.
   if(!closing&&available){
    const exe=owned?.exe||find();
    const status=exe?await probe(exe,owned?.pinned||env).catch(()=>null):null;
    if(status?.status==='not_running'&&status.running===false&&(!owned||status.socket===owned.socket))
     return {action:'already-stopped',reason:'Herdr is already stopped.'};
   }
   return {action:'kept',reason:'This MultiVision launch does not own a verified running Herdr server.'};
  }
  const {child,exe,pinned,socket}=owned;
  return lock(async()=>{
   if(closing||!alive(child)||ownership!==owned)return {action:'kept',reason:'Herdr server ownership changed.'};
   await ensureIdle(); // A queued handoff may not have opened any pane yet.
   const status=await probe(exe,pinned);
   if(status.socket===socket&&status.status==='not_running'&&status.running===false)
    return {action:'already-stopped',reason:'Herdr is already stopped.'};
   if(!running(status)||status.socket!==socket)return {action:'kept',reason:'Herdr endpoint identity could not be reverified.'};
   for(const [kind,field] of [['agent','agents'],['workspace','workspaces']]){
    const listed=JSON.parse(await invoke(exe,[kind,'list'],pinned)).result?.[field];
    if(!Array.isArray(listed)||listed.length)return {action:'kept',reason:'Herdr has agents or workspaces, or its roster could not be verified.'};
   }
   // The recorded process must still own its startup endpoint. Use Herdr’s
   // graceful socket operation; never kill a process by name or PID.
   if(closing||!alive(child)||ownership!==owned)return {action:'kept',reason:'Herdr server ownership changed.'};
   if(verifyNativeOwner){
    const state=readState(),review=await reviewOwnedReset(state);
    if(review.proof.workspaceCount!==0||review.proof.idlePanes.length!==0)return {action:'kept',reason:'Herdr has retained workspaces.'};
    await applyOwnedReset(review,state);
   }else await invoke(exe,['server','stop'],pinned);
   const after=await probe(exe,pinned);
   return after.socket===socket&&after.status==='not_running'&&after.running===false
    ?{action:'stopped'}:{action:'unverified',reason:'Herdr did not confirm shutdown.'};
  });
 }
 // Reset uses the same strong native shell review as Workspaces & sessions,
 // not a process-name kill. This launcher must still own the exact server.
 const sameSocket=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.win32.normalize(a).toLowerCase()===path.win32.normalize(b).toLowerCase();
 const ownsProof=(owned,proof)=>!!owned&&ownership===owned&&!closing&&alive(owned.child)&&
  Number.isSafeInteger(owned.child.pid)&&owned.child.pid>0&&proof?.name==='default'&&proof.default===true&&
  sameSocket(proof.socket,owned.socket)&&String(proof.stamp).split(':')[0]===String(owned.child.pid)&&
  Number.isSafeInteger(proof.workspaceCount)&&proof.workspaceCount>=0&&Array.isArray(proof.idlePanes);
 async function reviewOwnedReset(state){
  const owned=ownership;
  if(!owned||!alive(owned.child)||closing)throw Error('This dashboard did not start the verified running Herdr session. Stop it separately in Workspaces & sessions.');
  const finder=createFinder({env:{...env,HSO_HERDR_BIN:owned.exe}});
  const proof=await finder.review('default',state);
  if(!ownsProof(owned,proof))throw Error('The launcher-owned Herdr session could not be verified.');
  return {owned,finder,proof};
 }
 // Called only with the reset state lock already held.
 async function applyOwnedReset(review,state,verifyOwner=()=>{}){
  if(!review||!ownsProof(review.owned,review.proof))throw Error('Herdr session ownership changed. Review reset again.');
  verifyOwner();
  const result=await review.finder.apply(review.proof,state);
  if(result.state!=='stopped')throw Error('Herdr shutdown was not verified. Settings were not reset.');
  return result;
 }
 function close(){closing=true;}
 return {available,start,close,stopOwnedIdle,reviewOwnedReset,applyOwnedReset};
}

module.exports={createHerdrLifecycle};