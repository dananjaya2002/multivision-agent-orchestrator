'use strict';
const fs=require('node:fs'),p=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const workspace=require('./capability-test-workspace.cjs'),ids=require('../project-identity.cjs');
const {ROUTINE_SCOPE}=require('./compatibility-codex-binding.cjs');
const key='codex-probe',hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const valid=require('../runtimes/codex-direct-text.cjs').validModel;
const HASH=/^[a-f0-9]{64}$/,RUN=/^[a-f0-9]{10}$/,TOKEN=/^[a-f0-9]{24}$/;
const unavailable=()=>({status:'unavailable',code:'scoped_lane_unavailable'});
const proof=(op,sha)=>({status:'passed',code:op==='read'?'verified_native_read':'verified_native_delegation',proofSha256:sha});
const stage=(status,code)=>({status,code});
const only=(code,cleanup='retained')=>({stages:Object.fromEntries(['read','delegate','edit','test'].map(k=>[k,stage('blocked',code)])),cleanup});
const roles=Object.freeze([{role:'ceo',label:'Coordinator'},{role:'notetaker',label:'Read-only specialist'},
 {role:'engineer',label:'Synthetic Editor'},{role:'fixed-qa',label:'Fixed QA specialist'}]);
function supports(s){return process.platform==='win32'&&s?.runtime==='codex'&&valid(s.model)&&HASH.test(s.fingerprint||'');}
function team(s){return roles.map(role=>({...role,runtime:'codex',model:s.model}));}
const temp=()=>fs.realpathSync.native(os.tmpdir());
const rawRoot=token=>p.join(temp(),'mv-managed-ceo-'+token);
const canon=dir=>{const s=fs.lstatSync(dir,{bigint:true});return s.isDirectory()&&!s.isSymbolicLink()&&s.ino!==0n&&ids.samePath(dir,fs.realpathSync.native(dir))?
 {dev:String(s.dev),ino:String(s.ino)}:null;};
// Cleanup is furnished only by an isolated child that verified the exact
// endpoint stopped and the owned runner exited. Every deferred retry must
// independently re-check the original scratch identity and safe inventory.
function removeOwnedScratchAttempt(token,expected){
 let root;
 try{
  if(!TOKEN.test(token)||!expected)return 'scratch_owner_unverified';
  root=rawRoot(token);
  const exact=()=>{const x=canon(root);return x&&x.dev===expected.dev&&x.ino===expected.ino;};
  if(!ids.samePath(p.dirname(root),temp())||!exact())return 'scratch_owner_unverified';
  const allowed=new Set(['scope-receipt.json','batch-launch.json','organization.json','herdr.toml','state','mv-managed-codex-'+token,'batch-editor','batch-fixed-qa','batch-qa-arm.json','batch-qa-receipt.json']);
  const top=fs.readdirSync(root);if(top.some(name=>!allowed.has(name)))return 'scratch_owner_unverified';
  let count=0;
  const entries=dir=>fs.readdirSync(dir).every(name=>{
   if(++count>3000)return false;
   const file=p.join(dir,name),st=fs.lstatSync(file);
   if(st.isSymbolicLink()||!ids.samePath(fs.realpathSync.native(file),file))return false;
   return st.isDirectory()?entries(file):st.isFile()&&st.nlink===1;
  });
  if(!entries(root)||!exact())return 'scratch_owner_unverified';
 }catch{return 'scratch_owner_unverified';}
 try{
  fs.rmSync(root,{recursive:true,force:false,maxRetries:0});
  try{fs.lstatSync(root);}catch(error){if(error?.code==='ENOENT')return 'verified';}
  return 'scratch_removal_failed';
 }catch(error){
  return process.platform==='win32'&&['EBUSY','EPERM','ENOTEMPTY'].includes(error?.code)?'scratch_windows_busy':'scratch_removal_failed';
 }
}
function removeOwnedScratch(token,expected){return removeOwnedScratchAttempt(token,expected)==='verified';}
async function retryOwnedScratch(token,expected,{attempt=removeOwnedScratchAttempt,delay=sleep}={}){
 for(const ms of [0,150,400,900]){
  if(ms)await delay(ms);
  const reason=attempt(token,expected);
  if(reason!=='scratch_windows_busy')return {removed:reason==='verified',reason};
 }
 return {removed:false,reason:'scratch_windows_busy'};
}
// Only the exact isolated endpoint receives a stop request, once. The status
// CLI may fail transiently while the Windows process and socket are released.
async function verifyBatchShutdown(status,owns,requestStop,{processExited,workSettled=()=>true,delay=sleep}={}){
 const failure=code=>Object.assign(Error('Isolated diagnostic shutdown could not be verified.'),{code});
 if(!workSettled())throw failure('native_work_exit_unverified');
 const read=()=>{let view;try{view=status();}catch{return null;}
  if(!owns(view))throw failure('native_shutdown_unverified');
  if(/status: not running/.test(view))return 'stopped';
  if(/status: running/.test(view))return 'running';
  throw failure('native_shutdown_unverified');
 };
 let current;
 for(const ms of [0,150,400]){if(ms)await delay(ms);current=read();if(current)break;}
 if(!current)throw failure('native_shutdown_unverified');
 if(!workSettled())throw failure('native_work_exit_unverified');
 if(current==='running')try{requestStop();}catch{}
 let seenStopped=false;
 for(const ms of [0,200,400,750,1200,2000,2700]){
  if(ms)await delay(ms);
  const state=read();if(state==='stopped'){seenStopped=true;if(processExited()===true)return;}
 }
 throw failure(seenStopped?'native_server_exit_unverified':'native_shutdown_unverified');
}
function scrubEnv(){
 return Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(?:HSO_|HERDR_|GIT_|CODEX_THREAD_ID$|OPENAI_|ANTHROPIC_|OPENCODE_)|(?:_API_KEY|_TOKEN|_SECRET|PASSWORD)$/i.test(k)));
}
function available(exe,args,cwd,env,timeout=9000){
 const r=spawnSync(exe,args,{cwd,env,timeout,maxBuffer:256*1024,windowsHide:true,encoding:'utf8'});
 if(r.error||r.status!==0)throw Error('Native requirement unavailable');
 return r.stdout;
}
function confirmsChatGpt(result){
 return result?.status===0&&!result.error&&[result.stdout,result.stderr].some(value=>typeof value==='string'&&value.length<65536&&
  value.split(/\r?\n/).some(line=>line.trim()==='Logged in using ChatGPT'));
}
function actualFixture(data,ownerId,fixture){
 const s=workspace.status({data,ownerId});
 return s.approved===true&&s.mode==='fixture'&&['ready','edited'].includes(s.state)&&
  s.revision===fixture.revision&&ids.samePath(s.workspacePath,fixture.path);
}
const READ_DELEGATE_BUDGET_MS=300000,BATCH_BUDGET_MS=650000;
function scores(proofValues,task,fixtureOk,timedOut=false){
 const block=task?.ceoStatus==='blocked'||task?.delegations?.notetaker==='blocked';
 const absent=()=>stage(block||timedOut?'blocked':'failed',block?'native_owner_action':timedOut?'generation_blocked':'native_proof_missing');
 if(!fixtureOk)return only('fixture_unverified','verified').stages;
 const match=op=>HASH.test(proofValues?.[op]||'')?proof(op,proofValues[op]):absent();
 return {read:match('read'),delegate:match('delegate'),edit:unavailable(),test:unavailable()};
}
async function childMain(input,cancelled,notify=()=>{}){
 const {token,selection,data,fixture,ownerId}=input;
 if(!TOKEN.test(token||'')||!supports(selection)||!actualFixture(data,ownerId,fixture))return only('fixture_unverified','verified');
 const env=scrubEnv(),root=rawRoot(token),project=p.join(root,'mv-managed-codex-'+token),state=p.join(root,'state');
 const configPath=p.join(root,'organization.json'),herdrCfg=p.join(root,'herdr.toml'),scope=p.join(root,'batch-launch.json');
 const label='mv-codex-batch-'+token;
 let rootIdentity=null,server,started=false,verified=false,common,history,sessionId,taskId,b,last,teamState,
  result=only('runtime_unverified','verified').stages;
 let status,endpoint,nativeWork,cleanupReason='native_shutdown_unverified';
 const extraOwned=[];
 try{
  // Preflight loads common.cjs synchronously. Select the private child
  // state/config before resolving Codex so no live organization is opened.
  process.env.HSO_DATA_DIR=state;process.env.HSO_CONFIG=configPath;
  const codex=require('../runtimes/codex-cli.cjs').codexExecutable(),
   located=require('./herdr-path.cjs').managedHerdrExecutable(env)||String(env.PATH||env.Path||'').split(p.delimiter).filter(p.isAbsolute)
    .map(dir=>p.join(dir,'herdr.exe')).find(x=>{try{return fs.lstatSync(x).isFile();}catch{return false;}});
  if(!codex||!located)return only('runtime_unverified','verified');
  const herdr=fs.realpathSync.native(located);
  require('../private-windows-storage.cjs').createPrivateWindowsDirectory(root);
  rootIdentity=canon(root);if(!rootIdentity)throw Error('Private batch identity missing');
  fs.mkdirSync(project);fs.mkdirSync(state);
  const login=spawnSync(codex,['login','status'],{cwd:project,env,timeout:16000,maxBuffer:256*1024,windowsHide:true,encoding:'utf8'});
  if(!confirmsChatGpt(login)||cancelled())return {...only('runtime_unverified','verified'),rootIdentity};
  const marker='MV-'+crypto.randomBytes(12).toString('hex').toUpperCase(),bytes=marker+'\n',fixtureHash=hash(bytes);
  const nonce=crypto.randomBytes(16).toString('hex'),secret=crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(p.join(project,'probe.txt'),bytes,{flag:'wx'});
  fs.writeFileSync(herdrCfg,available(herdr,['--default-config'],root,env),{flag:'wx'});
  const config={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,agentStartupTimeoutMs:60000,
   autoStartHerdrServer:false,projects:[{key,path:project}],agents:[
    {role:'ceo',harness:'codex',model:selection.model,effort:'low',instructions:'ceo.md',permissionProfile:'ceo',appsEnabled:false,
     ceoBrokerMcp:true,ceoBrokerRoutineApprovals:true,mcpSelectionOnly:true,mcpServers:{}},
    {role:'notetaker',harness:'codex',model:selection.model,effort:'low',instructions:'notetaker.md',permissionProfile:'note-taker',
     appsEnabled:false,mcpSelectionOnly:true,mcpServers:{}}]};
  const encoded=JSON.stringify(config);fs.writeFileSync(configPath,encoded,{flag:'wx'});
  const inherited=env.PATH||env.Path||'';delete env.Path;
  Object.assign(env,{PATH:p.dirname(codex)+p.delimiter+inherited,HSO_HERDR_BIN:herdr,HERDR_SESSION:label,HERDR_CONFIG_PATH:herdrCfg,HSO_CONFIG:configPath,HSO_DATA_DIR:state});
  status=()=>available(herdr,['--session',label,'status','server'],root,env);
  const own=require('./managed-opencode-rehearsal.cjs'),sock=x=>own.ownerSocket(x,label)?.replace(/^socket:\s*/i,'');
  const initial=status();endpoint=sock(initial);
  if(!endpoint||!p.isAbsolute(endpoint)||!/status: not running/.test(initial)||cancelled())throw Error('Endpoint was not fresh');
  server=spawn(herdr,['--session',label,'server'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
  started=true;let failed=false;server.once('error',()=>failed=true);server.unref();
  let ready=false;
  for(let i=0;i<20&&!failed&&!cancelled();i++){
   const x=status();if(sock(x)!==endpoint)throw Error('Isolated endpoint changed');
   if(/status: running/.test(x)){ready=true;break;}
   await sleep(300);
  }
  if(!ready||failed||cancelled())throw Error('Isolated endpoint not ready');
  notify({kind:'live',value:{binary:herdr,socket:endpoint,pid:server.pid,session:label}});
  for(const k of Object.keys(process.env))if(!Object.hasOwn(env,k))delete process.env[k];
  Object.assign(process.env,env,{HERDR_SOCKET_PATH:endpoint,HSO_COMPAT_BATCH_TICKET:scope,HSO_COMPAT_BATCH_SECRET:secret});
  common=require('../common.cjs');history=require('../tasks/task-history.cjs');
  if(!ids.samePath(common.DATA_DIR,state)||!ids.samePath(common.CONFIG_PATH,configPath)||common.localOwnerId()!==ownerId)throw Error('Batch owner changed');
  const auth=require('../client-auth.cjs'),created=await auth.enroll(key,'submit');
  b=auth.readCredential(created.credential_file);sessionId=b.id;
  fs.writeFileSync(scope,JSON.stringify({schema:1,routineScope:ROUTINE_SCOPE,ownerId,sessionId,model:selection.model,secretHash:hash(secret),configHash:hash(encoded),
   fixtureHash,nonce}),{flag:'wx'});
  const payload={project_key:key,allow_file_edits:false,task_scope:{implementation:false,testing:false,required_roles:['notetaker']},
   goal:'Run one synthetic managed read and collect its result. Use only the scoped broker: list_workers, request_worker notetaker, delegate_worker notetaker a single task. Tell it to call exactly mvread read_fixture with no arguments. If Code Mode needs a wrapper, pass along this exact optional form: text(await tools.mcp__mvread__read_fixture({})); If tool discovery is necessary, use only const t = ALL_TOOLS.find(x => x.name === "mcp__mvread__read_fixture"); text(t ? t.name : "not found"); Skip discovery if available. Ask it to report the exact marker received once (prefer a standalone MARKER: line) plus its required assignment footer. Wait for that exact report and read it. Only if the exact report says the read completed with the real marker, release the worker and confirm its exit, then include that MARKER: line in your final answer. If missing, unsuccessful or blocked, report the blocker and do NOT request release or retry. Do not guess. No edits, shell, retries, other agents, or other tools.'};
  if(cancelled())throw Error('Cancelled before dispatch');
  notify({kind:'phase',value:'read_delegate'});
  const request=await require('../manager.cjs').requestTask(auth.authorize(b,'multivision',payload),b);
  taskId=request.task_id;
  const cutoff=Date.now()+READ_DELEGATE_BUDGET_MS;
  while(Date.now()<cutoff&&!cancelled()){
   teamState=common.readState().sessions[sessionId];last=teamState?.tasks.find(t=>t.id===taskId);
   if(!last)break;
   if(['reported','completed','incomplete','needs_attention','failed','cancelled'].includes(last.state))break;
   await sleep(850);
  }
  const handle=()=>{try{
   return require('../evidence/managed-codex-proof.cjs').verifyNative(teamState,last,marker,env.CODEX_HOME||p.join(os.homedir(),'.codex'),
    {directory:project,statePath:p.join(state,'state.json'),nonce,expectedHash:fixtureHash,selectedModel:selection.model});
  }catch{return null;}};
  let evidence;
  if(!cancelled()&&teamState&&last){
   const until=Date.now()+6000;
   do{evidence=handle();if(evidence?.partial?.delegate||last.ceoStatus==='blocked'||cancelled())break;await sleep(500);}while(Date.now()<until);
  }
  const fixtureCurrent=()=>actualFixture(data,ownerId,fixture)&&fs.readdirSync(project).join(',')==='probe.txt'&&
   fs.readFileSync(p.join(project,'probe.txt'),'utf8')===bytes;
  const pending=last&&['queued','starting','running','awaiting_report'].includes(last.state);
  result=scores(cancelled()?null:evidence?.partial,last,fixtureCurrent(),!!pending&&Date.now()>=cutoff);
  // The original coordinator workspace remains the group. Previous reader
  // exit, idle owned coordinator and no competing agent are independently
  // checked before later native stages in separate sibling folders.
  for(const op of ['edit','test'])result[op]=stage('blocked',last?.ceoStatus==='blocked'||last?.delegations?.notetaker==='blocked'?'native_owner_action':'generation_blocked');
  const settledStates=['reported','completed','incomplete','needs_attention','failed'];
  if(!cancelled()&&last&&settledStates.includes(last.state)&&!last.cancelRequestedAt&&teamState?.workers?.notetaker?.phase==='ready'&&
     !result.delegate?.proofSha256){
   // A failed task never qualifies for completed-report broker release. Once
   // settled, retire only its exact initialized idle worker for cleanup.
   // This cannot create a completed assignment receipt or mark Read as passed.
   const until=Date.now()+14000;
   do{
    if(cancelled()||!fixtureCurrent()||sock(status())!==endpoint)break;
    const c=common.readState().sessions[sessionId],r=c?.workers?.notetaker,t=c?.tasks.find(x=>x.id===taskId);
    if(!r||r.phase==='exited'){teamState=c;break;}
    if(c.ownerId!==ownerId||t?.id!==taskId||!settledStates.includes(t.state)||t.cancelRequestedAt||
       !r.initialized||!['ready','exiting'].includes(r.phase))break;
    const live=(await common.herdr(['agent','list'],{timeoutMs:3000})).result?.agents,
     workspaces=(await common.herdr(['workspace','list'],{timeoutMs:3000})).result?.workspaces;
    const match=live?.filter(a=>a.name===r.name||a.pane_id===r.paneId);
    if(!Array.isArray(match)||match.length>1||r.phase==='ready'&&(match.length!==1||
      !['idle','done'].includes(match[0].agent_status)||match[0].interactive_ready!==true))break;
    await require('../runner.cjs').tryRetire(sessionId,'notetaker',c,live,workspaces);
    teamState=common.readState().sessions[sessionId];
    if(teamState?.workers?.notetaker?.phase==='exited')break;
    await sleep(450);
   }while(Date.now()<until);
  }
  const head=teamState?.ceo,reader=teamState?.workers?.notetaker;
  if(!cancelled()&&fixtureCurrent()&&head&&['reported','completed','incomplete','needs_attention','failed'].includes(last?.state)&&
     (!reader||reader.phase==='exited'&&Number.isSafeInteger(reader.exitShellPid)&&reader.exitShellPid>0)){
   const work=nativeWork=require('./compatibility-codex-native-work.cjs').create({
    base:root,batchId:input.batchId,ownerId,selection,coordinator:head,routineScope:ROUTINE_SCOPE,owned:extraOwned,fixtureCurrent,cancelled,
    home:env.CODEX_HOME||p.join(os.homedir(),'.codex'),h:(args,opts)=>common.herdr(args,opts),
    verifyEndpoint:()=>{
     if(!server?.pid||server.exitCode!==null||!ids.samePath(common.DATA_DIR,state))return false;
     const current=JSON.parse(available(herdr,['--session',label,'status','server','--json'],root,env,2200));
     return current.status==='running'&&current.running===true&&current.compatible===true&&current.endpoint_compatible===true&&
      current.restart_needed!==true&&ids.samePath(current.socket,endpoint);
    }
   });
   notify({kind:'phase',value:'edit'});result.edit=await work.run('edit');
   if(!cancelled()&&fixtureCurrent()){notify({kind:'phase',value:'test'});result.test=await work.run('test');}
  }
 }catch{
  // Retain positive receipts already obtained for independent stages.
  if(last&&!result.read?.proofSha256)result.read=stage('blocked','native_proof_missing');
 }
 finally{
  notify({kind:'live',value:null});notify({kind:'phase',value:'cleanup'});
  if(!started)verified=true;
  else try{
   const own=require('./managed-opencode-rehearsal.cjs'),owned=x=>own.ownerSocket(x,label)?.replace(/^socket:\s*/i,'')===endpoint;
   if(nativeWork?.requiresCleanupReview()) {
    cleanupReason='native_work_exit_unverified';throw Error('Isolated native work may still be running');
   }
   // Check the exact endpoint before both listing and shutdown. No stop is
   // issued if another service or an unknown pane is observed.
   if(taskId&&['queued','starting','running','awaiting_report'].includes(common.readState().sessions[sessionId]?.tasks.find(t=>t.id===taskId)?.state))
    await history.cancel(sessionId,taskId,b);
   const current=status();if(!owned(current))throw Error('Endpoint ownership not verified');
   if(/status: running/.test(current)){
    const c=common?.readState().sessions[sessionId],list=JSON.parse(available(env.HSO_HERDR_BIN,['--session',label,'agent','list'],root,env));
    const agents=list.result?.agents??list.agents;
    if(!Array.isArray(agents)||agents.some(a=>![c?.ceo,...Object.values(c?.workers||{}),...extraOwned].some(r=>r?.name===a.name&&
      r.paneId===a.pane_id&&r.workspaceId===a.workspace_id&&(!r.terminalId||r.terminalId===a.terminal_id))))throw Error('Unexpected agent in isolated test endpoint');
   }
   await verifyBatchShutdown(status,owned,()=>available(env.HSO_HERDR_BIN,['--session',label,'server','stop'],root,env),
    {workSettled:()=>!nativeWork?.requiresCleanupReview(),processExited:()=>!!server&&(Number.isInteger(server.exitCode)||typeof server.signalCode==='string')});
   cleanupReason='native_runner_exit_unverified';
   if(sessionId&&common){
    const active=()=>{const s=common.readState().sessions[sessionId];return s&&(s.runnerPid===-1||common.runnerActive(s.runnerPid));};
    const until=Date.now()+8000;while(Date.now()<until&&active())await sleep(250);
    if(active())throw Error('Owned task runner did not exit');
   }
   verified=true;
  }catch(error){if(['native_server_exit_unverified','native_work_exit_unverified'].includes(error?.code))cleanupReason=error.code;verified=false;}
 }
 return {stages:result,cleanup:verified?'verified':'retained',rootIdentity,...(verified?{}:{cleanupReason})};
}
function run({data,selection,fixture,batchId,ownerId,timeoutMs=BATCH_BUDGET_MS,spawnProcess=spawn,publishLive=()=>{},reportPhase=()=>{}}={}){
 if(!supports(selection)||!RUN.test(batchId||'')||!actualFixture(data,ownerId,fixture))return Promise.resolve(only('fixture_unverified','verified'));
 return new Promise(resolve=>{
  const token=crypto.randomBytes(12).toString('hex');
  let child,reply,invalid=false,expired=false,finished=false,timer,backup;
  const finish=result=>{if(finished)return;finished=true;publishLive(null);clearTimeout(timer);clearTimeout(backup);resolve(result);};
  try{child=spawnProcess(process.execPath,[__filename,'--batch-child'],{env:{...process.env},windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});}
  catch{return finish(only('runtime_unverified','verified'));}
  child.on('error',()=>finish(only('cleanup_unverified')));
  child.on('message',message=>{
   if(message?.token===token&&message.kind==='live'){
    if(!reply&&!finished&&!expired&&(message.value===null||message.value?.session==='mv-codex-batch-'+token))publishLive(message.value);return;
   }
   if(message?.token===token&&message.kind==='phase'){if(!reply&&!finished&&!expired)reportPhase(message.value);return;}
   if(reply||message?.token!==token||!(message.cleanup==='verified'||message.cleanup==='retained')||!message.stages){invalid=true;return;}
   reply=message;
  });
  child.on('close',code=>{
   if(invalid||!reply||code!==0)return finish(only('cleanup_unverified'));
   const {cleanup,cleanupReason,rootIdentity}=reply,stages=expired?only('generation_blocked').stages:reply.stages;
   return finish({stages,cleanup,cleanupReason,...(cleanup==='verified'&&rootIdentity?{removeOwnedScratch:()=>retryOwnedScratch(token,rootIdentity)}:{})});
  });
  timer=setTimeout(()=>{expired=true;publishLive(null);if(child.connected)try{child.send({cancel:true});}catch{}backup=setTimeout(()=>finish(only('cleanup_unverified')),25000);},timeoutMs);
  try{child.send({input:{data,selection,fixture,batchId,ownerId,token}});}catch{finish(only('cleanup_unverified'));}
 });
}
if(require.main===module){
 if(process.argv.length!==3||process.argv[2]!=='--batch-child'||!process.connected)process.exitCode=2;
 else{
  let started=false,cancelled=false;
  process.on('disconnect',()=>cancelled=true);
  process.on('message',x=>{
   if(x?.cancel||started){cancelled=true;return;}
   started=true;
   childMain(x.input,()=>cancelled,message=>{if(process.connected)process.send({...message,token:x.input?.token});}).catch(()=>only('cleanup_unverified')).then(out=>{
    if(process.connected)process.send({...out,token:x.input?.token},()=>{if(process.connected)process.disconnect();});
   });
  });
 }
}
module.exports={supports,team,run,scores,READ_DELEGATE_BUDGET_MS,BATCH_BUDGET_MS,removeOwnedScratch,retryOwnedScratch,verifyBatchShutdown,confirmsChatGpt};