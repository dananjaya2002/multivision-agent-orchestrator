'use strict';
// Display-only snapshots. Credentials, launch metadata and assignment permissions
// never enter this file or get reconstructed from it.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=1,maxBytes=128*1024;
const runtimes=new Set(['codex','opencode','copilot']);
const availableStates=new Set(['ready','managed_v2_role_needed','managed_v2_read_ready','managed_v2_edit_ready']);
// Display metadata only: never authorization or capability evidence.
function lastAvailable(provider){
 if(provider.cached||typeof provider.readiness!=='string')return undefined;
 return provider.id!=='copilot'&&provider.detected===true&&(provider.connectionReady===true||availableStates.has(provider.readiness));
}
const clean=(value,max)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,max):'';
const idPattern=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
function display(provider){
 if(!provider||!runtimes.has(provider.id))return null;
 const names=new Map();
 for(const model of Array.isArray(provider.models)?provider.models.slice(0,120):[]){
  if(typeof model?.id==='string'&&idPattern.test(model.id)&&!names.has(model.id))
   names.set(model.id,{id:model.id,name:clean(model.name,160)||model.id});
 }
 return {id:provider.id,detected:provider.detected===true,version:clean(provider.version,48),
  integration:clean(provider.integration,80),models:[...names.values()]};
}
function filename(dir,key,id){
 if(!runtimes.has(id))throw new Error('Unsupported connection');
 return path.join(dir,'connection-cache',
  crypto.createHash('sha256').update(key).digest('hex')+'-'+id+'.json');
}
function readOne(file,id){
 let fd;
 try{
  if(!fs.lstatSync(file).isFile())return null;
  fd=fs.openSync(file,'r');
  if(fs.fstatSync(fd).size>maxBytes)return null;
  const bytes=Buffer.alloc(maxBytes+1),n=fs.readSync(fd,bytes,0,bytes.length,null);
  if(n>maxBytes)return null;
  const record=JSON.parse(bytes.subarray(0,n).toString('utf8'));
  if(record?.schema!==schema||record.provider?.id!==id||!Number.isFinite(Date.parse(record.checkedAt)))return null;
  const snapshot=display(record.provider);
  return {...snapshot,cached:true,checkedAt:record.checkedAt,readiness:'cached',
   ...(typeof record.provider.lastAvailable==='boolean'?{lastAvailable:record.provider.lastAvailable}:{}),
   assignment:{roles:[],models:[],canCreateAgent:false}};
 }catch{return null;}finally{if(fd!==undefined)fs.closeSync(fd);}
}
function load(dir,key,runtime){
 return [...runtimes].filter(id=>!runtime||id===runtime)
  .map(id=>readOne(filename(dir,key,id),id)).filter(Boolean);
}
function save(dir,key,providers,checkedAt=new Date().toISOString()){
 for(const candidate of providers){
  const provider=display(candidate);
  if(!provider||candidate.cached)continue;
  const available=lastAvailable(candidate);
  if(typeof available==='boolean')provider.lastAvailable=available;
  const file=filename(dir,key,provider.id),temporary=file+'.'+crypto.randomUUID()+'.tmp';
  try{
   fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
   fs.writeFileSync(temporary,JSON.stringify({schema,checkedAt,provider}),{flag:'wx',mode:0o600});
   fs.renameSync(temporary,file);
  }catch{/* A cache failure must not break the live result. */}
  finally{try{fs.unlinkSync(temporary);}catch{}}
 }
}
module.exports={load,save};
