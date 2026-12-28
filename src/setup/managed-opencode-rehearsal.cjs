'use strict';
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const profiles=require('./managed-codex-profile.cjs'),proof=require('./managed-opencode-work-proof.cjs');
const VERSION='managed-opencode-worker-v1',MODEL='localtrial/qwen3-instruct-4b',COORDINATOR='gpt-6-luna';
const FINAL=new Set(['reported','completed','incomplete','needs_review','needs_attention','failed','cancelled']);
const ACTIVE=new Set(['queued','starting','running','awaiting_report']);
const reason={dependencies:'Managed OpenCode requires reviewed Windows Herdr, OpenCode 2.5, and the separate Codex compatibility sign-in.',
 login:'Sign in to the separate Codex compatibility profile for the test coordinator.',
 failed:'The rehearsal did not verify a scoped OpenCode worker, its native result, and its graceful release.',
 cleanup:'The isolated test cleanup did not finish. The diagnostic lease was retained.',
 'cleanup-endpoint':'Shutdown of the exact test Herdr endpoint could not be verified. The diagnostic lease was retained.',
 'cleanup-runner':'The test endpoint stopped, but exit of the exact test runner could not be verified. The diagnostic lease was retained.',
 'cleanup-enrollment':'The test endpoint and runner stopped, but removal of the synthetic local enrollment could not be verified. The diagnostic lease was retained.',
 'cleanup-lease':'The test cleanup completed, but the diagnostic lease could not be released. Review the isolated profile.',
 timeout:'The isolated managed OpenCode test timed out. No compatibility was verified.'};
const fail=why=>({result:'failed',reason:why});
 // Keep the source diagnostic private until both the delegated report and
 // owned cleanup have been demonstrated in the same live run.
 const managedReadReady=false;
 const supported=(operation,model)=>managedReadReady&&operation==='read'&&model===MODEL;
function unavailableReason(operation,model){
 if(['qa','test','run_checks'].includes(operation))return 'Managed OpenCode QA does not have an assignment-bound execution receipt. A direct check does not verify managed QA.';
 if(operation==='edit')return 'Managed OpenCode Edit is not available yet: the coordinator has not been verified for the native Git checkout. Direct model edit checks are separate.';
 if(operation==='read'&&model===MODEL&&!managedReadReady)return 'Managed OpenCode Read is not available yet: the native read succeeded, but dependable delivery of the exact worker report and cleanup have not been verified together.';
 if(!supported(operation,model))return 'This model is not approved for the managed OpenCode Read rehearsal.';
 return null;
}
function runDashboardProbe({operation,model,data,timeoutMs=270000,spawnProcess=spawn,platform=process.platform,readProfile=profiles.readProfile}={}){
 const unavailable=unavailableReason(operation,model);
 if(unavailable)return Promise.resolve(fail(unavailable));
 if(platform!=='win32'||typeof data!=='string'||!p.isAbsolute(data)||!readProfile(data))return Promise.resolve(fail(reason.dependencies));
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000)return Promise.resolve(fail(reason.failed));
 return new Promise(resolve=>{
  let child,finished=false,expired=false,invalid=false,report,timer,backup;
  const done=value=>{if(finished)return;finished=true;clearTimeout(timer);clearTimeout(backup);resolve(value);};
  try{child=spawnProcess(process.execPath,[__filename,'--dashboard-child',data,operation,model],{env:{...process.env},windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});}
  catch{return done(fail(reason.failed));}
  timer=setTimeout(()=>{expired=true;try{if(child.connected)child.send({cancel:VERSION});}catch{}backup=setTimeout(()=>done(fail(reason.timeout)),35000);},timeoutMs);
  child.on('error',()=>done(fail(reason.failed)));
  child.on('message',m=>{
   if(report||!m||Object.keys(m).sort().join(',')!=='operation,stage,version'||m.version!==VERSION||m.operation!==operation||
      (m.stage!=='proof'&&!Object.hasOwn(reason,m.stage))){invalid=true;return;}
   report=m;
  });
  child.on('close',code=>{
   if(expired)return done(fail(reason.timeout));
   if(invalid||!report||report.stage==='proof'&&code!==0)return done(fail(reason.failed));
   return done(report.stage==='proof'?{result:'passed',reason:'The isolated Codex coordinator delegated the synthetic '+operation+' to OpenCode and verified its native result and graceful exit.'}:
    fail(reason[report.stage]||reason.failed));
  });
 });
}
const newId=(size=12)=>crypto.randomBytes(size).toString('hex');
function environment(){
 const env={...process.env};
 for(const k of Object.keys(env))if(/^(?:HERDR_|HSO_|CODEX_|OPENAI_|ANTHROPIC_|GIT_|OPENCODE_|XDG_)|(?:_TOKEN|_API_KEY|_SECRET|PASSWORD)$/i.test(k))delete env[k];
 return env;
}
function exe(env,name){return String(env.PATH||env.Path||'').split(p.delimiter).filter(p.isAbsolute).map(x=>p.join(x,name)).find(x=>{try{return fs.lstatSync(x).isFile()&&fs.realpathSync.native(x).toLowerCase()===x.toLowerCase();}catch{return false;}});}
function resolveCoordinator({lookup=require('../runtimes/codex-cli.cjs').codexExecutable,realpath=fs.realpathSync.native,lstat=fs.lstatSync}={}){
 // Use only the existing Codex distribution lookup, then pin the resolved native executable.
 const isCodex=x=>typeof x==='string'&&p.isAbsolute(x)&&p.basename(x).toLowerCase()==='codex.exe';
 try{
  const candidate=lookup();
  if(!isCodex(candidate))return null;
  const canonical=realpath(candidate),stat=isCodex(canonical)&&lstat(canonical);
  return stat?.isFile()&&!stat.isSymbolicLink()?canonical:null;
 }catch{return null;}
}
function command(program,args,cwd,env,timeout=10000){
 const result=spawnSync(program,args,{cwd,env,timeout,windowsHide:true,encoding:'utf8',maxBuffer:256*1024});
 if(result.status!==0||result.error)throw Error('Isolated command failed');
 return result.stdout;
}
function fixture(root,operation,model,env){
 const project=p.join(root,'project'),edit=operation==='edit',role=proof.roleFor(operation);
 fs.mkdirSync(project);
 const marker='MV-'+newId().toUpperCase(),before=edit?'before-'+newId()+'\n':marker+'\n',after=marker+'\n';
 fs.writeFileSync(p.join(project,proof.file),before,{flag:'wx'});
 let workspace=project,task_workspace;
 if(edit){
  const git=exe(env,'git.exe');if(!git)throw Error('Git unavailable');
  const hooks=p.join(root,'no-hooks');fs.mkdirSync(hooks);
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:p.join(root,'no-git-config'),GIT_TERMINAL_PROMPT:'0'});
  const run=args=>command(git,['-c','core.hooksPath='+hooks,'-c','core.autocrlf=false','-c','commit.gpgSign=false',...args],project,env);
  run(['init','--initial-branch=fixture-base']);
  run(['add','--',proof.file]);
  run(['-c','user.name=MultiVision Diagnostic','-c','user.email=diagnostic@example.invalid','commit','-m','Synthetic baseline']);
  const baseline=run(['rev-parse','HEAD']).trim();
  if(!/^[a-f0-9]{40}$/.test(baseline))throw Error('Unexpected fixture baseline');
  workspace=p.join(root,'linked');
  task_workspace={path:workspace,baseline,create_branch:'fixture-edit'};
 }
 const action=edit?'Use the native edit tool once on probe.txt: replace the exact line '+before.trim()+' with '+marker+'. Preserve the newline.':
  'Read probe.txt using the native read tool exactly once. Use the sole line of file content from that tool result, not its path, line number or tags. Do not guess or change any character.';
 const assignment=action+' Final reply must have exactly two lines, no Markdown. First line: FIXTURE: followed by the exact '+(edit?'replacement':'file contents')+
  ' with no quotes. Second line: the required current HERDR_ASSIGNMENT_RESULT footer. Return both lines; a footer alone does not count.';
 const goal='Synthetic '+operation+' diagnostic. Use only the CEO scoped broker. Request '+role+' and delegate exactly one assignment: '+assignment+
  ' No shell, command execution, other agents, other tools, QA, or retries. Collect the exact worker report, release the same worker and verify its exit, then include the worker report marker on a standalone FIXTURE: line in your final answer.';
 const task_scope={implementation:edit,testing:false,required_roles:[role],...(edit?{opencode_edit:{role,path:proof.file,version:'2.5.0',model}}:
  {opencode_read:{role,path:proof.file,version:'2.5.0'}})};
 return {project,workspace,marker,before,after,payload:{project_key:proof.projectKey,goal,allow_file_edits:edit,task_scope,...(task_workspace?{task_workspace}:{})}};
}
function ownerSocket(text,label){
 const lines=text.split(/\r?\n/).map(s=>s.trim().replaceAll('/','\\'));
 const hit=lines.filter(x=>x.toLowerCase().endsWith('\\sessions\\'+label.toLowerCase()+'\\herdr.sock'));
 return hit.length===1?hit[0]:null;
}
async function verifyOwnedShutdown(status,owned,requestStop,waitForStop=require('./ceo-rehearsal.cjs').waitForOwnedStop){
 const now=status();
 if(!owned(now))throw Error('Test endpoint changed');
 if(/status: not running/.test(now))return;
 if(!/status: running/.test(now))throw Error('Test stop unknown');
 // The request can fail as the server is exiting. The same named endpoint's
 // subsequent status, not the stop command's return code, proves shutdown.
 try{requestStop();}catch{}
 await waitForStop(status,owned);
}
async function childMain(data,operation,model,isCancelled){
 if(process.platform!=='win32'||!supported(operation,model))return 'dependencies';
 const profile=profiles.readProfile(data),env=environment();
 const herdr=exe(env,'herdr.exe')||require('./herdr-path.cjs').managedHerdrExecutable(env);
 if(!profile||!herdr)return 'dependencies';
 const lease=profiles.acquireRun(data,profile);
 let server,cleanup=false,manager,history,common,sessionId,binding,taskId,credential;
 try{
  if(isCancelled())return 'timeout';
  const root=p.join(fs.realpathSync.native(os.tmpdir()),'mv-opencode-worker-'+newId());
  const clients=require('../client-auth.cjs');
  clients.createPrivateWindowsDirectory(root);
  const state=p.join(root,'state'),config=p.join(root,'organization.json'),conf=p.join(root,'herdr.toml');
  fs.mkdirSync(state);
  // The shared executable lookup imports common.cjs. Bind that module to
  // this exact private fixture before it is loaded, never the owner state.
  Object.assign(env,{HSO_DATA_DIR:state,HSO_CONFIG:config,CODEX_HOME:profile.home});
  for(const k of Object.keys(process.env))if(!Object.hasOwn(env,k))delete process.env[k];
  Object.assign(process.env,env);
  const codex=resolveCoordinator();
  common=require('../common.cjs');
  if(!require('../project-identity.cjs').samePath(common.DATA_DIR,state)||common.CONFIG_PATH!==config)return 'failed';
  if(!codex)return 'dependencies';
  const inheritedPath=env.PATH||env.Path||'';
  delete env.Path;
  env.PATH=p.dirname(codex)+p.delimiter+inheritedPath;
  try{command(codex,['login','status'],profile.home,env,20000);}catch{return 'login';}
  const scratch=fixture(root,operation,model,env);
  const cfg={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,agentStartupTimeoutMs:60000,autoStartHerdrServer:false,
   projects:[{key:proof.projectKey,label:'Synthetic OpenCode rehearsal',path:scratch.project}],
   agents:[{role:'ceo',harness:'codex',model:COORDINATOR,effort:'low',instructions:'ceo.md',permissionProfile:'ceo',
    appsEnabled:false,ceoBrokerMcp:true,ceoBrokerRoutineApprovals:true,mcpSelectionOnly:true,mcpServers:{}},
    {role:proof.roleFor(operation),harness:'opencode',model,effort:'low',instructions:proof.roleFor(operation)+'.md',
     opencodeReviewed:true,appsEnabled:false,mcpServers:{}}]};
  const configText=['model_provider = "openai"','sandbox_mode = "read-only"','approval_policy = "never"','web_search = "disabled"',
   'project_doc_max_bytes = 0','check_for_update_on_startup = false','[features]','shell_tool = false','unified_exec = false',
   'shell_snapshot = false','hooks = false','apps = false','plugins = false','image_generation = false','memories = false','multi_agent_v2 = false',''].join('\n');
  profiles.applyConfig(data,profile,configText,root,lease);
  fs.writeFileSync(config,JSON.stringify(cfg),{flag:'wx'});
  fs.writeFileSync(conf,command(herdr,['--default-config'],root,env),{flag:'wx'});
  const label='mv-oc-work-'+newId(8);
  Object.assign(env,{HSO_HERDR_BIN:herdr,HERDR_SESSION:label,HERDR_CONFIG_PATH:conf,HSO_CONFIG:config,HSO_DATA_DIR:state});
  const status=()=>command(herdr,['--session',label,'status','server'],root,env);
  const before=status(),socket=ownerSocket(before,label),owned=x=>!!socket&&ownerSocket(x,label)===socket;
  if(!socket||!/status: not running/.test(before))return 'failed';
  if(isCancelled())return 'timeout';
  let failed=false;server=spawn(herdr,['--session',label,'server'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
  server.once('error',()=>{failed=true;});server.unref();
  let stage='failed';
  try{
   for(let attempts=0;attempts<18&&!failed&&!isCancelled();attempts++){
    const text=status();if(!owned(text))throw Error('Test endpoint changed');
    if(/status: running/.test(text))break;
    await sleep(350);
   }
   if(isCancelled())return 'timeout';
   const online=status();
   if(failed||!owned(online)||!/status: running/.test(online))return 'failed';
   for(const k of Object.keys(process.env))if(!Object.hasOwn(env,k))delete process.env[k];
   Object.assign(process.env,env);
   manager=require('../manager.cjs');history=require('../tasks/task-history.cjs');
   if(!require('../project-identity.cjs').samePath(common.DATA_DIR,state)||common.CONFIG_PATH!==config)return 'failed';
   const enrollment=await clients.enroll(proof.projectKey,operation==='edit'?'edit':'submit');
   credential=enrollment.credential_file;
   binding=clients.readCredential(credential);sessionId=binding.id;
   const args=clients.authorize(binding,'multivision',scratch.payload);sessionId=args.session_id;
   if(isCancelled())return 'timeout';
   const queued=await manager.requestTask(args,binding);
   taskId=queued.task_id;
   const until=Date.now()+200000;
   while(Date.now()<until&&!isCancelled()){
    const session=common.readState().sessions[sessionId],task=session?.tasks.find(x=>x.id===taskId);
    if(!task)break;
    if(FINAL.has(task.state)){
     const flush=Date.now()+6000;
     do{
      const current=common.readState().sessions[sessionId],settled=current?.tasks.find(x=>x.id===taskId);
      try{if(await proof.verify({...scratch,operation,model,coordinator:COORDINATOR,session:current,task:settled,ownerId:common.localOwnerId(),sessionId})){stage='proof';break;}}catch{}
      await sleep(350);
     }while(Date.now()<flush&&!isCancelled()&&['completed','reported'].includes(task.state));
     break;
    }
    await sleep(850);
   }
   if(isCancelled())stage='timeout';
  }finally{
   try{
    if(taskId&&common&&ACTIVE.has(common.readState().sessions[sessionId]?.tasks.find(t=>t.id===taskId)?.state))
     await history.cancel(sessionId,taskId,binding);
   }finally{
    try{
     await verifyOwnedShutdown(status,owned,()=>command(herdr,['--session',label,'server','stop'],root,env));
    }catch{throw {stage:'cleanup-endpoint'};}
   }
   if(taskId&&common){
    try{
     const active=()=>{const s=common.readState().sessions[sessionId];return !s||s.runnerPid===-1||common.runnerActive(s.runnerPid);};
     const deadline=Date.now()+10000;
     while(active()&&Date.now()<deadline)await sleep(250);
     if(active())throw Error('Test runner still live');
    }catch{throw {stage:'cleanup-runner'};}
   }
   if(credential){
    try{
     if(!sessionId||credential!==p.join(state,'clients',sessionId+'.json')||!fs.lstatSync(credential).isFile())
      throw Error('Synthetic enrollment changed');
     fs.unlinkSync(credential);
    }catch{throw {stage:'cleanup-enrollment'};}
   }
   cleanup=true;
  }
  return stage;
 }catch(e){return Object.hasOwn(reason,e?.stage)?e.stage:server&&!cleanup?'cleanup':'failed';}
 finally{if(!server||cleanup){try{lease.release();}catch{throw {stage:'cleanup-lease'};}}}
}
if(require.main===module){
 let cancelled=false;
 process.on('message',m=>{if(m?.cancel===VERSION)cancelled=true;});
 process.on('disconnect',()=>{cancelled=true;});
 const [, , flag,data,operation,model]=process.argv;
 const done=stage=>{process.exitCode=stage==='proof'?0:1;if(process.connected)process.send({version:VERSION,operation,stage},()=>process.disconnect());};
 if(flag!=='--dashboard-child'||process.argv.length!==6||!process.connected)process.exitCode=2;
 else childMain(data,operation,model,()=>cancelled).then(done).catch(e=>done(Object.hasOwn(reason,e?.stage)?e.stage:'failed'));
}
module.exports={VERSION,supports:supported,unavailableReason,runDashboardProbe,ownerSocket,resolveCoordinator,verifyOwnedShutdown};
