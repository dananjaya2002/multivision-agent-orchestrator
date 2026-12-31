'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const {isBuiltIn,descriptor,approvalEpoch}=require('./runtime-contract.cjs');
const validFingerprint=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function nativeStamp(executable){
 try{
  if(!executable)return null;
  const file=fs.realpathSync.native(executable),identity=fs.statSync(file,{bigint:true});
  return identity.isFile()?[file,identity.dev,identity.ino,identity.size,identity.mtimeNs,identity.ctimeNs].map(String):null;
 }catch{return null;}
}
function openCodeRoute(model){
 if(!model.provider||!model.nativeId||!Number.isInteger(model.context)||!model.baseURL)return null;
 const url=new URL(model.baseURL);
 if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!url.port||
    url.pathname!=='/v1'||url.username||url.password||url.search||url.hash)return null;
 return [model.provider,model.nativeId,url.origin,model.context];
}
// Approval fingerprints require an independently reviewed binding strategy.
// A runtime descriptor or detection result cannot supply one automatically.
const strategies=Object.freeze({
 codex:Object.freeze({
  route:()=>['official-openai'],
  current:model=>({executable:require('./codex-cli.cjs').codexExecutable(),model})
 }),
 opencode:Object.freeze({
  route:openCodeRoute,
  current:model=>({executable:require('./opencode-executable.cjs').findOpenCode()?.path,model:require('./opencode-discovery.cjs').configuredManagedOpenCodeModel(model?.id)})
 })
});
function strategy(runtime){return isBuiltIn(runtime)&&Object.hasOwn(strategies,runtime)?strategies[runtime]:null;}
function fingerprint(runtime,stamp,model){
 try{
  const selected=strategy(runtime);
  if(!selected||typeof model?.id!=='string'||!stamp)return null;
  const route=selected.route(model);
  if(!route)return null;
  return crypto.createHash('sha256').update(JSON.stringify([runtime,model.id,route,stamp,...approvalEpoch(descriptor(runtime).version)])).digest('hex');
 }catch{return null;}
}
function fingerprintCurrent(runtime,model){
 const selected=strategy(runtime);
 if(!selected)return null;
 const current=selected.current(model);
 return fingerprint(runtime,nativeStamp(current.executable),current.model);
}
module.exports={fingerprint,fingerprintCurrent,nativeStamp,validFingerprint};
