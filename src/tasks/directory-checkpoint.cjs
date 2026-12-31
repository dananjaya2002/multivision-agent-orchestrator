'use strict';
// A directory approval is not a filename allowlist. This checkpoint records
// changes for task evidence; the native runtime controls actual file access.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const projects=require('../project-directory.cjs');
const KIND='directory-work-v1';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const MAX_ENTRIES=16000,MAX_BYTES=512*1024*1024;
function inspect(dir){
 const root=projects.directory(dir);
 if(!projects.samePath(root.path,dir))throw new Error('Use the exact approved directory, not a redirected path.');
 const rows=[];let entries=0,bytes=0;
 function walk(parent,relative=''){
  const names=fs.readdirSync(parent).sort();
  for(const name of names){
   if(++entries>MAX_ENTRIES)throw new Error('Directory evidence limit reached; use a smaller workspace or a Git checkout.');
   const target=path.join(parent,name),key=relative?relative+'/'+name:name;
   const st=fs.lstatSync(target,{bigint:true});
   if(name.toLowerCase()==='.git'||st.isSymbolicLink()||!projects.samePath(fs.realpathSync.native(target),target))
    throw new Error('Directory contains Git metadata or a redirected path; use a verified checkout or inspect the link.');
   if(st.isDirectory()){walk(target,key);continue;}
   if(!st.isFile()||st.nlink!==1n||st.ino===0n)throw new Error('Directory evidence requires ordinary files without hard links.');
   if(st.size<0n||st.size>BigInt(MAX_BYTES-bytes))throw new Error('Directory evidence size limit reached; use a smaller workspace or a Git checkout.');
   bytes+=Number(st.size);
   const data=fs.readFileSync(target),after=fs.lstatSync(target,{bigint:true});
   if(!after.isFile()||after.isSymbolicLink()||after.nlink!==1n||after.dev!==st.dev||after.ino!==st.ino||
      after.size!==BigInt(data.length)||after.size!==st.size||after.mtimeNs!==st.mtimeNs||after.ctimeNs!==st.ctimeNs||!projects.samePath(fs.realpathSync.native(target),target))
    throw new Error('Directory changed while recording task evidence.');
   rows.push([key,hash(data)]);
  }
  if(JSON.stringify(names)!==JSON.stringify(fs.readdirSync(parent).sort()))throw new Error('Directory changed while recording task evidence.');
 }
 walk(root.path);
 projects.assertDirectory(root,dir);
 rows.sort(([a],[b])=>a.localeCompare(b));
 return {kind:KIND,head:null,branch:null,indexFingerprint:hash(JSON.stringify(root)),dirty:rows.length>0,
  fingerprint:hash(JSON.stringify(rows)),manifest:Object.fromEntries(rows),recordedAt:new Date().toISOString()};
}
function verify(before,after){
 if(before?.kind!==KIND||after?.kind!==KIND||before.indexFingerprint!==after.indexFingerprint||
    !before.manifest||!after.manifest)throw new Error('Approved directory identity changed or evidence is missing.');
 if(Object.keys(before.manifest).some(file=>!Object.hasOwn(after.manifest,file)))throw new Error('A pre-existing file disappeared; owner inspection required.');
 return [...new Set([...Object.keys(before.manifest),...Object.keys(after.manifest)])].filter(p=>before.manifest[p]!==after.manifest[p]).sort();
}
module.exports={KIND,inspect,verify};
