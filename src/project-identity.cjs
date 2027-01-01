'use strict';
// Bind authorization to the real project directory, not a mutable label.
const c=()=>require('./common.cjs');
const {directory,equal,assertDirectory,samePath,IdentityMismatch}=require('./project-directory.cjs');
function resolve(key){const p=c().projectForKey(key),identity=directory(p.path);return {...p,path:identity.path,identity};}
function assertBinding(key,binding){if(!binding)throw new Error('Project directory binding missing; submit a fresh authorized task or re-enroll the client');const p=resolve(key);if(!equal(binding,p.identity))throw new IdentityMismatch('Project directory identity changed after authorization; obtain fresh owner authorization');return p;}
function assertTask(t){
 if(!t)throw new Error('Project task identity missing');
 if(t.oneTimeFolder===true){
  const folderId=t.plainFolderEdit===true||t.directoryWork===true?t.folderProjectId:t.id;
  const inspected=t.directoryReadOnly===true&&t.directoryWork===true&&t.checkoutMode==='direct'&&t.mode==='read_only'&&t.allowFileEdits===false&&t.artifactStorage==='private_read_only'&&!t.gitCheckpoint;
  if(!(inspected||t.checkoutMode==='plain_folder'||t.directoryWork===true&&t.checkoutMode==='in_place'&&t.gitCheckpoint?.head&&t.branch&&t.worktreeAdmin)||!t.approvedAt||t.ownerId!==c().localOwnerId()||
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
function assertWorker(t,r,live){
 const p=assertTask(t),checkout=require('./tasks/task-workspace.cjs').resolve(t,p);
 if(!r||!equal(r.projectIdentity,p.identity)||!equal(r.checkoutIdentity,checkout))
  throw new Error('Project worker directory binding differs from authorized task checkout');
 assertDirectory(checkout,r.cwd);
 if(live?.cwd!=null)assertDirectory(checkout,live.cwd);
 return p;
}
module.exports={directory,equal,resolve,assertBinding,assertTask,assertDirectory,assertWorker,assertSession,samePath,IdentityMismatch};
