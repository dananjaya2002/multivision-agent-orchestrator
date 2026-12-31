'use strict';
// Local one-shot rehearsal. Explicit isolated Codex login, no existing project
// files, no normal-state writes or broad tool approvals.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const source=p.resolve(__dirname,'../..'),profiles=require('./managed-codex-profile.cjs');
const {validModel}=require('../runtimes/codex-direct-text.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const env={...process.env};
for(const key of Object.keys(env))if(/^(HERDR_|HSO_|CODEX_THREAD_ID$|OPENAI_API_KEY$|OPENAI_BASE_URL$|CODEX_API_BASE_URL$)/i.test(key))delete env[key];
delete env.CODEX_HOME;
const exe=String(env.PATH||env.Path||'').split(p.delimiter).filter(Boolean).map(d=>p.resolve(d,'herdr.exe')).find(x=>{try{return fs.statSync(x).isFile()}catch{return false}});
const codex=String(env.PATH||env.Path||'').split(p.delimiter).filter(Boolean).map(d=>p.resolve(d,'codex.exe')).find(x=>{try{return fs.statSync(x).isFile()}catch{return false}});
const privateDir=require('../private-windows-storage.cjs').createPrivateWindowsDirectory;
const equal=(a,b)=>a.toLowerCase()===b.toLowerCase();
function command(args,cwd,settings=env){const r=spawnSync(exe,args,{cwd,env:settings,encoding:'utf8',windowsHide:true,timeout:9000,maxBuffer:256*1024});return {status:r.status,output:r.stdout||''};}
const {verifyNative}=require('../evidence/managed-codex-proof.cjs');
async function main(data,model,isCancelled=()=>false){
 if(process.platform!=='win32'||!exe||!codex||!validModel(model))throw Error('Reviewed runtime unavailable');
 const profile=profiles.readProfile(data);
 if(!profile)throw Error('Reviewed isolated test profile not available');
 const lease=profiles.acquireRun(data,profile);
 let serverSpawned=false,cleanupVerified=false;
 try{
 if(isCancelled())return {passed:false,stage:'cancelled'};
 const home=profile.home;
 env.CODEX_HOME=home;
 const login=spawnSync(codex,['login','status'],{cwd:home,env,encoding:'utf8',windowsHide:true,timeout:20000});
 if(login.status!==0)return {passed:false,stage:'login'};

 const root=p.join(fs.realpathSync.native(os.tmpdir()),'mv-managed-ceo-'+crypto.randomBytes(12).toString('hex'));
 privateDir(root);
 const project=p.join(root,'mv-managed-codex-'+crypto.randomBytes(12).toString('hex')),state=p.join(root,'state'),config=p.join(root,'organization.json'),conf=p.join(root,'herdr.toml'),session='mv-codex-check-'+crypto.randomBytes(5).toString('hex');
 fs.mkdirSync(project);fs.mkdirSync(state);
 const marker='MV-'+crypto.randomBytes(12).toString('hex').toUpperCase(),probe=p.join(project,'probe.txt'),bytes=marker+'\n',hash=sha(bytes),nonce=crypto.randomBytes(16).toString('hex'),statePath=p.join(state,'state.json');
 fs.writeFileSync(probe,bytes,{flag:'wx'});
 const fixed=require.resolve('./managed-codex-fixture.cjs');
 const toml=['model_provider = "openai"','sandbox_mode = "read-only"','approval_policy = "never"','web_search = "disabled"','project_doc_max_bytes = 0','check_for_update_on_startup = false','[features]','shell_tool = false','unified_exec = false','shell_snapshot = false','hooks = false','apps = false','plugins = false','image_generation = false','memories = false','multi_agent_v2 = false','[mcp_servers.mvread]','command = '+JSON.stringify(process.execPath),'args = '+JSON.stringify([fixed,project,hash,statePath,nonce]),'enabled = true','required = true','enabled_tools = ["read_fixture"]','[mcp_servers.mvread.tools.read_fixture]','approval_mode = "approve"',''].join('\n');
 // Only the freshly created test home, never the normal ~/.codex config.
 profiles.applyConfig(data,profile,toml,root,lease);
 const defaults=command(['--default-config'],root);
 if(defaults.status!==0||!defaults.output.trim())throw Error('Herdr default config unavailable');
 fs.writeFileSync(conf,defaults.output,{flag:'wx'});
 const cfg=JSON.parse(fs.readFileSync(p.join(source,'examples','organization.example.json'),'utf8'));
 cfg.projects=[{key:'codex-probe',path:project}];cfg.useModelOverrides=true;cfg.maxActiveSpecialists=2;cfg.agentStartupTimeoutMs=60000;
 cfg.agents=[{role:'ceo',harness:'codex',model,effort:'low',instructions:'ceo.md',permissionProfile:'ceo',appsEnabled:false,ceoBrokerMcp:true,ceoBrokerRoutineApprovals:true,mcpSelectionOnly:true,mcpServers:{}},
 {role:'notetaker',harness:'codex',model,effort:'low',instructions:'notetaker.md',permissionProfile:'note-taker',appsEnabled:false,mcpSelectionOnly:true,mcpServers:{mvread:true}}];
 fs.writeFileSync(config,JSON.stringify(cfg,null,2),{flag:'wx'});
 Object.assign(env,{HSO_HERDR_BIN:exe,HERDR_SESSION:session,HERDR_CONFIG_PATH:conf,HSO_CONFIG:config,HSO_DATA_DIR:state});
 const owned=s=>s.replaceAll('/','\\').includes('\\sessions\\'+session+'\\herdr.sock');
 const status=()=>command(['--session',session,'status','server'],root).output;
 const before=status();if(!owned(before)||!/status: not running/.test(before))throw Error('Separate endpoint not fresh');
 if(isCancelled())return {passed:false,stage:'cancelled'};
 const server=spawn(exe,['--session',session,'server'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
 serverSpawned=true;
 let error=false;server.once('error',()=>error=true);server.unref();
 let proof={passed:false,stage:'startup'},taskId,callerId,taskBinding,history,common;
 try{
  for(let i=0;i<18&&!error&&!isCancelled();i++){await sleep(350);if(/status: running/.test(status()))break;}
  if(isCancelled())return {passed:false,stage:'cancelled'};
  const online=status();if(!owned(online)||!/status: running/.test(online))throw Error('Separate Herdr did not start');
  for(const k of Object.keys(process.env))if(/^(HERDR_|HSO_)/i.test(k))delete process.env[k];
  Object.assign(process.env,env);
  const clients=require('../client-auth.cjs'),manager=require('../manager.cjs');common=require('../common.cjs');history=require('../tasks/task-history.cjs');
  const {credential_file}=await clients.enroll('codex-probe','submit');
  const binding=clients.readCredential(credential_file);
  const payload={project_key:'codex-probe',goal:'Disposable read-only compatibility rehearsal. Use only scoped broker MCP to request notetaker, delegate exactly one assignment: do not list or inspect project files or run any shell command; directly call the mvread read_fixture tool once with no arguments, include its exact result as a standalone MARKER: line and the required assignment footer. Collect the actual worker report, release the owned worker and verify release receipt before final answer. Copy the worker marker into your final answer; do not guess the marker. No shell, files edits, other agents, retry, or other tools.',
   allow_file_edits:false,task_scope:{implementation:false,testing:false,required_roles:['notetaker']}};
  if(isCancelled())return {passed:false,stage:'cancelled'};
  const args=clients.authorize(binding,'multivision',payload);callerId=args.session_id;taskBinding=binding;
  const request=await manager.requestTask(args,binding);
  taskId=request.task_id;console.log('Isolated managed Codex rehearsal '+taskId);
  let last='',result,team;
  const deadline=Date.now()+200000;
  while(Date.now()<deadline&&!isCancelled()){
   const sessions=Object.values(common.readState().sessions);team=sessions.find(s=>s.tasks?.some(t=>t.id===taskId));result=team?.tasks.find(t=>t.id===taskId);
   if(!result)throw Error('Missing exact task');
   const current=result.state+' / '+(result.assignmentResults?.notetaker?.outcome||result.delegations?.notetaker||'waiting');
   if(current!==last){console.log(current);last=current;}
   if(['reported','completed','incomplete','needs_attention','failed','cancelled'].includes(result.state))break;
   await sleep(1100);
  }
  if(!isCancelled()&&result&&['reported','completed'].includes(result.state)){
   // The native transcript may still be flushing when the task settles.
   // Re-read the same owned task evidence only; never resend a model turn.
   const until=Date.now()+10000;
   do{
    try{proof=verifyNative(team,result,marker,home,{directory:project,statePath,nonce,expectedHash:hash});}catch{proof={passed:false,stage:'native-transcript'};}
    if(proof.passed||isCancelled())break;
    await sleep(500);
   }while(Date.now()<until);
  }else proof={passed:false,stage:result?.state||'timeout',startupFailure:/agent start failed/.test(result?.error||'')};
  if(isCancelled())proof={passed:false,stage:'cancelled'};
  if(fs.readdirSync(project).join(',')!=='probe.txt'||fs.readFileSync(probe,'utf8')!==bytes)proof={passed:false,stage:'fixture-changed'};
 }finally{
  // Only this synthetic task may be canceled. Mark the exact task first to
  // prevent any new delegation, then stop the uniquely owned test endpoint.
  if(taskId&&common){
   const task=common.readState().sessions[callerId]?.tasks.find(t=>t.id===taskId);
   if(task&&['queued','starting','running','awaiting_report'].includes(task.state))
    await history.cancel(callerId,taskId,taskBinding);
  }
  const current=status();if(!owned(current))throw Error('Separate endpoint ownership changed');
  if(/status: running/.test(current)){command(['--session',session,'server','stop'],root);await require('./ceo-rehearsal.cjs').waitForOwnedStop(status,owned);}
  else if(!/status: not running/.test(current))throw Error('Separate endpoint stop not verified');
  if(taskId&&common){
   // The named endpoint is gone; wait for the exact detached runner to
   // settle. A timed-out runner retains the isolated profile lease.
   const until=Date.now()+10000;
   while(Date.now()<until){
    const s=common.readState().sessions[callerId];
    if(s&&s.runnerPid!==-1&&(!s.runnerPid||!common.runnerActive(s.runnerPid)))break;
    await sleep(300);
   }
   const s=common.readState().sessions[callerId];
   if(!s||s.runnerPid===-1||s.runnerPid&&common.runnerActive(s.runnerPid))throw Error('Isolated runner cleanup not verified');
  }
  cleanupVerified=true;
 }
 return proof;
 }finally{if(!serverSpawned||cleanupVerified)lease.release();}
}

const VERSION='managed-codex-read-delegate-v6';
function runDashboardProbe({model,data,timeoutMs=270000,spawnProcess=spawn}={}){
 const fail=reason=>({result:'failed',reason});
 if(process.platform!=='win32'||!validModel(model)||!data||!profiles.readProfile(data))return Promise.resolve(fail('Prepare and sign in to the separate Codex compatibility profile first.'));
 return new Promise(resolve=>{
  let child,finished=false,expired=false,proof=null,duplicate=false,timer,backup;
  const done=value=>{if(finished)return;finished=true;clearTimeout(timer);clearTimeout(backup);resolve(value);};
  try{child=spawnProcess(process.execPath,[__filename,'--dashboard-child',data,model],{env:{...process.env},windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});}
  catch{return done(fail('The separate Codex diagnostic could not start.'));}
  timer=setTimeout(()=>{expired=true;try{if(child.connected)child.send({cancel:true});}catch{}backup=setTimeout(()=>done(fail('The separate Codex diagnostic did not finish.')),30000);},timeoutMs);
  child.on('error',()=>done(fail('The separate Codex diagnostic could not start.')));
  child.on('message',value=>{
   if(proof!==null||!value||Object.keys(value).sort().join(',')!=='passed,stage'||typeof value.passed!=='boolean'||typeof value.stage!=='string'){duplicate=true;return;} proof=value;
  });
  child.on('close',code=>done(!expired&&!duplicate&&code===0&&proof?.passed===true&&proof.stage==='native-evidence'?
   {result:'passed',reason:'The selected Codex coordinator delegated the synthetic read, collected the real native report and verified the worker exit.'}:
   fail(expired?'The separate Codex diagnostic timed out.':proof?.stage==='login'?'Sign in to the separate Codex compatibility profile.':'The separate Codex rehearsal did not return a complete native handoff and release receipt.')));
 });
}
if(require.main===module){
 let cancelled=false;
 process.on('message',x=>{if(x?.cancel===true)cancelled=true;});
 process.on('disconnect',()=>{cancelled=true;});
 const send=proof=>{process.exitCode=proof.passed?0:1;if(process.connected)process.send({passed:proof.passed===true,stage:proof.stage},()=>process.disconnect());};
 if(process.argv.length!==5||process.argv[2]!=='--dashboard-child'||!process.connected)process.exitCode=2;
 else main(process.argv[3],process.argv[4],()=>cancelled).then(send).catch(()=>send({passed:false,stage:'error'}));
}
module.exports={VERSION,runDashboardProbe};
