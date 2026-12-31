'use strict';
// Windows treats environment variable names case-insensitively, but a plain
// JS child environment may contain both PATH and Path. Use the same effective
// value for discovery and spawn; never mutate unrelated variables.
const keys=env=>Object.keys(env).filter(key=>key.toLowerCase()==='path');
function pathValue(env=process.env,platform=process.platform){
 const preferred=env.PATH||env.Path;
 if(preferred)return String(preferred);
 if(platform==='win32'){
  const key=keys(env).sort().find(name=>env[name]);
  if(key)return String(env[key]);
 }
 return '';
}
function normalizePathEnv(env,platform=process.platform){
 if(!env||platform!=='win32'||keys(env).length<2)return env;
 const normalized=Object.fromEntries(Object.entries(env).filter(([key])=>key.toLowerCase()!=='path'));
 normalized.PATH=pathValue(env,platform);
 return normalized;
}
function writePath(env,value,platform=process.platform){
 if(platform==='win32')for(const key of keys(env))delete env[key];
 env.PATH=value;
 return env;
}
module.exports={pathValue,normalizePathEnv,writePath};
