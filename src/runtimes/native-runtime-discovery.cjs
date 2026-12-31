'use strict';
// Local native availability, not model entitlement, capability evidence or
// a managed launch grant. Detection-only runtimes have no native route here.
const {isBuiltIn}=require('./runtime-contract.cjs'),{findNativeExecutable}=require('../executable-discovery.cjs');
const strategies=Object.freeze({
 codex:({platform,arch,find,codex})=>{
  if(typeof codex==='function'){
   const nativePath=codex()||null;
   return {detected:!!nativePath||!!find(platform==='win32'?['codex.cmd','codex.exe']:['codex']),nativePath};
  }
  const {executableNames}=require('./codex-executable.cjs'),candidate=find(executableNames(platform));
  const nativePath=require('./codex-cli.cjs').codexExecutable({platform,arch,find:()=>candidate})||null;
  return {detected:!!nativePath||!!candidate,nativePath};
 },
 opencode:({platform,find,localAppData})=>{
  const nativePath=require('./opencode-executable.cjs').findOpenCode({platform,find,localAppData})?.path||null;
  return {detected:!!nativePath||platform==='win32'&&!!find(['opencode.cmd']),nativePath};
 }
});
function inspect(runtime,{platform=process.platform,arch=process.arch,find=findNativeExecutable,localAppData=process.env.LOCALAPPDATA,codex}={}){
 if(!isBuiltIn(runtime)||!Object.hasOwn(strategies,runtime))return {detected:false,nativePath:null};
 return strategies[runtime]({platform,arch,find,localAppData,codex});
}
module.exports={inspect};
