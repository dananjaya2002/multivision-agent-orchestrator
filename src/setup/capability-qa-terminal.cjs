'use strict';
// Owner gesture only: an attached client for the already-running exact
// diagnostic endpoint. Never sends keys and never starts a server.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const grants=require('../tasks/capability-qa-grant.cjs');
const ids=require('../project-identity.cjs');
const {nativeStamp}=require('../runtimes/runtime-binding.cjs');
const sidecar='owned-test-terminal.json',active=/^[a-f0-9]{10}$/;
const same=ids.samePath;
const local=x=>typeof x==='string'&&x.length<=1024&&/^[a-z]:[\\/]/i.test(x)&&!/[\u0000-\u001f";%]/.test(x);
const stamp=program=>{const found=nativeStamp(program);return found?crypto.createHash('sha256').update(JSON.stringify(found)).digest('hex'):null;};
const rootFor=(data,id)=>p.join(data,'capability-qa-'+id);
const exactEndpoint=(socket,id)=>local(socket)&&socket.replaceAll('/','\\').toLowerCase().endsWith('\\sessions\\mv-qa-'+id+'\\herdr.sock');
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
   x.capability==='test'&&x.executionPath==='managed-worker'&&typeof x.version==='string'&&x.version.endsWith(':managed-opencode-owned-fixed-qa-v1')&&
   x.latest?.taskId===id&&!x.latest.finishedAt&&x.latest.deadline>now&&x.model===saved.selected.model&&
   x.runtimeFingerprint===saved.selected.fingerprint);
  if(matches.length!==1)return null;
  const base=root(data,id),rec=base&&readRecord(base);
  if(!rec||rec.schema!==1||rec.runId!==id||rec.nonce!==saved.nonce||!exactEndpoint(rec.socket,id)||
     !Number.isSafeInteger(rec.pid)||rec.pid<1||!live(rec.pid)||!local(rec.binary)||p.win32.basename(rec.binary).toLowerCase()!=='herdr.exe'||
     !/^[a-f0-9]{64}$/.test(rec.stamp||'')||rec.stamp!==stampBinary(rec.binary)||
     !Number.isFinite(rec.publishedAt)||rec.publishedAt<saved.issued||rec.publishedAt>now)return null;
  const ws=workspace({data,ownerId});
  if(!ws.approved||!identities.equal(saved.grant.workspace,identities.directory(ws.workspacePath)))return null;
  return {...rec,root:base};
 }catch{return null;}
}
module.exports={publish,read};
