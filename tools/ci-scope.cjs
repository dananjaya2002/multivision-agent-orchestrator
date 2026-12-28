'use strict';
// Only clearly documentation-only PR merge diffs use the small package gate.
// Unknown paths, missing history, non-PR events and errors always run full CI.
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const documentationPath=p=>/^(?:README|CHANGELOG|CONTRIBUTING|SECURITY)\.md$/.test(p)||
 /^docs\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.md$/.test(p);
function classify({event=process.env.GITHUB_EVENT_NAME,git=args=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','ignore']})}={}){
 if(event!=='pull_request')return 'full';
 try{
  const parents=git(['rev-list','--parents','-n','1','HEAD']).trim().split(/\s+/);
  if(parents.length!==3||parents.some(x=>!(/^[a-f0-9]{40,64}$/.test(x))))return 'full';
  const paths=git(['diff','--name-only','-z','--no-renames','HEAD^1','HEAD','--']).split('\0').filter(Boolean);
  return paths.length&&paths.every(documentationPath)?'docs':'full';
 }catch{return 'full';}
}
if(require.main===module){
 const scope=classify();
 if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'scope='+scope+'\n');
 console.log('CI scope: '+scope);
}
module.exports={classify,documentationPath};
