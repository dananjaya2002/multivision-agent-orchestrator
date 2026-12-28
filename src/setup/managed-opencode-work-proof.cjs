'use strict';
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const ID=/^[a-f0-9]{24}$/;
const file='probe.txt',projectKey='opencode-probe';
const roleFor=operation=>operation==='edit'?'engineer':'notetaker';
const markerLine=(text,marker)=>String(text).split(/\r?\n/).some(x=>x.trim()==='FIXTURE: '+marker);
function regular(file,max){
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max)throw Error('Unreviewed synthetic file');
 return fs.readFileSync(file);
}
function capturedCeo(file,taskId,marker){
 const rows=regular(file,16*1024*1024).toString('utf8').split('\n').filter(Boolean).map(JSON.parse);
 let turn,active,complete=false,final=null;
 for(const {type,payload:x} of rows){
  if(type==='event_msg'&&x?.type==='task_started'){if(active)break;turn=x.turn_id;}
  if(type==='response_item'&&x?.type==='message'){
   const text=(x.content||[]).map(y=>y.text||'').join('\n');
   if(x.role==='user'){
    if(active)break;
    if(turn&&text.split(/\r?\n/).includes('TASK ID: '+taskId)&&/^HERDR CEO TURN ID: [a-f0-9]{24}$/m.test(text))active=turn;
   }
   if(active&&x.role==='assistant'&&x.phase==='final_answer'){if(final!==null)return false;final=text;}
  }
  if(!active||type!=='event_msg')continue;
  if(/^(?:exec_command|command_execution|shell_command|apply_patch|file_change|web_search|request_permissions)/.test(x?.type||'')||
     /^(?:command_execution|file_change|web_search|shell_command)$/.test(x?.item?.type||''))return false;
  if(x?.type==='mcp_tool_call_end'&&(x.invocation?.server!=='multivision_ceo'||
    !['list_workers','request_worker','delegate_worker','worker_status','read_worker_report','release_worker'].includes(x.invocation?.tool)))return false;
  if(x?.type==='turn_aborted')return false;
  if(x?.type==='task_complete'&&x.turn_id===active){complete=!x.error;break;}
 }
 return complete&&markerLine(final,marker);
}
async function verify({operation,model,coordinator,session,task,workspace,ownerId,sessionId,marker,before,after,deps}){
 const d=deps||{identity:require('../project-identity.cjs'),resources:require('../lifecycle/resource-lifecycle.cjs'),
  scope:require('../tasks/task-scope.cjs'),evidence:require('../assignments/assignment-evidence.cjs'),
  store:require('../tasks/report-store.cjs'),resolve:require('../tasks/task-workspace.cjs').resolve,
  inspect:require('../tasks/git-checkpoint.cjs').inspect,ceoProof:capturedCeo};
 const role=roleFor(operation),edit=operation==='edit',worker=session?.workers?.[role],ceo=session?.ceo,id=task?.assignmentIds?.[role];
 const assignment=task?.assignmentWorkers?.[role],result=task?.assignmentResults?.[role];
 const native=edit?result?.nativeEditEvidence:result?.nativeReadEvidence;
 const [release,...extras]=task?.resourceReleases||[];
 if(!['reported','completed'].includes(task?.state)||task.projectKey!==projectKey||task.ownerId!==ownerId||
    session?.id!==sessionId||session.ownerId!==ownerId||session.tasks?.length!==1||
    !d.identity.equal(task.projectIdentity,session.projectIdentity)||!ceo||ceo.harness!=='codex'||ceo.model!==coordinator||
    ceo.brokerMcp?.taskId!==task.id||ceo.brokerMcp.digest!==task.ceoBrokerClaim||!task.ceoDispatched||
    !d.identity.equal(ceo.checkoutIdentity,task.checkoutIdentity)||!d.identity.equal(worker?.checkoutIdentity,task.checkoutIdentity)||
    !worker||worker.model!==model||worker.harness!=='opencode'||worker.phase!=='exited'||worker.opencodeV2?.taskId!==task.id||
    !Number.isSafeInteger(worker.exitShellPid)||worker.exitShellPid<=0||worker.exitShellPid!==worker.opencodeV2.shellPid||
    Object.keys(session.workers).length!==1||assignment?.harness!=='opencode'||!ID.test(id||'')||
    assignment.assignmentId!==id||assignment.opencodeSessionId!==worker.opencodeSessionId||
    !/^ses_[A-Za-z0-9_-]{6,128}$/.test(worker.opencodeSessionId||'')||
    !hash(assignment.promptHash)||!Number.isSafeInteger(assignment.dispatchedNotBefore)||
    result?.assignmentId!==id||result.outcome!=='completed'||!d.evidence.completed(task,role)||
    native?.taskId!==task.id||native.assignmentId!==id||!hash(native.receiptHash)||
    extras.length||release?.status!=='verified'||release.role!==role||release.assignmentId!==id||
    release.opencodeSessionId!==worker.opencodeSessionId||!d.resources.sameWorker(worker,release)||!release.exitVerifiedAt||
    !d.identity.samePath(d.resolve(task).path,workspace))return false;
 const attempt=task.assignmentAttempts?.filter(a=>a.role===role);
 if(attempt?.length!==1||attempt[0].status!=='completed'||attempt[0].id!==id)return false;
 const expected=edit?after:before;
 if(native.path!==file||fs.readdirSync(workspace).sort().join(',')!==(edit?'.git,probe.txt':'probe.txt')||
    !regular(p.join(workspace,file),1024).equals(Buffer.from(expected)))return false;
 if(edit){
  const current=await d.inspect(workspace);
  if(native.beforeHash!==sha(before)||native.afterHash!==sha(after)||
     !d.scope.nativeEditCompatible(task.assignmentCheckpoints?.[role],current,file,native)||
     !d.scope.sameCheckout(task.engineerHandoff,current))return false;
 }else if(task.allowFileEdits||d.scope.nativeV2Read(task,role)?.path!==file)return false;
 const text=d.store.readWorker(task,role,task.workerReports?.[role]);
 const lines=String(text).replace(/\r?\n$/,'').split(/\r?\n/);
 if(lines.length!==2||lines[0]!=='FIXTURE: '+marker||!lines[1].startsWith('HERDR_ASSIGNMENT_RESULT '+id+':')||
    d.evidence.parseReport(text,id,role)?.outcome!=='completed'||sha(text)!==attempt[0].reportSha256||text!==d.resources.readArchive(task,release)||
    !d.store.readFinal(task,session))return false;
 if(deps)return d.ceoProof(task,marker);
 const transcript=require('../sessions/saved-role-session.cjs').findTranscript(ceo.codexSessionId||ceo.nativeSessionId,workspace,process.env.CODEX_HOME);
 return !!transcript&&d.ceoProof(transcript,task.id,marker);
}
module.exports={verify,roleFor,file,projectKey,capturedCeo};
