'use strict';
// Exact synthetic managed OpenCode lane. No owner roster, production tasks,
// native settings, Codex fallback, or shared Herdr endpoint are read/written.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process'),{setTimeout:sleep}=require('node:timers/promises');
const ids=require('../project-identity.cjs'),ev=require('./compatibility-opencode-evidence.cjs');
const tool=require('./compatibility-opencode-batch-tool.cjs'),dataVersion='opencode-compatibility-batch-v1';
const HASH=/^[a-f0-9]{64}$/, ID=/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/, NATIVE=/^ses_[A-Za-z0-9_-]{6,128}$/;
const safePath=x=>typeof x==='string'&&/^[a-z]:[\\/]/i.test(x)&&!/[;\x00-\x1f"%]/.test(x)&&x.length<1024;
const identityReasons=Object.freeze({
 allocation_identity_missing:'The allocation did not return valid pane and terminal IDs.',
 allocation_workspace_mismatch:'The allocated pane did not belong to the requested workspace.',
 allocation_duplicate:'The allocation reused an already bound pane or terminal.',
 pane_workspace_mismatch:'The pane reported a different workspace.',
 pane_id_mismatch:'The pane reported a different pane ID.',
 pane_terminal_mismatch:'The pane reported a different terminal ID.',
 pane_directory_unverified:'The reported working directory did not match the approved fixture.',
 pane_registered_agent:'The test pane already had a registered agent.',
 version_detection_not_settled:'The temporary OpenCode version detection did not clear before the deadline.',
 version_coordinator_unverified:'The existing coordinator did not match its verified idle binding.',
 version_unexpected_roster:'The version probe observed unexpected agent registrations.',
 process_pane_mismatch:'The foreground process belonged to a different pane.',
 shell_pid_changed:'The pinned PowerShell process changed.'
});
const block=(code,identityReason)=>Object.assign(Error('The exact isolated OpenCode session could not be verified.'),{code,
 ...(code==='native_pane_identity_mismatch'&&typeof identityReason==='string'&&Object.hasOwn(identityReasons,identityReason)?{identityReason}:{})});
const PREFLIGHT_MS=15000;
const preflightCodes=Object.freeze(['native_pane_identity_mismatch','native_shell_not_ready','native_executable_mismatch','native_version_probe_failed','native_version_probe_timeout']);
const clean=(env=process.env)=>Object.fromEntries(Object.entries(env).filter(([k])=>
 !/^(?:HSO_|HERDR_|OPENCODE_|XDG_|OPENAI_|ANTHROPIC_|GIT_|CODEX_)|(?:API_KEY|_TOKEN|CREDENTIAL_FILE|_SECRET|PASSWORD)$/i.test(k)));
function herdrPath(env=process.env){
 const normalized=require('./herdr-path.cjs').managedHerdrExecutable(env);
 const names=[normalized,...require('../windows-path-environment.cjs').pathValue(env,'win32').split(';').filter(safePath).map(base=>path.join(base,'herdr.exe'))];
 for(const name of names)try{
  if(!safePath(name))continue;
  const exe=fs.realpathSync.native(name),s=fs.lstatSync(exe);
  if(safePath(exe)&&path.basename(exe).toLowerCase()==='herdr.exe'&&s.isFile()&&!s.isSymbolicLink())return exe;
 }catch{}
 return null;
}
function supports(selection){
 try{
  return process.platform==='win32'&&selection?.runtime==='opencode'&&HASH.test(selection.fingerprint||'')&&
   require('../runtimes/opencode-model.cjs').validManagedModel(selection.model)&&!!herdrPath()&&
   !!require('../runtimes/opencode-v2-managed.cjs').installed();
 }catch{return false;}
}
function rootPath(data,id){return path.join(data,'opencode-compatibility-batch-'+id);}
const pin=(f)=>{const s=fs.lstatSync(f,{bigint:true});return [s.dev,s.ino,s.size,s.mtimeNs].join(':');};
const ps=s=>"'"+s.replaceAll("'","''")+"'";
function providerURL(value){
 const u=new URL(value);
 if(u.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(u.hostname)||!u.port||
    u.username||u.password||u.search||u.hash||!/^\/v1\/?$/.test(u.pathname))throw block('runtime_unverified');
 return u.toString().replace(/\/$/,'');
}
function profiles(base){
 const home=path.join(base,'home'),config=path.join(home,'config'),oc=path.join(config,'opencode');
 return {HOME:home,USERPROFILE:home,APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'localappdata'),
  PSModuleAnalysisCachePath:path.join(home,'powershell-module-cache'),XDG_CONFIG_HOME:config,
  XDG_DATA_HOME:path.join(home,'data'),XDG_STATE_HOME:path.join(home,'state'),XDG_CACHE_HOME:path.join(home,'cache'),
  OPENCODE_CONFIG:path.join(oc,'opencode.json'),OPENCODE_DISABLE_AUTOUPDATE:'true',
  OPENCODE_DISABLE_MODELS_FETCH:'true',OPENCODE_DISABLE_PROJECT_CONFIG:'true'};
}
function paneCommand(env,exe,marker){
 return "Get-ChildItem Env: | Where-Object { $_.Name -notmatch '^HERDR_' -and $_.Name -match '^(?:HSO_|OPENCODE_|XDG_|OPENAI_|ANTHROPIC_|GIT_|CODEX_)|(?:API_KEY|_TOKEN|CREDENTIAL_FILE|_SECRET|PASSWORD)$' } | ForEach-Object { Remove-Item -LiteralPath ('Env:'+ $_.Name) }; "+
  Object.entries(env).map(([k,x])=>'$env:'+k+'='+ps(x)).join('; ')+"; $env:Path="+ps(path.dirname(exe)+';')+"+$env:Path; "+
  "$runner=Get-Command opencode -ErrorAction SilentlyContinue | Select-Object -First 1; if ($runner.CommandType -ne 'Application' -or $runner.Source -ine "+ps(exe)+
  ") { "+ps(marker+'_WRONG')+" } else { $version=& $runner.Source --version; if ($LASTEXITCODE -ne 0) { "+ps(marker+'_ERROR')+
  " } elseif ($version -ne 'opencode v2.5.0') { "+ps(marker+'_WRONG')+" } else { "+ps(marker)+" } }";
}
// A new PowerShell pane can report its terminal before its cwd/foreground
// shell are fully populated. Wait only on missing/in-progress evidence; a
// known foreign pane, moved cwd, named agent, or changed pinned shell fails.
function shellSample(b,{pane,agents,proc}={},sameCwd=(p,x)=>ids.equal(ids.directory(p),x),{afterVersionMarker=false,coordinator=null}={}){
 const expected={workspace_id:b.group,pane_id:b.pane,terminal_id:b.terminal};
 const exact=x=>Object.keys(expected).every(k=>x?.[k]===expected[k]);
 const cwdOf=x=>{try{return !!x?.cwd&&sameCwd(x.cwd,b.cwdIdentity);}catch{return false;}};
 const cwdMatches=!pane?.cwd||cwdOf(pane);
 // Herdr 0.9.5 occasionally retains an unnamed OpenCode detection after the
 // reviewed --version child has exited. Only after its exact marker, wait
 // for that precise transient observation to clear; it never counts as ready.
 let remaining=agents;
 if(afterVersionMarker===true&&Array.isArray(agents)&&coordinator){
  const known=a=>{
   try{return coordinator.role==='coordinator'&&coordinator.group===b.group&&coordinator.pane!==b.pane&&
    coordinator.terminal!==b.terminal&&coordinator.name!==b.name&&a.name===coordinator.name&&a.agent==='opencode'&&
    a.workspace_id===coordinator.group&&a.pane_id===coordinator.pane&&a.terminal_id===coordinator.terminal&&
    !!a.cwd&&sameCwd(a.cwd,coordinator.cwdIdentity)&&a.interactive_ready===true&&['idle','done'].includes(a.agent_status)&&
    NATIVE.test(coordinator.id||'')&&require('../runtimes/opencode-v2-session.cjs').herdrSessionIdentity(a)===coordinator.id;
   }catch{return false;}
  };
  const matches=agents.filter(known);
  if(matches.length!==1)throw block('native_pane_identity_mismatch','version_coordinator_unverified');
  remaining=agents.filter(a=>a!==matches[0]);
 }
 const detected=Array.isArray(remaining)&&remaining.length===1?remaining[0]:null;
 if(afterVersionMarker===true&&exact(pane)&&cwdOf(pane)&&pane.agent==='opencode'&&pane.agent_status==='unknown'&&
    pane.agent_session==null&&detected&&exact(detected)&&(!detected.cwd||cwdOf(detected))&&detected.agent==='opencode'&&
    detected.agent_status==='unknown'&&(detected.name==null||detected.name==='')&&detected.agent_session==null&&
    detected.interactive_ready!==true&&Number.isSafeInteger(b.shellPid)&&b.shellPid>0&&proc?.pane_id===b.pane&&
    proc.shell_pid===b.shellPid&&proc.foreground_process_group_id===b.shellPid&&
    proc.foreground_processes?.length===1&&proc.foreground_processes[0].pid===b.shellPid&&
    ['powershell.exe','pwsh.exe'].includes(proc.foreground_processes[0].name?.toLowerCase()))
  return {state:'settling_detection'};
 const mismatch=Object.keys(expected).find(k=>pane?.[k]&&pane[k]!==expected[k]);
 const reason=mismatch?({workspace_id:'pane_workspace_mismatch',pane_id:'pane_id_mismatch',terminal_id:'pane_terminal_mismatch'})[mismatch]:
  !cwdMatches?'pane_directory_unverified':pane?.agent?'pane_registered_agent':
  proc?.pane_id&&proc.pane_id!==b.pane?'process_pane_mismatch':
  Array.isArray(agents)&&agents.some(x=>x.name===b.name||x.pane_id===b.pane||x.terminal_id===b.terminal)?'pane_registered_agent':
  Number.isSafeInteger(b.shellPid)&&Number.isSafeInteger(proc?.shell_pid)&&proc.shell_pid>0&&proc.shell_pid!==b.shellPid?'shell_pid_changed':null;
 if(reason)throw block('native_pane_identity_mismatch',reason);
 if(afterVersionMarker===true&&Array.isArray(remaining)&&remaining.length)
  throw block('native_pane_identity_mismatch','version_unexpected_roster');
 if(!pane?.cwd||!Object.keys(expected).every(k=>pane[k]===expected[k])||!Array.isArray(agents)||proc?.pane_id!==b.pane||
    !Number.isSafeInteger(proc.shell_pid)||proc.shell_pid<=0||
    proc.foreground_process_group_id!==proc.shell_pid||proc.foreground_processes?.length!==1||
    proc.foreground_processes[0].pid!==proc.shell_pid)return {state:'pending'};
 if(!['powershell.exe','pwsh.exe'].includes(proc.foreground_processes[0].name?.toLowerCase()))
  throw block('native_shell_not_ready');
 return {state:'ready',pid:proc.shell_pid};
}
async function waitForShell(sample,{now=Date.now,pause=sleep,timeoutMs=PREFLIGHT_MS}={}){
 const deadline=now()+timeoutMs;
 do{
  const s=await sample();
  if(s.state==='ready'&&now()<=deadline)return s.pid;
  if(now()>=deadline)break;
  await pause(Math.min(250,deadline-now()));
 }while(now()<deadline);
 throw block('native_shell_not_ready');
}
async function waitForVersion(marker,read,sample,{now=Date.now,pause=sleep,timeoutMs=PREFLIGHT_MS}={}){
 const deadline=now()+timeoutMs;
 let consecutiveReady=0,sawTransient=false;
 do{
  let raw;
  try{raw=await read(Math.min(3000,Math.max(1,deadline-now())));}
  catch(error){
   if(error?.category!=='operation timed out')throw block('native_version_probe_failed');
  }
  const lines=typeof raw==='string'?raw.split(/\r?\n/).map(x=>x.trim()):[];
  if(lines.includes(marker+'_WRONG'))throw block('native_executable_mismatch');
  if(lines.includes(marker+'_ERROR'))throw block('native_version_probe_failed');
  if(lines.includes(marker)&&now()<=deadline){
   const current=await sample({afterVersionMarker:true});
   if(current.state==='settling_detection')sawTransient=true;
   consecutiveReady=current.state==='ready'?consecutiveReady+1:0;
   if(consecutiveReady>=2&&now()<=deadline)return;
  }else consecutiveReady=0;
  if(now()>=deadline)break;
  await pause(Math.min(250,deadline-now()));
 }while(now()<deadline);
 if(sawTransient)throw block('native_pane_identity_mismatch','version_detection_not_settled');
 throw block('native_version_probe_timeout');
}
const privateProofNotes=Object.freeze({
 collect:['verified','native_turn_unverified','broker_receipt_unverified','native_call_unverified','native_tool_output_mismatch',
  'worker_report_binding_unverified','native_final_text_mismatch','turn_did_not_settle'],
 'coordinator-exit':['verified','original_shell_unverified','coordinator_not_idle','verification_unavailable']
});
const cleanupCodes=Object.freeze(['native_shutdown_unverified','native_server_exit_unverified','scratch_owner_unverified']);
async function waitForOwnedShutdown({status,isOwned,childExited,now=Date.now,pause=sleep,timeoutMs=20000}){
 const deadline=now()+timeoutMs;let stopped=false;
 do{
  let observed;
  try{observed=await status();}catch{}
  if(observed){
   if(!isOwned(observed))return {status:'retained',reason:cleanupCodes[0]};
   stopped=observed.running===false&&['not_running','not running'].includes(observed.status);
   if(stopped&&childExited())return {status:'verified'};
  }
  if(now()>=deadline)break;
  await pause(Math.min(250,deadline-now()));
 }while(now()<=deadline);
 return {status:'retained',reason:cleanupCodes[stopped?1:0]};
}
function sanitizeStage(s){
 if(!['read','edit','test','delegate'].every(k=>s[k]&&['passed','blocked','failed','unavailable'].includes(s[k].status)&&/^[a-z_]{1,64}$/.test(s[k].code||'')&&
    (s[k].status!=='passed'||HASH.test(s[k].proofSha256||''))))throw block('cleanup_unverified');
 return Object.fromEntries(['read','edit','test','delegate'].map(k=>[k,{status:s[k].status,code:s[k].code,...(s[k].proofSha256?{proofSha256:s[k].proofSha256}:{}),
  ...(s[k].code==='native_pane_identity_mismatch'&&typeof s[k].identityReason==='string'&&Object.hasOwn(identityReasons,s[k].identityReason)?{identityReason:s[k].identityReason}:{})}]));
}
const cleanupTickets=new WeakMap();
function authorizeCleanup(root,source,stages){
 const proof={version:dataVersion,stages:sanitizeStage(stages)},target=rootPath(source.data,path.basename(root).split('-').at(-1));
 if(!ids.samePath(target,root))throw block('cleanup_unverified');
 const ticket=Object.freeze({});
 cleanupTickets.set(ticket,{root,identity:ids.directory(root),source:source.data,proof:ev.sha(JSON.stringify(proof))});
 return ticket;
}
function remove({ticket}={}){
 const item=cleanupTickets.get(ticket);
 if(!item)return false;
 cleanupTickets.delete(ticket);
 try{
  const {root,identity,source}=item,leaf=path.basename(root);
  if(!/^opencode-compatibility-batch-[a-f0-9]{10}$/.test(leaf)||!ids.samePath(path.dirname(root),source)||
     !ids.samePath(fs.realpathSync.native(root),root)||!ids.equal(identity,ids.directory(root)))return false;
  const owned=dest=>{
   const stat=fs.lstatSync(dest);
   if(stat.isSymbolicLink()||!ids.samePath(fs.realpathSync.native(dest),dest))return false;
   if(stat.isDirectory())return fs.readdirSync(dest).every(name=>owned(path.join(dest,name)));
   return stat.isFile()&&stat.nlink===1;
  };
  if(!owned(root))return false;
  fs.rmSync(root,{recursive:true,force:false});
  return !fs.existsSync(root);
 }catch{return false;}
}
async function open({input,source,assignmentId,ticket}){
 const bin=herdrPath(),{selection,batchId}=input,root=rootPath(source.data,batchId);
 if(!supports(selection)||!bin||!safePath(root)||!ids.samePath(path.dirname(root),source.data)||fs.existsSync(root))throw block('runtime_unverified');
 const exactModels=async()=> (await require('../runtimes/opencode-discovery.cjs').listManagedOpenCodeModels()).filter(x=>x.id===selection.model);
 const fingerprint=x=>require('../runtimes/runtime-binding.cjs').fingerprintCurrent('opencode',x);
 const selected=await exactModels();
 if(selected.length!==1||fingerprint(selected[0])!==selection.fingerprint||
    !source.stable())throw block('runtime_unverified');
 const route=selected[0],url=providerURL(route.baseURL),v2=require('../runtimes/opencode-v2-managed.cjs');
 const reviewedBin=await v2.verifyInstallation(path.dirname(root)),binPin=pin(bin),context=await require('../runtimes/opencode-v2-ceo-context.cjs').ceoContextProfile(route);
 require('../private-windows-storage.cjs').createPrivateWindowsDirectory(root);
 const rootIdentity=ids.directory(root);
 const withinRoot=()=>ids.samePath(fs.realpathSync.native(root),root)&&ids.equal(rootIdentity,ids.directory(root));
 const cwd=path.join(root,'workspace'),data=path.join(root,'herdr-data'),herdrConfig=path.join(root,'herdr.toml');
 const fixtureCwds={coordinator:cwd,reader:cwd,editor:path.join(root,'workspace-edit'),qa:path.join(root,'workspace-qa')};
 const draft=Buffer.from('Feature status: draft\n'),finished=Buffer.from('Feature status: ready\n');
 const label='mv-opencode-batch-'+batchId;
 let endpoint,workspace,server,serverClosed=false,broker;
 const owned=new Map(),byName=new Set(),released=new Set();
 const env={...clean(),HERDR_SESSION:label,HERDR_CONFIG_PATH:herdrConfig,APPDATA:data,LOCALAPPDATA:data,
  XDG_CONFIG_HOME:path.join(data,'config'),XDG_STATE_HOME:path.join(data,'state'),XDG_DATA_HOME:path.join(data,'share')};
 const run=require('../process-command.cjs').runCommand;
 const high=(argv,options={})=>run(bin,argv,{cwd:root,env,timeoutMs:options.timeoutMs??4000});
 const status=async()=>JSON.parse(await high(['status','server','--json']));
 const isOwned=s=>safePath(s?.socket)&&s.socket.replaceAll('/','\\').toLowerCase().endsWith('\\sessions\\'+label+'\\herdr.sock')&&
  ids.samePath(s.socket,endpoint);
 async function h(argv,{timeoutMs=4000,optionalEmpty=false}={}){
  if(!withinRoot())throw block('runtime_unverified');
  const current=await status();
  if(!isOwned(current)||current.status!=='running'||current.running!==true||current.compatible!==true||
    current.endpoint_compatible!==true||current.restart_needed===true||pin(bin)!==binPin)throw block('runtime_unverified');
  const raw=await high(argv,{timeoutMs});
  if(optionalEmpty&&!raw.trim())return null;
  return JSON.parse(raw).result;
 }
 const roster=async()=> (await h(['agent','list']))?.agents;
 const panes=async()=> (await h(['pane','list','--workspace',workspace]))?.panes;
 const matched=(x,b)=>x?.workspace_id===b.group&&x.pane_id===b.pane&&x.terminal_id===b.terminal&&
  x.cwd&&ids.equal(ids.directory(x.cwd),b.cwdIdentity);
 const describe=async b=>(await h(['pane','get',b.pane]))?.pane;
 const info=async b=>(await h(['pane','process-info','--pane',b.pane]))?.process_info;
 const checkedLive=async b=>{
  if(!owned.has(b.role)||owned.get(b.role)!==b||!matched(await describe(b),b))throw block('runtime_unverified');
  const all=await roster(),hits=all?.filter(x=>x.pane_id===b.pane||x.name===b.name||x.terminal_id===b.terminal);
  if(hits?.length!==1||hits[0].name!==b.name||!matched(hits[0],b)||hits[0].agent!=='opencode'||
    v2.identity(hits[0])!==b.id)throw block('runtime_unverified');
  return hits[0];
 };
 const ready=async b=>{
  const live=await checkedLive(b);
  return live.interactive_ready===true&&['idle','done'].includes(live.agent_status);
 };
 const sample=async (b,options)=>{
  // A worker may have the existing coordinator in its roster: reverify its
  // exact live membership and readiness, then match it in this same sample.
  let coordinator=null;
  if(options?.afterVersionMarker===true&&b.role!=='coordinator'){
   coordinator=owned.get('coordinator');
   if(!coordinator||!await ready(coordinator))throw block('native_pane_identity_mismatch','version_coordinator_unverified');
  }
  let pane,agents,proc;
  try{pane=await describe(b);agents=await roster();proc=await info(b);}
  catch(error){
   if(!['operation timed out','command or target not found'].includes(error?.category))throw error;
  }
  return shellSample(b,{pane,agents,proc},undefined,{...options,coordinator});
 };
 const shellOnly=async b=>{
  const state=await sample(b);
  if(state.state!=='ready')throw block('native_shell_not_ready');
  return state.pid;
 };
 const validFixture=(role,expected)=>{
  try{
   const current=fixtureCwds[role];
   if(!Object.hasOwn(fixtureCwds,role)||!ids.samePath(fs.realpathSync.native(current),current))return false;
   return Object.keys(source.files).sort().join(',')===fs.readdirSync(current).sort().join(',')&&
    Object.entries(source.files).every(([name,original])=>{
     const bytes=name!=='probe.txt'||['coordinator','reader'].includes(role)?original:expected==='ready'?finished:draft;
     const file=path.join(current,name),st=fs.lstatSync(file);
     return st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size===bytes.length&&
      ids.samePath(fs.realpathSync.native(file),file)&&fs.readFileSync(file).equals(bytes);
    });
  }catch{return false;}
 };
 const unchanged=()=>validFixture('reader');
 try{
  fs.mkdirSync(data);
  for(const role of ['reader','editor','qa']){
   const dest=fixtureCwds[role];fs.mkdirSync(dest,{mode:0o700});
   for(const [name,original] of Object.entries(source.files)){
    const bytes=name!=='probe.txt'||role==='reader'?original:role==='editor'?draft:finished;
    fs.writeFileSync(path.join(dest,name),bytes,{flag:'wx',mode:0o600});
   }
  }
  broker=tool.prepare(root,{batchId,assignmentId});
  const defaults=await run(bin,['--default-config'],{cwd:root,env:clean(),timeoutMs:8000});
  if(!defaults.trim())throw block('runtime_unverified');
  fs.writeFileSync(herdrConfig,defaults,{flag:'wx',mode:0o600});
  endpoint=path.join(data,'herdr','sessions',label,'herdr.sock');
  fs.mkdirSync(path.dirname(endpoint),{recursive:true,mode:0o700});
  env.HERDR_SOCKET_PATH=endpoint;
  const before=await status();
  const rel=safePath(endpoint)?path.relative(root,endpoint):'..';
  if(!isOwned(before)||rel.startsWith('..')||path.isAbsolute(rel)||before.status!=='not running'&&before.running!==false)
   throw block('runtime_unverified');
  const check=await status();
  if(!isOwned(check)||check.running!==false)throw block('runtime_unverified');
  server=spawn(bin,['server'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
  let failed=false;server.once('error',()=>{failed=true;});
  server.once('exit',()=>{serverClosed=true;});server.unref();
  for(let i=0;i<18;i++){
   if(failed||serverClosed)throw block('runtime_unverified');
   const s=await status();if(!isOwned(s))throw block('runtime_unverified');
   if(s.running===true&&s.status==='running')break;
   if(i===17)throw block('runtime_unverified');await sleep(300);
  }
  const initial=(await h(['workspace','list']))?.workspaces,initialRoster=await roster();
  if(!Array.isArray(initial)||!Array.isArray(initialRoster)||initialRoster.length||
     initial.some(x=>!ID.test(x?.workspace_id||''))||new Set(initial.map(x=>x.workspace_id)).size!==initial.length)
   throw block('runtime_unverified');
  const baselineWorkspaceIds=new Set(initial.map(x=>x.workspace_id));
  const made=await h(['workspace','create','--cwd',cwd,'--label','OpenCode compatibility','--no-focus']);
  workspace=made?.workspace?.workspace_id;
  if(!ID.test(workspace||'')||baselineWorkspaceIds.has(workspace)||!made?.root_pane)throw block('runtime_unverified');
  input.publishLive?.({binary:bin,socket:endpoint,pid:server.pid,session:label});
  const launch=async role=>{
   if(!Object.hasOwn(fixtureCwds,role)||owned.has(role)||owned.size>=4||!unchanged()||
      !validFixture(role,role==='qa'?'ready':'draft'))throw block('fixture_unverified');
   if(role!=='coordinator'&&(!owned.has('coordinator')||!await ready(owned.get('coordinator'))||
     [...owned.keys()].some(other=>other!=='coordinator'&&!released.has(other))))throw block('generation_blocked');
   const roleCwd=fixtureCwds[role];
   const pane=role==='coordinator'?made.root_pane:(await h(['tab','create','--workspace',workspace,'--cwd',roleCwd,'--label',role,'--no-focus']))?.root_pane;
   const b={role,cwd:roleCwd,cwdIdentity:ids.directory(roleCwd),group:workspace,endpoint,model:route.id,name:'mv'+batchId+role[0],
    pane:pane?.pane_id,terminal:pane?.terminal_id};
   if(![b.pane,b.terminal].every(x=>ID.test(x||'')))throw block('native_pane_identity_mismatch','allocation_identity_missing');
   if(pane?.workspace_id!==workspace)throw block('native_pane_identity_mismatch','allocation_workspace_mismatch');
   if([...owned.values()].some(v=>v.pane===b.pane||v.terminal===b.terminal))throw block('native_pane_identity_mismatch','allocation_duplicate');
   owned.set(role,b);byName.add(b.name);b.shellPid=await waitForShell(()=>sample(b));
   const rootProfile=path.join(root,'runtime-'+role),vars=profiles(rootProfile),oc=path.dirname(vars.OPENCODE_CONFIG);
   fs.mkdirSync(oc,{recursive:true,mode:0o700});
   for(const plugin of reviewedBin.plugins){
    const file=path.join(oc,plugin.name);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,plugin.bytes,{flag:'wx',mode:0o600});
   }
   fs.writeFileSync(path.join(oc,'cli.json'),JSON.stringify({plugins:['./herdr-opencode']}),{flag:'wx',mode:0o600});
   const brokerRole=['coordinator','qa'].includes(role);
   const file=path.join(roleCwd,'probe.txt'),names=[...new Set(['probe.txt',file,file.replaceAll('\\','/')])];
   const permissions=brokerRole?tool.permissions(role==='qa'):[{action:'*',resource:'*',effect:'deny'},
    ...(role==='editor'?['read','edit']:['read']).flatMap(action=>names.map(resource=>({action,resource,effect:'allow'})))];
   const model={providerID:route.provider,id:route.nativeId,variant:'default'};
   const settings={permissions,formatter:false,snapshots:false,compaction:context.compaction,providers:{[route.provider]:{
    name:'MultiVision isolated local provider',package:'aisdk:@ai-sdk/openai-compatible',settings:{baseURL:url,apiKey:'local-only'},
    models:{[route.nativeId]:{name:route.name,limit:context.limit}}}}};
   fs.writeFileSync(vars.OPENCODE_CONFIG,JSON.stringify(settings),{flag:'wx',mode:0o600});
   const openCli=(args,timeoutMs)=>{
    if(!withinRoot()||pin(reviewedBin.exe)!==reviewedBin.stamp||!ids.samePath(fs.realpathSync.native(reviewedBin.exe),reviewedBin.exe))throw block('runtime_unverified');
    return run(reviewedBin.exe,args,{cwd:roleCwd,env:{...clean(),...vars},timeoutMs});
   };
   b.cli=openCli;
   await v2.probeVersion(openCli);
   const seed=JSON.parse(await openCli(['api','--standalone','POST','/api/session','--data',JSON.stringify({
    title:'MultiVision isolated '+role,agent:'build',model,permissions})],15000)).data;
   b.id=seed?.id;
   if(!NATIVE.test(b.id||''))throw block('runtime_unverified');
   const raw=await openCli(['session','export',b.id,'--standalone'],10000),checked=ev.prior(raw,b);
   if(!checked||checked.count!==0)throw block('native_proof_missing');
   if(brokerRole){
    const {mcp}=tool.profile(broker,batchId,roleCwd,{qa:role==='qa',nativeId:b.id,model:route.id});
    fs.writeFileSync(vars.OPENCODE_CONFIG,JSON.stringify({...settings,mcp}),{mode:0o600});
   }
   const marker='MV_BATCH_'+crypto.randomBytes(8).toString('hex');
   if(await shellOnly(b)!==b.shellPid)throw block('native_pane_identity_mismatch','shell_pid_changed');
   if(pin(reviewedBin.exe)!==reviewedBin.stamp)throw block('native_executable_mismatch');
   await h(['pane','run',b.pane,paneCommand(vars,reviewedBin.exe,marker)],{timeoutMs:10000,optionalEmpty:true});
   await waitForVersion(marker,timeoutMs=>high(['pane','read',b.pane,'--source','visible','--lines','25'],{timeoutMs}),options=>sample(b,options));
   await h(['agent','start',b.name,'--kind','opencode','--pane',b.pane,'--timeout','30000','--','--standalone','--session',b.id],
    {timeoutMs:40000,optionalEmpty:true});
   for(let i=0;i<16;i++){
    try{if(await ready(b))return b;}catch{}
    await sleep(200);
   }
   throw block('generation_blocked');
  };
  const getRaw=b=>b.cli(['session','export',b.id,'--standalone'],10000);
  async function stop(b){
   if(!await ready(b))throw block('generation_blocked');
   await h(['agent','send-keys',b.name,'ctrl+d'],{optionalEmpty:true});
   for(let i=0;i<14;i++){
    try{
     if(await shellOnly(b)===b.shellPid){
      released.add(b.role);
      return {nativeId:b.id,group:b.group,endpoint,pane:b.pane,terminal:b.terminal,
       shellPid:b.shellPid,rosterAbsent:true,foregroundShellOnly:true,at:Date.now()};
     }
    }catch{}
    await sleep(300);
   }
   return null;
  }
  async function cleanup(stages){
   input.publishLive?.(null);input.reportPhase?.('cleanup');
   try{
    if(!withinRoot())return {status:'retained',reason:cleanupCodes[2]};
    const current=await status();
    if(!isOwned(current)||pin(bin)!==binPin)return {status:'retained',reason:cleanupCodes[0]};
    if(current.running===true){
     const all=await roster(),topology=await panes(),groups=(await h(['workspace','list']))?.workspaces;
     if(!Array.isArray(all)||!Array.isArray(topology)||!Array.isArray(groups)||
        groups.filter(x=>x.workspace_id===workspace).length!==1||groups.some(x=>x.workspace_id!==workspace&&!baselineWorkspaceIds.has(x.workspace_id))||
        all.some(x=>!byName.has(x.name)||
         ![...owned.values()].some(b=>matched(x,b)&&x.name===b.name))||
        topology.some(x=>x.workspace_id!==workspace))return {status:'retained',reason:cleanupCodes[0]};
     // This stop is for the fresh private endpoint only, never the shared server.
     try{await high(['server','stop']);}catch{}
    }
    const shutdown=await waitForOwnedShutdown({status,isOwned,childExited:()=>serverClosed||
     Number.isInteger(server?.exitCode)||typeof server?.signalCode==='string'});
    if(shutdown.status!=='verified')return shutdown;
    try{return {status:'verified',ticket:authorizeCleanup(root,source,stages)};}
    catch{return {status:'retained',reason:cleanupCodes[2]};}
   }catch{return {status:'retained',reason:cleanupCodes[0]};}
  }
  return {id:workspace,endpoint,unchanged,validFixture,launch,idle:ready,stop,snapshot:getRaw,unarmed:()=>tool.unarmed(broker,batchId),
   note(phase,reason){
    if(!Object.hasOwn(privateProofNotes,phase)||!privateProofNotes[phase].includes(reason)||!withinRoot())return false;
    fs.writeFileSync(path.join(root,'proof-'+phase+'.json'),JSON.stringify({phase,reason}),{flag:'wx',mode:0o600});
    return true;
   },
   async targetStillCurrent(){const current=await exactModels();return current.length===1&&fingerprint(current[0])===selection.fingerprint;},
   arm:async(b,plan)=>{
    const qa=plan.stage==='check';
    if((qa?b.role!=='qa'||!validFixture('qa','ready'):b.role!=='coordinator')||!await ready(b))throw block('generation_blocked');
    tool.arm(broker,plan);
   },
   receipt:phase=>tool.receipt(broker,batchId,phase),
   removeOwnedScratch:ticket=>remove({ticket}),
   turn:async (b,prompt,{deadline})=>{
    if(!await ready(b))throw block('generation_blocked');
    const remaining=deadline-Date.now();
    if(remaining<1000)throw block('generation_blocked');
    const response=await h(['agent','prompt',b.name,prompt,'--wait','--timeout',String(remaining)],{timeoutMs:remaining+2500});
    if(response?.agent?.name!==b.name||!matched(response.agent,b)||v2.identity(response.agent)!==b.id||!await ready(b))
     throw block('generation_blocked');
    return getRaw(b);
   },cleanup};
 }catch(error){
  input.publishLive?.(null);
  // At this point no agent can have been started (launch() is not published).
  if(server&&endpoint){
   try{
    const view=await status();
    if(isOwned(view)&&view.running===true)await high(['--session',label,'server','stop']);
   }catch{}
  }
  // No removal on partial startup: retain this exact private evidence for review.
  throw error;
 }
}
module.exports={supports,open,remove,dataVersion,preflightCodes,cleanupCodes,identityReasons,shellSample,waitForShell,waitForVersion,waitForOwnedShutdown,paneCommand};
