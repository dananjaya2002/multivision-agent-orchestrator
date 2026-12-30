'use strict';
// Compatibility entrypoint for the private fixed QA MCP and released-result proof.
const {CONTRACT,NATIVE_TOOL,createStore,instruction,fixedReport,arm,createTool,verifyNative,readVerifiedReceipt}=require('./opencode-v2-qa-store.cjs');
const crypto=require('node:crypto');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const repr=JSON.stringify;
const exact=(a,b)=>repr(a)===repr(b);
const completed=new Set(['reported','completed']);
function verifyReleased({store,raw}={},options={}){
 try{
  const {doc,t,w,proof,completedAt}=readVerifiedReceipt({store,raw},options);
  const b=doc.b,s=t.assignmentResults?.qa,attempts=t.assignmentAttempts||[],releases=t.resourceReleases||[];
  const [attempt]=attempts,[release]=releases;
  const rs=require('../lifecycle/resource-lifecycle.cjs'),same=options.sameWorker||rs.sameWorker,readArchive=options.readArchive||rs.readArchive;
  if(!completed.has(t.state)||w.phase!=='exited'||!w.exitRequestedAt||!(Date.parse(w.exitedAt)>=completedAt)||w.exitShellPid!==b.shellPid||
     !t.reportsRead?.qa||!['idle','done'].includes(t.delegations?.qa)||
     s?.assignmentId!==b.assignmentId||s.outcome!=='completed'||!exact(s.nativeQaEvidence,proof)||
     attempts.length!==1||attempt.role!=='qa'||attempt.id!==b.assignmentId||attempt.status!=='completed'||
     releases.length!==1||release.role!=='qa'||release.status!=='verified'||release.assignmentId!==b.assignmentId||
     release.opencodeSessionId!==b.session||release.exitVerifiedAt!==w.exitedAt||!same(w,release))return null;
  const report=readArchive(t,release);
  if(hash(report)!==attempt.reportSha256||report.trim()!==fixedReport(b.assignmentId,doc.result))return null;
  return proof;
 }catch{return null;}
}
if(require.main===module){
 if(process.argv.length!==4||process.argv[2]!=='--serve')process.exitCode=2;
 else try{
  const handle=createTool(process.argv[3]);
  const lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
  lines.on('line',line=>{
   if(line.length>16384){lines.close();process.stdin.destroy();return;}
   try{const reply=handle(JSON.parse(line));if(reply)process.stdout.write(repr(reply)+'\n');}catch{}
  });
 }catch{process.exitCode=2;}
}
module.exports={CONTRACT,NATIVE_TOOL,createStore,instruction,fixedReport,arm,createTool,verifyNative,verifyReleased};
