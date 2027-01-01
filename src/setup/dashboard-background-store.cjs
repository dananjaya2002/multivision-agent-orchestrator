'use strict';
// Strict owner-private records for the detached dashboard. No token in filenames,
// process arguments, ordinary status or diagnostic messages.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createPrivateWindowsDirectory,createPrivateWindowsTarget,assertPrivateWindowsAcl,samePath}=require('../private-windows-storage.cjs');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const keyOk=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const idOk=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&samePath(a,b);
const invalid=()=>Error('Background dashboard identity could not be verified. No new action was requested.');
const bytes=x=>JSON.stringify(x)+'\n';
const pin=s=>[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs,s.nlink].join(':');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

function available(c,env=process.env){
 return process.platform==='win32'&&!env.HSO_DATA_DIR&&!env.HSO_CONFIG&&!env.HSO_TEST_MODE&&
 !!env.LOCALAPPDATA&&same(c.DATA_DIR,path.join(env.LOCALAPPDATA,'HerdrSessionOrchestrator'));
}
function scope(c,o){
 const mode=o.ownerMode,project=o.ownerProject||null;
 if(!['unbound','overview','edit','preview'].includes(mode)||(mode==='unbound')!==(project===null))throw invalid();
 const config=c.CONFIG_PATH;
 if(!same(config,c.LOCAL_CONFIG_PATH))throw invalid();
 return {owner:c.localOwnerId(),root:c.ROOT,config,mode,project,credential:o.credentialFile||null};
}
function scopeKey(s){return hash([s.owner,s.root.toLowerCase(),s.config.toLowerCase(),s.mode,s.project]);}
function inspectProcess(pid){
 if(!Number.isSafeInteger(pid)||pid<=0)throw invalid();
 const root=process.env.SystemRoot||process.env.windir;
 if(!root||!path.isAbsolute(root))throw invalid();
 const script="$ErrorActionPreference='Stop';try{$p=Get-Process -Id ([int]$env:MV_BG_PID)}catch{if($_.CategoryInfo.Category -eq 'ObjectNotFound'){'absent';exit 0};throw};if($p.ProcessName -ne 'node'){'other';exit 0};('{0}:{1}' -f $p.Id,$p.StartTime.ToUniversalTime().Ticks)";
 const value=require('node:child_process').execFileSync(path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),
 ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
 {env:{...process.env,MV_BG_PID:String(pid)},encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','pipe']}).trim();
 if(value==='absent'||value==='other'||new RegExp('^'+pid+':\\d{18}$').test(value))return value;
 throw invalid();
}
function createStore(c){
 if(!available(c))throw Error('Background dashboard is supported only in the normal local Windows installation. Use foreground dashboard otherwise.');
 const dir=path.join(c.DATA_DIR,'dashboard-background');
 function directory(create=false){
  if(!fs.existsSync(c.DATA_DIR)){if(!create)return false;throw invalid();}
  const base=fs.lstatSync(c.DATA_DIR);
  if(!base.isDirectory()||base.isSymbolicLink()||!same(fs.realpathSync.native(c.DATA_DIR),c.DATA_DIR))throw invalid();
  if(!fs.existsSync(dir)){
   if(!create)return false;
   try{createPrivateWindowsDirectory(dir);}catch(error){if(!fs.existsSync(dir))throw error;}
  }
  const stat=fs.lstatSync(dir);
  if(!stat.isDirectory()||stat.isSymbolicLink()||!same(fs.realpathSync.native(dir),dir))throw invalid();
  assertPrivateWindowsAcl(dir);
  return true;
 }
 function file(key,kind){if(!keyOk(key)||!['launch','ready','stop','outcome'].includes(kind))throw invalid();return path.join(dir,key+'.'+kind+'.json');}
 function read(key,kind){
  if(!directory())return null;
  const f=file(key,kind),st=fs.lstatSync(f,{bigint:true,throwIfNoEntry:false});
  if(!st)return null;
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.ino===0n||st.size>16384n||!same(fs.realpathSync.native(f),f))throw invalid();
  assertPrivateWindowsAcl(dir,f);
  const raw=fs.readFileSync(f),after=fs.lstatSync(f,{bigint:true});
  if(pin(st)!==pin(after)||!same(fs.realpathSync.native(f),f))throw invalid();
  let value;try{value=JSON.parse(raw);}catch{throw invalid();}
  if(!value||value.schema!==1||!idOk(value.id)||value.key!==key)throw invalid();
  return {value,pin:pin(after),digest:hash(raw.toString('utf8'))};
 }
 function write(key,kind,value){
  directory(true);createPrivateWindowsTarget(file(key,kind),bytes(value));
  const now=read(key,kind);if(bytes(now.value)!==bytes(value))throw invalid();return now;
 }
 function remove(key,kind,proof){
  const now=read(key,kind);if(!now||!proof||now.pin!==proof.pin||now.digest!==proof.digest)throw invalid();
  fs.unlinkSync(file(key,kind));
 }
 function keys(){
  if(!directory())return [];
  const names=fs.readdirSync(dir);
  if(names.length>512||names.some(n=>!/^([a-f0-9]{64})\.(launch|ready|stop|outcome)\.json$/.test(n)))throw invalid();
  return [...new Set(names.map(n=>n.split('.')[0]))];
 }
 return {read,write,remove,keys};
}
function verifyScope(c,s,key){
 if(!s||scopeKey(s)!==key||s.owner!==c.localOwnerId()||!same(s.root,c.ROOT)||!same(s.config,c.CONFIG_PATH)||
 !['unbound','overview','edit','preview'].includes(s.mode)||(s.mode==='unbound')!==(s.project===null))throw invalid();
 if(s.mode!=='unbound'){
  if(typeof s.project!=='string'||typeof s.credential!=='string'||!path.isAbsolute(s.credential))throw invalid();
  const clients=require('../client-auth.cjs'),current=clients.authenticate(clients.readCredential(s.credential));
  if(current.ownerId!==s.owner||current.projectKey!==s.project||current.clientProfile.access!==(s.mode==='preview'?'read':'edit'))throw invalid();
  c.projectForKey(s.project);
 }else if(s.credential!==null)throw invalid();
}
function validateReady(c,ready,key){
 const r=ready?.value;
 if(!r||!idOk(r.id)||!Number.isSafeInteger(r.pid)||r.pid<=0||!new RegExp('^'+r.pid+':\\d{18}$').test(r.stamp)||
 !Number.isInteger(r.port)||r.port<1||r.port>65535||typeof r.token!=='string'||!/^[A-Za-z0-9_-]{22}$/.test(r.token)||!keyOk(r.probeKey)||!['not-requested','unavailable','unverified','started','already-running'].includes(r.herdrStartup))throw invalid();
 verifyScope(c,r.scope,key);return r;
}
module.exports={available,scope,scopeKey,createStore,verifyScope,validateReady,inspectProcess,invalid,idOk,hash,sleep};
