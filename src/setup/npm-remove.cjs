'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {createInterface}=require('node:readline');
const {runCommand}=require('../process-command.cjs');
const {runWindows,packageProcesses}=require('./package-process-inventory.cjs');
const {singleLine}=require('./preflight-output.cjs');
const {reviewData,deleteData}=require('./npm-remove-data.cjs');
const {recordedSessions}=require('./integration-blockers.cjs');
const {createRemovalPreparation,assertCompatibilityIdle}=require('./removal-preparation.cjs');
const receipt='.multivision-herdr-files';
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
const regular=p=>fs.lstatSync(p,{throwIfNoEntry:false})?.isFile()===true;
const hash=value=>createHash('sha256').update(value).digest('base64');
const exact=p=>same(fs.realpathSync.native(p),p);

function herdrPlan(localAppData){
 if(!localAppData||!path.isAbsolute(localAppData)||/[;\r\n]/.test(localAppData))throw new Error('Invalid Herdr install directory.');
 return readHerdrReceipt(path.resolve(localAppData,'Programs','MultiVision Herdr'));
}
function readHerdrReceipt(root){
 const manifest=path.join(root,receipt);
 if(!fs.lstatSync(root,{throwIfNoEntry:false}))return null;
 const invalid=()=>new Error('Herdr installation ownership could not be verified. It was not removed.');
 if(!fs.lstatSync(root).isDirectory()||!exact(root)||!regular(manifest)||!exact(manifest)||fs.statSync(manifest).size>262144)throw invalid();
 const raw=fs.readFileSync(manifest), files=new Map(), dirs=new Set();
 for(const row of raw.toString('utf8').split(/\r?\n/)){
  const item=/^([A-Za-z0-9+/]{43}=) ([A-Za-z0-9_. /-]+)$/.exec(row);
  if(!item)throw invalid();
  const parts=item[2].split('/'), key=item[2].toLowerCase();
  if(parts.some(part=>!part||/[. ]$/.test(part)||/^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|$)/i.test(part))||
     key===receipt||files.has(key)||files.size>=500)throw invalid();
  files.set(key,item[1]);
  for(let n=1;n<parts.length;n++)dirs.add(parts.slice(0,n).join('/').toLowerCase());
 }
 if(!files.has('herdr.exe'))throw invalid();
 let seen=0,total=0;
 function visit(dir){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   const file=path.join(dir,entry.name),rel=path.relative(root,file).split(path.sep).join('/'),key=rel.toLowerCase();
   if(!exact(file)||entry.isSymbolicLink())throw invalid();
   if(entry.isDirectory()&&dirs.has(key)){visit(file);continue;}
   if(!entry.isFile())throw invalid();
   if(file===manifest)continue;
   total+=fs.statSync(file).size;
   if(!files.has(key)||total>268435456||hash(fs.readFileSync(file))!==files.get(key))throw invalid();
   seen++;
  }
 }
 visit(root);
 if(seen!==files.size)throw invalid();
 return {root,revision:hash(raw)};
}

async function herdrIdle(){
 // Count every Herdr executable, including clients and separate profiles.
 const value=await runWindows("$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process -Filter \"Name = 'herdr.exe'\").Count");
 if(value!=='0')throw new Error('Herdr is running or could not be checked. Close Herdr before removing its package.');
}
async function herdrProcessCount(){
 const value=await runWindows(`$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process -Filter "Name = 'herdr.exe'").Count`);
 if(!/^\d+$/.test(value))throw new Error('Herdr process inventory is unavailable.');
 return Number(value);
}
// Independent process and endpoint verification, not the installation receipt,
// authorizes a graceful stop. The native reviewer proves each idle shell
// and revalidates its ownership; an attached client or active work blocks it.
async function reviewIdleHerdrServer(review,env=process.env,{
 count=herdrProcessCount,inspect=herdrPlan,readState=()=>require('../common.cjs').readState(),
 createFinder=options=>require('../../dashboard/herdr-sessions.cjs').createSessionFinder(options)
}={}){
 if(await count()!==1)throw new Error('Herdr processes are ambiguous. Stop them manually after review.');
 const current=inspect(env.LOCALAPPDATA);
 if(!current||current.root!==review.root||current.revision!==review.revision)throw new Error('Herdr installation changed after review.');
 const finder=createFinder({env:{...env,HSO_HERDR_BIN:path.join(review.root,'herdr.exe')}});
 const proof=await finder.review('default',readState());
 if(!proof.default||!Number.isSafeInteger(proof.workspaceCount)||proof.workspaceCount<0||!Array.isArray(proof.idlePanes)||
    proof.idlePanes.some(p=>!Array.isArray(p)||typeof p[0]!=='string')||new Set(proof.idlePanes.map(p=>p[0])).size!==proof.workspaceCount)
  throw new Error('Herdr workspace review could not be verified. It was kept.');
 return {finder,proof};
}
async function stopIdleHerdrServer(review,stop,env=process.env,{count=herdrProcessCount,inspect=herdrPlan,readState=()=>require('../common.cjs').readState(),idle=herdrIdle}={}){
 if(await count()!==1)throw new Error('Herdr process inventory changed after review.');
 const current=inspect(env.LOCALAPPDATA);
 if(!current||current.root!==review.root||current.revision!==review.revision)throw new Error('Herdr installation changed after review.');
 const result=await stop.finder.apply(stop.proof,readState());
 if(result.state!=='stopped')throw new Error('Herdr stop was not verified.');
 await idle();
}
// Removing the package is stricter than just changing its integration settings.
// A retained dashboard or worker must not lose the files it is still using.
async function ensurePackageIdle(root,{ensureIdle=()=>require('./setup-lifecycle.cjs').ensureIdle(),
 readState=()=>require('../common.cjs').readState(),runnerActive=pid=>require('../common.cjs').runnerActive(pid),processCount=packageProcesses}={}){
 await ensureIdle();
 function reviewCurrent(){
  const state=readState();
  assertCompatibilityIdle(state);
  const entries=recordedSessions(state,runnerActive);
  if(!entries)throw new Error('Cannot verify saved MultiVision sessions or workers. Run multivision setup blockers for details.');
  if(entries.some(entry=>entry.reasons.some(reason=>reason!=='retained_agent')))
   throw new Error('Finish active MultiVision work before removing the package. Run multivision setup blockers for details.');
  if(entries.some(entry=>entry.reasons.includes('retained_agent')))
   throw new Error('Close or verify exit of the retained MultiVision agents before removing the package. Run multivision setup blockers for details.');
 }
 reviewCurrent();
 const count=await processCount(root);
 if(!Number.isSafeInteger(count)||count<0)throw new Error('Cannot verify MultiVision package processes.');
 if(count!==0)
  throw new Error('Close other MultiVision dashboards, sessions and MCP processes before removing the package. Run multivision setup blockers for details.');
 // Native process inspection is asynchronous. Recheck durable work afterwards.
 reviewCurrent();
}
const removePathScript=[
 "$ErrorActionPreference='Stop'",
 "$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
 "if ($null -eq $key) { exit 0 }",
 "try {",
 "  $old=$key.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
 "  if ($null -eq $old) { exit 0 }",
 "  $kind=$key.GetValueKind('Path')",
 "  if ($old -isnot [string] -or $kind -notin 'String','ExpandString') { throw 'Unexpected user PATH type.' }",
 "  $entries=@($old.Split(';') | Where-Object { [Environment]::ExpandEnvironmentVariables($_.Trim().Trim([char]34)).TrimEnd('\\','/') -ine $env:MV_HERDR_REMOVE })",
 "  $next=$entries -join ';'",
 "  if ($next -cne $old) { $key.SetValue('Path',$next,$kind) }",
 "} finally { $key.Dispose() }"
].join('\n');
async function removeHerdr(review,localAppData,{idle=herdrIdle,removePath=root=>runWindows(removePathScript,{MV_HERDR_REMOVE:root})}={}){
 await idle();
 const current=herdrPlan(localAppData);
 if(!current||current.root!==review.root||current.revision!==review.revision)throw new Error('Herdr installation changed after review. It was not removed.');
 const parent=path.dirname(current.root), staged=path.join(parent,'.mv-herdr-remove-'+randomUUID());
 if(!exact(parent)||path.dirname(staged)!==parent||fs.lstatSync(staged,{throwIfNoEntry:false}))throw new Error('Herdr removal path could not be verified.');
 fs.renameSync(current.root,staged);
 try{
  await idle();
  if(readHerdrReceipt(staged)?.revision!==review.revision)throw new Error('Herdr package changed during removal.');
  await removePath(current.root);
 }
 catch(error){
  if(!fs.lstatSync(current.root,{throwIfNoEntry:false})&&exact(staged))fs.renameSync(staged,current.root);
  throw error;
 }
 if(!exact(staged)||path.dirname(fs.realpathSync.native(staged))!==parent)
  throw new Error('Herdr was moved out of PATH; review the remaining package files manually.');
 // PATH is already updated: do not roll it back or delete changed files.
 try{await idle();}
 catch{throw new Error('Herdr was moved out of PATH, but its runtime status is no longer verified. Review the retained directory: '+staged);}
 try{if(readHerdrReceipt(staged)?.revision!==review.revision)throw new Error('Changed');}
 catch{throw new Error('Herdr was moved out of PATH, but staged files changed. Review the retained directory: '+staged);}
 fs.rmSync(staged,{recursive:true,force:false});
 if(fs.lstatSync(current.root,{throwIfNoEntry:false})||fs.lstatSync(staged,{throwIfNoEntry:false}))
  throw new Error('Herdr removal could not be verified.');
}

function askOwner(prompt,input,output){
 const rl=createInterface({input,output});
 return new Promise(resolve=>{
  rl.once('close',()=>resolve(null));
  rl.once('SIGINT',()=>rl.close());
  rl.question(prompt,answer=>{resolve(answer.trim());rl.close();});
 });
}
const affirmative=answer=>/^y(es)?$/i.test(answer||'');
async function guidedRemove(args,{
 platform=process.platform, input=process.stdin,output=process.stdout,env=process.env,write=console.log,
 root, prefix, npm, ask=prompt=>askOwner(prompt,input,output), lock, idle, previewCodex, applyCodex, verifyCodex,
 plan=()=>herdrPlan(env.LOCALAPPDATA), reviewHerdrIdle=herdrIdle, reviewHerdrStop=review=>reviewIdleHerdrServer(review,env),
 stopHerdr=(review,stop)=>stopIdleHerdrServer(review,stop,env), removeManaged=review=>removeHerdr(review,env.LOCALAPPDATA),
 run=runCommand,reviewApplicationData,cleanupApplicationData,prepareRemoval
}={}){
 if(args.length)throw new Error('Usage: multivision remove');
 if(platform!=='win32'||input.isTTY!==true||output.isTTY!==true||
    ['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'].some(key=>env[key]))
  throw new Error('Run guided removal in an interactive Windows owner terminal outside Herdr.');
 const c=require('../common.cjs'), pkg=require('../../package.json'), lifecycle=require('./setup-lifecycle.cjs');
 root ||= c.ROOT;
 const locate=prefix||(()=>require('./npm-update.cjs').globalPrefix(root,pkg.name));
 const installPrefix=locate();
 const executable=path.join(root,'src','cli.cjs');
 const manifest=path.join(root,'package.json');
 const verified=()=>locate()===installPrefix&&exact(root)&&regular(executable)&&exact(executable)&&
  regular(manifest)&&exact(manifest)&&JSON.parse(fs.readFileSync(manifest,'utf8')).name===pkg.name;
 if(!verified())throw new Error('This global npm installation could not be verified.');
 npm ||= path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
 if(!regular(npm)||!exact(npm))throw new Error('Bundled npm could not be verified.');
 // Only the native default guard enables preparation automatically. Legacy
 // injected idle fixtures and overridden data/config keep their old contract.
 if(!idle&&!prepareRemoval&&!env.HSO_DATA_DIR&&!env.HSO_CONFIG&&!env.HSO_TEST_MODE&&
    env.LOCALAPPDATA&&path.isAbsolute(env.LOCALAPPDATA)&&same(c.DATA_DIR,path.join(env.LOCALAPPDATA,'HerdrSessionOrchestrator'))){
  prepareRemoval=async options=>{
   const owner=c.localOwnerId(),team=require('../team-recovery.cjs');
   const control=require('./dashboard-control.cjs').createDashboardControl({data:c.DATA_DIR,root,owner});
   return createRemovalPreparation({root,owner,ownerId:c.localOwnerId,readState:c.readState,runnerActive:c.runnerActive,
    processInventory:require('./package-process-inventory.cjs').packageProcessInventory,control,
    reviewTeams:team.reviewAllTeams,applyTeams:team.applyAllTeams,
    verifyEndpoint:()=>require('../../dashboard/herdr-sessions.cjs').createSessionFinder({env}).defaultWorkspaceRoster(),
    verifyInstallation:verified}).offer(options);
  };
 }
 idle ||= ()=>ensurePackageIdle(root);
 lock ||= c.withStateLock;
 previewCodex ||= lifecycle.previewCodexDisconnectionForPackageRemoval;
 applyCodex ||= lifecycle.applyCodexDisconnection;
 verifyCodex ||= lifecycle.verifyCodexReadyForPackageRemoval;
 async function codexReady(){
  try { return await verifyCodex(); }
  catch(error) { throw new Error('MultiVision was not uninstalled because its Codex integration could not be verified: '+error.message); }
 }
 try{await idle();}
 catch(error){
  if(!prepareRemoval)throw error;
  const outcome=await prepareRemoval({ask,write});
  if(outcome==='cancelled')return {cancelled:true};
  if(outcome!=='attempted')throw error;
  // No close result can bypass the original integration and process guard.
  await idle();
 }
 const reviewed=await previewCodex();
 if(!reviewed||typeof reviewed.revision!=='string')throw new Error('Codex integration could not be verified.');
 const codexConnected=!reviewed.summary.files.every(file=>file.state==='absent');
 write('MultiVision remove\n\n  Project data and independent integrations will be kept.\n');
 const codex=codexConnected?await ask('Disconnect Codex (MCP and hooks)? [y/N] '):'';
 if(codex===null)return {cancelled:true};
 if(codexConnected&&!affirmative(codex)&&!await codexReady()){
  write('Codex is still connected. Disconnect it to uninstall MultiVision without leaving broken hooks.');
  return {cancelled:true};
 }
 let herdr,stop;
 try{
  herdr=plan();
  if(herdr){
   try{await reviewHerdrIdle();}
   catch{stop=await reviewHerdrStop(herdr);}
  }
 }catch(error){herdr=null;stop=null;write('  [!] Herdr kept: '+singleLine(error.message));}
 if(stop?.proof?.workspaceCount>0){
  const shells=stop.proof.idlePanes.filter(p=>p[5]!==null).length;
  write('  [!] Stopping Herdr will close '+shells+' idle '+(shells===1?'terminal':'terminals')+'. Unsaved terminal history may be lost.');
 }
 const answer=herdr?await ask(stop?'Stop and remove Herdr? [y/N] ':'Remove Herdr installed by MultiVision? [y/N] '):'';
 if(answer===null)return {cancelled:true};
 if(!affirmative(await ask('Remove MultiVision? [y/N] ')))return {cancelled:true};
 write('\nRemoving');
 await idle();
 if(affirmative(codex)){
  const result=await applyCodex(reviewed.revision,()=>{});
  if(result.cancelled)return {cancelled:true};
  if(result.changed)write('  [OK] Codex disconnected');
 }
 // Capture configured project and recorded checkout paths before package
 // removal; never delete a selected category containing a known owner project.
 let dataOptions;
 if(!reviewApplicationData&&env.LOCALAPPDATA&&!env.HSO_DATA_DIR&&!env.HSO_CONFIG&&!env.HSO_TEST_MODE){
  try{
   const configured=c.config()?.projects||[], state=c.readState(),protectedPaths=[];
   for(const project of configured)if(typeof project.path==='string'&&path.isAbsolute(project.path))protectedPaths.push(project.path);
   for(const session of Object.values(state.sessions||{})){
    for(const task of session.tasks||[])for(const folder of [task.checkoutIdentity?.path,task.projectIdentity?.path,task.workspacePath])
     if(typeof folder==='string'&&path.isAbsolute(folder))protectedPaths.push(folder);
   }
   dataOptions={root:c.DATA_DIR,localAppData:env.LOCALAPPDATA,protectedPaths};
  }catch{write('  [!] Local data cleanup unavailable: project locations could not be verified.');}
 }
 reviewApplicationData ||= async()=>dataOptions?reviewData(dataOptions):null;
 cleanupApplicationData ||= async reviewed=>deleteData(reviewed,{...dataOptions,ensureIdle:async()=>{
  if(fs.existsSync(executable)||fs.existsSync(manifest))throw Error('MultiVision was reinstalled after review.');
  await idle();
  const state=c.readState();
  if(state.dashboardCompatibilityBatches?.some(r=>r.status==='running')||
     state.dashboardDirectRoleTests?.some(r=>!r.finishedAt&&r.deadline>Date.now()))throw Error('Finish the active compatibility checks first.');
  await herdrIdle();
 }});
 let herdrRemoved=false;
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'multivision-remove-'));
 try{
  const outcome=await lock(async()=>{
   await idle();
   if(!verified())throw new Error('The npm installation changed after review.');
   const requireDisconnected=async()=>{
    if(!await codexReady())throw new Error('MultiVision was not uninstalled because its Codex integration is still connected. Review and disconnect it first.');
   };
   await requireDisconnected();
   if(herdr&&affirmative(answer)){
    try{if(stop)await stopHerdr(herdr,stop);await removeManaged(herdr);herdrRemoved=true;write('  [OK] Herdr removed');}
    catch(error){write('Herdr removal did not complete: '+singleLine(error.message));throw new Error('MultiVision npm package was not removed. Review the Herdr status before retrying. Decline Herdr removal if you only want to remove MultiVision.');}
   }
   if(herdrRemoved)await requireDisconnected();
   await idle();
   await run(process.execPath,[npm,'uninstall','--global','--prefix',installPrefix,pkg.name,
    '--offline','--ignore-scripts','--no-audit','--no-fund','--cache',path.join(work,'npm-cache')],
    {cwd:work,timeoutMs:60000,env:{...env,npm_config_update_notifier:'false'}});
   if(fs.lstatSync(executable,{throwIfNoEntry:false})||fs.lstatSync(path.join(root,'package.json'),{throwIfNoEntry:false}))
    throw new Error('npm returned, but the MultiVision package is still present.');
   return {removed:true,herdrRemoved};
  });
  // Package removal and its lock have completed. Review only current data;
  // failure or refusal keeps remaining files and never undoes the uninstall.
  try{
   const data=await reviewApplicationData();
   if(data){
    const keep=await ask('Keep MultiVision application data? [Y/n] ');
    if(!/^n(o)?$/i.test(keep||'')){
     write('  MultiVision application data retained.');
     return outcome;
    }
    write('Optional local data cleanup (permanent)');
    write('  Location: '+data.root);
    // Summarize the already-reviewed selection only; never use these labels
    // to decide which files may be removed.
    const groups=[
     ['Settings and task history',/^(setup|state\.json|capability\.key|reset-backups|end-[a-f0-9]{10}\.pending)$/],
     ['Compatibility test data and test workspaces',/^(capability-|managed-codex-compatibility$|opencode-v2-pilot$|opencode-demo$)/],
     ['Reports and diagnostics',/^(reports|diagnostics|events\.jsonl|cleanup-latest\.json|cleanup\.jsonl(?:\.1)?)$/],
     ['Connection caches and dashboard data',/^(connection-cache|clients|dashboard-control|dashboard-background)$/]
    ];
    const labels=groups.filter(([,pattern])=>data.selected.some(name=>pattern.test(name))).map(([label])=>label);
    if(data.selected.some(name=>!groups.some(([,pattern])=>pattern.test(name))))labels.push('Other reviewed application data');
    write('  Permanently delete: '+labels.join('; ')+'.');
    write('  Keep: Project files and worktrees, checkout archives, user artifacts and unrecognized data.');
    write('  Close Herdr first. This cleanup cannot be undone.');
    const consent=await ask('Type yes to permanently delete the reviewed application data; Enter keeps it: ');
    if(/^yes$/i.test(consent||'')){
     await cleanupApplicationData(data);
     write('  [OK] Reviewed MultiVision application data removed. Reinstallation will use fresh settings.');
     return {...outcome,dataRemoved:true};
    }
   }
  }catch(error){write('  [!] Local data cleanup not completed; remaining files kept: '+singleLine(error.message));}
  return outcome;
 }finally{
  if(exact(work)&&path.dirname(work)===fs.realpathSync.native(os.tmpdir()))fs.rmSync(work,{recursive:true,force:true});
 }
}
module.exports={guidedRemove,herdrPlan,removeHerdr,ensurePackageIdle,reviewIdleHerdrServer,stopIdleHerdrServer,packageProcesses,herdrProcessCount};
