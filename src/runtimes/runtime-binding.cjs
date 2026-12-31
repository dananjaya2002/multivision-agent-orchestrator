'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const {isBuiltIn}=require('./runtime-contract.cjs');
const validFingerprint=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function nativeStamp(executable){
 try{
  if(!executable)return null;
  const file=fs.realpathSync.native(executable),identity=fs.statSync(file,{bigint:true});
  return identity.isFile()?[file,identity.dev,identity.ino,identity.size,identity.mtimeNs,identity.ctimeNs].map(String):null;
 }catch{return null;}
}
function fingerprint(runtime,stamp,model){
 try{
  if(!isBuiltIn(runtime)||typeof model?.id!=='string'||!stamp)return null;
  let route;
  if(runtime==='codex')route=['official-openai'];
  else if(runtime==='opencode'){
   if(!model.provider||!model.nativeId||!Number.isInteger(model.context)||!model.baseURL)return null;
   const url=new URL(model.baseURL);
   if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!url.port||
      url.pathname!=='/v1'||url.username||url.password||url.search||url.hash)return null;
   route=[model.provider,model.nativeId,url.origin,model.context];
  }else return null; // New descriptors require an explicit reviewed binding strategy.
  return crypto.createHash('sha256').update(JSON.stringify([runtime,model.id,route,stamp])).digest('hex');
 }catch{return null;}
}
function fingerprintCurrent(runtime,model){
 const executable=runtime==='codex'?require('./codex-cli.cjs').codexExecutable():
  runtime==='opencode'?require('./opencode-executable.cjs').findOpenCode()?.path:null;
 const route=runtime==='opencode'?require('./opencode-discovery.cjs').configuredManagedOpenCodeModel(model?.id):model;
 return fingerprint(runtime,nativeStamp(executable),route);
}
module.exports={fingerprint,fingerprintCurrent,nativeStamp,validFingerprint};
