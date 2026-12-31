'use strict';
// Windows-only local compatibility rehearsal. No global configuration writes.
const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const source=p.resolve(__dirname,'../..');
function herdrCommand(exe,env,cwd,args){
 const r=spawnSync(exe,args,{cwd,env,encoding:'utf8',windowsHide:true,timeout:8500,maxBuffer:256*1024});
 if(r.error)throw Object.assign(Error('Herdr command could not finish.'),{code:r.error.code});
 return {status:r.status,output:r.stdout||''};
}
function cleanEnvironment(){
 const env={...process.env};
 for(const k of Object.keys(env))if(/^(?:HERDR_|HSO_)/i.test(k))delete env[k];
 return env;
}
const usage='Usage on Windows: multivision ceo-rehearsal --run';
const MODEL='localtrial/qwen3-instruct-4b', operation='multivision-ceo-compatibility-v1';
const FINAL=new Set(['completed','reported','needs_review','incomplete','needs_attention','failed','cancelled']);
const SUCCESS='The isolated OpenCode CEO delegated a task and verified the specialist’s actual native report.';
const FAILURE='The isolated CEO rehearsal did not complete with verified native delegation and report evidence.';
const TIMEOUT='The isolated CEO rehearsal did not finish in time; no compatibility was verified.';
const STARTUP='Herdr could not start the isolated OpenCode CEO. No delegation was attempted.';
const failureReasons=Object.freeze({
 herdr_start:STARTUP,
 cleanup:'Delegation ended, but shutdown of the separate Herdr server was not verified.',
 native_evidence:'The separate task did not contain a complete native CEO and specialist report.',
 fixture_changed:'The disposable rehearsal project changed unexpectedly.',
 cancelled:TIMEOUT
});
const IPC_MISSING='The isolated rehearsal closed without returning its verified result.';
const IPC_INVALID='The isolated rehearsal returned an invalid or duplicate result.';
const IPC_EXIT='The isolated rehearsal returned evidence but its child process did not exit cleanly.';
const failed=(reason=FAILURE)=>({result:'failed',reason});
const rehearsalError=(kind,message=failureReasons[kind])=>Object.assign(Error(message),{rehearsalFailure:kind});
function runDashboardProbe({platform=process.platform,spawnProcess=spawn,timeoutMs=220000}={}){
 if(platform!=='win32')return Promise.resolve(failed('The isolated OpenCode CEO rehearsal requires Windows.'));
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300000)return Promise.resolve(failed());
 return new Promise(resolve=>{
  let child;
  try{child=spawnProcess(process.execPath,[__filename,'--dashboard-child'],
    {env:cleanEnvironment(),windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});}
  catch{return resolve(failed());}
  let report=null,invalid=false,expired=false,done=false,backup;
  const finish=result=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(backup);resolve(result);};
  const timer=setTimeout(()=>{
   expired=true;
   try{if(child.connected)child.send({operation,cancel:true},()=>{});}catch{}
   // Only the child may verify and stop its freshly allocated named server.
   backup=setTimeout(()=>finish(failed(TIMEOUT)),35000);
  },timeoutMs);
  child.on('error',()=>finish(failed()));
  child.on('message',message=>{
   if(report||!message||message.operation!==operation){invalid=true;return;}
   const fields=Object.keys(message).sort().join(',');
   const passed=message.verified===true&&fields==='operation,verified';
   const refused=message.verified===false&&(fields==='operation,verified'||
    fields==='failure,operation,verified'&&Object.hasOwn(failureReasons,message.failure));
   if(!passed&&!refused){invalid=true;return;}
   report={passed,reason:refused?failureReasons[message.failure]:null};
  });
  child.once('close',code=>{
   if(expired)return finish(failed(TIMEOUT));
   if(invalid)return finish(failed(IPC_INVALID));
   if(!report)return finish(failed(IPC_MISSING));
   if(!report.passed)return finish(failed(report.reason));
   return finish(code===0?{result:'passed',reason:SUCCESS}:failed(IPC_EXIT));
  });
 });
}
function verifyStoredProof(result,marker,readWorker){
 const proof=result?.ceoNativeEvidence,id=result?.assignmentIds?.notetaker;
 if(!['completed','reported'].includes(result?.state)||result.opencodeCeoApprovalProfile!=='routine'||
    result.opencodeCeoModel!==MODEL||result.opencodeCeoProbeMarker!==marker||result.harnessPlan?.ceo!=='opencode'||
    !/^[a-f0-9]{24}$/.test(id||'')||result.assignmentWorkers?.notetaker?.assignmentId!==id||
    result.assignmentWorkers.notetaker.harness!=='codex'||result.assignmentResults?.notetaker?.assignmentId!==id||
    result.assignmentResults.notetaker.outcome!=='completed'||!result.reportsRead?.notetaker||
    !/^[a-f0-9]{64}$/.test(proof?.reportSha256||'')||!proof.file||
    !/^[a-f0-9]{64}$/.test(result.ceoPromptHash||'')||proof.promptHash!==result.ceoPromptHash||
    !result.workerReports?.notetaker)return false;
 try{
  const {containsMarker}=require('../runtimes/opencode-v2-ceo-probe.cjs');
  const specialist=readWorker(result,'notetaker',result.workerReports.notetaker),ceo=readWorker(result,'ceo',proof.file);
  return containsMarker(specialist,marker)&&containsMarker(ceo,marker)&&
   crypto.createHash('sha256').update(ceo).digest('hex')===proof.reportSha256;
 }catch{return false;}
}
async function waitForOwnedStop(status,owned,pause=sleep,now=()=>performance.now()){
 // A stop receipt and actual process exit may be separated by a slow native
 // shutdown. Retry only read-only observation of the original named endpoint.
 const deadline=now()+18000;
 for(const delay of [0,200,400,600,1000,1600,2000,3000,4000,5000]){
  if(now()+delay>=deadline)break;
  if(delay)await pause(delay);
  if(now()>=deadline)break;
  let view;
  try{view=status();}
  catch(error){if(error?.code!=='ETIMEDOUT')throw error;continue;}
  if(!owned(view))throw Error('The test Herdr endpoint changed during cleanup.');
  if(now()>deadline)break;
  if(/status: not running/.test(view))return;
 }
 throw Error('Separate Herdr cleanup was not verified.');
}
function assertRun(args,platform){
 if(platform!=='win32'||!Array.isArray(args)||args.length!==1||args[0]!=='--run')throw Error(usage);
}
function run(args,{platform=process.platform,spawnProcess=spawn}={}){
 assertRun(args,platform);
 // The CLI may already have loaded the normal owner config. Only the child
 // imports task-management modules so their app globals bind to the scratch state.
 return new Promise((resolve,reject)=>{
  const child=spawnProcess(process.execPath,[__filename,'--run'],
   {env:cleanEnvironment(),windowsHide:true,stdio:'inherit'});
  child.once('error',()=>reject(new Error('Could not start the isolated CEO rehearsal.')));
  child.once('close',code=>resolve(Number.isInteger(code)?code:1));
 });
}
async function main(args,{dashboard=false,isCancelled=()=>false}={}){
 assertRun(args,process.platform);
 const exe=String(process.env.PATH||process.env.Path||'').split(p.delimiter).filter(Boolean).map(dir=>p.resolve(dir,'herdr.exe')).find(file=>{try{return fs.statSync(file).isFile();}catch{return false;}});
 if(!exe)throw Error('Herdr is not installed on PATH.');
 const root=p.join(fs.realpathSync.native(os.tmpdir()),'mv-ceo-compat-'+crypto.randomBytes(12).toString('hex'));
 const stateDir=p.join(root,'state'),project=p.join(root,'synthetic-project'),config=p.join(root,'organization.json');
 const conf=p.join(root,'herdr.toml'),session='mv-ceo-check-'+crypto.randomBytes(5).toString('hex');
 const marker='MV-'+crypto.randomBytes(4).toString('hex').toUpperCase();
 const env={...cleanEnvironment(),HSO_HERDR_BIN:exe,HERDR_SESSION:session,HERDR_CONFIG_PATH:conf,HSO_CONFIG:config,HSO_DATA_DIR:stateDir};
 require('../private-windows-storage.cjs').createPrivateWindowsDirectory(root);
 fs.mkdirSync(stateDir);fs.mkdirSync(project);
 const defaults=herdrCommand(exe,cleanEnvironment(),root,['--default-config']);
 if(defaults.status!==0||!defaults.output.trim())throw Error('Cannot load the Herdr default for this separate test.');
 fs.writeFileSync(conf,defaults.output,{flag:'wx'});
 const baseline=JSON.parse(fs.readFileSync(p.join(source,'examples','organization.example.json'),'utf8'));
 baseline.projects=[{key:'ceo-probe',path:project}];
 baseline.useModelOverrides=true;baseline.agentStartupTimeoutMs=60000;
 baseline.agents=[
  {role:'ceo',harness:'opencode',model:MODEL,effort:'low',instructions:'ceo.md',
   opencodeReviewed:true,appsEnabled:false,ceoBrokerMcp:true,mcpServers:{}},
  {role:'notetaker',harness:'codex',model:'gpt-6-luna',effort:'low',instructions:'notetaker.md',
   appsEnabled:false,mcpServers:{},mcpSelectionOnly:true}
 ];
 fs.writeFileSync(config,JSON.stringify(baseline,null,2),{flag:'wx'});
 const status=()=>herdrCommand(exe,env,root,['--session',session,'status','server']).output;
 const owned=text=>text.replaceAll('/','\\').includes('\\sessions\\'+session+'\\herdr.sock');
 const before=status();
 if(!owned(before)||!/status: not running/.test(before))throw Error('The isolated Herdr endpoint is not confirmed fresh.');
 const server=spawn(exe,['--session',session,'server'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
 let serverError=false;server.once('error',()=>serverError=true);server.unref();
 let result,taskId,pass=false;
 try{
  let ready=false;
  for(let i=0;i<18&&!isCancelled();i++){await sleep(350);const now=status();if(serverError||!owned(now))break;if(/status: running/.test(now)){ready=true;break;}}
  if(!ready||isCancelled())throw Error('The separate Herdr server did not become ready.');
  for(const k of Object.keys(process.env))if(/^(?:HERDR_|HSO_)/i.test(k))delete process.env[k];
  Object.assign(process.env,env);
  const clients=require('../client-auth.cjs'),manager=require('../manager.cjs'),common=require('../common.cjs');
  const payload={project_key:'ceo-probe',
   goal:'Text-only delegation rehearsal. The synthetic marker is '+marker+'. Delegate that literal marker to Note-taker and return its actual report. Do not read files, run shell commands or run tests.',
   allow_file_edits:false,task_scope:{implementation:false,testing:false,required_roles:['notetaker']}};
  const {credential_file}=await clients.enroll('ceo-probe','submit');
  const binding=clients.readCredential(credential_file);
  const arg=clients.authorize(binding,'multivision',payload);
  const request=await manager.requestTask(arg,binding,null,null,{opencodeCeoApprovalProfile:'routine',opencodeCeoProbeMarker:marker});
  taskId=request.task_id;
  console.log('Isolated Routine rehearsal started. Task '+taskId+'. No project files or global settings will be changed.');
  const until=Date.now()+175000;let prior='';
  do{
   result=Object.values(common.readState().sessions).flatMap(s=>s.tasks||[]).find(t=>t.id===taskId);
   if(!result)throw Error('No record for the exact rehearsal task.');
   const message=result.state+' / '+(result.assignmentResults?.notetaker?.report?.outcome??result.delegations?.notetaker??'waiting for worker');
   if(message!==prior){console.log(message);prior=message;}
   if(FINAL.has(result.state))break;
   await sleep(1200);
  }while(Date.now()<until&&!isCancelled());
  if(dashboard&&result?.state==='failed'&&/^herdr(?:\.exe)? agent start failed \(exit /i.test(result.error||'')&&!result.assignmentIds?.notetaker){
   throw rehearsalError('herdr_start');
  }
  // State may settle just before its native report/archival is readable.
  // Re-read only this same completed task; do not resubmit delegation.
  const proofDeadline=Date.now()+7000;
  do{
   if(isCancelled())break;
   if(fs.readdirSync(project).length)throw rehearsalError('fixture_changed');
   result=Object.values(common.readState().sessions).flatMap(s=>s.tasks||[]).find(t=>t.id===taskId);
   pass=verifyStoredProof(result,marker,require('../tasks/report-store.cjs').readWorker);
   if(pass)break;
   await sleep(500);
  }while(Date.now()<proofDeadline&&FINAL.has(result?.state));
  if(isCancelled())throw rehearsalError('cancelled');
  if(!pass)throw rehearsalError('native_evidence');
 }finally{
  // Dashboard timeouts may only stop their own freshly allocated named
  // server. The legacy CLI still leaves an unsettled test for inspection.
  if(dashboard||!taskId||FINAL.has(result?.state)){
   try{
    const now=status();
    if(!owned(now))throw Error('Cannot verify the separate Herdr server for cleanup.');
    if(/status: running/.test(now)){
     herdrCommand(exe,env,root,['--session',session,'server','stop']);
     await waitForOwnedStop(status,owned);
    }else if(!/status: not running/.test(now))throw Error('Unknown scoped server state.');
   }catch{throw rehearsalError('cleanup');}
  }else console.log('Still running in separate Herdr session '+session+'. No pass yet.');
 }
 console.log(pass?'PASS: exact worker marker and native CEO report verified.':'NOT PASSED: no complete verified handoff.');
 return pass;
}
if(require.main===module){
 const dashboard=process.argv.length===3&&process.argv[2]==='--dashboard-child'&&typeof process.send==='function';
 let cancelled=false;
 if(dashboard){
  process.on('message',message=>{if(message?.operation===operation&&message.cancel===true)cancelled=true;});
  process.once('disconnect',()=>{cancelled=true;});
 }
 const send=(verified,failure)=>{
  process.exitCode=verified?0:1;
  if(!dashboard||!process.connected)return;
  try{
   process.send({operation,verified,...(failure&&Object.hasOwn(failureReasons,failure)?{failure}:{})},error=>{
    if(error)process.exitCode=1;
    if(process.connected)process.disconnect();
   });
  }catch{process.exitCode=1;if(process.connected)process.disconnect();}
 };
 main(dashboard?['--run']:process.argv.slice(2),{dashboard,isCancelled:()=>cancelled}).then(pass=>send(pass)).catch(e=>{
  console.error(String(e?.message||'The isolated rehearsal did not start.').slice(0,300));
  send(false,e?.rehearsalFailure);
 });
}
module.exports={run,runDashboardProbe,verifyStoredProof,waitForOwnedStop};
