'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {git,gitDirectory:readGitDirectory,unbornRoot}=require('./checkout-git.cjs');
const projects=require('../project-identity.cjs');
const checkpoints=require('./git-checkpoint.cjs'),scope=require('./task-scope.cjs'),folder=require('./folder-checkpoint.cjs');
const gitDirectory=(dir,flag)=>readGitDirectory(dir,flag,projects);
const artifacts='.multivision-artifacts',artifactRule='/'+artifacts+'/';
const artifactError='Task artifacts require an untracked directory and the root ignore rule '+artifactRule;
const testPathError='Authorized new test path already exists or has a file as its parent; owner inspection required';

function linked(project,checkout){
 const common=gitDirectory(project.path,'--git-common-dir');
 const admin=gitDirectory(checkout.path,'--git-dir');
 const registered=git(project.path,['worktree','list','--porcelain','-z']).output.split('\0');
 if(projects.equal(project.identity,checkout)||!projects.equal(common,gitDirectory(checkout.path,'--git-common-dir'))||
    !projects.samePath(path.dirname(admin.path),path.join(common.path,'worktrees'))||
    git(checkout.path,['rev-parse','--show-prefix']).output.trimEnd()!==''||
    !registered.some(field=>field.startsWith('worktree ')&&projects.samePath(field.slice(9),checkout.path)))
  throw new Error('Implementation checkout must be a registered linked worktree of the authorized Git repository');
 return admin;
}
function ignoreRule(dir,gitOptions=[]){
 return git(dir,[...gitOptions,'check-ignore','-v','-z','--no-index','--stdin'],[0,1],artifacts+'/\0').output.split('\0')[2];
}
function checkProvisioningBaseline(project,baseline,scopedTask,qaPaths,{privateArtifacts=false}={}){
 const entries=new Map();
 const tree=git(project.path,['ls-tree','--full-tree','-r','-t','-l','-z',baseline]).output;
 let ignoreBlob;
 for(const entry of tree.split('\0').filter(Boolean)){
  const separator=entry.indexOf('\t'),name=entry.slice(separator+1),key=name.toLowerCase();
  const [mode,type,oid,size]=entry.slice(0,separator).split(/\s+/);
  if(key===artifacts||key.startsWith(artifacts+'/'))throw new Error(artifactError);
  if(type!=='tree'&&(!['100644','100755'].includes(mode)||Number(size)>10*1024*1024))
   throw new Error('Cannot safely fingerprint the approved Git baseline');
  entries.set(key,type);
  if(name==='.gitignore'||process.platform==='win32'&&key==='.gitignore')ignoreBlob=oid;
 }
 if(scopedTask)scope.assertNewPaths(scopedTask,{manifest:Object.fromEntries(entries)});
 for(const file of qaPaths){
  const parts=file.toLowerCase().split('/');
  if(parts.slice(0,-1).some((_,index)=>{
   const type=entries.get(parts.slice(0,index+1).join('/'));
   return type&&type!=='tree';
  }))throw new Error(testPathError);
 }

 if(privateArtifacts)return;
 // Ask Git to interpret the committed ignore rules without populating the
 // approved destination or writing a branch or linked-worktree registration.
 const probe=fs.mkdtempSync(path.join(os.tmpdir(),'multivision-ignore-'));
 try{
  if(ignoreBlob)fs.writeFileSync(path.join(probe,'.gitignore'),git(project.path,['cat-file','blob',ignoreBlob]).output);
  const common=gitDirectory(project.path,'--git-common-dir').path;
  if(ignoreRule(probe,['--git-dir='+common,'--work-tree='+probe])!==artifactRule)
   throw new Error(artifactError);
 }finally{fs.rmSync(probe,{recursive:true,force:true});}
}
function artifactDirectory(checkout,id,create=false){
 if(typeof id!=='string'||!/^[a-f0-9]{10}$/.test(id))throw new Error('Invalid task artifact identity');
 const root=path.join(checkout.path,artifacts);
 // A Git repository must opt in with a precise root rule. Neither a global
 // wildcard nor an unchecked .gitignore edit authorizes storing task output.
 if(git(checkout.path,['rev-parse','--is-inside-work-tree'],[0,128]).status===0){
  if(git(checkout.path,['rev-parse','--show-prefix']).output.trimEnd()!=='')
   throw new Error('Task artifacts require an approved Git root directory');
  if(ignoreRule(checkout.path)!==artifactRule||git(checkout.path,['ls-files','-z','--',artifacts]).output)
   throw new Error(artifactError);
 }
 return safeArtifactDirectory(root,id,create);
}
function privateEditArtifactDirectory(id,create=false){
 if(typeof id!=='string'||!/^[a-f0-9]{10}$/.test(id))throw new Error('Invalid task artifact identity');
 const data=projects.directory(require('../common.cjs').DATA_DIR);
 return safeArtifactDirectory(path.join(data.path,'opencode-edit-artifacts'),id,create);
}
function privateReadOnlyArtifacts(checkout,id,create=false){
 if(typeof id!=='string'||!/^[a-f0-9]{10}$/.test(id))throw new Error('Invalid task artifact identity');
 const data=projects.directory(require('../common.cjs').DATA_DIR);
 const relative=path.relative(checkout.path,data.path);
 if(!relative||(relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative)))
  throw new Error('Private task output must be outside the selected checkout');
 return safeArtifactDirectory(path.join(data.path,'read-only-artifacts'),id,create);
}
function safeArtifactDirectory(root,id,create){
 const target=path.join(root,id);
 for(const dir of [root,target]){
  let info=fs.lstatSync(dir,{throwIfNoEntry:false});
  if(!info&&create){
   try{fs.mkdirSync(dir);}catch(error){if(error.code!=='EEXIST')throw error;}
   info=fs.lstatSync(dir);
  }
  if(!info||!info.isDirectory()||info.isSymbolicLink()||!projects.samePath(fs.realpathSync.native(dir),dir))
   throw new Error('Unsafe task artifact directory');
 }
 return target;
}
function provisioningTarget(project,approval){
 const branch=approval.create_branch;
 if(typeof branch!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_./-]{0,159}$/.test(branch))
  throw new Error('Invalid approved task branch');
 if(!path.isAbsolute(approval.path))throw new Error('Approved worktree path must be absolute');
 const requested=path.resolve(approval.path),requestedParent=path.dirname(requested);
 const parent=projects.directory(requestedParent).path;
 if(!projects.samePath(parent,requestedParent)){
  // Windows can return an 8.3 spelling for TEMP. Allow that spelling of the
  // same directory, but never follow a symlink or junction for provisioning.
  if(process.platform!=='win32')throw new Error('Approved worktree parent is redirected');
  for(let part=requestedParent;;part=path.dirname(part)){
   if(fs.lstatSync(part).isSymbolicLink())throw new Error('Approved worktree parent is redirected');
   if(path.dirname(part)===part)break;
  }
 }
 const target=path.join(parent,path.basename(requested));
 const relative=path.relative(project.identity.path,target);
 if(!relative||
    (!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative))||
    fs.lstatSync(target,{throwIfNoEntry:false}))
  throw new Error('Provisioning requires an unused path outside the authorized project checkout');
 if(git(project.path,['rev-parse','--verify',approval.baseline+'^{commit}']).output.trimEnd()!==approval.baseline)
  throw new Error('Approved baseline is not an exact commit in the authorized repository');
 if(git(project.path,['show-ref','--verify','--quiet','refs/heads/'+branch],[0,1]).status===0)
  throw new Error('The proposed task branch already exists. Review a new checkout.');
 return target;
}
function inPlaceGitAdmin(project,checkout){
 if(!projects.equal(project.identity,checkout))throw new Error('In-place editing requires the registered project root.');
 const admin=gitDirectory(checkout.path,'--git-dir');
 if(!projects.samePath(admin.path,path.join(checkout.path,'.git'))||
    !projects.equal(admin,gitDirectory(checkout.path,'--git-common-dir')))
  throw new Error('In-place editing requires a normal Git checkout with its own local Git directory.');
 return admin;
}
function cleanInPlace(checkout){
 if(git(checkout.path,['-c','core.fsmonitor=false','status','--porcelain=v1','-z','--untracked-files=all','--ignored=matching']).output)
  throw new Error('In-place editing requires a clean checkout without untracked or ignored local files.');
}
function inPlaceArtifacts(id,create=false){
 if(typeof id!=='string'||!/^[a-f0-9]{10}$/.test(id))throw new Error('Invalid task artifact identity');
 const data=projects.directory(require('../common.cjs').DATA_DIR);
 return safeArtifactDirectory(path.join(data.path,'in-place-artifacts'),id,create);
}

function nativeTrackedFiles(project,baseline){
 const tree=git(project.path,['ls-tree','--full-tree','-r','-l','-z',baseline]).output;
 const files=tree.split('\0').filter(Boolean).flatMap(line=>{
  const tab=line.indexOf('\t'), file=line.slice(tab+1);
  const [mode,type,,size]=line.slice(0,tab).split(/\s+/);
  return type==='blob'&&['100644','100755'].includes(mode)&&Number(size)>0&&Number(size)<=65536&&require('./task-scope-syntax.cjs').validRelativeFile(file)?[file]:[];
 });
 const counts=new Map();
 for(const file of files)counts.set(file.toLowerCase(),(counts.get(file.toLowerCase())||0)+1);
 return files.filter(file=>counts.get(file.toLowerCase())===1);
}
function currentBaseline(project){
 projects.assertDirectory(project.identity,project.path);
 if(git(project.path,['rev-parse','--show-prefix']).output.trimEnd()!=='')
  throw new Error('Set the project to its Git repository root before requesting an edit.');
 const baseline=git(project.path,['rev-parse','--verify','HEAD']).output.trimEnd();
 if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseline))throw new Error('Commit a project baseline before requesting an edit.');
 return baseline;
}
function nativeEditOptions(project,nonce){
 if(typeof nonce!=='string'||!/^[a-f0-9]{12}$/.test(nonce))throw new Error('Invalid edit plan identifier');
 const baseline=currentBaseline(project);
 const workspace={path:path.join(path.dirname(project.path),'.multivision-edit-'+nonce),
  baseline,create_branch:'multivision/edit-'+nonce};
 provisioningTarget(project,workspace);
 checkProvisioningBaseline(project,baseline,null,[],{privateArtifacts:true});
 return {workspace,files:nativeTrackedFiles(project,baseline)};
}
function reviewPlannedNativeEdit(project,approval,editScope){
 const selected=require('./task-scope-syntax.cjs').nativeEditPaths(editScope);
 if(!selected||approval?.baseline!==currentBaseline(project))
  throw new Error('The project baseline changed. Reload the file list and review again.');
 provisioningTarget(project,approval);
 if(git(project.path,['ls-tree','--full-tree','-z',approval.baseline,'--','opencode.json','opencode.jsonc','.opencode','cli.json']).output)
  throw new Error('The planned checkout contains OpenCode configuration that needs separate review.');
 const tracked=new Set(nativeTrackedFiles(project,approval.baseline));
 if(selected.some(file=>!tracked.has(file)))throw new Error('An approved file is not a supported tracked file in this baseline.');
 checkProvisioningBaseline(project,approval.baseline,null,[],{privateArtifacts:true});
 return {checkout:{path:approval.path},checkpoint:{fingerprint:approval.baseline}};
}
async function reviewNativeEdit(project,approval,editScope){
 const files=require('./task-scope-syntax.cjs').nativeEditPaths(editScope);
 if(!approval||typeof approval.path!=='string'||!path.isAbsolute(approval.path)||
  typeof approval.baseline!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(approval.baseline)||
  Object.hasOwn(approval,'create_branch')||!files)
  throw new Error('Approve an existing linked worktree, the exact baseline, and the relative file paths');
 const checkout=projects.directory(approval.path);
 linked(project,checkout);
 const checkpoint=await checkpoints.inspect(checkout.path);
 if(checkpoint.head!==approval.baseline||checkpoint.dirty||files.some(file=>{
  const approved=require('../runtimes/opencode-v2-session.cjs').approvedFile(checkout.path,file);
  return !approved||!Object.hasOwn(checkpoint.manifest,file)||checkpoint.manifest[file]!==approved.hash;
 }))throw new Error('OpenCode Engineer requires a clean linked worktree at the approved baseline and small tracked files');
 return {checkout,checkpoint};
}
async function reviewGitDirectory(project,checkout){
 const admin=inPlaceGitAdmin(project,checkout);cleanInPlace(checkout);
 const checkpoint=await checkpoints.inspect(checkout.path);
 if(checkpoint.dirty)throw Error('Current checkout changed before dispatch; review it again.');
 return {admin,checkpoint};
}
async function bindGitDirectoryWork(project,id,edit,approval,taskScope,ownerCwd){
 if(approval.directory_work!==true||approval.edit_in_place!==true||!edit||!taskScope?.implementation||taskScope.opencode_edit||taskScope.opencode_read||
   Object.keys(approval).some(k=>!['path','edit_in_place','directory_work','folder_fingerprint'].includes(k))||
   !projects.samePath(approval.path,ownerCwd)||!projects.samePath(approval.path,project.path))throw Error('Git directory work requires the exact current owner-approved checkout.');
 const checkout=projects.directory(ownerCwd),{admin,checkpoint}=await reviewGitDirectory(project,checkout);
 if(checkpoint.fingerprint!==approval.folder_fingerprint)throw Error('Git checkout changed after owner review. Nothing was submitted.');
 const artifactPath=inPlaceArtifacts(id,true);
 return {checkoutMode:'in_place',directoryWork:true,worktreePath:checkout.path,checkoutIdentity:checkout,worktreeAdmin:admin,branch:checkpoint.branch,artifactStorage:'private_in_place',artifactPath,artifactIdentity:projects.directory(artifactPath),gitCheckpoint:checkpoint};
}
function bindDirectoryWork(project,id,edit,approval,taskScope,ownerCwd){
 if(approval.directory_work!==true||approval.plain_folder!==true||!edit||!taskScope?.implementation||
    taskScope.opencode_edit||taskScope.opencode_read||
    Object.keys(approval).some(k=>!['path','plain_folder','directory_work','folder_fingerprint'].includes(k))||
    !projects.samePath(approval.path,ownerCwd)||!projects.samePath(approval.path,project.path))
  throw new Error('Directory work requires the exact current owner-approved folder.');
 const checkout=projects.directory(ownerCwd);
 projects.assertDirectory(project.identity,checkout.path);
 folder.assertPlainRoot(checkout.path);
 const checkpoint=require('./directory-checkpoint.cjs').inspect(checkout.path);
 if(checkpoint.fingerprint!==approval.folder_fingerprint)
  throw new Error('Directory changed after owner review. Nothing was submitted.');
 const artifactPath=inPlaceArtifacts(id,true);
 return {checkoutMode:'plain_folder',directoryWork:true,worktreePath:checkout.path,checkoutIdentity:checkout,
  artifactStorage:'private_in_place',artifactPath,artifactIdentity:projects.directory(artifactPath),gitCheckpoint:checkpoint};
}
function bindPlainFolder(project,id,edit,approval,taskScope,ownerCwd,codexEdit){
 if(approval.directory_work===true)return bindDirectoryWork(project,id,edit,approval,taskScope,ownerCwd);
 const existing=Object.hasOwn(approval,'existing_files'),fileKey=existing?'existing_files':'new_files';
 if(approval.plain_folder!==true||!edit||!taskScope?.implementation||taskScope.testing||
    Object.keys(approval).some(k=>!['path','plain_folder','folder_fingerprint',fileKey].includes(k))||
    !projects.samePath(approval.path,ownerCwd)||!projects.samePath(approval.path,project.path))
  throw new Error('Plain-folder edits require explicit approval for the current registered folder.');
 const names=folder.files(approval[fileKey],{existing});
 if(existing&&!taskScope.opencode_edit&&!codexEdit||taskScope.opencode_edit&&JSON.stringify(taskScope.opencode_edit.paths)!==JSON.stringify(names))
  throw new Error('OpenCode folder edits must match the exact reviewed file list.');
 const checkout=projects.directory(ownerCwd);
 projects.assertDirectory(project.identity,checkout.path);
 const checkpoint=folder.inspect(checkout.path,{existing,codexEdit});
 if(codexEdit)folder.assertCodexTargets(checkout.path,checkpoint,names);
 if(checkpoint.fingerprint!==approval.folder_fingerprint||
    (existing?names.some(name=>!Object.hasOwn(checkpoint.manifest,name)):checkpoint.dirty))
  throw new Error(existing?'Saved files changed after review. Nothing was submitted.':
   'The approved plain folder is no longer empty. Review before submitting.');
 const artifactPath=inPlaceArtifacts(id,true);
 return {checkoutMode:'plain_folder',worktreePath:checkout.path,checkoutIdentity:checkout,
  plainFolderFiles:names,...(existing?{plainFolderEdit:true}:{}),...(codexEdit?{codexFolderEdit:true}:{}),artifactStorage:'private_in_place',artifactPath,artifactIdentity:projects.directory(artifactPath),
  gitCheckpoint:checkpoint};
}

function bindReadOnlyDirectory(project,id,edit,approval,taskScope,ownerCwd,assertAvailable){
 if(edit||approval.directory_work!==true||approval.directory_read_only!==true||!taskScope?.directory_work||taskScope.implementation||taskScope.testing||
    Object.keys(approval).some(k=>!['path','directory_work','directory_read_only','folder_fingerprint'].includes(k))||
    !projects.samePath(approval.path,ownerCwd)||!projects.samePath(approval.path,project.path))throw Error('Read-only directory work requires the exact owner-approved folder.');
 const checkout=projects.directory(ownerCwd);projects.assertDirectory(project.identity,checkout.path);
 if(require('./folder-approval-policy.cjs').readOnlyFingerprint(checkout)!==approval.folder_fingerprint)throw Error('Directory identity changed after owner review.');
 assertAvailable(checkout);
 const artifactPath=privateReadOnlyArtifacts(checkout,id,true);
 return {checkoutMode:'direct',directoryWork:true,directoryReadOnly:true,worktreePath:checkout.path,checkoutIdentity:checkout,
  artifactStorage:'private_read_only',artifactPath,artifactIdentity:projects.directory(artifactPath),gitCheckpoint:null};
}
async function bind(project,id,edit,approval,needsCheckpoint=edit,taskScope=null,{ownerCwd,codexEdit=false,assertAvailable=()=>{}}={}){
 if(approval?.directory_read_only===true)return bindReadOnlyDirectory(project,id,edit,approval,taskScope,ownerCwd,assertAvailable);
 if(approval?.directory_work===true&&approval?.edit_in_place===true)return bindGitDirectoryWork(project,id,edit,approval,taskScope,ownerCwd);
 if(approval&&Object.hasOwn(approval,'plain_folder'))return bindPlainFolder(project,id,edit,approval,taskScope,ownerCwd,codexEdit);
 const inPlace=approval?.edit_in_place===true;
 const scopedTask=taskScope?{taskScope,allowFileEdits:edit}:null;
 const qaPaths=taskScope?.qa_test_paths||[];
 if(typeof id!=='string'||!/^[a-f0-9]{10}$/.test(id))throw new Error('Invalid task artifact identity');
 if(edit&&!approval)throw new Error('Explicit owner checkout approval is required for implementation');
 if(approval!==undefined&&(!approval||typeof approval!=='object'||Array.isArray(approval)||
    Object.keys(approval).some(key=>!['path','baseline','create_branch','edit_in_place'].includes(key))||typeof approval.path!=='string'||
    (edit&&(typeof approval.baseline!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(approval.baseline)||!approval.path))||
    (!edit&&(!approval.path||approval.baseline!==undefined||approval.create_branch!==undefined))))
  throw new Error('Invalid owner workspace approval');
 if(approval&&Object.hasOwn(approval,'edit_in_place')&&
    (!inPlace||!edit||!taskScope?.implementation||taskScope.opencode_edit||taskScope.opencode_read||
     Object.hasOwn(approval,'create_branch')||!projects.samePath(approval.path,ownerCwd)||
     !projects.equal(project.identity,projects.directory(ownerCwd))))
  throw new Error('In-place editing requires explicit approval for the current local Codex project.');
 const privateArtifacts=!!taskScope?.opencode_edit&&approval?.create_branch!==undefined;
 let native=taskScope?.opencode_edit&&!privateArtifacts?await reviewNativeEdit(project,approval,taskScope.opencode_edit):null;
 if(privateArtifacts)reviewPlannedNativeEdit(project,approval,taskScope.opencode_edit);
 let checkoutPath=approval?.path;
 if(approval?.create_branch!==undefined){
  const branch=approval.create_branch,target=provisioningTarget(project,approval);
  // Check the canonical prospective path under the caller's reservation lock
  // before creating an owner-approved branch or linked worktree.
  assertAvailable({schema:1,path:target});
  checkProvisioningBaseline(project,approval.baseline,scopedTask,qaPaths,{privateArtifacts});
  git(project.path,['-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),
   'worktree','add','-b',branch,'--',target,approval.baseline]);
  checkoutPath=target;
  if(taskScope?.opencode_edit)native=await reviewNativeEdit(project,{path:target,baseline:approval.baseline},taskScope.opencode_edit);
 }
 const checkout=native?.checkout||(approval?projects.directory(checkoutPath):project.identity);
 let worktreeAdmin;
 if(inPlace){worktreeAdmin=inPlaceGitAdmin(project,checkout);cleanInPlace(checkout);}
 else if(edit||!projects.equal(project.identity,checkout))worktreeAdmin=linked(project,checkout);
 const gitCheckpoint=native?.checkpoint||(needsCheckpoint?await checkpoints.inspect(checkout.path):null);
 if(edit&&gitCheckpoint.head!==approval.baseline)throw new Error('Approved Git baseline differs from task checkout HEAD');
 if(inPlace&&gitCheckpoint.dirty)throw new Error('Current checkout changed before dispatch; review it again.');
 projects.assertDirectory(checkout,checkout.path);
 if(scopedTask&&gitCheckpoint)scope.assertNewPaths(scopedTask,gitCheckpoint);
 if(qaPaths.some(file=>fs.existsSync(path.join(checkout.path,file))))throw new Error(testPathError);
 assertAvailable(checkout);
 // A read-only task must not need a checkout-local output directory or Git ignore rule.
 const privateReadOnly=!edit&&!needsCheckpoint&&(!scopedTask||!scope.needsCheckpoint(scopedTask));
 const artifactPath=inPlace?inPlaceArtifacts(id,true):privateArtifacts?privateEditArtifactDirectory(id,true):privateReadOnly?privateReadOnlyArtifacts(checkout,id,true):artifactDirectory(checkout,id,true);
 return {checkoutMode:inPlace?'in_place':worktreeAdmin?'linked':'direct',worktreePath:checkout.path,checkoutIdentity:checkout,
  ...(worktreeAdmin?{worktreeAdmin}:{}),...(inPlace?{artifactStorage:'private_in_place'}:privateArtifacts?{artifactStorage:'private_opencode'}:privateReadOnly?{artifactStorage:'private_read_only'}:{}),
  artifactPath,artifactIdentity:projects.directory(artifactPath),gitCheckpoint,
  ...(gitCheckpoint?{branch:gitCheckpoint.branch}:{})};
}
function resolve(task,project=projects.assertTask(task)){
 if(!task.checkoutIdentity||!task.worktreePath)throw new Error('Approved task workspace binding missing');
 projects.assertDirectory(task.checkoutIdentity,task.worktreePath);
 if(task.directoryReadOnly===true&&(!scope.get(task)||!task.directoryWork||!task.oneTimeFolder||!task.approvedAt||task.mode!=='read_only'||task.allowFileEdits!==false||scope.implementation(task)||scope.testing(task)||task.checkoutMode!=='direct'||task.artifactStorage!=='private_read_only'||task.gitCheckpoint))throw Error('Read-only directory task lost its approved binding.');
 const plain=task.checkoutMode==='plain_folder',existing=task.plainFolderEdit===true;
 const inPlace=task.checkoutMode==='in_place';
 if(plain&&task.directoryWork===true){
  if(!task.oneTimeFolder||!task.approvedAt||!task.allowFileEdits||!scope.implementation(task)||
     scope.nativeV2Read(task)||scope.nativeV2Edit(task)||scope.fixedQa(task)||task.gitCheckpoint?.kind!==require('./directory-checkpoint.cjs').KIND||
     task.artifactStorage!=='private_in_place'||!projects.equal(project.identity,task.checkoutIdentity))
   throw new Error('Directory work lost its approved native binding.');
  folder.assertPlainRoot(task.worktreePath);
 }else if(plain){
  if(!task.approvedAt||!task.allowFileEdits||!scope.implementation(task)||scope.testing(task)||
     task.gitCheckpoint?.kind!==(existing?folder.EDIT_KIND:folder.KIND)||task.gitCheckpoint.dirty!==existing||task.artifactStorage!=='private_in_place'||
     !projects.equal(project.identity,task.checkoutIdentity))
   throw new Error('Reviewed plain-folder binding is incomplete.');
  const files=folder.files(task.plainFolderFiles,{existing}),native=scope.nativeV2Edit(task);
  if(existing&&!native){
   if(!task.oneTimeFolder||task.codexFolderEdit!==true||task.harnessPlan&&task.harnessPlan.engineer!=='codex')
    throw new Error('Existing-folder edit lost its approved Codex binding.');
   folder.assertCodexTargets(task.worktreePath,task.gitCheckpoint,files);
   folder.assertCodexTargets(task.worktreePath,folder.inspect(task.worktreePath,{existing:true,codexEdit:true}),files);
  }
  if(existing&&files.some(file=>!Object.hasOwn(task.gitCheckpoint.manifest||{},file)))
   throw new Error('Existing-folder edit lost its approved target hashes.');
  if(native&&(!task.oneTimeFolder||JSON.stringify(native.paths)!==JSON.stringify(files)))
   throw new Error('OpenCode creation lost its reviewed folder or file binding.');
  folder.assertPlainRoot(task.worktreePath,{existing});
 }
 if(!plain&&(task.allowFileEdits||task.mode==='implementation')){
  if(!task.approvedAt||!['linked','in_place'].includes(task.checkoutMode)||!task.gitCheckpoint?.head)
   throw new Error('Approved implementation worktree binding missing');
 }
 if(inPlace||task.checkoutMode==='linked'){
  if(inPlace&&(!task.allowFileEdits||!scope.implementation(task)||!task.branch||scope.nativeV2Edit(task)||task.artifactStorage!=='private_in_place'))
   throw new Error('Reviewed in-place edit binding is incomplete.');
  const admin=inPlace?inPlaceGitAdmin(project,task.checkoutIdentity):linked(project,task.checkoutIdentity);
  if(!projects.equal(task.worktreeAdmin,admin))
   throw new Error('Approved task worktree registration changed');
  if((task.allowFileEdits||task.mode==='implementation')&&git(task.worktreePath,['rev-parse','--verify','HEAD']).output.trimEnd()!==task.gitCheckpoint.head)
   throw new Error('Approved task baseline changed');
  if(task.branch&&git(task.worktreePath,['symbolic-ref','--quiet','--short','HEAD']).output.trimEnd()!==task.branch)
   throw new Error('Approved task branch changed');
 }else if(!plain&&(task.checkoutMode!=='direct'||!projects.equal(project.identity,task.checkoutIdentity)))
  throw new Error('Task checkout differs from its authorized project');
 const privateArtifacts=task.artifactStorage==='private_opencode';
 const privateReadOnly=task.artifactStorage==='private_read_only';
 if(privateArtifacts&&(task.checkoutMode!=='linked'||!scope.nativeV2Edit(task))||
    privateReadOnly&&(inPlace||plain||task.allowFileEdits!==false||task.mode!=='read_only'||task.gitCheckpoint||scope.needsCheckpoint(task))||
    task.artifactStorage!==undefined&&!privateArtifacts&&!privateReadOnly&&!inPlace&&!plain)throw new Error('Invalid task artifact storage');
 const artifactPath=inPlace||plain?inPlaceArtifacts(task.id):privateArtifacts?privateEditArtifactDirectory(task.id):
  privateReadOnly?privateReadOnlyArtifacts(task.checkoutIdentity,task.id):artifactDirectory(task.checkoutIdentity,task.id);
 if(!projects.samePath(task.artifactPath,artifactPath))throw new Error('Task artifact path differs from approved task');
 projects.assertDirectory(task.artifactIdentity,artifactPath);
 return task.checkoutIdentity;
}
function previewCurrentCheckout(sessionId,inPlace,newFiles) {
 const c=require('../common.cjs');
 const session=c.readState().sessions[sessionId];
 if(!session||require('../session-identity.cjs').reservedClientId(sessionId)||session.ownerId!==c.localOwnerId()||
    session.parentEndedAt||session.endRequestedAt||session.status==='closed')
  throw new Error('Start a fresh local Codex chat with MultiVision enabled before reviewing an edit.');
 const checkout=projects.directory(session.cwd);
 if(newFiles!==undefined){
  if(inPlace===false)throw new Error('Plain-folder edits require the current folder.');
  const names=folder.files(newFiles);
  const matches=c.config().projects.filter(p=>(!session.projectKey||p.key===session.projectKey)&&projects.samePath(p.path,checkout.path));
  if(matches.length!==1)throw new Error('Register this exact folder with MultiVision before delegating edits. Git initialization is not needed.');
  if(session.projectIdentity)projects.assertBinding(matches[0].key,session.projectIdentity);
  const cp=folder.inspect(checkout.path);
  if(cp.dirty)throw new Error('Plain-folder edits currently require an empty folder. Nothing changed.');
  return {plan_only:true,project_key:matches[0].key,task_workspace:{path:checkout.path,plain_folder:true,
    folder_fingerprint:cp.fingerprint,new_files:names},
    next:'Show the owner this folder and all new file names. Ask for approval to create exactly those files directly, then submit the returned task_workspace unchanged. No Git or tests for this workflow.'};
 }
 if(git(checkout.path,['rev-parse','--is-inside-work-tree'],[0,128]).output.trimEnd()!=='true')
  throw new Error('This chat is not open in a Git checkout. For approved changes to existing files in the current folder, use multivision_edit_here without Git. No files were changed.');
 if(git(checkout.path,['rev-parse','--show-prefix']).output.trimEnd()!=='')
  throw new Error('Open the linked worktree root in Codex before reviewing edits.');
 if(git(checkout.path,['rev-parse','--verify','--quiet','HEAD'],[0,1]).status===1){
  const root=unbornRoot(checkout.path,projects);
  if(!root)throw new Error('Cannot verify this Git checkout.');
  return {plan_only:true,branch:root.ref.slice(11),next:'This repository has no commits. Use multivision_edit_here for the exact existing root files after owner review. Do not initialize Git, commit or create a worktree.'};
 }
 const commonDir=gitDirectory(checkout.path,'--git-common-dir');
 const registered=[];
 for(const {key} of c.config().projects){
  if(session.projectKey&&session.projectKey!==key)continue;
  let project,common;
  try{
   project=projects.resolve(key);
   common=gitDirectory(project.path,'--git-common-dir');
  }catch{continue;}
  if(projects.equal(commonDir,common))registered.push(project);
 }
 if(registered.length!==1)
  throw new Error('Current Git checkout does not match exactly one registered MultiVision project.');
 const project=registered[0];
 if(session.projectIdentity)projects.assertBinding(project.key,session.projectIdentity);
 inPlace??=projects.equal(project.identity,checkout);
 if(inPlace){inPlaceGitAdmin(project,checkout);cleanInPlace(checkout);}
 else{
  if(projects.equal(project.identity,checkout))
   throw new Error('This is the main project checkout. Request an explicit edit in place, or use a linked worktree.');
  linked(project,checkout);
 }
 const baseline=git(checkout.path,['rev-parse','--verify','HEAD']).output.trimEnd();
 const branch=git(checkout.path,['symbolic-ref','--quiet','--short','HEAD'],[0,1]).output.trimEnd();
 if(!branch||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(baseline))
  throw new Error('Select a committed branch in the linked worktree before reviewing an edit.');
 if(git(checkout.path,['-c','core.fsmonitor=false','status','--porcelain=v1','-z','--untracked-files=all']).output)
  throw new Error('Current worktree has uncommitted changes. No files were changed.');
 return {plan_only:true,project_key:project.key,branch,
  task_workspace:{path:checkout.path,baseline,...(inPlace?{edit_in_place:true}:{})},
  next:(inPlace?'Tell the owner that agents will edit this exact folder directly, not a worktree. ':'')+
  'Show the owner the folder and branch and ask for explicit approval. After approval, pass this task_workspace unchanged to multivision. Do not ask the owner to copy the path or SHA, and do not submit before approval.'};
}
const capture=(task,checkout=resolve(task).path)=>task.directoryWork===true&&task.checkoutMode==='plain_folder'?require('./directory-checkpoint.cjs').inspect(checkout):task.checkoutMode==='plain_folder'?folder.inspect(checkout,{existing:task.plainFolderEdit===true,codexEdit:task.codexFolderEdit}):checkpoints.inspect(checkout);
async function approvedNativeEditRequest(project, projectKey, review) {
 const current = review.workspace.create_branch
  ? reviewPlannedNativeEdit(project,review.workspace,review.scope)
  : await reviewNativeEdit(project,review.workspace,review.scope);
 if(current.checkpoint.fingerprint!==review.fingerprint)
  throw new Error('The worktree changed since review. Review again.');
 return {project_key:projectKey,goal:review.goal,allow_file_edits:true,task_workspace:review.workspace,
  task_scope:{implementation:true,testing:false,required_roles:['engineer'],opencode_edit:review.scope}};
}
module.exports={reviewGitDirectory,bind,resolve,capture,reviewNativeEdit,nativeEditOptions,reviewPlannedNativeEdit,previewCurrentCheckout,approvedNativeEditRequest};
