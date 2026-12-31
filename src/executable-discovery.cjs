'use strict';
const fs=require('node:fs'),path=require('node:path');
const {pathValue}=require('./windows-path-environment.cjs');
// Local filesystem lookup only; directory order and candidate-name order are intentional.
function lookup(names,env,native){
 if(native&&!Array.isArray(names))return null;
 const parts=pathValue(env).split(path.delimiter).filter(Boolean);
 for(const directory of parts){
  if(native&&!path.isAbsolute(directory))continue;
  for(const name of names){
   if(native&&(typeof name!=='string'||!/^[A-Za-z0-9._-]+$/.test(name)||name==='.'||name==='..'))continue;
   const candidate=path.join(directory,name);
   try{
    if(!fs.statSync(candidate).isFile())continue;
    if(native&&process.platform!=='win32')fs.accessSync(candidate,fs.constants.X_OK);
    return candidate;
   }catch{}
  }
 }
 return null;
}
// Preserve historical generic lookup (including data-only fixture paths).
function findExecutable(names,env=process.env){return lookup(names,env,false);}
// Native runtime and connection discovery must use absolute and executable
// PATH candidates; relative cwd-dependent or non-executable shadows are skipped.
function findNativeExecutable(names,env=process.env){return lookup(names,env,true);}
module.exports={findExecutable,findNativeExecutable};
