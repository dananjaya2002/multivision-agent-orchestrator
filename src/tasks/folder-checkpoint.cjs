'use strict';
// Record hashes, not original bytes. Only named regular root files may be edited.
// Git metadata is never an edit target. Newly initialized roots use read-only Git checks.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {validRelativeFile}=require('./task-scope-syntax.cjs');
const {readVerified}=require('../verified-file.cjs');
const unbornRoot=dir=>require('./checkout-git.cjs').unbornRoot(dir,require('../project-identity.cjs'));
const KIND='plain-folder-v1', EDIT_KIND='plain-folder-edit-v1';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function files(input,{existing=false}={}){
 if(!Array.isArray(input)||input.length<1||input.length>8||
    input.some(p=>!validRelativeFile(p)||p.includes('/')||/^desktop\.ini$|^thumbs\.db$/i.test(p))||
    new Set(input.map(p=>p.toLowerCase())).size!==input.length)
  throw new Error(existing?'Approve one to eight distinct existing file names at the folder root.':
   'Approve one to eight distinct new file names at the root of the empty folder.');
 return [...input].sort();
}
function assertPlainRoot(dir,{existing=false}={}){
 if(!path.isAbsolute(dir)||!require('../project-identity.cjs').samePath(fs.realpathSync.native(dir),dir))
  throw new Error('Plain-folder edits require a verified local folder.');
 for(let parent=dir;;parent=path.dirname(parent)){
  if(!(existing&&parent===dir)&&fs.lstatSync(path.join(parent,'.git'),{throwIfNoEntry:false}))
   throw new Error('Use the Git workflow for folders inside a Git repository.');
  if(path.dirname(parent)===parent)break;
 }
}
function inspect(dir,{existing=false,codexEdit=false}={}){
 assertPlainRoot(dir,{existing});
 const namesInScope=()=>fs.readdirSync(dir).filter(name=>!existing||name.toLowerCase()!=='.git').sort();
 const names=namesInScope();
 if(names.length>(existing?64:8))throw new Error('Unexpected files in the approved plain folder.');
 const rows=names.map(name=>{
  if(!validRelativeFile(name))throw new Error('Unexpected file or metadata in the approved plain folder.');
  const file=path.join(dir,name),before=fs.lstatSync(file,{bigint:true});
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.ino===0n||before.size>1024n*1024n)
   throw new Error('Plain-folder checkpoint requires small regular files without links.');
  let bytes;
  try{
   const verified=readVerified(file,{maxBytes:1024*1024}),after=verified.pathStat;
   if(['dev','ino','nlink','size','ctimeNs','mtimeNs'].some(key=>before[key]!==after[key]))throw Error();
   bytes=verified.bytes;
  }catch{throw new Error('Plain-folder contents changed during review.');}
  return [name,hash(bytes)];
 });
 if(JSON.stringify(names)!==JSON.stringify(namesInScope()))
  throw new Error('Plain-folder contents changed during review.');
 const unborn=existing&&codexEdit?unbornRoot(dir):null;
 const kind=existing?EDIT_KIND:KIND;
 return {kind,head:null,branch:null,indexFingerprint:kind,dirty:rows.length>0,
  ...(unborn?{unborn}:{}),fingerprint:hash(JSON.stringify(unborn?[unborn,rows]:rows)),manifest:Object.fromEntries(rows),recordedAt:new Date().toISOString()};
}
function verify(checkpoint,expected,complete){
 if(checkpoint?.kind!==KIND)throw new Error('Missing plain-folder checkpoint.');
 const allowed=files(expected),actual=Object.keys(checkpoint.manifest??{}).sort();
 if(actual.some(name=>!allowed.includes(name))||complete&&actual.length!==allowed.length)
  throw new Error('Plain-folder output does not match the exact approved file list.');
}
function verifyExisting(checkpoint,before,expected,complete){
 if(JSON.stringify(checkpoint?.unborn)!==JSON.stringify(before?.unborn)||checkpoint?.kind!==EDIT_KIND||before?.kind!==EDIT_KIND||!before.manifest||!checkpoint.manifest)
  throw new Error('Missing existing-folder checkpoint.');
 const allowed=files(expected,{existing:true});
 const old=Object.keys(before.manifest).sort(), now=Object.keys(checkpoint.manifest).sort();
 if(JSON.stringify(old)!==JSON.stringify(now)||allowed.some(name=>!Object.hasOwn(before.manifest,name))||
    old.some(name=>!allowed.includes(name)&&before.manifest[name]!==checkpoint.manifest[name])||
    (complete&&!allowed.some(name=>before.manifest[name]!==checkpoint.manifest[name])))
  throw new Error('Folder changes did not match the owner-approved existing files.');
}
function verifyTask(task,checkpoint,complete){
 if(task.plainFolderEdit)verifyExisting(checkpoint,task.gitCheckpoint,task.plainFolderFiles,complete);
 else verify(checkpoint,task.plainFolderFiles,complete);
}
// Codex workspace-write covers a directory. Require every root file and recheck the Git binding.
function assertCodexTargets(dir,checkpoint,names){
 assertPlainRoot(dir,{existing:true});
 const current=unbornRoot(dir);
 if(JSON.stringify(current)!==JSON.stringify(checkpoint.unborn??null))throw new Error('Git folder changed after approval.');
 if(JSON.stringify(Object.keys(checkpoint.manifest).sort())!==JSON.stringify(names))
  throw new Error('The current folder no longer matches the approved scope. Review it again before editing.');
}
module.exports={KIND,EDIT_KIND,files,assertPlainRoot,assertCodexTargets,inspect,verify,verifyExisting,verifyTask};
