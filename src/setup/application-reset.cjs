'use strict';
// Reset moves reviewed app-owned state to a private backup. It never deletes
// projects, worktrees, installed tools, native credentials or unrelated config.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const reservation=require('../recovery/runner-reservation.cjs');
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const problem=message=>Object.assign(Error(message),{status:409});
const specs={
 'state.json':'Task history, teams, saved approvals and test results',
 'connection-cache':'Connection and model result cache',
 'capability-test-workspace':'Compatibility test workspace (contents backed up)',
 'clients':'Local MultiVision client registrations',
 'capability.key':'MultiVision capability key',
 'diagnostics':'Local diagnostic history',
 'reports':'Task reports',
 'events.jsonl':'Event history',
 'cleanup-latest.json':'Cleanup status',
 'cleanup.jsonl':'Cleanup history',
 'cleanup.jsonl.1':'Older cleanup history',
 'capability-edit-lock':'Compatibility test lock records'
};
// Shared configuration, task state, reports and client pins are a linked group.
const groups={application:'Application settings and task data',connections:'Connection and model cache',workspace:'Compatibility test workspace',diagnostics:'Diagnostic and cleanup history'};
const groupOf=name=>name==='connection-cache'?'connections':['capability-test-workspace','capability-edit-lock'].includes(name)?'workspace':['diagnostics','events.jsonl','cleanup-latest.json','cleanup.jsonl','cleanup.jsonl.1'].includes(name)?'diagnostics':'application';
const folders=new Set(['connection-cache','capability-test-workspace','clients','diagnostics','reports','capability-edit-lock']);
const fileInfo=target=>{
 const st=fs.lstatSync(target,{bigint:true,throwIfNoEntry:false});
 if(!st)return null;
 if(st.isSymbolicLink()||!same(fs.realpathSync.native(target),target)||(!st.isFile()&&!st.isDirectory())||st.ino===0n||st.isFile()&&st.nlink!==1n)
  throw problem('A reset location could not be verified. Nothing was changed.');
 return {kind:st.isDirectory()?'dir':'file',pin:[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].map(String)};
};
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function context({data,config}){
 if(!p.isAbsolute(data)||!p.isAbsolute(config)||p.basename(config)!=='organization.json'||
    !/^[a-f0-9]{64}$/.test(p.basename(p.dirname(config)))||
    !same(p.dirname(p.dirname(config)),p.join(data,'setup'))||fileInfo(data)?.kind!=='dir'||
    fileInfo(p.join(data,'setup'))?.kind!=='dir'||fileInfo(p.dirname(config))?.kind!=='dir')throw problem('Reset requires the normal private MultiVision settings location.');
 return {data,config};
}
function inventory(ctx){
 const {data,config}=context(ctx),rows=[];
 const add=(target,name,label,kind)=>{
  const info=fileInfo(target);
  if(!info)return;
  if(info.kind!==kind)throw problem('A reset location has unexpected contents or type. Nothing was changed.');
  rows.push({target,name,label,group:groupOf(name),info});
 };
 add(config,'organization.json','Project registrations and settings','file');
 for(const [name,label] of Object.entries(specs))add(p.join(data,name),name,label,folders.has(name)?'dir':'file');
 for(const name of fs.readdirSync(data).filter(name=>/^end-[a-f0-9]{10}\.pending$/.test(name)).sort())
  add(p.join(data,name),name,'Old session markers','file');
 return rows;
}
const revision=rows=>crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
function privateDirectory(dir){
 if(process.platform==='win32')require('../private-windows-storage.cjs').createPrivateWindowsDirectory(dir);
 else fs.mkdirSync(dir,{mode:0o700});
 if(fileInfo(dir)?.kind!=='dir')throw problem('Reset backup could not be verified.');
}
function checkPrivate(dir){
 if(process.platform==='win32')require('../private-windows-storage.cjs').assertPrivateWindowsAcl(dir);
 else if(fs.statSync(dir).mode&0o077)throw problem('Reset backup is not private.');
}
async function review(ctx,{ensureIdle}){
 await ensureIdle();
 const rows=inventory(ctx);
 return {revision:revision(rows),items:[...new Set(rows.map(row=>row.label))],count:rows.length,groups:Object.entries(groups).filter(([id])=>rows.some(row=>row.group===id)).map(([id,label])=>({id,label,items:[...new Set(rows.filter(row=>row.group===id).map(row=>row.label))]}))};
}
async function apply(ctx,reviewed,{ensureIdle,ensureBefore=ensureIdle,beforeReset=async()=>{},lock,verifyOwner=()=>{},makeDirectory=privateDirectory,verifyDirectory=checkPrivate,move=fs.renameSync,selection}){
 return lock(async()=>{
  verifyOwner();await ensureBefore();
  const allRows=inventory(ctx);
  if(!reviewed||reviewed.revision!==revision(allRows)||!allRows.length)throw problem('Reset review changed or expired. Review it again.');
  const available=new Set(allRows.map(row=>row.group)),chosen=selection===undefined?[...available]:selection;
  if(!Array.isArray(chosen)||!chosen.length||new Set(chosen).size!==chosen.length||chosen.some(id=>!available.has(id)))throw problem('Select at least one reviewed reset category.');
  const rows=allRows.filter(row=>chosen.includes(row.group));
  const root=p.join(ctx.data,'reset-backups');
  if(!fileInfo(root))makeDirectory(root);
  if(fileInfo(root)?.kind!=='dir')throw problem('Reset backup location could not be verified.');
  verifyDirectory(root);
  const backup=p.join(root,'reset-'+crypto.randomUUID());
  makeDirectory(backup);verifyDirectory(backup);
  const manifest=p.join(backup,'manifest.json'),backupIdentity=fileInfo(backup).pin.slice(0,2);
  const journal={schema:1,createdAt:new Date().toISOString(),items:rows.map(({target,name,label})=>({target,name,label})),state:'prepared'};
  const encode=value=>JSON.stringify(value,null,2);
  fs.writeFileSync(manifest,encode(journal),{mode:0o600,flag:'wx',flush:true});
  const prepared=fileInfo(manifest);
  if(prepared?.kind!=='file')throw problem('Prepared reset backup journal could not be verified.');
  function verifyBackup(){
   const actual=fileInfo(backup);
   if(actual?.kind!=='dir'||!eq(actual.pin.slice(0,2),backupIdentity))throw problem('Reset backup identity changed. Review the retained backup.');
  }
  function verifyJournal(){
   verifyBackup();
   if(!eq(fileInfo(manifest),prepared))throw problem('Reset backup journal changed. Review the retained backup.');
  }
  function finishJournal(state){
   // Preserve the prepared receipt on interruption: never truncate it in place.
   // An unexpected replacement is not our journal and must not be overwritten.
   verifyJournal();verifyDirectory(backup);verifyJournal();
   const staged=p.join(backup,'manifest-'+crypto.randomUUID()+'.pending');
   fs.writeFileSync(staged,encode({...journal,state,finishedAt:new Date().toISOString()}),{mode:0o600,flag:'wx',flush:true});
   const stagedInfo=fileInfo(staged);
   verifyJournal();
   if(stagedInfo?.kind!=='file'||!eq(fileInfo(staged),stagedInfo))throw problem('Reset backup journal staging changed.');
   fs.renameSync(staged,manifest);
  }
  const moved=[];
  try{
   verifyOwner();await ensureBefore();
   if(reviewed.revision!==revision(inventory(ctx)))throw problem('Reset review changed. No settings were reset.');
   // The owner already approved the exact dependency plan. Stop only after
   // verifying the reviewed data and the private backup location.
   verifyJournal();
   await beforeReset();
   await ensureIdle();
   if(reviewed.revision!==revision(inventory(ctx)))throw problem('Reset review changed. No settings were reset.');
   verifyJournal();verifyDirectory(backup);
   for(const row of rows){
    verifyJournal();
    const target=p.join(backup,row.name);
    if(fileInfo(target)||!eq(fileInfo(row.target),row.info))throw problem('Reset data changed during backup.');
    move(row.target,target);const entry={row,target,info:null};moved.push(entry);
    verifyBackup();
    const restored=fileInfo(target);
    // Rename may update ctime, but must retain the reviewed identity, size
    // and modification time. Record the exact post-move pin for rollback.
    if(!restored||restored.kind!==row.info.kind||!eq(restored.pin.slice(0,4),row.info.pin.slice(0,4)))throw problem('Reset backup identity could not be verified.');
    entry.info=restored;
   }
   finishJournal('complete');
  }catch(error){
   const hadMoves=moved.length>0;
   let rollbackFailed=false;
   for(const {row,target,info} of moved.reverse())try{
    verifyBackup();
    const actual=fileInfo(target);
    if(fileInfo(row.target)||!info||!eq(actual,info))throw Error('changed');
    move(target,row.target);
   }catch{rollbackFailed=true;}
   try{finishJournal(rollbackFailed?'interrupted':hadMoves?'rolled_back':'aborted');}
   catch{
    throw problem((rollbackFailed?'Reset was interrupted and could not fully roll back. ':hadMoves?'Reset did not complete. Previous settings were restored. ':'Reset did not complete. No reviewed settings were moved. ')+
     'Backup status could not be recorded; review the retained backup at '+backup);
   }
   if(rollbackFailed)throw problem('Reset was interrupted and could not fully roll back. Review the retained backup at '+backup);
   if(!hadMoves&&error?.status===409)throw error;
   throw problem('Reset did not complete. Previous settings were restored; any backup was kept.');
  }
  return {reset:true,backup,restartRequired:true};
 });
}
function nativeContext(c=require('../common.cjs'),env=process.env){
 if(process.platform!=='win32'||env.HSO_CONFIG||env.HSO_DATA_DIR||env.HSO_TEST_MODE||!env.LOCALAPPDATA||
    !same(c.DATA_DIR,p.resolve(env.LOCALAPPDATA,'HerdrSessionOrchestrator'))||
    !same(c.CONFIG_PATH,c.LOCAL_CONFIG_PATH))throw problem('Reset requires the normal private local owner dashboard.');
 return context({data:c.DATA_DIR,config:c.LOCAL_CONFIG_PATH});
}
function assertNativeWorkIdle(c){
 // Reset can archive stale terminal records only after every Herdr process is
 // stopped and competing MultiVision package processes are absent.
 const state=c.readState(),sessions=state?.sessions;
 if(state?.dashboardCompatibilityBatches?.some(r=>r.status==='running')||
    state?.dashboardDirectRoleTests?.some(r=>!r.finishedAt&&r.deadline>Date.now()))
  throw problem('Finish the active compatibility checks before resetting.');
 if(!sessions||typeof sessions!=='object'||Array.isArray(sessions)||Object.values(sessions).some(s=>
  !s||!Array.isArray(s.tasks)||!reservation.idle(reservation.inspect(s,c.runnerActive))||
  s.tasks.some(t=>!t||['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(t.state)||t.lifecycleRequest!=null)))
  throw problem('Finish or cancel active MultiVision tasks before resetting.');
}
async function ensureNativeWorkIdle(c=require('../common.cjs'),{packageProcesses=require('./npm-remove.cjs').packageProcesses}={}){
 assertNativeWorkIdle(c);
 if(await packageProcesses(c.ROOT)!==0)throw problem('Close other MultiVision dashboards and MCP sessions before resetting.');
 assertNativeWorkIdle(c);
}
async function ensureNativeIdle(c=require('../common.cjs'),deps={}){
 await ensureNativeWorkIdle(c,deps);
 const count=deps.herdrProcessCount||require('./npm-remove.cjs').herdrProcessCount;
 if(await count()!==0)throw problem('Herdr is still running. Review the reset session dependencies again.');
 assertNativeWorkIdle(c);
}
module.exports={review,apply,nativeContext,ensureNativeIdle,ensureNativeWorkIdle};
