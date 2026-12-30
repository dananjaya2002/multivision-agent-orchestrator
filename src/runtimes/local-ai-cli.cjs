'use strict';
const path=require('node:path'),fs=require('node:fs/promises'),readline=require('node:readline');
const {spawn}=require('node:child_process');
const {findOpenCode,parseOpenCodeVersion}=require('./opencode-executable.cjs');
const {v2ExportArgs,inspectV2Export,verifyV2NoToolTurn}=require('./opencode-v2-session.cjs');
const {validVersion}=require('./opencode.cjs');
const {listOpenCodeModels}=require('./opencode-discovery.cjs');
const {runCommand}=require('../process-command.cjs');
const usage='Usage: local-ai status | models | run [MODEL] | verify-session SESSION [--opencode FILE] [--profile DIR] | start [COMPOSE_FILE SERVICE] [--apply]';
const markers=['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'];
function interactive(owner){
  return owner.stdin.isTTY===true&&owner.stdout.isTTY===true&&!markers.some(key=>owner.env[key]);
}
function ask(stdin,stdout,prompt){
  return new Promise(resolve=>{
    const rl=readline.createInterface({input:stdin,output:stdout});
    rl.once('close',()=>resolve(''));
    rl.once('SIGINT',()=>rl.close());
    rl.question(prompt,answer=>{resolve(answer.trim());rl.close();});
  });
}
function launch(binary,args,options){
  return new Promise((resolve,reject)=>{
    const child=spawn(binary,args,{...options,stdio:'inherit',shell:false});
    child.once('error',reject);
    const interrupt=()=>{}; // Ctrl+C is also delivered to the attached child.
    process.on('SIGINT',interrupt);
    child.once('close',(code,signal)=>{
      process.removeListener('SIGINT',interrupt);
      resolve(Number.isInteger(code)?code:signal==='SIGINT'?130:1);
    });
  });
}
function localOptions(words,action){
  const flags={},positional=[];
  for(let i=0;i<words.length;i++){
    const word=words[i];
    if(action==='verify-session'&&['--prompt-sha256','--model','--agent'].includes(word)){
      const value=words[++i];
      if(flags[word]||!value||value.startsWith('-')||/[\x00-\x1f\x7f]/.test(value))
        throw new Error(word+' needs one value.');
      flags[word]=value;
    }else if(['--opencode','--profile'].includes(word)){
      const value=words[++i];
      if(flags[word]||!value||!path.isAbsolute(value)||/[\x00-\x1f\x7f]/.test(value))
        throw new Error(word+' needs one absolute path.');
      flags[word]=value;
    }else positional.push(word);
  }
  return {flags,positional};
}
async function isolatedProfile(base,env){
  const cwd=await fs.realpath(base);
  if(!(await fs.stat(cwd)).isDirectory())throw new Error('Use a separate directory for the OpenCode v2 profile.');
  const childEnv={...env};
  for(const key of Object.keys(childEnv)){
    if(key.startsWith('OPENCODE_')||key==='HSO_CLIENT_CREDENTIAL_FILE')delete childEnv[key];
  }
  childEnv.HOME=cwd;childEnv.USERPROFILE=cwd;
  for(const category of ['CONFIG','DATA','STATE','CACHE'])childEnv['XDG_'+category+'_HOME']=path.join(cwd,category.toLowerCase());
  childEnv.OPENCODE_DISABLE_AUTOUPDATE='true';
  childEnv.OPENCODE_DISABLE_MODELS_FETCH='true';
  const candidates=['opencode.jsonc','opencode.json'].map(file=>path.join(childEnv.XDG_CONFIG_HOME,'opencode',file));
  let configFile=candidates.at(-1);
  for(const file of candidates){
    if((await fs.stat(file).catch(()=>null))?.isFile()){configFile=file;break;}
  }
  childEnv.OPENCODE_CONFIG=configFile;
  return {cwd,env:childEnv,configFile};
}
async function openCodeClient(executable,find){
  if(!executable)return find();
  const binary=await fs.realpath(executable);
  if(!/^opencode(?:\.exe)?$/i.test(path.basename(binary))||!(await fs.stat(binary)).isFile())
    throw new Error('Use the absolute path to the reviewed native OpenCode binary.');
  return {path:binary,source:'explicit'};
}
async function runLocalAi(args,{
  cwd=process.cwd(),env=process.env,stdin=process.stdin,stdout=process.stdout,write=line=>stdout.write(line+'\n'),
  question=prompt=>ask(stdin,stdout,prompt),find=findOpenCode,models=listOpenCodeModels,
  version=bin=>runCommand(bin,['--version'],{cwd,env,timeoutMs:5000}),spawnInTerminal=launch,
  docker=()=>require('../executable-discovery.cjs').findExecutable(process.platform==='win32'?['docker.exe']:['docker'],env),
  dockerEndpoint=bin=>runCommand(bin,['context','inspect','--format','{{ .Endpoints.docker.Host }}'],{cwd,env,timeoutMs:5000}),
  exportSession=(bin,args,envOptions)=>runCommand(bin,args,{...envOptions,timeoutMs:10000})
}={}){
  const [action='status',...words]=args;
  if(!['status','models','run','verify-session','start'].includes(action))throw new Error(usage);
  if(action==='start'){
    const apply=words.at(-1)==='--apply';
    if(apply)words.pop();
    if(words.length!==0&&words.length!==2)throw new Error(usage);
    const [file,service]=words.length?words:[env.MULTIVISION_LOCAL_AI_COMPOSE_FILE,env.MULTIVISION_LOCAL_AI_SERVICE];
    if(!file||!path.isAbsolute(file)||/[\u0000-\u001f\u007f]/.test(file)||
        !service||!/^([A-Za-z0-9][A-Za-z0-9_.-]{0,63})$/.test(service))
      throw new Error('Provide an absolute Compose file and a service name, or set MULTIVISION_LOCAL_AI_COMPOSE_FILE and MULTIVISION_LOCAL_AI_SERVICE.');
    const source=await fs.realpath(file);
    if(!(await fs.stat(source)).isFile())throw new Error('Compose path must name a file.');
    write('Local model server: '+service);
    write('Compose file: '+source);
    write('Starts an existing container only. No build, pull, or container creation.');
    if(!apply){write('Preview only. Add --apply to review and start.');return 0;}
    if(!interactive({stdin,stdout,env}))throw new Error('Start the model server from an interactive owner terminal outside Herdr.');
    const binary=docker();
    if(!binary||!path.isAbsolute(binary))throw new Error('Docker CLI not found on PATH.');
    const endpoint=String(env.DOCKER_HOST||await dockerEndpoint(binary)).trim();
    if(!/^npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9_.-]+$/i.test(endpoint)&&
       !/^unix:\/\/\/[A-Za-z0-9_./ -]+$/.test(endpoint))throw new Error('Choose a local Docker engine before starting a model server.');
    const dockerEnv={...env};
    delete dockerEnv.DOCKER_CONTEXT;
    delete dockerEnv.DOCKER_HOST;
    if(!/^y(?:es)?$/i.test(await question('Start this existing service now? [y/N] '))){write('Cancelled.');return 0;}
    return spawnInTerminal(binary,['--host',endpoint,'compose','--file',source,'start',service],{cwd:path.dirname(source),env:dockerEnv,windowsHide:true});
  }

  const {flags,positional}=localOptions(words,action);
  if(positional.length>(['run','verify-session'].includes(action)?1:0)||positional[0]?.startsWith('-'))throw new Error(usage);
  if(action==='run'&&!interactive({stdin,stdout,env}))
    throw new Error('Open a local model from an interactive owner terminal outside Herdr.');
  const profile=flags['--profile']?await isolatedProfile(flags['--profile'],env):null;
  if(action==='verify-session'){
    if(!profile||!flags['--opencode']||!positional[0])throw new Error('Use verify-session SESSION with an explicit --opencode FILE and isolated --profile DIR.');
    const command=v2ExportArgs(positional[0]);
    const client=await openCodeClient(flags['--opencode'],find);
    if(parseOpenCodeVersion(await version(client.path))!=='2.5.0')
      throw new Error('This export check is pinned to OpenCode 2.5.0.');
    const hash=flags['--prompt-sha256'],model=flags['--model'],agent=flags['--agent'];
    if((hash||model||agent)&&!(hash&&model&&agent))throw new Error('To verify a no-tool turn, provide --prompt-sha256, --model, and --agent together.');
    const raw=await exportSession(client.path,command,{cwd:profile.cwd,env:profile.env});
    const checks=inspectV2Export(raw,positional[0],profile.cwd);
    if(!checks)throw new Error('OpenCode v2 export identity could not be verified for this profile.');
    write('OpenCode v2 standalone session and folder verified ('+checks.messageCount+' messages).');
    if(hash){
      if(!verifyV2NoToolTurn(raw,positional[0],profile.cwd,{hash,model,agent}))throw new Error('The expected no-tool turn could not be verified.');
      write('Verified the exact prompt, model, agent and final successful idle event.');
    }
    write('This does not verify a Herdr-managed session or task.');
    return 0;
  }
  const reported=await models(profile?{cwd:profile.cwd,configFile:profile.configFile}:{cwd});
  const rows=reported.filter(row=>typeof row.id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(row.id));
  if(action==='models'){
    if(!rows.length)write('No models reported by configured local OpenCode providers. Check OpenCode config and whether the model server is running.');
    for(const row of rows)write(row.id+'  '+row.name);
    return 0;
  }
  const client=await openCodeClient(flags['--opencode'],find);
  let number=null;
  if(client){try{number=parseOpenCodeVersion(await version(client.path));}catch{}}
  const v2=number?.startsWith('2.');
  if(action==='status'){
    write('OpenCode: '+(!client?'native executable not found':(number||'version not verified')+' ('+client.source+')'));
    if(v2)write('Managed agents: OpenCode 2.5.0 managed tasks support approved reads and Engineer edits on Windows. Standalone v2 uses a separate profile.');
    else if(number&&!validVersion(number))write('Managed agents: OpenCode v1.18.29 or a newer v1 release required. Standalone use is separate.');
    write('Configured local models online: '+rows.length);
    if(rows.length)write('Run local-ai models to list them, or local-ai run to choose one.');
    else write('Check the provider configuration and start the model server separately if needed.');
    return 0;
  }
  if(!client)throw new Error('Native OpenCode executable not found. Run local-ai status.');
  if(!number||!/^([12])\./.test(number))throw new Error('Could not verify a supported standalone OpenCode version. Run local-ai status.');
  if(v2&&!profile)throw new Error('OpenCode v2 requires --profile DIR for isolated standalone use. It will not open your v1 profile.');
  if(!rows.length)throw new Error('No configured local model is online. Run local-ai models before trying again.');
  let selected=positional[0];
  if(!selected){
    rows.forEach((row,i)=>write((i+1)+'. '+row.name+' ('+row.id+')'));
    const answer=await question('Model number (Enter to cancel): ');
    if(!answer)return 0;
    if(!/^[1-9][0-9]*$/.test(answer)||!rows[Number(answer)-1])throw new Error('Choose a model number shown above.');
    selected=rows[Number(answer)-1].id;
  }
  if(!rows.some(row=>row.id===selected))throw new Error('Choose an exact local model ID shown by local-ai models.');
  write('Opening standalone OpenCode with '+selected+'. Your normal OpenCode permissions still apply.');
  const childEnv={...(profile?.env||env)};
  delete childEnv.HSO_CLIENT_CREDENTIAL_FILE;
  const launchArgs=v2?['mini','--standalone','--model',selected]:['--model',selected];
  return spawnInTerminal(client.path,launchArgs,{cwd:profile?.cwd||cwd,env:childEnv,windowsHide:false});
}
module.exports={runLocalAi};
