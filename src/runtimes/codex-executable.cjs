'use strict';
const fs=require('node:fs'),path=require('node:path');
const {findNativeExecutable}=require('../executable-discovery.cjs');
function executableNames(platform=process.platform){return platform==='win32'?['codex.exe','codex.cmd']:['codex'];}
function codexExecutable({platform=process.platform,arch=process.arch,find=findNativeExecutable}={}){
 const candidate=find(executableNames(platform));
 if(typeof candidate!=='string'||!path.isAbsolute(candidate))return null;
 if(platform!=='win32'||!candidate.toLowerCase().endsWith('.cmd'))return candidate;
 const triples={x64:'x86_64-pc-windows-msvc',arm64:'aarch64-pc-windows-msvc'};
 if(typeof arch!=='string'||!Object.hasOwn(triples,arch))return null;
 const triple=triples[arch];
 const scope=path.join(path.dirname(candidate),'node_modules','@openai'),root=path.join(scope,'codex');
 // The official npm shim points at one of these exact native package layouts;
 // do not execute its batch content or interpret arbitrary shim commands.
 for(const pkg of [path.join(root,'node_modules','@openai','codex-win32-'+arch),path.join(scope,'codex-win32-'+arch),root]){
  const bin=path.join(pkg,'vendor',triple,'bin','codex.exe');
  try{if(fs.statSync(bin).isFile())return bin;}catch{}
 }
 return null;
}
module.exports={codexExecutable,executableNames};
