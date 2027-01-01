'use strict';
// Windows local-model adapter. The owner approves exact native read/edit paths.
// This is OpenCode native tool policy, not OS sandboxing or a v1 fallback.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomBytes}=require('node:crypto');
const projects=require('../project-directory.cjs');
const evidence=require('./opencode-v2-session.cjs');
const {herdrSessionIdentity:identity}=evidence;
const {validManagedModel}=require('./opencode-model.cjs');
const {VERSION,eligibleReadRoles,eligibleEngineer,eligibleDirectoryEditor}=require('./opencode-v2-eligibility.cjs');
const {listManagedOpenCodeModels}=require('./opencode-discovery.cjs');
const c=()=>require('../common.cjs');
const AGENT='build',MODEL_ID='qwen3-instruct-4b',MODEL='localtrial/'+MODEL_ID;
const MODEL_BASE_URL='http://127.0.0.1:18084/v1';
const ID=/^ses_[A-Za-z0-9_-]{6,128}$/,PROFILE=/^reader-[a-zA-Z0-9]{6}$/;
const BINARY_SHA='cc55342df33b5e1c855768466957a87e3b295105bce8818079a9145886d91b98';
const PLUGINS=Object.freeze({
 'herdr-tui-session.js':'50659d47db3cf4e7de3028e56f2666a656efaaddc24711b72f5b6baa9f99c5d3',
 'herdr-opencode/tui.js':'a70a9d9de68d24e92e68ceb658e535b59ac55eddbef711888e02c2773c0f9cce'
});
if(![BINARY_SHA,...Object.values(PLUGINS)].every(digest=>/^[a-f0-9]{64}$/.test(digest)))
 throw new Error('Invalid reviewed SHA-256 fingerprint in the OpenCode 2.5 adapter');
const hash=x=>createHash('sha256').update(x).digest('hex');
const secretKey='^(?:HSO_|OPENCODE_|XDG_|OPENAI_|ANTHROPIC_)|(?:API_KEY|_TOKEN|CREDENTIAL_FILE|_SECRET|PASSWORD)$';
function pinFile(file){
 const stat=fs.lstatSync(file,{bigint:true});
 if(stat.isSymbolicLink()||!stat.isFile()||!projects.samePath(file,fs.realpathSync.native(file)))
  throw new Error('V2 requires a real reviewed executable or integration file');
 return [stat.dev,stat.ino,stat.size,stat.mtimeNs].map(String).join(':');
}
function installed(env=process.env){
 const file=require('./opencode-executable.cjs').installedV2Path(env.LOCALAPPDATA);
 if(process.platform!=='win32'||!file)throw new Error('OpenCode 2.5 pilot requires the reviewed Windows installation');
 return file;
}
function assertNoProjectOverlay(cwd){
 const names=['opencode.json','opencode.jsonc','.opencode','cli.json'];
 for(let dir=cwd;;){
  if(names.some(n=>fs.existsSync(path.join(dir,n))))throw new Error('Use a disposable checkout without OpenCode configuration overrides');
  const parent=path.dirname(dir);
  if(parent===dir)break;
  dir=parent;
 }
 const system=process.env.ProgramData||process.env.PROGRAMDATA;
 if(system&&fs.existsSync(path.join(system,'opencode')))throw new Error('Machine-wide OpenCode configuration needs separate review for this pilot');
}
function validateSelection(config,scope){
 if(scope?.opencode_edit&&(!eligibleEngineer(config)||config.agents.find(a=>a.role==='engineer').model!==scope.opencode_edit.model))
  throw new Error('Configure the reviewed OpenCode Engineer with the approved model and keep the CEO on Codex');
 const read=scope?.opencode_read;
 if(read?.version!==VERSION)return;
 if(config.agents.find(x=>x.role==='ceo')?.harness&&config.agents.find(x=>x.role==='ceo').harness!=='codex')
  throw new Error('OpenCode 2.5 read pilot requires a Codex CEO');
 if(!eligibleReadRoles(config).includes(read.role))
  throw new Error('OpenCode 2.5 read pilot requires an owner-reviewed OpenCode inspection role');
}
function profileVars(base){
 const home=path.join(base,'home'),config=path.join(home,'config'),oc=path.join(config,'opencode');
 return {HOME:home,USERPROFILE:home,APPDATA:path.join(home,'appdata'),LOCALAPPDATA:path.join(home,'localappdata'),
  PSModuleAnalysisCachePath:path.join(home,'powershell-module-cache'),
  XDG_CONFIG_HOME:config,XDG_DATA_HOME:path.join(home,'data'),XDG_STATE_HOME:path.join(home,'state'),
  XDG_CACHE_HOME:path.join(home,'cache'),OPENCODE_CONFIG:path.join(oc,'opencode.json'),
  OPENCODE_DISABLE_AUTOUPDATE:'true',OPENCODE_DISABLE_MODELS_FETCH:'true',OPENCODE_DISABLE_PROJECT_CONFIG:'true'};
}
function isolatedEnv(base){
 const env={...process.env},sensitive=new RegExp(secretKey,'i');
 for(const k of Object.keys(env))if(k.startsWith('HERDR_')||sensitive.test(k))delete env[k];
 return Object.assign(env,profileVars(base));
}
function profileBase(){
 const root=fs.realpathSync.native(c().DATA_DIR),place=path.join(root,'opencode-v2-pilot');
 if(!fs.existsSync(place))fs.mkdirSync(place,{mode:0o700});
 projects.assertDirectory(projects.directory(place),place);
 if(!projects.samePath(fs.realpathSync.native(place),place))throw new Error('OpenCode 2.5 profile store may not be redirected');
 return place;
}
const VERSION_PROBE_MS=15000;
async function probeVersion(run){
 let raw;
 try{raw=await run(['--version'],VERSION_PROBE_MS);}
 catch(error){
  if(error.category==='operation timed out')throw new Error('OpenCode version probe timed out; the binary version is unconfirmed');
  throw new Error('Could not run the version probe for OpenCode 2.5');
 }
 const version=require('./opencode-executable.cjs').parseOpenCodeVersion(raw);
 if(!version)throw new Error('OpenCode version probe returned an unrecognized response');
 if(version!==VERSION)throw new Error('OpenCode version mismatch; the pilot requires '+VERSION);
 return version;
}
async function verifyBinary(cwd,selectedExe){
 assertNoProjectOverlay(cwd);
 const exe=installed(),stamp=pinFile(exe);
 if(selectedExe&&!projects.samePath(selectedExe,exe))
  throw new Error('The selected OpenCode does not match the reviewed OpenCode 2.5 installation');
 const digest=createHash('sha256');
 for await(const bytes of fs.createReadStream(exe))digest.update(bytes);
 if(digest.digest('hex')!==BINARY_SHA||pinFile(exe)!==stamp)
  throw new Error('This pilot needs the exact OpenCode 2.5.0 binary tested with Herdr');
 return {exe,stamp};
}
async function verifyInstallation(cwd,selectedExe){
 const {exe,stamp}=await verifyBinary(cwd,selectedExe);
 const plugins=Object.entries(PLUGINS).map(([name,digest])=>{
  const file=path.join(os.homedir(),'.config','opencode',name);
  pinFile(file);
  if(fs.statSync(file).size>65536)throw new Error('Unexpected OpenCode integration file size');
  const bytes=fs.readFileSync(file);
  if(hash(bytes)!==digest)throw new Error('OpenCode 2.5 requires the reviewed Herdr v13 TUI integration');
  return {name,bytes};
 });
 return {exe,stamp,plugins};
}
const {opencodeFolderFiles:folderFiles,opencodeCreationFiles:creationFiles}=require('../tasks/task-scope-syntax.cjs');
function existingFolderPrompt(task,assignmentId){
 const targets=folderFiles(task.plainFolderFiles,true);
 return [
  'Edit only these existing files: '+targets.join(', ')+'.',
  'Goal: '+task.goal,
  'Use native read and small targeted edit calls with the exact relative name. Change only the necessary unique text, one edit at a time, rather than writing whole files. Never repeat a completed edit. Do not output file contents, create files, format, use Git, or run any other tool or test.',
  'Ignore the old readiness reply. Report blocked or failed if incomplete. Otherwise end with:',
  'HERDR_ASSIGNMENT_RESULT '+assignmentId+':{"outcome":"completed","requests":[]}'
 ].join('\n');
}
function creationPrompt(task,assignmentId){
 const files=creationFiles(task.plainFolderFiles);
 return [
  'Create only: '+files.join(', ')+'.',
  'Goal: '+task.goal,
  'Create one small scaffold per approved file, using a single native write with its exact relative filename. Extend longer files with small native edits of unique text, one at a time; do not send a second write to a file already created, or repeat a completed edit. Use only approved filenames; no other files, shell, formatting or tests.',
  'Ignore the old readiness reply. End with the line below, not a readiness token. Use blocked or failed for an incomplete task.',
  'HERDR_ASSIGNMENT_RESULT '+assignmentId+':{"outcome":"completed","requests":[]}'
 ].join('\n');
}
function directoryPrompt(task,role,detail,reportInstruction){
 // Keep the initial native v2 readiness turn short. Apply only this task's
 // pinned owner instructions in its actual ordinary directory assignment.
 return [
  'NEW ASSIGNMENT: your startup acknowledgment is finished. Do not repeat ROLE_READY or any previous readiness text. Use native file tools now to complete this objective.',
  'Work only inside the approved current directory. Create or edit as many files and subdirectories as the objective needs using native file tools. Preserve unrelated work; prefer targeted edits for existing files. Follow native approval prompts; never approve them yourself. No shell, external directories, other agents, or writes to report files.',
  'Objective: '+detail,
  task.workflow?'For this reviewed Edit step, a needed file change requires a native edit or write tool call and a successful result. Reading or describing a change is not a completed edit. If the tool cannot make the approved change, report Status: blocked. Do not retry or pretend it happened.':null,
  c().ownerGuidanceText(task.directoryAgentPlan?.[role]?.guidance),
  reportInstruction
 ].filter(Boolean).join('\n');
}
function directoryPermissions(record,task){
 const scope=require('../tasks/task-scope.cjs'),policy=require('../config/capability-approvals.cjs').DIRECTORY_FILE_POLICY;
 // Older approvals predate the capability grant and keep their exact former policy.
 const authorized=task?.directoryFilePolicy===policy;
 if(authorized&&(!record?.opencodeV2?.directoryEdit||record.opencodeV2.taskId!==task.id||
   !task.directoryCapabilityPlan?.[record.role]?.includes('edit')||!scope.directoryCanEdit(task,record.role)||scope.nativeDirectoryEdit(task,record.role)?.model!==record.model||
   !projects.equal(record.checkoutIdentity,task.checkoutIdentity)||!projects.samePath(record.cwd,task.checkoutIdentity.path)))
  throw new Error('The approved Edit capability is not bound to this directory worker.');
 if(authorized){
  projects.assertDirectory(task.checkoutIdentity,record.cwd);
  require('../tasks/directory-checkpoint.cjs').inspect(record.cwd);
 }
 const effect=authorized?'allow':'ask';
 const permissions=[{action:'*',resource:'*',effect:'deny'},
  {action:'read',resource:'*',effect},{action:'edit',resource:'*',effect}];
 // Preserve native sensitive environment-file prompts. Neither file grant
 // nor Routine grants shell, external access, or approval/sandbox changes.
 if(authorized)for(const action of ['read','edit'])permissions.push(
  {action,resource:'*.env',effect:'ask'},{action,resource:'*.env.*',effect:'ask'},
  {action,resource:'*.env.example',effect:'allow'});
 if(record?.reportTool===true)permissions.push({action:require('../assignments/report-tool.cjs').NATIVE,resource:'*',effect:'allow'});
 permissions.push({action:'external_directory',resource:'*',effect:'deny'});
 return permissions;
}
async function createProfile(record,{direct=false,qaFixture=null,ceoLaunch=null,qaTask=null,directoryTask=null}={}){
 if(!record.opencodeV2||!validManagedModel(record.model)||!record.checkoutIdentity)
  throw new Error('Unbound OpenCode 2.5 inspection request');
 const binding=record.opencodeV2,multi=binding.editPaths!==undefined,edit=multi||!!binding.editPath;
 const files=multi?require('../tasks/task-scope-syntax.cjs').nativeEditPaths({paths:binding.editPaths}):[binding.editPath||binding.readPath];
 const creating=binding.create===true,plainEdit=binding.plainEdit===true,directoryEdit=binding.directoryEdit===true;
 if(directoryEdit&&(direct||creating||plainEdit||edit||binding.readPath||binding.ceo||binding.qa||qaTask||ceoLaunch||
    directoryTask?.id!==binding.taskId||require('../tasks/task-scope.cjs').nativeDirectoryEdit(directoryTask,record.role)?.model!==record.model||
    !projects.equal(record.checkoutIdentity,directoryTask.checkoutIdentity))||!directoryEdit&&directoryTask)
  throw new Error('The exact owner directory approval is required for the OpenCode edit profile.');
 if(plainEdit&&(creating||!multi||JSON.stringify(folderFiles(files,true))!==JSON.stringify(files)))
  throw new Error('OpenCode requires the exact approved existing-folder file list.');
 if(creating&&(!multi||binding.beforeHashes||binding.editPath||binding.readPath||
   JSON.stringify(creationFiles(files))!==JSON.stringify(files)||
   require('../tasks/folder-checkpoint.cjs').inspect(record.cwd).dirty))
  throw new Error('OpenCode creation requires an empty, reviewed task folder.');
 const ceo=binding.ceo===true,managedQa=binding.qa===true;
 if(managedQa&&(direct||qaFixture||ceoLaunch||ceo||edit||binding.readPath||
    require('../tasks/task-scope.cjs').fixedQa(qaTask,'qa')?.model!==record.model||qaTask?.id!==binding.taskId||record.role!=='qa')||
    !managedQa&&qaTask)throw new Error('The exact task authorization is required for the managed fixed QA tool.');
 if(ceo&&(direct||qaFixture||edit||binding.readPath||!ceoLaunch)||!ceo&&ceoLaunch)
  throw new Error('The reviewed CEO broker requires its own file-free private profile.');
 const ceoProfile=ceo?require('./opencode-v2-ceo-lane.cjs').brokerProfile(record,ceoLaunch.task,ceoLaunch.brokerGrant,
  c().CONFIG_PATH,c().DATA_DIR):null;
 const checked=ceo||managedQa||directoryEdit?[]:files?.map(file=>({file,approved:creating?null:evidence.approvedFile(record.cwd,file)}));
 if(!checked||!creating&&checked.some(({file,approved})=>!approved||edit&&
    (multi?binding.beforeHashes?.[file]:binding.beforeHash)!==approved.hash))
  throw new Error('OpenCode 2.5 targets must match the approved unchanged files in this checkout');
 if(direct&&(multi||creating))throw new Error('A direct check must use exactly one existing fixture file.');
 if(qaFixture&&(!direct||edit||qaFixture.cwd!==record.cwd||qaFixture.file!==binding.readPath||
    qaFixture.fileHash!==checked[0].approved.hash))
  throw new Error('The fixed QA fixture is not bound to this private read-only session.');
 const {exe,stamp,plugins=[]}=direct?await verifyBinary(record.cwd):await verifyInstallation(record.cwd);
 const selected=(await listManagedOpenCodeModels()).find(entry=>entry.id===record.model);
 if(!selected)throw new Error('The selected OpenCode model is not reported by an available local provider. Refresh AI Connections.');
 const contextBudget=await require('./opencode-v2-context.cjs').contextProfile(selected,{role:edit||directoryEdit?'engineer':ceo?'ceo':managedQa||qaFixture?'qa':'reader'});
 const base=fs.mkdtempSync(path.join(profileBase(),'reader-'));
 if(!PROFILE.test(path.basename(base)))throw new Error('Unexpected OpenCode 2.5 profile name');
 const env=isolatedEnv(base),oc=path.dirname(env.OPENCODE_CONFIG);
 for(const {name,bytes} of plugins){
  const file=path.join(oc,name);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
 }
 const qaProfile=qaFixture?require('./opencode-v2-direct-qa.cjs').qaProfile(qaFixture):null;
 const managedQaProfile=managedQa?require('./opencode-v2-qa-store.cjs').createStore({profileRoot:base,grant:qaTask.capabilityQa}):null;
 const permissions=ceoProfile?.permissions||qaProfile?.permissions||managedQaProfile?.permissions||(directoryEdit?directoryPermissions(record,directoryTask):null)||[{action:'*',resource:'*',effect:'deny'},
  ...(creating?['edit']:edit?['read','edit']:['read']).flatMap(action=>checked.flatMap(({file,approved})=>
   [...new Set(creating?[file]:[file,approved.path,approved.path.replaceAll('\\','/')])]
    .map(resource=>({action,resource,effect:'allow'}))))];
 const model={providerID:selected.provider,id:selected.nativeId,variant:'default'};
 if(direct)fs.mkdirSync(oc,{recursive:true,mode:0o700});
 else fs.writeFileSync(path.join(oc,'cli.json'),JSON.stringify({plugins:['./herdr-opencode']}),{flag:'wx',mode:0o600});
 const settings={permissions,compaction:contextBudget.compaction,...(qaProfile?{mcp:qaProfile.mcp}:{}),...(creating||plainEdit||directoryEdit||managedQa||direct&&edit?{formatter:false}:{}),...(plainEdit||directoryEdit||managedQa||direct&&edit?{snapshots:false}:{}),providers:{[selected.provider]:{
  name:'MultiVision local provider',package:'aisdk:@ai-sdk/openai-compatible',
  settings:{baseURL:selected.baseURL,apiKey:'local-only'},
  models:{[selected.nativeId]:{name:selected.name,limit:contextBudget.limit}}
 }}};
 fs.writeFileSync(env.OPENCODE_CONFIG,JSON.stringify(settings),{flag:'wx',mode:0o600});
 const run=(args,timeoutMs)=>c().runCommand(exe,args,{cwd:record.cwd,env,timeoutMs});
 await probeVersion(run);
 const seed=JSON.parse(await run(['api','--standalone','POST','/api/session','--data',JSON.stringify({
  title:ceo?'MultiVision Standard CEO delegation':managedQa?'MultiVision fixed synthetic QA check':edit||directoryEdit?'MultiVision authorized Engineer edit':'MultiVision authorized single-file inspection',agent:AGENT,model,permissions
 })],15000)).data;
 if(!ID.test(seed?.id||''))throw new Error('OpenCode 2.5 did not create a valid native session');
 const raw=await run(evidence.v2ExportArgs(seed.id),10000);
 const exported=evidence.inspectV2Export(raw,seed.id,record.cwd);
 if(!exported||exported.messageCount!==0)throw new Error('New OpenCode 2.5 session was not empty or bound to the checkout');
 // Seeding or exporting an empty session must not contact the broker. Add the
 // Standard prompt-only broker only after confirming the exact empty native session.
 const report=directoryEdit&&record.reportTool===true?require('../assignments/report-tool.cjs'):null;
 const reportMcp=report?{servers:{[report.OPEN_NAME]:{type:'local',protocol:'legacy',codemode:false,cwd:record.cwd,command:[process.execPath,require('node:path').resolve(__dirname,'../assignments/report-tool.cjs'),record.role,'opencode']}}}:null;
 const scopedMcp=ceoProfile?.mcp||managedQaProfile?.mcp||reportMcp;
 if(scopedMcp)fs.writeFileSync(env.OPENCODE_CONFIG,JSON.stringify({...settings,mcp:scopedMcp}),{mode:0o600});
 return {base,exe,stamp,id:seed.id,contextBudget,fileHash:edit||ceo||managedQa||directoryEdit?undefined:checked[0].approved.hash};
}
function verifiedDirectRunner({base,exe,stamp},cwd){
 const env=isolatedEnv(base);
 const run=async(args,timeoutMs)=>{
  if(pinFile(exe)!==stamp||!projects.samePath(fs.realpathSync.native(base),base))
   throw new Error('The reviewed OpenCode binary or isolated profile changed.');
  const output=await c().runCommand(exe,args,{cwd,env,timeoutMs});
  if(pinFile(exe)!==stamp||!projects.samePath(fs.realpathSync.native(base),base))
   throw new Error('The reviewed OpenCode binary or isolated profile changed.');
  return output;
 };
 return run;
}
async function runDirectReadProbe({cwd,file,model,marker,fileHash}={}){
 const direct=require('./opencode-v2-direct-read.cjs');
 const approved=direct.approvedDirectRead({cwd,file,model,marker,fileHash});
 if(!approved)return {result:null,reason:'Choose a reviewed local model and an unchanged, regular file in the disposable project.'};
 let prepared;
 try{
  const record={cwd,model,checkoutIdentity:projects.directory(cwd),opencodeV2:{readPath:file}};
  prepared=await createProfile(record,{direct:true});
 }catch(error){
  const reason=error?.message;
  const safeReasons=['Use a disposable checkout without OpenCode configuration overrides',
   'Machine-wide OpenCode configuration needs separate review for this pilot',
   'This pilot needs the exact OpenCode 2.5.0 binary tested with Herdr',
   'The selected OpenCode model is not reported by an available local provider. Refresh AI Connections.',
   'OpenCode version mismatch; the pilot requires '+VERSION];
  return {result:null,reason:safeReasons.includes(reason)?reason:
   'Could not prepare a reviewed native OpenCode 2.5 session for the local read check.'};
 }
 const {id,fileHash:preparedHash}=prepared;
 if(preparedHash!==approved.hash)
  return {result:null,reason:'The approved file changed before the private OpenCode command started.'};
 return direct.runPreparedDirectRead({cwd,file,model,marker,fileHash:preparedHash,id,agent:AGENT,
  run:verifiedDirectRunner(prepared,cwd)});
}
async function runDirectEditProbe({cwd,file,model,beforeMarker,afterMarker,fileHash}={}){
 const direct=require('./opencode-v2-direct-edit.cjs');
 const plan=direct.approvedDirectEdit({cwd,file,model,beforeMarker,afterMarker,fileHash});
 if(!plan)return {result:null,reason:'Choose a reviewed local model and a disposable fixture containing one exact edit marker.'};
 let prepared;
 try{
  const record={cwd,model,checkoutIdentity:projects.directory(cwd),opencodeV2:{editPath:file,beforeHash:plan.beforeHash}};
  prepared=await createProfile(record,{direct:true});
 }catch{
  return {result:null,reason:'Could not prepare a reviewed native OpenCode 2.5 session for the synthetic edit.'};
 }
 return direct.runPreparedDirectEdit({cwd,file,model,beforeMarker,afterMarker,...plan,id:prepared.id,agent:AGENT,
  run:verifiedDirectRunner(prepared,cwd)});
}
async function runDirectQaProbe({cwd,file,model,expectedHash,fileHash}={}){
 const direct=require('./opencode-v2-direct-qa.cjs');
 const approved=direct.approvedDirectQa({cwd,file,model,expectedHash,fileHash});
 if(!approved)return {result:null,reason:'Choose a reviewed local model and an unchanged synthetic QA fixture.'};
 const qaFixture={cwd,file,expectedHash,fileHash:approved.hash,nonce:randomBytes(16).toString('hex')};
 let prepared;
 try{
  const record={cwd,model,checkoutIdentity:projects.directory(cwd),opencodeV2:{readPath:file}};
  prepared=await createProfile(record,{direct:true,qaFixture});
 }catch{
  return {result:null,reason:'Could not prepare the fixed zero-argument tool in the private OpenCode 2.5 session.'};
 }
 return direct.runPreparedDirectQa({...qaFixture,model,id:prepared.id,agent:AGENT,run:verifiedDirectRunner(prepared,cwd)});
}
function quote(s){return "'"+s.replaceAll("'","''")+"'";}
function paneSetup(base,exe,marker){
 const set=Object.entries(profileVars(base)).map(([k,v])=>'$env:'+k+'='+quote(v)).join('; ');
 // Keep Herdr's pane/pipe markers, not owner/API credentials. Only the
 // newly allocated and verified PowerShell pane receives these settings.
 return "Get-ChildItem Env: | Where-Object { $_.Name -notmatch '^HERDR_' -and $_.Name -match "+quote(secretKey)+
  " } | ForEach-Object { Remove-Item -LiteralPath ('Env:'+ $_.Name) }; "+set+
  "; $env:Path="+quote(path.dirname(exe)+";")+"+$env:Path; "+
  "$oc=Get-Command opencode -ErrorAction Stop | Select-Object -First 1; "+
  "if ($oc.CommandType -ne 'Application' -or $oc.Source -ine "+quote(exe)+
  ") { "+quote(marker+'_WRONG')+" } else { $ver=& $oc.Source --version; "+
  "if ($LASTEXITCODE -ne 0) { "+quote(marker+'_ERROR')+" } elseif ($ver -ne 'opencode v2.5.0') { "+
  quote(marker+'_WRONG')+" } else { "+quote(marker)+" } }";
}
async function shell(record,{firstLaunch=false}={}){
 const all=(await c().herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
 const pane=(await c().herdr(['pane','get',record.paneId],{timeoutMs:5000})).result?.pane;
 const info=(await c().herdr(['pane','process-info','--pane',record.paneId],{timeoutMs:5000})).result?.process_info;
 const {observeIdleShell,verifyShell}=require('../lifecycle/worker-exit-proof.cjs');
 const pid=(firstLaunch?observeIdleShell:verifyShell)(record,all,pane,info);
 if(firstLaunch&&typeof pane.terminal_id==='string'&&pane.terminal_id)record.opencodeV2.terminalId=pane.terminal_id;
 if(!['powershell.exe','pwsh.exe'].includes(info.foreground_processes[0].name?.toLowerCase()))
  throw new Error('OpenCode 2.5 pilot requires an owned PowerShell pane');
 return pid;
}
async function start(record,timeoutMs,{persistLaunch,active,getStatus,brokerGrant,task}={}){
 if(!Number.isInteger(timeoutMs)||timeoutMs<=3000||timeoutMs>300000||
    record.phase!=='workspace_created'||!record.opencodeV2||Object.hasOwn(record.opencodeV2,'shellPid')||
    record.resumeSessionId||record.opencodeSessionId||typeof persistLaunch!=='function'||typeof active!=='function')
  throw new Error('OpenCode 2.5 requires a fresh persisted owner-reviewed launch');
 // Only a fresh allocation can acquire its first shell pin; exit always compares it.
 if(!await active())throw new Error('Owner task ended before OpenCode 2.5 startup');
 const shellPid=await shell(record,{firstLaunch:true});
 const {base,exe,stamp,id,fileHash,contextBudget}=await createProfile(record,record.opencodeV2.ceo?{ceoLaunch:{brokerGrant,task}}:record.opencodeV2.qa?{qaTask:task}:record.opencodeV2.directoryEdit?{directoryTask:task}:{});
 Object.assign(record.opencodeV2,{profile:path.basename(base),exeStamp:stamp,fileHash,shellPid,contextBudget:{source:contextBudget.source,...contextBudget.limit}});
 record.opencodeSessionId=id;
 await persistLaunch();
 if(!await active())throw new Error('Owner task ended before OpenCode 2.5 startup');
 const marker='MV2_PIN_'+randomBytes(8).toString('hex');
 if(await shell(record)!==shellPid)throw new Error('Original specialist shell was replaced');
 await c().herdr(['pane','run',record.paneId,paneSetup(base,exe,marker)],{timeoutMs:8000,allowV2Action:true});
 let pinned=false;
 const probeDeadline=Date.now()+VERSION_PROBE_MS;
 do{
  const text=await c().readHerdrPane(record.paneId,'visible',40,{timeoutMs:3000});
  const lines=text.split(/\r?\n/).map(line=>line.trim());
  if(lines.includes(marker+'_WRONG'))throw new Error('OpenCode executable or version mismatch in the owned pane; no worker started');
  if(lines.includes(marker+'_ERROR'))throw new Error('OpenCode version probe failed in the owned pane; no worker started');
  if(lines.includes(marker)){
   try{pinned=await shell(record)===shellPid;}catch{}
   if(pinned)break;
  }
  await c().sleep(250);
 }while(Date.now()<probeDeadline);
 if(!pinned)throw new Error('OpenCode version probe or shell verification did not finish in time; no worker started');
 if(pinFile(exe)!==stamp)throw new Error('Reviewed OpenCode binary changed after the probe; no worker started');
 if(!await active())throw new Error('Owner task ended before OpenCode 2.5 startup');
 // The Herdr CLI can lose the agent alias immediately after its server
 // accepted start (notably during the reviewed Windows TUI bootstrap).
 // Reconcile only the original pinned process; never send start again.
 const result=await require('./opencode-v2-startup-recovery.cjs').launchOrReconcile(record,{
  launch:()=>c().herdr(['agent','start',record.name,'--kind','opencode','--pane',record.paneId,
   '--timeout',String(timeoutMs),'--','--standalone','--session',id],{timeoutMs:timeoutMs+20000,allowV2Action:true}),
  active:async()=>{if(pinFile(exe)!==stamp)throw Error('Reviewed OpenCode binary changed during startup');return active();},
  observe:async budget=>{
   const until=Date.now()+budget,probe=async args=>{
    const remaining=until-Date.now();if(remaining<=0)throw Error('Observation budget expired');
    return (await c().herdr(args,{timeoutMs:Math.min(1500,remaining)})).result;
   };
   // An unavailable read can clear during registration. Contradictory
   // returned identities are rejected by the observer, not swallowed here.
   try{
    const roster=(await probe(['agent','list']))?.agents,pane=(await probe(['pane','get',record.paneId]))?.pane,
     processInfo=(await probe(['pane','process-info','--pane',record.paneId]))?.process_info;
    if(!roster||!pane||!processInfo)return null;
    return {roster,pane,processInfo};
   }catch{return null;}
  },
  rename:(paneId,name,budget)=>c().herdr(['agent','rename',paneId,name],{timeoutMs:Math.min(5000,budget)}),
  assertDirectory:(_record,cwd)=>projects.assertDirectory(record.checkoutIdentity,cwd),
  timeoutMs:Math.min(timeoutMs,20000),intervalMs:250,sleep:c().sleep
 });
 if(result.recovered)return result.response; // observed original launch, not a fabricated CLI success
 const launch=result.response;
 const deadline=Date.now()+Math.min(timeoutMs,20000);
 do{
  const live=await getStatus(record,5000,{awaitV2Identity:true});
  if(live.agent_status==='blocked')throw new Error('OpenCode 2.5 is blocked; inspect the owned pane');
  if(live.interactive_ready&&['idle','done'].includes(live.agent_status)&&identity(live)===id)return launch;
  if(Date.now()>=deadline)break;
  await c().sleep(250);
 }while(true);
 throw new Error('Herdr did not report the exact OpenCode 2.5 session; inspect the owned pane');
}
async function exportSession(record,id){
 try{
  if(id!==record.opencodeSessionId||!PROFILE.test(record.opencodeV2?.profile||''))return null;
  const exe=installed(),base=path.join(profileBase(),record.opencodeV2.profile);
  if(pinFile(exe)!==record.opencodeV2.exeStamp||!projects.samePath(fs.realpathSync.native(base),base))return null;
  assertNoProjectOverlay(record.cwd);
  const directoryWork=record.opencodeV2.directoryEdit===true;
  const raw=await c().runCommand(exe,evidence.v2ExportArgs(id),{cwd:record.cwd,env:isolatedEnv(base),timeoutMs:directoryWork?30000:10000,...(directoryWork?{maxStdoutChars:16*1024*1024}:{})});
  return evidence.inspectV2Export(raw,id,record.cwd,{directoryWork})?raw:null;
 }catch{return null;}
}
function managedQaStore(record){
 if(record?.role!=='qa'||record.opencodeV2?.qa!==true||!PROFILE.test(record.opencodeV2.profile||''))
  throw new Error('The exact private OpenCode QA store is not bound to this worker.');
 return path.join(profileBase(),record.opencodeV2.profile,'managed-qa');
}
module.exports={VERSION,AGENT,directoryPermissions,managedQaStore,MODEL,MODEL_ID,MODEL_BASE_URL,eligibleReadRoles,eligibleEngineer,eligibleDirectoryEditor,verifyInstallation,verifyBinary,validateSelection,probeVersion,start,exportSession,runDirectReadProbe,runDirectEditProbe,runDirectQaProbe,identity,installed,folderFiles,creationFiles,creationPrompt,existingFolderPrompt,directoryPrompt};
