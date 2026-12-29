'use strict';
// Owner-only live viewer. No endpoint or command is accepted from the browser.
// The provider publishes its own fresh endpoint in memory; no saved session
// is adopted, and the client-only helper cannot create or start a server.
const p=require('node:path').win32;
const {nativeStamp}=require('../runtimes/runtime-binding.cjs');
const local=x=>typeof x==='string'&&x.length<=1024&&/^[a-z]:[\\/]/i.test(x)&&!/[\x00-\x1f";%]/.test(x);
const same=(a,b)=>local(a)&&local(b)&&p.normalize(a).toLowerCase()===p.normalize(b).toLowerCase();
function bind(value,{runtime,batchId,data,stamp=nativeStamp}={}){
 if(!value||!local(value.binary)||p.basename(value.binary).toLowerCase()!=='herdr.exe'||!local(value.socket)||
    !Number.isSafeInteger(value.pid)||value.pid<1||!/^[a-f0-9]{10}$/.test(batchId||''))return null;
 const socket=p.normalize(value.socket),label=String(value.session||'');
 if(runtime==='codex'){
  if(!/^mv-codex-batch-[a-f0-9]{24}$/.test(label)||!socket.toLowerCase().endsWith('\\sessions\\'+label+'\\herdr.sock'))return null;
 }else if(runtime==='opencode'){
  if(label!=='mv-opencode-batch-'+batchId||!same(socket,p.join(data,'opencode-compatibility-batch-'+batchId,'herdr-data','herdr','sessions',label,'herdr.sock')))return null;
 }else return null;
 const identity=stamp(value.binary);
 if(!identity||!same(identity[0],value.binary))return null;
 return Object.freeze({binary:value.binary,socket,pid:value.pid,stamp:JSON.stringify(identity)});
}
const unavailable=()=>({opened:false,reason:'The running test session is no longer verified. Refresh results.'});
async function open(binding,still,{platform=process.platform,env=process.env,stamp=nativeStamp,
 alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}},
 prepare=require('../../dashboard/open-herdr.cjs').prepare,
 launch=require('../../dashboard/open-herdr.cjs').open,
 start=require('../../dashboard/open-herdr.cjs').launch}={}){
 const valid=()=>!!binding&&still()&&alive(binding.pid)&&JSON.stringify(stamp(binding.binary))===binding.stamp;
 try{
  if(platform!=='win32'||!valid())return unavailable();
  const isolated=Object.fromEntries(Object.entries(env).filter(([k])=>!/^(?:HSO_|HERDR_)/i.test(k)));
  Object.assign(isolated,{HSO_HERDR_BIN:binding.binary,HERDR_SOCKET_PATH:binding.socket});
  // prepare probes both endpoints and checks the known client-only Herdr version.
  const plan=await prepare({env:isolated,platform});
  if(!valid()||!same(plan.session?.socket,binding.socket)||!same(plan.session?.binary,binding.binary))return unavailable();
  const result=await launch(plan,{allowPinnedNewClient:true,start:async exact=>{
   if(!valid())throw Error('Test session ended.');
   await start(exact);
  }});
  return ['focused','opening'].includes(result)?{opened:true,reason:result==='focused'?'Opened the running compatibility test.':'Opening the running compatibility test in Herdr.'}:
   {opened:false,reason:'Switch to the existing test terminal, or refresh results.'};
 }catch{return unavailable();}
}
module.exports={bind,open};
