'use strict';
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');

function git(dir,args,expected=[0],input){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)));
 const result=spawnSync('git',['--no-optional-locks','-C',dir,...args],{env,input,encoding:'utf8',windowsHide:true,timeout:30000});
 if(result.status===128&&/dubious ownership/i.test(result.stderr))
  throw new Error('Git refused this folder because its ownership differs from the current account. Verify the folder and .git owner before retrying. No files were changed.');
 if(!expected.includes(result.status))throw new Error('Cannot verify task Git repository or worktree');
 return {status:result.status,output:result.stdout};
}
function gitDirectory(checkout,flag,projects){
 return projects.directory(git(checkout,['rev-parse','--path-format=absolute',flag]).output.trimEnd());
}
// Only a local, newly initialized repository can use named-file approval.
function unbornRoot(dir,projects){
 const admin=path.join(dir,'.git');
 const stat=fs.lstatSync(admin,{throwIfNoEntry:false});
 if(!stat)return null;
 const fail=()=>{throw new Error('Use Git checkout review for committed, staged or linked repositories.');};
 if(!stat.isDirectory()||stat.isSymbolicLink()||
    !projects.samePath(git(dir,['rev-parse','--show-toplevel']).output.trimEnd(),dir))fail();
 const identity=projects.directory(admin);
 if(!projects.equal(identity,gitDirectory(dir,'--git-dir',projects))||
    !projects.equal(identity,gitDirectory(dir,'--git-common-dir',projects)))fail();
 const ref=git(dir,['symbolic-ref','--quiet','HEAD']).output.trimEnd();
 if(!ref.startsWith('refs/heads/')||git(dir,['show-ref','--head'],[0,1]).status!==1||
    git(dir,['-c','core.fsmonitor=false','ls-files','--stage','-z']).output)fail();
 return {identity,ref};
}
module.exports={git,gitDirectory,unbornRoot};
