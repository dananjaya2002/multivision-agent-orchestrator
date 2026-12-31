'use strict';

const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawn}=require('node:child_process');
const c=require('../common.cjs');
const {ownerPrompt}=require('./guided-wizard.cjs');
const {findOpenCode,parseOpenCodeVersion}=require('../runtimes/opencode-executable.cjs');
const {findExecutable}=require('../executable-discovery.cjs');
const {readLocalJson}=require('../runtimes/local-json.cjs');

const demoName='qwen3:1.7b';
const demoDigest='8f68893c685c3ddff2aa3fffce2aa60a30bb2da65ca488b61fff134a4d1730e7';
const ollama='http://127.0.0.1:11434';
const modelId=/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;

function localEndpoint(value){
 if(typeof value!=='string'||!/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1\/?$/.test(value))
  throw new Error('Use a local endpoint such as http://127.0.0.1:11434/v1.');
 const url=new URL(value);
 if(!url.port)throw new Error('Specify a non-default local port.');
 return url.origin+'/v1';
}

function saveProfile(endpoint,model,data=c.DATA_DIR){
 if(!modelId.test(model))throw new Error('Unsupported model ID.');
 localEndpoint(endpoint);
 fs.mkdirSync(data,{recursive:true,mode:0o700});
 const root=path.join(data,'opencode-demo');
 const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
 if(!same(fs.realpathSync.native(data),data))throw new Error('The MultiVision data directory is redirected.');
 for(const dir of [root,path.join(root,'config'),path.join(root,'config','opencode')]){
  try{fs.mkdirSync(dir,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(dir),dir))
   throw new Error('The OpenCode demo directory is redirected.');
 }
 const file=path.join(root,'config','opencode','opencode.json');
 const config=JSON.stringify({
  '$schema':'https://opencode.ai/config.json',autoupdate:false,
  enabled_providers:['multivision-local'],
  provider:{'multivision-local':{npm:'@ai-sdk/openai-compatible',name:'MultiVision local demo',
   options:{baseURL:endpoint},models:{[model]:{name:model}}}}
 },null,2)+'\n';
 try{fs.writeFileSync(file,config,{flag:'wx',mode:0o600});}
 catch(error){
  if(error.code!=='EEXIST')throw error;
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536||
     fs.readFileSync(file,'utf8')!==config)throw new Error('A different demo profile already exists. It was not overwritten.');
 }
 return root;
}

function pullDemo(cli,model){
 return new Promise((resolve,reject)=>{
  // Show the native progress without accumulating minutes of subprocess output.
  const child=spawn(cli,['pull',model],{cwd:os.homedir(),stdio:['ignore','inherit','inherit'],
   env:{...process.env,OLLAMA_HOST:'127.0.0.1:11434'},shell:false});
  const timeout=setTimeout(()=>child.kill(),1200000);
  child.once('error',()=>{clearTimeout(timeout);reject(new Error('Could not start the local Ollama download.'));});
  child.once('close',code=>{
   clearTimeout(timeout);
   if(code===0)resolve();
   else reject(new Error('Ollama did not finish downloading the demo model. No profile was saved; rerun setup to retry.'));
  });
 });
}
async function setupOpenCode(args,{find=findOpenCode,findOllama=()=>findExecutable(['ollama.exe']),
 run=c.runCommand,pull=pullDemo,read=url=>readLocalJson(url,fetch),save=saveProfile,ask,write=console.log}={}){
 const usage='Usage: multivision setup opencode';
 if(args.length===1&&args[0]==='--help'){write(usage);return;}
 if(args.length)throw new Error(usage);
 ask ||= ownerPrompt();
 write('\n  [MV]  OpenCode local demo setup\n');
 const bin=find()?.path;
 let version=null;
 if(bin){
  try{version=parseOpenCodeVersion(await run(bin,['--version'],{cwd:os.homedir(),timeoutMs:5000}));}catch{}
 }
 if(!version){
  write('Install the native OpenCode CLI from https://opencode.ai/docs/ and rerun this command.');
  return;
 }
 if(!version.startsWith('1.'))throw new Error('This demo profile supports OpenCode 1.x only; the v2 profile is unchanged.');
 write('[OK] OpenCode '+version+' detected. No OpenCode defaults or agent assignments will be changed.');
 write('  1. Reuse a running local endpoint');
 write('  2. Install the Qwen3 1.7B demo in an existing local Ollama installation');
 const choice=await ask('Choose 1 or 2, or Enter to finish later: ');
 if(!choice)return;
 let endpoint,model;
 if(choice==='1'){
  const value=await ask('Local model URL (http://127.0.0.1:PORT/v1), or Enter to cancel: ');
  if(!value)return;
  endpoint=localEndpoint(value);
 }else if(choice==='2'){
  const cli=findOllama();
  const tags=async()=> (await read(ollama+'/api/tags'))?.models;
  const rows=await tags();
  if(!cli||!Array.isArray(rows)){
   write('Ollama must be installed and running on its default loopback port. See https://ollama.com/download/windows, then rerun setup.');
   return;
  }
  const lookup=list=>list.find(row=>row?.name===demoName||row?.model===demoName);
  const current=lookup(rows);
  const matches=row=>typeof row?.digest==='string'&&row.digest.replace(/^sha256:/,'')===demoDigest;
  if(current&&!matches(current))throw new Error('An existing model uses this tag but has a different digest. It was not replaced.');
  if(!current){
   write('Download: about 1.4 GB from Ollama. Qwen3 1.7B Q4_K_M, Apache 2.0.');
   write('Allow additional disk space and several GB of available RAM. GPU is optional; low-memory VMs may be slow.');
   write('Source and license: https://ollama.com/library/qwen3:1.7b');
   if((await ask('Download this model into the existing local Ollama library? [y/N] '))?.toLowerCase()!=='y')return;
   const latest=await tags();
   if(!Array.isArray(latest)||lookup(latest))throw new Error('Ollama changed after review. Rerun setup; no download started.');
   write('Downloading through Ollama. This may take several minutes.');
   await pull(cli,demoName);
   if(!matches(lookup(await tags()||[])))
    throw new Error('The downloaded model digest did not match the reviewed demo. No profile was created.');
  }
  endpoint=ollama+'/v1';
  model=demoName;
 }else throw new Error('Choose 1, 2, or Enter to skip.');

 const rows=(await read(endpoint+'/models'))?.data;
 const choices=Array.isArray(rows)?[...new Set(rows.map(row=>row?.id)
  .filter(id=>typeof id==='string'&&modelId.test(id)&&!/^([a-z]:\/|https?:)/i.test(id)))].slice(0,30):[];
 if(!choices.length||model&&!choices.includes(model))throw new Error('The local server did not advertise the expected model.');
 if(!model){
  choices.forEach((id,i)=>write('  '+(i+1)+'. '+id));
  const selected=await ask('Model number for the demo profile, or Enter to cancel: ');
  if(!selected)return;
  if(!/^[1-9]\d*$/.test(selected)||Number(selected)>choices.length)throw new Error('Choose a listed model number.');
  model=choices[Number(selected)-1];
 }
 if((await ask('Save this separate MultiVision local profile? [y/N] '))?.toLowerCase()!=='y')return;
 const root=save(endpoint,model);
 write('Local demo profile saved. Endpoint and model were detected; no live tool call was tested.');
 write('Try it separately: multivision local-ai run --profile "'+root+'"');
 write('No agent assignments were changed.');
}

module.exports={setupOpenCode,localEndpoint,saveProfile};
