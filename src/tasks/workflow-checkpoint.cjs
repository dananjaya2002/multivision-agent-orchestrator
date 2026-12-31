'use strict';
// Trusted capture comparison only. Does not establish actor identity, file
// correctness, Git ignored-file coverage, or native command execution.
const {createHash}=require('node:crypto');
const scope=require('./task-scope.cjs'),directory=require('./directory-checkpoint.cjs');
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const own=(obj,key)=>Object.hasOwn(obj,key);
function captureRows(checkpoint,plain){
 const manifest=checkpoint?.manifest;
 if(!hash(checkpoint?.fingerprint)||!hash(checkpoint?.indexFingerprint)||!manifest||Array.isArray(manifest)||![Object.prototype,null].includes(Object.getPrototypeOf(manifest)))throw Error('Workflow checkpoint is incomplete');
 const rows=Object.entries(manifest);
 if(rows.length>16000||rows.some(([name,value])=>!name||(!hash(value)&&!(value===null&&!plain))))throw Error('Workflow checkpoint manifest is invalid or exceeds the evidence bound');
 if(plain){
  if(checkpoint.kind!==directory.KIND||checkpoint.head!==null||checkpoint.branch!==null||sha(rows.sort(([a],[b])=>a.localeCompare(b)))!==checkpoint.fingerprint)throw Error('Workflow directory checkpoint fingerprint is invalid');
 }else if(checkpoint.kind!==undefined||typeof checkpoint.head!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(checkpoint.head)||typeof checkpoint.branch!=='string'||!checkpoint.branch)throw Error('Workflow Git checkpoint identity is invalid');
 return rows.sort(([a],[b])=>a<b?-1:a>b?1:0);
}
function observe(task,capability,before,after){
 if(!['read','edit','test'].includes(capability))throw Error('Invalid workflow checkpoint capability');
 if(task?.directoryWork!==true||!['plain_folder','in_place'].includes(task.checkoutMode))throw Error('Unsupported workflow checkpoint scope');
 const plain=task.checkoutMode==='plain_folder',base=task.gitCheckpoint;
 captureRows(base,plain);const beforeRows=captureRows(before,plain),afterRows=captureRows(after,plain);
 if(!scope.sameGitIdentity(base,before)||!scope.sameGitIdentity(before,after))throw Error('Workflow checkpoint checkout identity or index changed');
 if(plain)directory.verify(before,after);
 const left=before.manifest,right=after.manifest;
 if(beforeRows.some(([key,value])=>value===null||!own(right,key)||right[key]===null)||afterRows.some(([,value])=>value===null))throw Error('A pre-existing workflow file disappeared; owner inspection required');
 const keys=[...new Set([...beforeRows.map(([key])=>key),...afterRows.map(([key])=>key)])].sort();
 const delta=keys.filter(key=>!own(left,key)||left[key]!==right[key]).map(key=>[key,own(left,key)?left[key]:null,right[key]]);
 const same=scope.sameCheckout(before,after);
 if(same!==(delta.length===0))throw Error('Workflow checkout fingerprint does not match the observed file changes');
 if(capability!=='edit'&&!same)throw Error('Workflow inspection or verification changed the checkout');
 return {kind:plain?'directory':'git',beforeFingerprint:before.fingerprint,afterFingerprint:after.fingerprint,indexFingerprint:before.indexFingerprint,beforeManifestSha256:sha(beforeRows),afterManifestSha256:sha(afterRows),changedCount:delta.length,deltaSha256:sha(delta)};
}
module.exports={observe};
