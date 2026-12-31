'use strict';
// Owner gesture only: an attached client for the already-running exact
// diagnostic endpoint. Never sends keys and never starts a server.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const grants=require('../tasks/capability-reservation-lock.cjs');
const ids=require('../project-identity.cjs');
const {nativeStamp}=require('../runtimes/runtime-binding.cjs');
const sidecar='owned-test-terminal.json',active=/^[a-f0-9]{10}$/;
const same=ids.samePath;
const local=x=>typeof x==='string'&&x.length<=1024&&/^[a-z]:[\\/]/i.test(x)&&!/[\u0000-\u001f";%]/.test(x);
const stamp=program=>{const found=nativeStamp(program);return found?crypto.createHash('sha256').update(JSON.stringify(found)).digest('hex'):null;};
const rootFor=(data,id)=>p.join(data,'capability-edit-'+id);
const exactEndpoint=(socket,id)=>local(socket)&&socket.replaceAll('/','\\').toLowerCase().endsWith('\\sessions\\mv-edit-'+id+'\\herdr.sock');
const ps=x=>"'"+x.replaceAll("'","''")+"'";
function stableRoot(data,id){
 const root=rootFor(data,id);
 return fs.lstatSync(root).isDirectory()&&same(fs.realpathSync.native(root),root)?root:null;
}
function readSidecar(root){
 try{
  const file=p.join(root,sidecar),st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096||!same(fs.realpathSync.native(file),file))return null;
  return JSON.parse(fs.readFileSync(file,'utf8'));
 }catch{return null;}
}
function publish({data,saved,binary,socket,pid,now=Date.now()}){
 if(!grants.held(data,saved,now)||!active.test(saved.runId)||!exactEndpoint(socket,saved.runId)||
    !Number.isSafeInteger(pid)||pid<1||!local(binary)||p.win32.basename(binary).toLowerCase()!=='herdr.exe'||
    !same(fs.realpathSync.native(binary),binary))throw Error('Cannot verify the isolated test terminal.');
 const digest=stamp(binary),root=stableRoot(data,saved.runId);
 if(!root||!digest)throw Error('Cannot verify the isolated test terminal.');
 const descriptor={schema:1,runId:saved.runId,nonce:saved.nonce,socket,binary,stamp:digest,pid,publishedAt:now};
 fs.writeFileSync(p.join(root,sidecar),JSON.stringify(descriptor),{flag:'wx',mode:0o600});
 let closed=false;
 return Object.freeze({close(){
  if(closed)return;
  if(JSON.stringify(readSidecar(root))!==JSON.stringify(descriptor))throw Error('The test terminal binding changed.');
  fs.unlinkSync(p.join(root,sidecar));closed=true;
 }});
}
function read({data,ownerId,runId,state,now=Date.now()},{
 reservation=grants.activeReservation,root=stableRoot,readRecord=readSidecar,stampBinary=stamp,
 live=pid=>{try{process.kill(pid,0);return true;}catch{return false;}},
 workspace=require('./capability-test-workspace.cjs').status,
 identities=ids
}={}){
 try{
  const saved=reservation(data,ownerId,now),id=runId??saved?.runId;
  if(!saved||saved.runId!==id||!active.test(id))return null;
  const matches=(state?.dashboardCapabilityChecks||[]).filter(x=>x.ownerId===ownerId&&x.runtime==='opencode'&&
   x.capability==='edit'&&x.executionPath==='managed-worker'&&typeof x.version==='string'&&x.version.endsWith(':managed-opencode-owned-edit-v1')&&
   x.latest?.taskId===id&&!x.latest.finishedAt&&x.latest.deadline>now&&x.model===saved.plan.selected.model&&
   x.runtimeFingerprint===saved.plan.selected.fingerprint);
  if(matches.length!==1)return null;
  const base=root(data,id),rec=base&&readRecord(base);
  if(!rec||rec.schema!==1||rec.runId!==id||rec.nonce!==saved.nonce||!exactEndpoint(rec.socket,id)||
     !Number.isSafeInteger(rec.pid)||rec.pid<1||!live(rec.pid)||!local(rec.binary)||p.win32.basename(rec.binary).toLowerCase()!=='herdr.exe'||
     !/^[a-f0-9]{64}$/.test(rec.stamp||'')||rec.stamp!==stampBinary(rec.binary)||
     !Number.isFinite(rec.publishedAt)||rec.publishedAt<saved.plan.issued||rec.publishedAt>now)return null;
  const ws=workspace({data,ownerId});
  if(!ws.approved||!identities.equal(saved.plan.workspace,identities.directory(ws.workspacePath)))return null;
  return {...rec,root:base};
 }catch{return null;}
}
const unavailable=()=>({opened:false,reason:'The exact running test terminal is no longer verified. No terminal was opened.'});
function create({data,readState,readBinding=read,platform=process.platform,env=process.env,now=Date.now,
 prepare=require('../../dashboard/open-herdr.cjs').prepare,
 launch=require('../../dashboard/open-herdr.cjs').launch,
 focus=require('../../dashboard/focus-herdr-window.cjs').focusWindowsTerminal,
 run=(...args)=>require('../common.cjs').runCommand(...args),
 stat=fs.lstatSync,observeProgress=require('./managed-diagnostic-progress.cjs').progress
}={}){
 let last,opening=false;
 const current=(ownerId,runId)=>{
  if(platform!=='win32')return null;
  try{
   const found=readBinding({data,ownerId,runId,state:readState(),now:now()});
   return !runId||found?.runId===runId?found:null;
  }catch{return null;}
 };
 const sameRun=(a,b)=>!!a&&!!b&&JSON.stringify(a)===JSON.stringify(b);
 const status=ownerId=>{const found=current(ownerId);return found?{runId:found.runId}:null;};
 async function progress(ownerId,runId){
  const rec=current(ownerId,runId);if(!rec)return null;
  const still=()=>sameRun(rec,current(ownerId,runId));
  const observation=await observeProgress({rec,ownerId,still});
  return still()?observation:null;
 }
 async function open(ownerId,runId){
  const exact=current(ownerId,runId);
  if(!exact||opening)return unavailable();
  opening=true;
  try{
   const isolated=Object.fromEntries(Object.entries(env).filter(([key])=>!/^(?:HSO_|HERDR_)/i.test(key)));
   isolated.HSO_HERDR_BIN=exact.binary;isolated.HERDR_SOCKET_PATH=exact.socket;
   const still=()=>sameRun(exact,current(ownerId,runId));
   const probe=async()=>{
    const value=JSON.parse(await run(exact.binary,['status','server','--json'],{env:isolated,timeoutMs:2500}));
    return value.status==='running'&&value.running===true&&value.compatible===true&&
     value.endpoint_compatible===true&&value.restart_needed!==true&&same(value.socket,exact.socket)&&still();
   };
   if(!await probe())return unavailable();
   const terminal=local(isolated.LOCALAPPDATA)?p.win32.join(isolated.LOCALAPPDATA,'Microsoft','WindowsApps','wt.exe'):null;
   let accessible=false;
   try{const st=terminal&&stat(terminal);accessible=!!st&&(st.isFile()||st.isSymbolicLink());}catch{}
   if(!accessible){
    const version=await run(exact.binary,['--version'],{env:isolated,timeoutMs:2500}).catch(()=>'');
    const helper=require.resolve('../../dashboard/open-herdr.cjs');
    if(!/^herdr 0\.9\.5$/.test(version.trim())||!local(process.execPath)||!local(helper)||!await probe())return unavailable();
    // The native 'client' helper pins a socket and cannot start a server.
    return {opened:false,reason:'Windows Terminal was not found. Open only the existing test client from PowerShell while this run is active.',
     manualCommand:'& '+[process.execPath,helper,exact.binary,exact.socket].map(ps).join(' ')};
   }
   const plan=await prepare({env:isolated,platform,run});
   const helper=require.resolve('../../dashboard/open-herdr.cjs');
   const args=['--window','new','new-tab',process.execPath,helper,exact.binary,exact.socket];
   if(!same(plan.terminal,terminal)||!same(plan.session?.socket,exact.socket)||!same(plan.session?.binary,exact.binary)||
      !same(plan.session?.node,process.execPath)||!same(plan.session?.helper,helper)||
      JSON.stringify(plan.args)!==JSON.stringify(args)||!still())return unavailable();
   if(sameRun(last,exact)){
    // Never start a second client or guess which terminal has the active tab.
    if(await focus(plan,{run,inspect:true})!=='match'||!await probe())return {opened:false,reason:'The diagnostic window was already opened. Switch to that window yourself; no other terminal was focused.'};
    if(await focus(plan,{run})!=='focused')return {opened:false,reason:'The diagnostic window was already opened, but it could not be focused safely.'};
    return {opened:true,reason:'Focused the existing isolated test terminal. Review any native prompt yourself.'};
   }
   if(!await probe())return unavailable();
   await launch(plan);
   last=exact;
   return {opened:true,reason:'Requested the client for this isolated test only. Read and decide any native prompt yourself.'};
  }catch{return unavailable();}
  finally{opening=false;}
 }
 return {status,open,progress};
}
module.exports={publish,read,create};
