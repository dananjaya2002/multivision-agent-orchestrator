'use strict';
const crypto=require('node:crypto');
const {MAX_TRANSCRIPT_HEADER_BYTES,normalized,findTranscript,verifyTranscript}=require('./codex-transcript.cjs');
const c=require('../common.cjs');
function key(role,cwd,projectKey,sandboxMode) {
 const {harness,...settings}=c.roleForName(role);
 if(harness!==undefined&&harness!=='codex')throw new Error('Saved Codex context cannot be used by a different harness');
 let checkoutIdentity=null;
 try{checkoutIdentity=require('../project-directory.cjs').directory(cwd);}catch{}
 const fingerprint={role,cwd:normalized(cwd),checkoutIdentity,projectKey,sandboxMode:sandboxMode||null,settings,instructions:c.roleText(role),overrides:c.config().useModelOverrides};
 return crypto.createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
}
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
