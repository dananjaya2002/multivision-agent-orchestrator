'use strict';

const fs=require('node:fs'),path=require('node:path');
const {version}=require('../../package.json');

function setupId(appRoot=path.join(__dirname,'..','..')){
 if(path.basename(appRoot).toLowerCase()!=='app')return null;
 const marker=path.join(path.dirname(appRoot),'.multivision-cli-owner');
 try{
  const entry=fs.lstatSync(marker);
  if(!entry.isFile()||(entry.size!==55&&entry.size!==100))return null;
  const setupId=fs.readFileSync(marker,'utf8').match(/^[A-Za-z0-9+/]{43}=\n([a-f0-9]{10})(?:\n[A-Za-z0-9+/]{43}=)?$/)?.[1];
  return setupId??null;
 }catch{return null;}
}

function versionText(){return version;}

function buildDetails(appRoot=path.join(__dirname,'..','..')){
 const details={version,setupId:setupId(appRoot),revision:null};
 try{
  const marker=path.join(appRoot,'release-build.json');
  const info=fs.lstatSync(marker);
  if(info.isFile()&&info.size<=4096){
   const manifest=JSON.parse(fs.readFileSync(marker,'utf8'));
   if(manifest?.version===version&&typeof manifest.revision==='string'&&/^[a-f0-9]{40}$/.test(manifest.revision))details.revision=manifest.revision;
  }
 }catch{/* Build metadata is optional. */}
 return details;
}

module.exports={setupId,versionText,buildDetails};
