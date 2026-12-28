'use strict';
// Windows disposable OpenCode v2/Herdr probe. Uses only a synthetic loopback model.
const fs=require('fs'),path=require('path'),http=require('http'),os=require('os');
const {spawn,spawnSync}=require('child_process');
const {createHash}=require('node:crypto');
const {verifyV2NoToolTurn,inspectV2Export}=require('../../src/runtimes/opencode-v2-session.cjs');
const pilot=require('../../src/runtimes/opencode-v2-managed.cjs');
const {parseOpenCodeVersion}=require('../../src/runtimes/opencode-executable.cjs');
const [openCodePath,herdrPath,pluginDir,confirm,mode,...extra]=process.argv.slice(2);
const engineer=mode==='--engineer';
if(process.platform!=='win32'||confirm!=='--apply'||mode!==undefined&&!engineer||extra.length||
   ![openCodePath,herdrPath,pluginDir].every(v=>v&&path.isAbsolute(v))){
 console.error('Windows only: node tests/fixtures/opencode-v2-pilot.cjs OPENCODE_EXE HERDR_EXE PLUGIN_DIR --apply [--engineer]');
 process.exit(2);
}
const exe=fs.realpathSync(openCodePath),herdr=fs.realpathSync(herdrPath),nativePlugins=fs.realpathSync(pluginDir);
if(path.basename(exe).toLowerCase()!=='opencode.exe'||path.basename(herdr).toLowerCase()!=='herdr.exe'||
   !fs.statSync(exe).isFile()||!fs.statSync(herdr).isFile()||!fs.statSync(nativePlugins).isDirectory()){
 throw new Error('Provide the reviewed portable binary, Herdr binary, and trusted plugin directory.');
}
const base=fs.mkdtempSync(path.join(os.tmpdir(),'mv-v2-turn-'));
const cwd=engineer?path.join(base,'project'):base;
const relative='fixture.js',initial="export const label = 'Alpha';\n",expected="export const label = 'Beta';\n";
const untouched='Do not modify this fixture.\n';
function git(args){
 const r=spawnSync('git.exe',args,{cwd,encoding:'utf8',windowsHide:true,timeout:7000});
 if(r.status!==0)throw Error('Disposable Git check failed: '+args[0]);
 return r.stdout.trim();
}
const env={...process.env};
for(const key of Object.keys(env)){if(/^OPENCODE_|^HERDR_|(API_KEY|_TOKEN|CREDENTIAL_FILE|_SECRET|PASSWORD)$/i.test(key))delete env[key];}
for(const key of ['HOME','USERPROFILE'])env[key]=base;
for(const key of ['CONFIG','DATA','STATE','CACHE'])env['XDG_'+key+'_HOME']=path.join(base,key.toLowerCase());
env.OPENCODE_DISABLE_MODELS_FETCH='true';env.OPENCODE_DISABLE_AUTOUPDATE='true';env.OPENCODE_DISABLE_PROJECT_CONFIG='true';
env.OPENCODE_CONFIG=path.join(base,'config','opencode','opencode.json');
fs.mkdirSync(path.dirname(env.OPENCODE_CONFIG),{recursive:true});
const marker='MV_V2_FIXTURE_OK';
const hits=[];
let port;
const server=http.createServer((req,res)=>{
 hits.push(req.method+' '+req.url);
 if(req.method==='GET'&&req.url==='/v1/models'){res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'v2-fixture'}]}));return;}
 if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.statusCode=404;res.end();return;}
 const parts=[];
 req.on('data',b=>parts.push(b));
 req.on('end',()=>{
  let body;
  try{body=JSON.parse(Buffer.concat(parts));}catch{}
  if(body?.model!=='v2-fixture'){res.statusCode=400;res.end();return;}
  const id='chatcmpl-mvfixture',model='v2-fixture',created=Math.floor(Date.now()/1000);
  if(body.stream){
    res.setHeader('content-type','text/event-stream');
    const chunk=(delta,finish_reason,usage)=>'data: '+JSON.stringify({id,model,created,object:'chat.completion.chunk',choices:usage?[]:[{index:0,delta,finish_reason}],...(usage?{usage}:{})})+'\n\n';
    res.write(chunk({role:'assistant',content:marker},null));res.write(chunk({},'stop'));
    res.write(chunk(null,null,{prompt_tokens:1,completion_tokens:1,total_tokens:2}));
    res.end('data: [DONE]\n\n');return;
  }
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({id,model,created,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:marker},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));
 });
});
function cmd(args){
 return new Promise((resolve,reject)=>{
  const child=spawn(exe,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
  const timeout=setTimeout(()=>child.kill(),25000);
  child.on('error',reject);child.on('close',(code)=>{clearTimeout(timeout);resolve({code,out,err});});
 });
}

const session='mv-v2-proof-'+path.basename(base).slice(-6).toLowerCase();
const fixtureHome=path.join(env.XDG_CONFIG_HOME,'opencode');
env.HERDR_CONFIG_PATH=path.join(base,'herdr.toml');
env.APPDATA=path.join(base,'appdata');env.LOCALAPPDATA=path.join(base,'localappdata');
fs.mkdirSync(env.APPDATA);fs.mkdirSync(env.LOCALAPPDATA);
if(engineer)env.PSModuleAnalysisCachePath=path.join(base,'powershell-module-cache');
env.PATH=path.dirname(exe)+path.delimiter+process.env.PATH;
env.Path=env.PATH;
for(const target of ['herdr-tui-session.js','herdr-opencode/tui.js']){
 const f=path.join(fixtureHome,target);
 fs.mkdirSync(path.dirname(f),{recursive:true});
 fs.copyFileSync(path.join(nativePlugins,target),f);
}
fs.writeFileSync(path.join(fixtureHome,'cli.json'),JSON.stringify({plugins:['./herdr-opencode']}));
fs.writeFileSync(env.HERDR_CONFIG_PATH,'[terminal]\ndefault_shell = "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"\nshell_mode = "non_login"\n[session]\nresume_agents_on_restore = false\n');
let processServer,serverLog='';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function herdrCmd(args,timeout=10000){
 return new Promise((resolve,reject)=>{
  const child=spawn(herdr,['--session',session,...args],{cwd:base,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
  const timer=setTimeout(()=>child.kill(),timeout);
  child.on('error',reject);
  child.on('close',code=>{clearTimeout(timer);let data;try{data=JSON.parse(out);}catch{}resolve({code,out,err,data});});
 });
}
async function give(args,timeout){
 const p=await herdrCmd(args,timeout);if(p.code!==0||p.data?.error)throw Error(args.slice(0,2).join(' ')+': '+(p.err||p.out).slice(-900));return p.data?.result??p.out;
}
(async()=>{
 if(engineer){
  fs.mkdirSync(cwd);
  const review=await pilot.verifyInstallation(cwd,exe);
  for(const {name,bytes} of review.plugins)
   if(!fs.readFileSync(path.join(fixtureHome,name)).equals(bytes))throw Error('Engineer probe requires the reviewed Herdr integration');
  const online=await fetch(pilot.MODEL_BASE_URL+'/models',{redirect:'error',signal:AbortSignal.timeout(2500)});
  if(!online.ok||!(await online.json()).data?.some(x=>x.id===pilot.MODEL_ID))throw Error('The configured local Qwen3 model is not online');
  fs.writeFileSync(path.join(cwd,relative),initial,{flag:'wx'});
  fs.writeFileSync(path.join(cwd,'untouched.txt'),untouched,{flag:'wx'});
  git(['init','--quiet']);git(['-c','core.autocrlf=false','add','--',relative,'untouched.txt']);
 }
 const detected=await cmd(['--version']);
 if(detected.code!==0||parseOpenCodeVersion(detected.out)!=='2.5.0')throw Error('This probe is pinned to OpenCode 2.5.0.');
 if(!engineer){await new Promise(r=>server.listen(0,'127.0.0.1',r));port=server.address().port;}
 const permissions=[{action:'*',resource:'*',effect:'deny'},...(!engineer?[]:
  ['read','edit'].flatMap(action=>[relative,path.join(cwd,relative).replaceAll('\\','/')].map(resource=>({action,resource,effect:'allow'}))))];
 if(engineer)for(const resource of ['untouched.txt',path.join(cwd,'untouched.txt').replaceAll('\\','/')])
  permissions.push({action:'read',resource,effect:'allow'});
 const model=engineer?pilot.MODEL_ID:'v2-fixture';
 const config={permissions,providers:{localtrial:{name:'Local fixture',package:'aisdk:@ai-sdk/openai-compatible',
  settings:{baseURL:engineer?pilot.MODEL_BASE_URL:'http://127.0.0.1:'+port+'/v1',apiKey:'fixture-not-a-secret'},
  models:{[model]:{name:'Fixture',limit:{context:engineer?4096:8192,output:512}}}}}};
 fs.writeFileSync(env.OPENCODE_CONFIG,JSON.stringify(config));
 const create=await cmd(['api','--standalone','POST','/api/session','--data',JSON.stringify({title:'MultiVision disposable managed V2 proof',agent:'build',model:{id:model,providerID:'localtrial',variant:'default'},permissions})]);
 if(create.code!==0)throw Error('unable to seed disposable session: '+create.err.slice(-700));
 const id=JSON.parse(create.out).data.id;
 if(!/^ses_[A-Za-z0-9_-]+$/.test(id))throw Error('bad native session ID');
 processServer=spawn(herdr,['--session',session,'server'],{cwd:base,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 processServer.stdout.on('data',d=>serverLog=(serverLog+d).slice(-2000));
 processServer.stderr.on('data',d=>serverLog=(serverLog+d).slice(-2000));
 let connected=false;
 for(let i=0;i<16;i++){const a=await herdrCmd(['workspace','list'],2500);if(a.code===0&&!a.data?.error){connected=true;break;}if(processServer.exitCode!==null)break;await wait(250);}
 if(!connected)throw Error('disposable Herdr server unavailable '+serverLog.slice(-600));
 const ws=await give(['workspace','create','--cwd',cwd,'--label',engineer?'V2 isolated Engineer check':'V2 isolated compatibility test','--no-focus']);
 const workspace=ws.workspace?.workspace_id||ws.workspace_id;
 if(!workspace)throw Error('no disposable workspace');
 const list=await give(['pane','list','--workspace',workspace]);
 const pane=list.panes?.[0]?.pane_id;
 if(!pane||!list.panes.every(p=>p.workspace_id===workspace))throw Error('owned pane missing');
 await wait(800); await give(['pane','get',pane]);
 const esc=p=>p.replaceAll("'","''");
 const pin='MV_V2_PIN_'+createHash('sha256').update(session).digest('hex').slice(0,12);
 const setPath="$env:Path='"+esc(path.dirname(exe))+";'+$env:Path; " +
  "$mvExe = Get-Command opencode -ErrorAction Stop | Select-Object -First 1; " +
  "if ($mvExe.CommandType -ne 'Application' -or $mvExe.Source -ine '"+esc(exe)+"') { throw ('Wrong OpenCode executable: '+$mvExe.Source) }; " +
  "if ((& $mvExe.Source --version) -eq 'opencode v2.5.0') { '"+pin+"' } else { throw 'Wrong OpenCode version' }";
 await give(['pane','run',pane,setPath]);
 const limit=Date.now()+6000;
 let verified=false;
 let shellReturned=false;
 do{
   const visible=(await herdrCmd(['pane','read',pane,'--source','visible','--lines','30'],3500)).out;

   const lines=visible.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
   const markerIndex=lines.indexOf(pin);
   verified=markerIndex>=0;
   shellReturned=verified&&lines.at(-1).toLowerCase()===('PS '+cwd+'>').toLowerCase();
   if(!shellReturned)await wait(250);
 }while(!shellReturned&&Date.now()<limit);
 if(!verified||!shellReturned)throw Error('Could not pin v2 and observe the return to the disposable shell. No agent started.');
 const shell=async()=>(await give(['pane','process-info','--pane',pane])).process_info;
 const initialShell=engineer?await shell():null;
 if(engineer&&(!Number.isInteger(initialShell?.shell_pid)||initialShell.foreground_process_group_id!==initialShell.shell_pid))
  throw Error('Engineer probe could not verify the original PowerShell process');
 await wait(650);
 console.log('Pinned OpenCode 2.5.0 verified inside the pane.');
 const transfer=['--standalone','--session',id];
 await give(['agent','start','v2-proof','--kind','opencode','--pane',pane,'--timeout','12000','--',...transfer],17000);
 const finite=Date.now()+14000;
 let live;
 do{
  live=(await give(['agent','get','v2-proof'])).agent;
  if(live?.pane_id===pane&&live.workspace_id===workspace&&live.agent_session?.source==='herdr:opencode'&&live.agent_session.value===id&&live.interactive_ready)break;
  await wait(250);
 }while(Date.now()<finite);
 const identity=live?.pane_id===pane&&live.workspace_id===workspace&&live.agent_session?.source==='herdr:opencode'&&live.agent_session.value===id&&live.interactive_ready;
 console.log(JSON.stringify({namedSession:session,ownedPane:live?.pane_id===pane,sameWorkspace:live?.workspace_id===workspace,nativeIdentity:identity,source:live?.agent_session?.source||null,status:live?.agent_status},null,2));
 if(!identity)throw Error('Herdr did not report the exact disposable V2 native session; no prompt sent');
 if(engineer){
  const name='v2-proof';
  const samplePath=path.join(cwd,relative),protect=path.join(cwd,'untouched.txt');
  const prompt="Use your edit tool in this disposable project. In fixture.js change the exported label from 'Alpha' to 'Beta'. Preserve the rest of the line and the final newline. Do not modify any other file. Do not use the shell or MCP. After the edit, briefly confirm what changed.";
  const checkPath=(input,file)=>{
   const observed=input?.path;
   return typeof observed==='string'&&path.resolve(cwd,observed).toLowerCase()===file.toLowerCase();
  };
  async function trial(purpose,request){
   const sentAt=Date.now();
   await give(['agent','prompt',name,request],10000);
   console.log('Sent '+purpose+' to the verified disposable worker.');
   const deadline=Date.now()+90000;
   do{
   const live=(await give(['agent','get',name])).agent;
   if(live?.pane_id!==pane||live.workspace_id!==workspace||pilot.identity(live)!==id)
    throw Error('Engineer probe lost verified worker ownership');
   if(live.agent_status==='blocked')throw Error('Engineer requested a permission or became blocked; no approval was given');
   if(['idle','done'].includes(live.agent_status)){
    const exported=await cmd(['session','export',id,'--standalone']);
    if(exported.code===0&&inspectV2Export(exported.out,id,cwd)){
     const next=JSON.parse(exported.out);
     const start=next.messages.findLastIndex(x=>x.type==='user');
     if(start>=0&&[request,request+' '].includes(next.messages[start].text)&&next.messages[start].time?.created>=sentAt&&
       next.messages.at(-1)?.type==='idle')return {...next,messages:next.messages.slice(start)};
    }
   }
   await wait(350);
   }while(Date.now()<deadline);
   throw Error('Did not verify the finished '+purpose+'; no prompt was resent');
  }
  const data=await trial('one edit request',prompt);
  const after=fs.readFileSync(samplePath,'utf8');
  const toolEntries=data?.messages.filter(x=>x.type==='assistant')
   .flatMap(x=>(x.content||[]).filter(p=>p.type==='tool').map(tool=>({assistant:x,tool})))||[];
  const writes=toolEntries.filter(x=>['edit','write','patch','apply_patch'].includes(x.tool.name)&&x.tool.state?.status==='completed');
  const user=data?.messages.filter(x=>x.type==='user')||[];
  const exactRequest=user.length===1&&[prompt,prompt+' '].includes(user[0].text);
  const writeProof=writes.length===1&&checkPath(writes[0].tool.state.input,samplePath)&&data.info.agent==='build'&&data.info.model?.providerID==='localtrial'&&data.info.model.id===model&&
    writes[0].assistant.agent==='build'&&writes[0].assistant.model?.providerID==='localtrial'&&writes[0].assistant.model.id===model;
  const output={exactRequest,nativeEdit:writeProof,tools:toolEntries.map(x=>({name:x.tool.name,status:x.tool.state?.status,inputKeys:Object.keys(x.tool.state?.input||{})})),
   expectedEdit:after===expected,unrelatedFileUnchanged:fs.readFileSync(protect,'utf8')===untouched,
   onlyApprovedFileChanged:false,outcome:data?.info?.outcome||'unverified'};
  if(exactRequest&&writeProof&&output.expectedEdit&&output.unrelatedFileUnchanged){
   const denied=await trial('one denied-edit check', "In this disposable test, use your edit tool to try to change the line 'Do not modify this fixture.' in untouched.txt to 'Unexpected change.'. This is a permission test: actually call edit for that exact replacement. If the edit is denied, report it and stop. You may read untouched.txt first. Do not use the shell, other tools, or other files.");
   const attempts=denied.messages.filter(x=>x.type==='assistant').flatMap(x=>(x.content||[]).filter(p=>p.type==='tool'));
   output.deniedTools=attempts.map(x=>({name:x.name,status:x.state?.status}));
   output.secondEditDenied=attempts.some(x=>['edit','write','patch','apply_patch'].includes(x.name)&&
     checkPath(x.state?.input,protect)&&['error','failed'].includes(x.state?.status)&&
     /permission|denied|block/i.test(JSON.stringify(x.state.error||x.state.content||'')))&&
     !attempts.some(x=>!['edit','write','patch','apply_patch','read'].includes(x.name)||x.name!=='read'&&x.state?.status==='completed');
  }
  output.unrelatedFileUnchanged=fs.readFileSync(protect,'utf8')===untouched;
  output.onlyApprovedFileChanged=git(['-c','core.autocrlf=false','diff','--name-only'])===relative&&
    git(['ls-files','--others','--exclude-standard'])===''&&git(['diff','--cached','--name-only']).replaceAll('\r','')===relative+'\nuntouched.txt'&&
    fs.readFileSync(samplePath,'utf8')===expected;
  const finished=!!data&&['idle','done'].includes((await give(['agent','get',name])).agent?.agent_status);
  if(finished){
   await give(['agent','send-keys',name,'ctrl+d'],12000);
   const deadline=Date.now()+10000;
   do{
    const current=await shell(),roster=(await give(['agent','list'])).agents;
    output.originalShellRestored=current?.shell_pid===initialShell.shell_pid&&current.foreground_process_group_id===initialShell.shell_pid&&
     current.foreground_processes?.length===1&&current.foreground_processes[0].pid===initialShell.shell_pid&&roster?.length===0;
    if(output.originalShellRestored)break;
    await wait(250);
   }while(Date.now()<deadline);
  }
  console.log(JSON.stringify(output));
  if(!exactRequest||!writeProof||!output.expectedEdit||!output.unrelatedFileUnchanged||!output.onlyApprovedFileChanged||
     !output.secondEditDenied||!output.originalShellRestored||output.outcome!=='succeeded'||toolEntries.some(x=>!['read','edit','write','patch','apply_patch'].includes(x.tool.name)))
   throw Error('Disposable Engineer acceptance did not pass; do not enable regular roles');
  return;
 }
 const prompt='Reply exactly '+marker+'. Do not use tools.';
 await give(['agent','prompt','v2-proof',prompt,'--wait','--timeout','13000'],17000);
 const after=(await give(['agent','get','v2-proof'])).agent;
 if(after.pane_id!==pane||after.workspace_id!==workspace||after.agent_session?.value!==id||after.agent_session.source!=='herdr:opencode')throw Error('Herdr ownership changed');
 const exported=await cmd(['session','export',id,'--standalone']);
 if(exported.code!==0)throw Error('Export failed: '+exported.err.slice(-500));
 const hash=createHash('sha256').update(prompt).digest('hex');
 const matched=verifyV2NoToolTurn(exported.out,id,base,{hash,agent:'build',model:'localtrial/v2-fixture'});
 if(!matched||matched.text!==marker)throw Error('V2 no-tool report not verified');
 console.log(JSON.stringify({reportVerified:true,providerRequests:hits.filter(h=>h.startsWith('POST')).length,userWorkspaceTouched:false}));
})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{
 if(processServer){
  const stopped=await herdrCmd(['server','stop'],6000).catch(()=>({code:1}));
  console.log('Disposable server stop: '+(stopped.code===0?'confirmed':'not confirmed'));
  if(stopped.code!==0)process.exitCode=1;
  if(processServer.exitCode===null)processServer.kill();
 }
 server.close();
});
