'use strict';
// Bind authorization to the real project directory, not a mutable label.
const fs=require('node:fs'),path=require('node:path');
const {directoryIdentity}=require('./verified-file.cjs');
const c=()=>require('./common.cjs');
class IdentityMismatch extends Error {}
const norm=v=>process.platform==='win32'?v.toLowerCase():v;
function samePath(a,b){return typeof a==='string'&&typeof b==='string'&&norm(path.resolve(a))===norm(path.resolve(b));}
function directory(value){
 if(typeof value!=='string'||!path.isAbsolute(value))throw new Error('Project directory must be absolute');
 try{const real=fs.realpathSync.native(value),st=fs.statSync(real,{bigint:true});if(!st.isDirectory()||st.ino===0n)throw Error();
  // Legacy Windows path metadata omits volume IDs. Bind new approvals to the
  // verified directory volume so a later runtime update does not change them.
  // A saved dev=0 approval cannot establish a historical volume: re-review it.
  const [device,inode]=process.platform==='win32'&&st.dev===0n?directoryIdentity(real).handle:[String(st.dev),String(st.ino)];
  if(inode!==String(st.ino))throw Error();
  return {schema:1,path:real,device,inode};
 }catch{throw new Error('Project directory identity unavailable; inspect the configured directory');}
}
function equal(a,b){return !!a&&!!b&&a.schema===1&&b.schema===1&&samePath(a.path,b.path)&&typeof a.device==='string'&&a.device===b.device&&typeof a.inode==='string'&&a.inode===b.inode;}
function resolve(key){const p=c().projectForKey(key),identity=directory(p.path);return {...p,path:identity.path,identity};}
function assertBinding(key,binding){if(!binding)throw new Error('Project directory binding missing; submit a fresh authorized task or re-enroll the client');const p=resolve(key);if(!equal(binding,p.identity))throw new IdentityMismatch('Project directory identity changed after authorization; obtain fresh owner authorization');return p;}
function assertTask(t){
 if(!t)throw new Error('Project task identity missing');
 if(t.oneTimeFolder===true){
  const folderId=t.plainFolderEdit===true||t.directoryWork===true?t.folderProjectId:t.id;
  if(!(t.checkoutMode==='plain_folder'||t.directoryWork===true&&t.checkoutMode==='in_place'&&t.gitCheckpoint?.head&&t.branch&&t.worktreeAdmin)||!t.approvedAt||t.ownerId!==c().localOwnerId()||
     !/^[a-f0-9]{10}$/.test(t.id)||!(/^[a-f0-9]{10}$/.test(folderId||''))||
     t.projectKey!=='folder-'+folderId||!equal(t.projectIdentity,t.checkoutIdentity))
   throw new Error('One-time folder identity is missing or invalid');
  assertDirectory(t.projectIdentity,t.projectIdentity.path);
  return {key:t.projectKey,identity:t.projectIdentity,path:t.projectIdentity.path,label:t.folderLabel};
 }
 return assertBinding(t.projectKey,t.projectIdentity);
}
function assertSession(session){
 const task=session?.tasks?.find(task=>task.oneTimeFolder===true&&task.projectKey===session.projectKey);
 if(task){
  if(!equal(session.projectIdentity,task.projectIdentity)||session.ownerId!==task.ownerId)
   throw new Error('One-time folder no longer belongs to this conversation');
  return assertTask(task);
 }
 return assertBinding(session?.projectKey,session?.projectIdentity);
}
function assertDirectory(binding,cwd){if(!equal(binding,directory(cwd)))throw new IdentityMismatch('Project directory identity differs from authorized checkout');}
function assertWorker(t,r,live){
 const p=assertTask(t),checkout=require('./tasks/task-workspace.cjs').resolve(t,p);
 if(!r||!equal(r.projectIdentity,p.identity)||!equal(r.checkoutIdentity,checkout))
  throw new Error('Project worker directory binding differs from authorized task checkout');
 assertDirectory(checkout,r.cwd);
 if(live?.cwd!=null)assertDirectory(checkout,live.cwd);
 return p;
}
module.exports={directory,equal,resolve,assertBinding,assertTask,assertDirectory,assertWorker,assertSession,samePath,IdentityMismatch};
