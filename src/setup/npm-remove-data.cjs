'use strict';
// Only the normal, owner-private local application data is eligible.
// Worktrees, checkout archives, user artifacts and unrecognized entries stay.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {assertPrivateWindowsAcl,createPrivateWindowsDirectory}=require('../private-windows-storage.cjs');
const {execFileSync}=require('node:child_process');
const dirs=new Set(['setup','connection-cache','clients','reports','diagnostics','capability-test-workspace',
 'capability-edit-lock','reset-backups','managed-codex-compatibility','opencode-v2-pilot','opencode-demo','dashboard-control','dashboard-background']);
const files=new Set(['state.json','capability.key','events.jsonl','cleanup-latest.json','cleanup.jsonl','cleanup.jsonl.1']);
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const invalid=()=>Error('Could not verify the normal private MultiVision data; no cleanup was started.');
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const key=rows=>crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
function info(target){
 const st=fs.lstatSync(target,{bigint:true,throwIfNoEntry:false});
 if(!st||st.isSymbolicLink()||!same(fs.realpathSync.native(target),target)||st.ino===0n||
    (!st.isDirectory()&&(!st.isFile()||st.nlink!==1n)))throw invalid();
 return {kind:st.isDirectory()?'dir':'file',identity:[st.dev,st.ino].map(String),change:[st.size,st.mtimeNs,st.ctimeNs].map(String)};
}
function verifyOwnedRoot(root){
 if(process.platform!=='win32')throw invalid();
 const systemRoot=process.env.SystemRoot;
 if(!systemRoot||!path.isAbsolute(systemRoot))throw invalid();
 const script=["$ErrorActionPreference='Stop'",
  "$owner=([IO.DirectoryInfo]::new($env:MV_DATA_ROOT).GetAccessControl()).GetOwner([Security.Principal.SecurityIdentifier]).Value",
  "if($owner -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){'owned'}else{'unverified'}"].join(';');
 let result;
 try{result=execFileSync(path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
  {env:{...process.env,MV_DATA_ROOT:root},encoding:'utf8',windowsHide:true,timeout:15000,stdio:['ignore','pipe','pipe']});}catch{throw invalid();}
 if(result.trim()!=='owned')throw invalid();
}
function privateStage(stage){
 if(process.platform==='win32')createPrivateWindowsDirectory(stage);
 else fs.mkdirSync(stage,{mode:0o700});
}
function verifyStage(stage){
 if(process.platform==='win32')assertPrivateWindowsAcl(stage);
 else if(fs.statSync(stage).mode&0o077)throw invalid();
}
function verifyLocal({root,localAppData,verifyPrivate=verifyOwnedRoot}){
 if(typeof root!=='string'||typeof localAppData!=='string'||!path.isAbsolute(root)||!path.isAbsolute(localAppData)||
    !same(root,path.join(localAppData,'HerdrSessionOrchestrator'))||!same(fs.realpathSync.native(localAppData),localAppData))throw invalid();
 if(!fs.lstatSync(root,{throwIfNoEntry:false}))return null;
 const identity=info(root);
 if(identity.kind!=='dir'||fs.lstatSync(path.join(root,'.state-lock'),{throwIfNoEntry:false}))throw invalid();
 verifyPrivate(root);
 return identity;
}
function category(name){
 if(dirs.has(name)||/^capability-edit-[a-f0-9]{10}$/.test(name))return 'dir';
 if(files.has(name)||/^end-[a-f0-9]{10}\.pending$/.test(name))return 'file';
 return null;
}
function reviewData(options){
 const rootPin=verifyLocal(options);
 if(!rootPin)return null;
 const {root}=options,rows=[],selected=[],preserved=[];
 const protectedPaths=(options.protectedPaths||[]).map(folder=>{
  if(typeof folder!=='string'||!path.isAbsolute(folder))throw invalid();
  try{return fs.realpathSync.native(folder);}catch(error){if(error.code==='ENOENT')return path.resolve(folder);throw error;}
 });
 if(protectedPaths.some(folder=>same(folder,root)))throw invalid();
 function visit(relative,depth,expected){
  if(depth>64||rows.length>=100000)throw invalid();
  const target=path.join(root,relative),observed=info(target);
  if(expected&&observed.kind!==expected)throw invalid();
  rows.push({relative,...observed});
  if(observed.kind==='dir'){
   for(const name of fs.readdirSync(target).sort())visit(path.join(relative,name),depth+1);
  }
 }
 for(const name of fs.readdirSync(root).sort()){
  const kind=category(name),target=path.join(root,name);
  const protectedHere=protectedPaths.some(folder=>{
   const rel=path.relative(target,folder);
   return rel===''||!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
  });
  if(protectedHere&&['setup','state.json'].includes(name))throw invalid();
  if(!kind||protectedHere){preserved.push(name);continue;}
  // This directory is enrolled control metadata only. Preserve the entire
  // category if a future/unknown entry exists; never traverse a redirected root.
  if(name==='dashboard-control'){
   if(info(target).kind!=='dir')throw invalid();
   if(fs.readdirSync(target,{withFileTypes:true}).some(entry=>!entry.isFile()||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(json|stop)$/.test(entry.name))){
    preserved.push(name);continue;
   }
  }
  if(name==='dashboard-background'){
   if(info(target).kind!=='dir')throw invalid();
   if(fs.readdirSync(target,{withFileTypes:true}).some(entry=>!entry.isFile()||!/^[a-f0-9]{64}\.(launch|ready|stop|outcome)\.json$/.test(entry.name))){preserved.push(name);continue;}
  }
  // An isolated compatibility account could hold a native run lease even
  // after its dashboard closed. Do not delete it while that lease survives.
  if(name==='managed-codex-compatibility'&&fs.lstatSync(path.join(root,name,'active-run.lock'),{throwIfNoEntry:false}))throw invalid();
  selected.push(name);visit(name,0,kind);
 }
 if(!selected.length)return null;
 return {root,rootPin,rows,selected,preserved,revision:key({root,rootPin,rows,selected,preserved})};
}
async function deleteData(reviewed,options){
 await options.ensureIdle();
 const current=reviewData(options);
 if(!current||!reviewed||current.revision!==reviewed.revision||!same(current.root,reviewed.root))throw Error('MultiVision data changed after review; nothing was deleted.');
 const {root,rootPin,rows}=current,original=new Map(rows.map(row=>[row.relative,row]));
 // Inherited ACLs on a normal application directory may permit another
 // account to write. Do not delete directly there. Move only reviewed
 // top-level entries to a newly created owner-private quarantine first.
 const stage=path.join(options.localAppData,'MultiVision-remove-data-'+crypto.randomUUID());
 const make=options.makeStage||privateStage,verify=options.verifyStage||verifyStage,move=options.move||fs.renameSync;
 make(stage);
 const stagePin=info(stage);
 function verifyStageRoot(){
  if(info(stage).kind!=='dir'||!equal(info(stage).identity,stagePin.identity))throw Error('Cleanup staging identity changed.');
  verify(stage);
 }
 function verifyRoot(){
  const now=info(root);
  if(now.kind!=='dir'||!equal(now.identity,rootPin.identity)||
     fs.lstatSync(path.join(root,'.state-lock'),{throwIfNoEntry:false}))throw Error('MultiVision data changed during cleanup.');
 }
 try{
  verifyStageRoot();
  for(const name of current.selected){
   verifyRoot();verifyStageRoot();
   const expected=original.get(name),observed=info(path.join(root,name));
   if(observed.kind!==expected.kind||!equal(observed.identity,expected.identity)||!equal(observed.change,expected.change))
    throw Error('MultiVision data changed during cleanup.');
   move(path.join(root,name),path.join(stage,name));
  }
  // Verify the entire moved tree against the review before deleting any
  // file. Renames may update ctime; pin identity, kind, size and mtime.
  const moved=[];
  function collect(relative,depth){
   if(depth>64||moved.length>=rows.length)throw Error('Staged data changed.');
   const target=path.join(stage,relative),observed=info(target),expected=original.get(relative);
   if(!expected||observed.kind!==expected.kind||!equal(observed.identity,expected.identity)||
      !equal(observed.change.slice(0,2),expected.change.slice(0,2)))throw Error('Staged data changed.');
   moved.push({relative,...observed});
   if(observed.kind==='dir')for(const name of fs.readdirSync(target).sort())collect(path.join(relative,name),depth+1);
  }
  verifyStageRoot();
  for(const name of fs.readdirSync(stage).sort())collect(name,0);
  if(moved.length!==rows.length)throw Error('Staged data changed.');
  const byPath=new Map(moved.map(row=>[row.relative,row]));
  function verifyAncestors(relative){
   if(info(stage).kind!=='dir'||!equal(info(stage).identity,stagePin.identity))throw Error('Cleanup staging identity changed.');
   for(let parent=path.dirname(relative);parent!=='.';parent=path.dirname(parent)){
    const before=byPath.get(parent),now=info(path.join(stage,parent));
    if(before?.kind!=='dir'||now.kind!=='dir'||!equal(now.identity,before.identity))throw Error('Staged data changed.');
   }
  }
  // Never recursively delete or follow links. New content in a directory
  // makes rmdir fail safely rather than removing an unreviewed entry.
  for(const row of [...moved].reverse()){
   verifyAncestors(row.relative);
   const target=path.join(stage,row.relative),observed=info(target);
   if(observed.kind!==row.kind||!equal(observed.identity,row.identity)||
      (row.kind==='file'&&!equal(observed.change,row.change)))throw Error('Staged data changed.');
   if(row.kind==='file')fs.unlinkSync(target);
   else fs.rmdirSync(target);
  }
  verifyStageRoot();fs.rmdirSync(stage);
  return {removed:true,preserved:current.preserved};
 }catch(error){
  throw Error('Cleanup stopped; any remaining staged files were kept at '+stage+'. '+error.message);
 }
}
module.exports={reviewData,deleteData};
