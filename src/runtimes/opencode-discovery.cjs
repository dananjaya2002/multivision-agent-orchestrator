'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { readLocalJson } = require('./local-json.cjs');
const { validManagedModel } = require('./opencode-model.cjs');
const { installedV2Path } = require('./opencode-paths.cjs');

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;
const PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const MAX = 256 * 1024;
const COMPATIBLE = new Set(['aisdk:@ai-sdk/openai-compatible','@ai-sdk/openai-compatible','@opencode/ai/providers/openai-compatible']);
const cleanName = (name, id) => typeof name === 'string'
  ? name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 160) || id : id;

async function readJsonConfig(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX) return null;
    const bytes = Buffer.alloc(MAX + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > MAX) return null;
    // Preserve quoted strings while ignoring JSONC comments and trailing commas.
    const text = bytes.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '')
      .replace(/"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, token => token[0] === '"' ? token : ' ')
      .replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token);
    return JSON.parse(text);
  } finally { await handle.close(); }
}

async function listOpenCodeModels({ configFile = process.env.OPENCODE_CONFIG, cwd, fetchImpl = fetch,
  readConfig = readJsonConfig, managed = false } = {}) {
  // A running localhost server on its own does not establish that OpenCode uses it.
  // Inspect a project config, or the explicitly selected profile, without invoking
  // OpenCode (which could load plugins) or reading credentials.
  const configDir = process.env.XDG_CONFIG_HOME && path.isAbsolute(process.env.XDG_CONFIG_HOME)
    ? process.env.XDG_CONFIG_HOME : path.join(os.homedir(), '.config');
  const standard = ['opencode.jsonc', 'opencode.json'];
  const candidates = configFile ? path.isAbsolute(configFile) ? [configFile] : [] : [
    ...(cwd ? standard.map(file => path.join(cwd, file)) : []),
    ...standard.map(file => path.join(configDir, 'opencode', file))
  ];
  let config;
  for (const file of candidates) {
    try { config = await readConfig(file); }
    catch (error) { if (error.code === 'ENOENT') continue; return []; }
    if (config) break;
  }
  const providers = Object.entries(config?.provider || config?.providers || {}).slice(0, 24);
  const results = await Promise.all(providers.map(async ([id, provider]) => {
    if (!PROVIDER.test(id) || (Array.isArray(config.disabled_providers) && config.disabled_providers.includes(id)) ||
        (Array.isArray(config.enabled_providers) && !config.enabled_providers.includes(id))) return [];
    let url;
    if(managed&&!COMPATIBLE.has(provider?.package||provider?.npm))return [];
    const options = provider?.options || provider?.settings;
    try { url = new URL(options?.baseURL); } catch { return []; }
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        !url.port || url.username || url.password || url.search || url.hash ||
        !/^\/v1\/?$/.test(url.pathname)) return [];
    // No secrets or custom headers are sent. Do not follow redirects.
    if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
    const rows = (await readLocalJson(url.origin + '/v1/models', fetchImpl))?.data;
    if (!Array.isArray(rows)) return [];
    const reported = new Set(rows.slice(0, 200).map(row => row?.id).filter(id => MODEL.test(id || '')));
    return Object.entries(provider.models || {}).slice(0, 80).flatMap(([key, value]) => {
      const native = value?.modelID || value?.id || key;
      if(!MODEL.test(key)||!reported.has(native))return [];
      if(!managed)return [{id:id+'/'+key,name:cleanName(value?.name,key)}];
      const full=id+'/'+native;
      if(!validManagedModel(full))return [];
      const context=Number.isInteger(value?.limit?.context)?Math.min(65536,Math.max(512,value.limit.context)):4096;
      return [{id:full,name:cleanName(value?.name,key),provider:id,nativeId:native,baseURL:url.origin+'/v1',context}];
    });
  }));
  return results.flat().slice(0, 80);
}

function managedConfigFiles(){
 const exe=installedV2Path();
 const homes=[...(exe?[path.join(path.dirname(path.dirname(exe)),'profile','config','opencode')]:[]),path.join(os.homedir(),'.config','opencode')];
 return homes.map(dir=>['opencode.jsonc','opencode.json'].map(file=>path.join(dir,file)));
}
// Re-check only declared loopback route metadata synchronously at a pinned
// task boundary. The live model and reviewed binary are checked again at launch.
function configuredManagedOpenCodeModel(id,{configFiles=managedConfigFiles(),readConfig}={}){
 if(!validManagedModel(id))return null;
 const sync=require('node:fs');
 readConfig??=file=>{
  const fd=sync.openSync(file,'r');try{const st=sync.fstatSync(fd);if(!st.isFile()||st.size>MAX)return null;
   const bytes=Buffer.alloc(MAX+1),n=sync.readSync(fd,bytes,0,bytes.length,0);if(n>MAX)return null;
   return JSON.parse(bytes.subarray(0,n).toString('utf8').replace(/^\uFEFF/,'').replace(/"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,t=>t[0]==='"'?t:' ').replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g,t=>t===','?'':t));
  }finally{sync.closeSync(fd);}
 };
 const found=[];
 for(const files of configFiles){
  for(const file of files){let cfg;try{cfg=readConfig(file);}catch(e){if(e.code==='ENOENT')continue;break;}if(!cfg)continue;
   for(const [provider,p] of Object.entries(cfg.provider||cfg.providers||{}).slice(0,24)){
    if(!PROVIDER.test(provider)||!COMPATIBLE.has(p?.package||p?.npm)||cfg.disabled_providers?.includes?.(provider)||Array.isArray(cfg.enabled_providers)&&!cfg.enabled_providers.includes(provider))continue;
    let url;try{url=new URL((p?.options||p?.settings)?.baseURL);}catch{continue;}
    if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!url.port||url.username||url.password||url.search||url.hash||!/^\/v1\/?$/.test(url.pathname))continue;
    if(url.hostname==='localhost')url.hostname='127.0.0.1';
    for(const [key,value] of Object.entries(p.models||{}).slice(0,80)){
     const nativeId=value?.modelID||value?.id||key;if(!MODEL.test(key)||provider+'/'+nativeId!==id)continue;
     found.push({id,provider,nativeId,baseURL:url.origin+'/v1',context:Number.isInteger(value?.limit?.context)?Math.min(65536,Math.max(512,value.limit.context)):4096});
    }
   }break;
  }
 }
 return found.length&&found.every(row=>JSON.stringify(row)===JSON.stringify(found[0]))?found[0]:null;
}
async function listManagedOpenCodeModels({configFiles,fetchImpl=fetch,readConfig=readJsonConfig}={}){
  configFiles=configFiles?configFiles.map(file=>[file]):managedConfigFiles();
  // Use owner profile providers, never project configuration or credentials.
  // Do not select an ID that is advertised by two different endpoints.
  const rows=await Promise.all(configFiles.map(async files=>{
    for(const configFile of files){
      let config;
      try{config=await readConfig(configFile);}catch(e){if(e.code==='ENOENT')continue;return [];}
      if(config)return listOpenCodeModels({configFile,fetchImpl,managed:true,readConfig:async()=>config});
    }
    return [];
  }));
  const unique=new Map(),ambiguous=new Set();
  for(const row of rows.flat()){
    if(unique.has(row.id)&&unique.get(row.id).baseURL!==row.baseURL)ambiguous.add(row.id);
    if(!unique.has(row.id))unique.set(row.id,row);
  }
  return [...unique.values()].filter(row=>!ambiguous.has(row.id)).slice(0,80);
}
async function listOpenCodeMcpServers({files,env=process.env,home=os.homedir(),readConfig=readJsonConfig}={}){
  if(!files){
    if(env.OPENCODE_CONFIG){
      if(!path.isAbsolute(env.OPENCODE_CONFIG))throw new Error('Invalid OpenCode profile path');
      files=[env.OPENCODE_CONFIG];
    }else{
      const exe=installedV2Path();
      const userDir=path.isAbsolute(env.XDG_CONFIG_HOME||'')?env.XDG_CONFIG_HOME:path.join(home,'.config');
      const dirs=[...(exe?[path.join(path.dirname(path.dirname(exe)),'profile','config','opencode')]:[]),path.join(userDir,'opencode')];
      files=dirs.flatMap(dir=>['opencode.jsonc','opencode.json'].map(name=>path.join(dir,name)));
    }
  }
  for(const file of files){
    let cfg;
    try{cfg=await readConfig(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}
    if(!cfg||typeof cfg!=='object'||Array.isArray(cfg))throw new Error('Invalid OpenCode profile');
    // The V2 profile uses mcp.servers; older profiles place entries directly under mcp.
    const mcp=cfg.mcp?.servers??cfg.mcp;
    if(mcp===undefined)return [];
    if(mcp===null||typeof mcp!=='object'||Array.isArray(mcp))throw new Error('Invalid OpenCode MCP settings');
    return Object.entries(mcp).filter(([name,value])=>/^[A-Za-z0-9._-]{1,160}$/.test(name)&&
      value&&typeof value==='object'&&!Array.isArray(value)&&['local','remote'].includes(value.type))
      .slice(0,256).map(([name,value])=>({name,enabled:value.disabled!==true&&value.enabled!==false}))
      .sort((a,b)=>a.name.localeCompare(b.name));
  }
  return [];
}
module.exports={listOpenCodeModels,listManagedOpenCodeModels,configuredManagedOpenCodeModel,validManagedModel,listOpenCodeMcpServers};
