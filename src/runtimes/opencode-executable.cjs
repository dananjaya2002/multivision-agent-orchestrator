'use strict';
const fs=require('node:fs'),path=require('node:path');
const {installedV2Path}=require('./opencode-paths.cjs');

const executableNames=(platform=process.platform)=>platform==='win32'?['opencode.exe']:['opencode'];

function installedV2(localAppData){
 const file=installedV2Path(localAppData);
 try{
  if(file&&fs.lstatSync(file).isFile()&&
     require('../path-comparison.cjs').samePath(fs.realpathSync.native(file),file))return {path:file,source:'installed-v2'};
 }catch{}
 return null;
}

function findOpenCode({platform=process.platform,find=require('../executable-discovery.cjs').findNativeExecutable,localAppData=process.env.LOCALAPPDATA}={}){
  const direct=find(executableNames(platform));
  if(direct&&path.isAbsolute(direct))return {path:direct,source:'PATH'};
  if(platform!=='win32')return null;
  const shim=find(['opencode.cmd']);
  if(!shim||!path.isAbsolute(shim))return installedV2(localAppData);
  // Resolve the fixed npm layout next to the discovered launcher. Do not
  // execute the batch file or accept an arbitrary command from its contents.
  try{
    const root=path.join(fs.realpathSync(path.dirname(shim)),'node_modules','opencode-ai');
    const manifest=path.join(root,'package.json');
    if(fs.statSync(manifest).size>64*1024||JSON.parse(fs.readFileSync(manifest,'utf8')).name!=='opencode-ai')return installedV2(localAppData);
    const target=fs.realpathSync(path.join(root,'bin','opencode.exe'));
    const relative=path.relative(root,target);
    if(relative.toLowerCase()!==path.join('bin','opencode.exe').toLowerCase()||!fs.statSync(target).isFile())return installedV2(localAppData);
    return {path:target,source:'npm'};
  }catch{return installedV2(localAppData);}
}
function parseOpenCodeVersion(output){
  const match=/^(?:opencode v)?(\d+\.\d+\.\d+)$/.exec(String(output).trim());
  return match?.[1]||null;
}
module.exports={executableNames,findOpenCode,parseOpenCodeVersion,installedV2Path};
