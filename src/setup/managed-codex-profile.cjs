'use strict';
// The compatibility account is independent of the user's normal Codex home.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const dirName='managed-codex-compatibility',validName=/^mv-codex-isolated-[a-f0-9]{24}$/;
const entry=(data)=>path.join(data,dirName);
function regularDirectory(file){
 try{const s=fs.lstatSync(file);return s.isDirectory()&&!s.isSymbolicLink()&&same(fs.realpathSync.native(file),file);}catch{return false;}
}
function safeHome(data,home){
 if(typeof home!=='string'||!path.isAbsolute(home)||!validName.test(path.basename(home))||!regularDirectory(home))return false;
 try{if(process.platform==='win32')require('../private-windows-storage.cjs').assertPrivateWindowsAcl(home);else if(fs.statSync(home).mode&0o077)return false;}catch{return false;}
 const parent=path.dirname(home);
 return same(parent,entry(data))||same(parent,fs.realpathSync.native(os.tmpdir()));
}
function privateDir(dir){
 if(regularDirectory(dir))return dir;
 if(process.platform==='win32')return require('../private-windows-storage.cjs').createPrivateWindowsDirectory(dir);
 fs.mkdirSync(dir,{mode:0o700});return dir;
}
function fileHash(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>8192)throw Error('Unexpected test configuration');
 return sha(fs.readFileSync(file));
}
function configHash(file){
 fileHash(file); // bounded regular file, no symlinks
 const bytes=fs.readFileSync(file,'utf8');
 // Codex 0.180 may persist this exact non-permission TUI preference.
 // Ignore only that trailing stanza; all other edits invalidate the profile.
 return sha(bytes.replace(/\n\n\[tui\]\nscreen_reader_detection_done = true\n$/,'\n'));
}
function readProfile(data){
 try{
  const base=entry(data),file=path.join(base,'profile.json');
  if(!regularDirectory(base))return null;
  fileHash(file);
  const x=JSON.parse(fs.readFileSync(file,'utf8'));
  if(Object.keys(x).sort().join(',')!=='configHash,home,schema'||x.schema!==1||!safeHome(data,x.home)||
     x.configHash!==null&&!/^[a-f0-9]{64}$/.test(x.configHash))return null;
  const config=path.join(x.home,'config.toml');
  if(x.configHash===null?fs.existsSync(config):configHash(config)!==x.configHash)return null;
  return x;
 }catch{return null;}
}
function prepare(data){
 if(!regularDirectory(data))throw Error('Start the local dashboard before preparing compatibility tests.');
 const root=privateDir(entry(data)),file=path.join(root,'profile.json');
 if(fs.existsSync(file)){
  const saved=readProfile(data);if(!saved)throw Error('The isolated diagnostic profile changed; inspect it before proceeding.');
  return saved;
 }
 const home=privateDir(path.join(root,'mv-codex-isolated-'+crypto.randomBytes(12).toString('hex')));
 const value={schema:1,home,configHash:null};
 fs.writeFileSync(file,JSON.stringify(value),{flag:'wx',mode:0o600});return value;
}
// A caller may register an existing owner-created, explicitly authenticated
// test home but never a normal home or an unreviewed config. Local CLI only.
function register(data,home,expectedHash){
 if(!regularDirectory(data)||!safeHome(data,home))throw Error('A reviewed isolated home is required.');
 const config=path.join(home,'config.toml');
 if(!/^[a-f0-9]{64}$/.test(expectedHash||'')||configHash(config)!==expectedHash)throw Error('The isolated config changed.');
 const root=privateDir(entry(data)),file=path.join(root,'profile.json');
 const value={schema:1,home,configHash:expectedHash};
 fs.writeFileSync(file,JSON.stringify(value),{flag:'wx',mode:0o600});return value;
}
function acquireRun(data,profile){
 const actual=readProfile(data);
 if(!actual||actual.home!==profile.home||actual.configHash!==profile.configHash)throw Error('The reviewed test profile changed.');
 const file=path.join(entry(data),'active-run.lock'),token=crypto.randomBytes(24).toString('hex');
 // Never automatically take over a stale lease: a prior native child may
 // still be alive and using this exact sign-in/configuration.
 fs.writeFileSync(file,token,{flag:'wx',mode:0o600});
 const valid=()=>{try{return fileHash(file)===sha(token)&&fs.readFileSync(file,'utf8')===token;}catch{return false;}};
 return Object.freeze({valid,release(){if(!valid())throw Error('The isolated profile lease changed.');fs.unlinkSync(file);}});
}
function applyConfig(data,profile,toml,archiveDir,lease){
 if(!lease?.valid())throw Error('The isolated profile lease is not held.');
 const actual=readProfile(data);
 if(!actual||actual.home!==profile.home||actual.configHash!==profile.configHash||!regularDirectory(archiveDir))throw Error('The reviewed test configuration changed.');
 const dest=path.join(actual.home,'config.toml');
 if(actual.configHash!==null)fs.copyFileSync(dest,path.join(archiveDir,'prior-diagnostic-config.toml'),fs.constants.COPYFILE_EXCL);
 const next={...actual,configHash:sha(toml)};
 const temp=path.join(actual.home,'config-next-'+crypto.randomBytes(12).toString('hex')+'.toml');
 fs.writeFileSync(temp,toml,{flag:'wx',mode:0o600});
 fs.renameSync(temp,dest);
 const profileFile=path.join(entry(data),'profile.json');
 const profileTemp=path.join(entry(data),'profile-next-'+crypto.randomBytes(12).toString('hex')+'.json');
 fs.writeFileSync(profileTemp,JSON.stringify(next),{flag:'wx',mode:0o600});fs.renameSync(profileTemp,profileFile);
 if(!readProfile(data))throw Error('The new isolated config could not be verified.');
 return next;
}
module.exports={readProfile,prepare,register,applyConfig,safeHome,acquireRun};
