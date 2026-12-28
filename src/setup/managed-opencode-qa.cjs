'use strict';
// Separate MultiVision state and candidate roster, not a native profile.
const fs=require('node:fs'),p=require('node:path');
const {spawn,spawnSync}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const grants=require('../tasks/capability-qa-grant.cjs'),binding=require('../runtimes/runtime-binding.cjs');
const VERSION='managed-opencode-owned-fixed-qa-v1';
const progress=require('./managed-diagnostic-progress.cjs');
const reasons={
 coordinator_blocked:progress.blocked+' No pass was recorded.' ,
 failed:'The native fixed check, its collected report, and the same worker exit were not all verified.',
 fixed_failed:'The managed worker ran the fixed synthetic check and verified its failing result. No shell command ran.' ,
 blocked:'The native coordinator or worker needs owner attention. No approval was sent and no pass was recorded.',
 dependencies:'Use a connected Codex account and the reviewed installed OpenCode/Herdr runtime. MultiVision did not change native settings.',
 fixture:'Create the reviewed synthetic test workspace and verify it is idle before trying again.',
 changed:'The fixture, selected model, or runtime identity changed after review.',
 cleanup:'The exact isolated test cleanup was not verified. The workspace reservation was retained.',
 timeout:'The separate managed fixed check did not finish. No pass was recorded.'
};
const failed=stage=>({result:'failed',reason:reasons[stage]||reasons.failed});
const supports=(operation,model)=>process.platform==='win32'&&operation==='test'&&require('../runtimes/opencode-model.cjs').validManagedModel(model);
const completed=new Set(['reported','completed']),settled=new Set([...completed,'incomplete','needs_review','needs_attention','failed','cancelled']);
const active=new Set(['starting','queued','running','awaiting_report']);
function runDashboardProbe({data,ownerId,taskId,reservation,candidate,timeoutMs=268000,spawnProcess=spawn}={}){
 if(!candidate||!supports('test',candidate.model))return Promise.resolve(failed('dependencies'));
 const saved=reservation;
 if(!saved||saved.runId!==taskId||saved.ownerId!==ownerId||!grants.held(data,saved)||
    JSON.stringify(saved.selected)!==JSON.stringify(candidate))
  return Promise.resolve(failed('fixture'));
 return new Promise(resolve=>{
  let child,finished=false,timedOut=false,invalid=false,msg,timer,backup;
  const drop=()=>{try{return grants.release(data,saved);}catch{return false;}};
  const done=result=>{if(finished)return;finished=true;clearTimeout(timer);clearTimeout(backup);resolve(result);};
  try{
   child=spawnProcess(process.execPath,[__filename,'--dashboard-child',data],{env:{...process.env},windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  }catch{done(failed(drop()?'dependencies':'cleanup'));return;}
  child.on('error',()=>done(failed('cleanup')));
  child.on('message',x=>{
   if(msg||!x||Object.keys(x).sort().join(',')!=='clean,stage,version'||x.version!==VERSION||
      typeof x.clean!=='boolean'||x.stage!=='proof'&&!Object.hasOwn(reasons,x.stage)){invalid=true;return;}
   msg=x;
  });
  child.on('close',code=>{
   if(invalid||!msg?.clean||code!==(msg.stage==='proof'?0:1)||!drop())return done(failed(timedOut?'timeout':'cleanup'));
   if(timedOut&&msg.stage!=='coordinator_blocked')return done(failed('timeout'));
   return done(msg.stage==='proof'?{result:'passed',reason:'The selected OpenCode model ran the approved fixed fixture check, reported the observed pass, and exited. No shell command ran.'}:failed(msg.stage));
  });
  timer=setTimeout(()=>{timedOut=true;try{if(child.connected)child.send({cancel:VERSION});}catch{}backup=setTimeout(()=>done(failed('timeout')),30000);},timeoutMs);
  try{child.send({saved},err=>{if(err)done(failed('cleanup'));});}catch{done(failed('cleanup'));}
 });
}
function cleanEnvironment(){
 const env={...process.env};
 for(const key of Object.keys(env))if(/^(?:HERDR_|HSO_|CODEX_THREAD_ID$|OPENAI_|ANTHROPIC_|OPENCODE_|GIT_)|(?:_API_KEY|_TOKEN|_SECRET|PASSWORD)$/i.test(key))delete env[key];
 return env;
}
function run(exe,args,cwd,env,timeout=10000){
 const r=spawnSync(exe,args,{cwd,env,timeout,encoding:'utf8',windowsHide:true,maxBuffer:256*1024});
 if(r.status!==0||r.error)throw Error('Native diagnostic requirement not met');
 return r.stdout;
}
async function childMain(data,saved,isCancelled){
 if(!grants.held(data,saved)||!supports('test',saved.selected.model))return {stage:'changed',clean:true};
 const plan={selected:saved.selected,workspace:saved.grant.workspace},env=cleanEnvironment(),label='mv-qa-'+saved.runId,root=p.join(data,'capability-qa-'+saved.runId);
 const appData=p.join(root,'state'),configPath=p.join(root,'organization.json'),herdrCfg=p.join(root,'herdr.toml');
 const clients=require('../client-auth.cjs'),ids=require('../project-identity.cjs');
 let started=false,clean=false,common,history,credential,b,sessionId,taskId,verifyStopped,terminalBinding;
 let stage='dependencies',coordinatorBlocked=false;
 try{
  clients.createPrivateWindowsDirectory(root);
  fs.mkdirSync(appData);
  fs.writeFileSync(configPath,JSON.stringify(grants.overlay({model:plan.selected.model,ceoModel:plan.selected.ceoModel,
   projectKey:grants.projectKey(saved.runId),workspacePath:plan.workspace.path})),{flag:'wx'});
  // Environment retained by the detached normal runner and scoped broker.
  // CODEX_HOME is neither reassigned nor written; normal native prompts remain.
  Object.assign(env,{HSO_DATA_DIR:appData,HSO_CONFIG:configPath,HERDR_SESSION:label});
  for(const k of Object.keys(process.env))if(!Object.hasOwn(env,k))delete process.env[k];
  Object.assign(process.env,env);
  const found=require('../setup/managed-opencode-rehearsal.cjs').resolveCoordinator(),
   installedHerdr=require('../setup/herdr-path.cjs').managedHerdrExecutable(env)||
    String(env.PATH||env.Path||'').split(p.delimiter).filter(p.isAbsolute).map(x=>p.join(x,'herdr.exe')).find(x=>{try{return fs.lstatSync(x).isFile()}catch{return false}});
  if(!found||!installedHerdr)return {stage,clean:true};
  const herdr=fs.realpathSync.native(installedHerdr);
  common=require('../common.cjs');
  if(!ids.samePath(common.DATA_DIR,appData)||!ids.samePath(common.CONFIG_PATH,configPath))return {stage:'changed',clean:true};
  run(found,['login','status'],plan.workspace.path,env,18000);
  const items=await require('../runtimes/opencode-discovery.cjs').listManagedOpenCodeModels();
  const item=items.find(x=>x.id===plan.selected.model);
  if(!item||binding.fingerprintCurrent('opencode',item)!==plan.selected.fingerprint)return {stage:'changed',clean:true};
  const inherited=env.PATH||env.Path||'';delete env.Path;
  env.PATH=p.dirname(found)+p.delimiter+inherited;
  fs.writeFileSync(herdrCfg,run(herdr,['--default-config'],root,env),{flag:'wx'});
  Object.assign(env,{HSO_HERDR_BIN:herdr,HERDR_CONFIG_PATH:herdrCfg});
  const status=()=>run(herdr,['--session',label,'status','server'],root,env);
  const herdrHelper=require('./managed-opencode-rehearsal.cjs');
  const socketFrom=text=>herdrHelper.ownerSocket(text,label)?.replace(/^socket:\s*/i,'');
  const first=status(),socket=socketFrom(first),owned=x=>!!socket&&socketFrom(x)===socket;
  if(!socket||!p.isAbsolute(socket)||!/status: not running/.test(first))return {stage:'changed',clean:true};
  verifyStopped=()=>herdrHelper.verifyOwnedShutdown(status,owned,()=>run(herdr,['--session',label,'server','stop'],root,env));
  if(isCancelled())return {stage:'timeout',clean:true};
  const child=spawn(herdr,['--session',label,'server'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
  started=true;let launchError=false;child.once('error',()=>launchError=true);child.unref();
  for(let i=0;i<18&&!launchError&&!isCancelled();i++){
   const x=status();if(!owned(x))throw Error('The isolated endpoint changed');
   if(/status: running/.test(x))break;
   await sleep(350);
  }
  const after=status();
  if(launchError||!owned(after)||!/status: running/.test(after)||isCancelled())throw Error('Cannot verify endpoint');
  terminalBinding=require('./capability-qa-terminal.cjs').publish({data,saved,binary:herdr,socket,pid:child.pid});
  env.HERDR_SOCKET_PATH=socket;
  Object.assign(process.env,env);
  history=require('../tasks/task-history.cjs');
  const enrollment=await clients.enroll(grants.projectKey(saved.runId),'submit');
  credential=enrollment.credential_file;b=clients.readCredential(credential);sessionId=b.id;
  const {entry,payload}=grants.ready({data,saved,appData,configPath,sessionId,pinnedEndpoint:socket});
  const request=await require('../manager.cjs').requestTask(payload,b,null,null,{capabilityQaReview:entry});
  taskId=request.task_id;stage='failed';
  const until=Math.min(Date.now()+215000,saved.expires-25000);
  while(Date.now()<until&&!isCancelled()){
   const state=common.readState(),session=state.sessions[sessionId],t=session?.tasks.find(x=>x.id===taskId);
   if(!t)break;
   coordinatorBlocked=progress.pending({session,task:t,operation:'test',runId:saved.runId,ownerId:saved.ownerId});
   if(settled.has(t.state)){
    if(completed.has(t.state)){
     const v2=require('../runtimes/opencode-v2-managed.cjs'),worker=state.sessions[sessionId]?.workers?.qa;
     if(worker){
      const raw=await v2.exportSession(worker,worker.opencodeSessionId);
      const result=require('../runtimes/opencode-v2-managed-qa.cjs').verifyReleased({store:v2.managedQaStore(worker),raw});
      if(result?.taskId===saved.runId)stage=result.outcome==='passed'?'proof':'fixed_failed';
     }
    }else if(t.state==='needs_attention'||/agent start failed|approval/i.test(t.error||'')){
     stage='blocked';
     // An initial agent_start failure cannot be resumed safely; leave time
     // for the owner to inspect the exact terminal before isolated cleanup.
     const inspectUntil=Math.min(Date.now()+45000,saved.expires-38000);
     while(Date.now()<inspectUntil&&!isCancelled())await sleep(350);
    }
    break;
   }
   await sleep(750);
  }
  if(coordinatorBlocked&&(stage==='failed'||stage==='timeout'))stage='coordinator_blocked';
  else if(isCancelled())stage='timeout';
 }catch{if(isCancelled())stage=coordinatorBlocked?'coordinator_blocked':'timeout';}
 finally{
  if(started){
   try{
    let cancelUnverified=false;
    try{
     if(taskId&&active.has(common.readState().sessions[sessionId]?.tasks.find(t=>t.id===taskId)?.state))await history.cancel(sessionId,taskId,b);
    }catch{cancelUnverified=true;}
    try{terminalBinding?.close();}finally{await verifyStopped();}
    if(cancelUnverified)throw Error('Isolated task cancellation was not verified');
    if(sessionId){
     const runner=()=>{const s=common.readState().sessions[sessionId];return !s||s.runnerPid===-1||common.runnerActive(s.runnerPid);};
     const until=Date.now()+10000;
     while(Date.now()<until&&runner())await sleep(250);
     if(runner())throw Error('Isolated task runner still live');
    }
    if(credential){
     if(!ids.samePath(credential,p.join(appData,'clients',sessionId+'.json'))||!fs.lstatSync(credential).isFile())throw Error('Enrollment ownership changed');
     fs.unlinkSync(credential);
    }
    clean=true;
   }catch{stage='cleanup';}
  }else clean=true;
 }
 return {stage,clean};
}
if(require.main===module&&process.argv.length===4&&process.argv[2]==='--dashboard-child'&&process.connected){
 let started=false,cancelled=false;
 process.on('disconnect',()=>cancelled=true);
 process.on('message',x=>{
  if(x?.cancel===VERSION){cancelled=true;return;}
  if(started||!x?.saved){cancelled=true;return;}
  started=true;
  childMain(process.argv[3],x.saved,()=>cancelled).then(report=>{
   process.exitCode=report.stage==='proof'&&report.clean?0:1;
   if(process.connected)process.send({...report,version:VERSION},()=>{if(process.connected)process.disconnect();});
  }).catch(()=>{process.exitCode=1;if(process.connected)process.disconnect();});
 });
}
module.exports={VERSION,supports,runDashboardProbe};
