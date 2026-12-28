'use strict';
// Reports are durable local artifacts, not agent state or Git commits.
const fs=require('node:fs'),path=require('node:path');
const c=require('../common.cjs');
const milestones=require('./task-milestones.cjs'),scope=require('./task-scope.cjs'),resources=require('../lifecycle/resource-lifecycle.cjs');
const ROOT=path.join(c.DATA_DIR,'reports');
function directory(task){
 if(!task||!(/^[a-z0-9-]{2,40}$/).test(task.projectKey)||!(/^[a-f0-9]{10}$/).test(task.id))
  throw new Error('Invalid task identity for report storage');
 const d=new Date(task.createdAt);
 if(!Number.isFinite(d.getTime()))throw new Error('Invalid task creation date');
 const yyyy=String(d.getUTCFullYear()),mm=String(d.getUTCMonth()+1).padStart(2,'0'),dd=String(d.getUTCDate()).padStart(2,'0');
 const hhmmss=[d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds()].map(v=>String(v).padStart(2,'0')).join('');
 return path.join(ROOT,task.projectKey,yyyy,mm,dd,hhmmss+'Z-'+task.id);
}
function safeDirectory(dir,create=false){
 const base=path.resolve(c.DATA_DIR),target=path.resolve(dir),relative=path.relative(base,target);
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Report directory is outside owned storage');
 if(create)fs.mkdirSync(base,{recursive:true,mode:0o700});
 const canonicalBase=fs.realpathSync(base);let current=base,expected=canonicalBase;
 for(const segment of relative.split(path.sep)){
  current=path.join(current,segment);expected=path.join(expected,segment);
  if(create){try{fs.mkdirSync(current,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}}
  const st=fs.lstatSync(current);
  if(!st.isDirectory()||st.isSymbolicLink()||!require('../project-identity.cjs').samePath(fs.realpathSync(current),expected))throw new Error('Report directory is not owned regular storage');
 }
 return target;
}
function ensure(task){return safeDirectory(directory(task),true);}
function readFile(dir,file,validName,max=8*1024*1024){
 if(typeof file!=='string'||!path.isAbsolute(file)||!validName(path.basename(file))||!require('../project-identity.cjs').samePath(path.dirname(file),dir))throw new Error('Report path is not owned by this task');
 try{
  safeDirectory(dir);const st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max||!require('../project-identity.cjs').samePath(path.dirname(fs.realpathSync(file)),fs.realpathSync(dir)))throw new Error('Report file is not an owned bounded regular file');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{const opened=fs.fstatSync(fd);if(!opened.isFile()||opened.dev!==st.dev||opened.ino!==st.ino||opened.nlink!==1||opened.size>max)throw new Error('Owned report identity changed');const bytes=Buffer.alloc(opened.size+1),n=fs.readSync(fd,bytes,0,bytes.length,0);if(n!==opened.size)throw new Error('Owned report changed during read');return bytes.subarray(0,n).toString('utf8');}finally{fs.closeSync(fd);}
 }catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function readFinal(task,session){
 if(!task.reportPath)return '';
 let dir=directory(task);
 if(!task.projectIdentity&&session&&session.tag===c.sessionTag(session.id)&&!require('../project-identity.cjs').samePath(path.dirname(task.reportPath),dir))dir=path.join(ROOT,session.tag,task.id);
 return readFile(dir,task.reportPath,n=>n==='REPORT.md')||'';
}
function readWorker(task,role,file){
 if(!/^[a-z][a-z0-9_-]{0,23}$/.test(role))throw new Error('Invalid owned report role');
 const result=readFile(directory(task),file,n=>n.startsWith(role+'-read-')&&/^\d+\.txt$/.test(n.slice(role.length+6)),2*1024*1024);
 if(result===null)throw new Error('Owned worker report unavailable');return result;
}
function writeOwned(task,name,content){
 if(typeof content==='string')content=content.replace(/mvceo_[a-f0-9]{64}/g,'[redacted broker grant]');
 if(!/^(?:REPORT\.md|[a-z][a-z0-9_-]{0,23}\.txt)$/.test(name))throw new Error('Invalid owned report name');
 const dir=ensure(task),file=path.join(dir,name),temp=path.join(dir,'.capture-'+require('node:crypto').randomBytes(12).toString('hex'));
 if(Buffer.byteLength(content)>8*1024*1024)throw new Error('Owned report exceeds size bound');
 try{fs.writeFileSync(temp,content,{encoding:'utf8',mode:0o600,flag:'wx'});fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}
 return file;
}
function workerCapture(task,role,content){
 if(!/^[a-z][a-z0-9_-]{0,23}$/.test(role))throw new Error('Invalid report role');
 const dir=ensure(task),stamp=Date.now();
 // Never overwrite an earlier attempt's captured evidence, even if two reads
 // complete in the same millisecond.
 for(let i=0;i<100;i++){
  const file=path.join(dir,role+'-read-'+(stamp+i)+'.txt');
  try{fs.writeFileSync(file,content,{encoding:'utf8',mode:0o600,flag:'wx'});return file;}catch(e){if(e.code!=='EEXIST')throw e;}
 }
 throw new Error('Report capture name collision limit reached');
}
function record(task,metadata={}){
 const dir=ensure(task),file=path.join(dir,'metadata.json');
 const safe={schema:1,id:task.id,project:task.projectKey,created_at:task.createdAt,started_at:task.startedAt||null,
  settled_at:task.settledAt||null,deadline_at:task.deadlineAt||null,status:task.state,report_file:task.reportPath||null,
  parent_task:task.resumeOf||null,background:!!task.background,...(task.artifactPath?{task_workspace:{checkout:task.worktreePath,artifact_path:task.artifactPath,mode:task.checkoutMode,baseline:task.gitCheckpoint?.head}}:{}),...metadata,monitoring:require('../monitoring/monitoring.cjs').snapshot(task,{now:task.settledAt||c.ISO()}),milestones:milestones.view(task),...(scope.dynamic(task)?{resources:resources.view(task)}:{})};
 const temp=file+'.'+process.pid+'.tmp';
 fs.writeFileSync(temp,JSON.stringify(safe,null,2)+'\n',{encoding:'utf8',mode:0o600});
 fs.renameSync(temp,file);return file;
}
function gitState(task,checkpoint){
 if(!checkpoint)return null;
 const dir=ensure(task),file=path.join(dir,'git-state.json');
 const safe={branch:checkpoint.branch||null,head:checkpoint.head||null,dirty:!!checkpoint.dirty,
  tracked_changes:checkpoint.trackedChanges??null,untracked_files:checkpoint.untrackedFiles??null,
  fingerprint:checkpoint.fingerprint||null,recorded_at:checkpoint.recordedAt||null};
 fs.writeFileSync(file,JSON.stringify(safe,null,2)+'\n',{encoding:'utf8',mode:0o600});return file;
}
module.exports={ROOT,directory,ensure,workerCapture,record,gitState,readFinal,readWorker,writeOwned};
