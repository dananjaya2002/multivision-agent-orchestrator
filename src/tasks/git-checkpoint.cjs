'use strict';
// Snapshot only: never changes Git index, worktree, branches or refs.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {runCommand}=require('../process-command.cjs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
function git(directory,args){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
 return runCommand('git',['--no-optional-locks','-C',directory,...args],{env});
}
async function inspect(directory) {
 // Git for Windows may report MSYS or slash-normalized absolute paths. Use
 // Git's own root-relative prefix rather than comparing different path formats.
 const inside=await git(directory,['rev-parse','--is-inside-work-tree']);
 const prefix=await git(directory,['rev-parse','--show-prefix']);
 if(inside!=='true'||prefix!=='')
  throw new Error('Project checkout must be the Git repository root; nested paths require explicit configuration');
 const branch=await git(directory,['symbolic-ref','--quiet','--short','HEAD']).catch(()=>null);
 if(!branch)throw new Error('Detached Git HEAD; select an explicit existing branch before implementation');
 const head=await git(directory,['rev-parse','--verify','HEAD']);
 if(!/^[a-f0-9]{40,64}$/.test(head))throw new Error('Git HEAD could not be verified');
 const status=await git(directory,['status','--porcelain=v1','-z','--untracked-files=all']);
 // Git does not protect untracked/ignored content. Snapshot untracked bytes by
 // digest for freshness checks, without logging or committing the contents.
 const entries=status.split('\0').filter(Boolean),untracked=entries.filter(x=>x.startsWith('?? ')).map(x=>x.slice(3));
 const files=[];
 for(const relative of untracked){
  const target=path.resolve(directory,relative);
  if(!target.startsWith(path.resolve(directory)+path.sep))throw new Error('Untracked path outside project checkout');
  let st;try{st=fs.lstatSync(target);}catch{throw new Error('Untracked file disappeared during Git preflight');}
  if(!st.isFile()||st.isSymbolicLink())throw new Error('Untracked path is not a regular file; inspect manually');
  if(st.size>10*1024*1024)throw new Error('Large untracked file prevents reliable checkout fingerprint; inspect manually');
  files.push(relative+' '+hash(fs.readFileSync(target)));
 }
 const diff=await git(directory,['diff','--binary','HEAD','--','.']);
 const indexDiff=await git(directory,['diff','--cached','--binary','HEAD','--','.']);
 const manifest={};
 const listed=await git(directory,['ls-files','-z','--cached','--others','--exclude-standard']);
 for(const relative of new Set(listed.split('\0').filter(Boolean))){
 const target=path.resolve(directory,relative);
 if(!target.startsWith(path.resolve(directory)+path.sep))throw new Error('Snapshot path escapes checkout');
 if(!fs.existsSync(target)){manifest[relative]=null;continue;}
 const stat=fs.lstatSync(target);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>10*1024*1024)throw new Error('Cannot safely fingerprint '+relative);
 manifest[relative]=hash(fs.readFileSync(target));
 }
 const fingerprint=hash(JSON.stringify({head,branch,status,diff,files}));
 return {head,branch,dirty:entries.length>0,trackedChanges:entries.filter(x=>!x.startsWith('?? ')).length,untrackedFiles:untracked.length,fingerprint,indexFingerprint:hash(indexDiff),manifest,recordedAt:new Date().toISOString()};
}
function sameSnapshot(a,b) {
 return !!a&&!!b&&a.head===b.head&&a.branch===b.branch&&a.fingerprint===b.fingerprint;
}
function qaCompatible(handoff,current,allowed=[]){
 if(!handoff?.manifest||!current?.manifest)return sameSnapshot(handoff,current);
 if(handoff.head!==current.head||handoff.branch!==current.branch)return false;
 const permitted=new Set(allowed.filter(file=>!Object.hasOwn(handoff.manifest,file)));
 return [...new Set([...Object.keys(handoff.manifest),...Object.keys(current.manifest)])].every(file=>handoff.manifest[file]===current.manifest[file]||permitted.has(file));
}
function qaPaths(detail){
 return [...new Set(detail.match(/tests\/[A-Za-z0-9_./-]+/g)||[])].filter(p=>!p.split('/').includes('..')&&!p.endsWith('/'));
}
module.exports={inspect,sameSnapshot,qaCompatible,qaPaths};
