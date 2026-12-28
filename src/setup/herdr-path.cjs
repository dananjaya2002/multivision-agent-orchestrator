'use strict';

const fs=require('node:fs'),path=require('node:path');

// A Windows terminal can inherit an older PATH even after the wizard has
// saved the user PATH. Use only our fixed, non-redirected package directory.
function managedHerdrExecutable(env=process.env,platform=process.platform){
 if(platform!=='win32'||!env.LOCALAPPDATA||!path.isAbsolute(env.LOCALAPPDATA)||/[;\r\n]/.test(env.LOCALAPPDATA))return null;
 const file=path.join(env.LOCALAPPDATA,'Programs','MultiVision Herdr','herdr.exe');
 try{
  return fs.lstatSync(file).isFile()&&fs.realpathSync.native(file).toLowerCase()===file.toLowerCase()?file:null;
 }catch{return null;}
}

function addManagedHerdrToProcessPath(env=process.env,platform=process.platform){
 const file=managedHerdrExecutable(env,platform);
 if(!file)return false;
 const directory=path.dirname(file),old=env.PATH||env.Path||'';
 const entries=old.split(path.delimiter);
 if(entries.some(value=>value.trim().replace(/^"|"$/g,'').replace(/[\\/]+$/,'').toLowerCase()===directory.toLowerCase()))return false;
 env.PATH=old?old+path.delimiter+directory:directory;
 return true;
}

module.exports={managedHerdrExecutable,addManagedHerdrToProcessPath};
