'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const c=require('../common.cjs');
const MAX_TRANSCRIPT_HEADER_BYTES=1024*1024;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const normalized=value=>{let p=path.resolve(value);try{p=fs.realpathSync.native(p);}catch{}return process.platform==='win32'?p.toLowerCase():p;};
function key(role,cwd,projectKey,sandboxMode) {
 const {harness,...settings}=c.roleForName(role);
 if(harness!==undefined&&harness!=='codex')throw new Error('Saved Codex context cannot be used by a different harness');
 let checkoutIdentity=null;
 try{checkoutIdentity=require('../project-directory.cjs').directory(cwd);}catch{}
 const fingerprint={role,cwd:normalized(cwd),checkoutIdentity,projectKey,sandboxMode:sandboxMode||null,settings,instructions:c.roleText(role),overrides:c.config().useModelOverrides};
 return crypto.createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
}
function findTranscript(id,cwd,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')) {
 if(!uuid.test(id||'')||!cwd)return false;
 const root=path.join(home,'sessions');
 try {
  const realRoot=fs.realpathSync.native(root),matches=[];
  // Locate an exact recorded UUID using native canonical locations. Do not
  // recursively enumerate through symlink/junction directories (including cycles).
  const pending=[realRoot];
  while(pending.length){
   const dir=pending.pop();
   for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    const candidate=path.join(dir,entry.name);
    if(entry.isSymbolicLink()){if(entry.name.endsWith(`-${id}.jsonl`))return false;continue;}
    if(entry.isDirectory()){
     const resolved=fs.realpathSync.native(candidate);
     if(path.relative(candidate,resolved)==='')pending.push(resolved);
     continue;
    }
    if(!entry.isFile()||!entry.name.endsWith(`-${id}.jsonl`))continue;
    const file=fs.realpathSync.native(candidate),inside=path.relative(realRoot,file);
    if(!inside||inside==='..'||inside.startsWith('..'+path.sep)||path.isAbsolute(inside)||path.relative(candidate,file)!=='')return false;
    let fd;
    try {
     fd=fs.openSync(file,'r');const head=Buffer.alloc(MAX_TRANSCRIPT_HEADER_BYTES),size=fs.readSync(fd,head,0,head.length,0);
     const meta=JSON.parse(head.subarray(0,size).toString('utf8').split('\n')[0]);
     if(meta.type==='session_meta'&&meta.payload?.id===id&&typeof meta.payload.cwd==='string'&&normalized(meta.payload.cwd)===normalized(cwd))matches.push(file);
    }finally{if(fd!==undefined)fs.closeSync(fd);}
    if(matches.length>1)return null;
   }
  }
  return matches.length===1?matches[0]:null;
 }catch{return null;}
}
function verifyTranscript(id,cwd,home){return Boolean(findTranscript(id,cwd,home));}
function candidate(session,role,cwd,sandboxMode) {
 const saved=session.savedRoleSessions?.[key(role,cwd,session.projectKey,sandboxMode)];
 if(!saved)return null;
 if((saved.harness!==undefined&&saved.harness!=='codex')||saved.ownerId!==session.id||saved.role!==role||saved.projectKey!==session.projectKey||normalized(saved.cwd)!==normalized(cwd))throw new Error('Saved role session ownership mismatch');
 if(!verifyTranscript(saved.id,cwd))throw new Error('Saved Codex transcript is missing or ambiguous; inspect before restarting this role');
 return saved.id;
}
function archive(session,record) {
 if(record.harness!==undefined&&record.harness!=='codex')throw new Error('Saved Codex context cannot be archived by a different harness');
 if(!record.codexSessionId||!record.sessionContextKey||!verifyTranscript(record.codexSessionId,record.cwd))return false;
 session.savedRoleSessions=session.savedRoleSessions||{};
 session.savedRoleSessions[record.sessionContextKey]={id:record.codexSessionId,harness:'codex',ownerId:session.id,projectKey:session.projectKey,role:record.role,cwd:record.cwd,savedAt:c.ISO()};
 return true;
}
function launchArgs(role,id,sandboxMode,configArgs=c.modelArgs(role)) {
 if(sandboxMode&&!['read-only','workspace-write'].includes(sandboxMode))throw new Error('Unknown Codex sandbox mode');
 const opts=[...configArgs.slice(configArgs[0]==='--'?1:0)];
 if(sandboxMode)opts.push('--sandbox',sandboxMode);
 return id?['--',...opts,'resume',id]:opts.length?['--',...opts]:[];
}
module.exports={MAX_TRANSCRIPT_HEADER_BYTES,key,findTranscript,verifyTranscript,candidate,archive,launchArgs};
