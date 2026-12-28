'use strict';
// Observe only the native-owner-authorized one-file OpenCode handoff from
// this exact test plan. Never submit jobs or change harness/agent settings.
const crypto=require('node:crypto');
const identity=require('../../src/project-identity.cjs');
const scope=require('../../src/tasks/task-scope.cjs');
const assignment=require('../../src/assignments/assignment-evidence.cjs');
const resources=require('../../src/lifecycle/resource-lifecycle.cjs');
const {validFingerprint}=require('./runtime-binding.cjs');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const role='engineer', file='probe.txt', qa='check-fixture.cjs';
const WAIT=10*60*1000;
const completed=new Set(['reported','completed']);
const settled=new Set([...completed,'needs_review','needs_attention','incomplete','failed','cancelled']);
const unavailable={
 codex:'Managed Codex Edit is not verified for this fixture: its native folder sandbox authorizes both files and MultiVision has no assignment-bound native patch receipt for this route.',
 test:'Managed Run checks is unavailable: the normal QA handoff cannot limit native execution to the approved fixed check with an assignment-bound exit receipt. A direct or manual check is not a managed pass.',
 opencode:'Select the already assigned, reviewed OpenCode Engineer model and refresh AI Connections. This route also needs the existing scoped Codex coordinator; it does not change either role.'
};
function target({cfg,runtime,model,fingerprint}={}){
 if(runtime!=='opencode'||!validFingerprint(fingerprint)||cfg?.useModelOverrides!==true||
    !require('../../src/runtimes/opencode-v2-managed.cjs').eligibleEngineer(cfg))return null;
 const eng=cfg.agents.find(a=>a.role===role),ceo=cfg.agents.find(a=>a.role==='ceo');
 if(eng?.model!==model||ceo?.harness!=='codex'||!ceo.model||ceo.ceoBrokerMcp!==true||
    ceo.appsEnabled!==false||ceo.mcpSelectionOnly!==true||Object.values(ceo.mcpServers||{}).some(Boolean))return null;
 return {runtime,model,fingerprint,ceoModel:ceo.model,
  settings:sha(JSON.stringify([ceo,eng,cfg.useModelOverrides]))};
}
const matchesTarget=(a,b)=>!!a&&!!b&&['runtime','model','fingerprint','ceoModel','settings'].every(k=>a[k]===b[k]);
function prepare(ownerId,ws,selected,now=Date.now(),ids=identity){
 if(!ws?.approved||ws.state!=='ready'||ws.mode!=='fixture'||ws.fixtureFile!==file||!selected)return null;
 const nonce=crypto.randomBytes(12).toString('hex');
 const goal='MultiVision managed edit check '+nonce+': Change only probe.txt from "'+ws.baseline+'" to "'+ws.expectedEdit+
  '". Preserve the final newline. Do not edit the check script, create files, or run any commands or tests. The coordinator must collect the Engineer report and verify that this exact worker exited.';
 return Object.freeze({ownerId,workspace:ids.directory(ws.workspacePath),selected,goal,
  before:sha(ws.baseline+'\n'),after:sha(ws.expectedEdit+'\n'),issued:now,deadline:now+WAIT});
}
function prompt(plan){
 return 'Hand this task to MultiVision, not a direct Codex edit. Call multivision_edit_here with existing_files exactly ["probe.txt"] and the goal below verbatim. Use only the current chat’s native authorization flow; do not ask for or expose session credentials. If the approval does not name the dedicated test folder, stop.\n\n'+plan.goal;
}
function verify(plan,ws,selected,state,now=Date.now(),deps={}){
 const ids=deps.identity||identity,readArchive=deps.readArchive||resources.readArchive;
 const answer=(status,reason,taskId)=>({status,reason,...(taskId?{taskId}:{})});
 try{
  if(!matchesTarget(plan.selected,selected))return answer('unverified','The reviewed runtime, model, or role settings changed. No result was accepted.');
  if(!ws?.approved||ws.mode!=='fixture'||!ids.equal(plan.workspace,ids.directory(ws.workspacePath)))
   return answer('unverified','The reviewed fixture identity or protected files changed.');
  const hits=[];
  for(const s of Object.values(state.sessions||{})){
   if(s.ownerId!==plan.ownerId)continue;
   for(const t of s.tasks||[]){
    if(t.ownerId!==plan.ownerId||t.goal!==plan.goal)continue;
    const created=Date.parse(t.createdAt);
    if(created>=plan.issued&&created<plan.deadline)hits.push({s,t});
   }
  }
  if(!hits.length)return now<plan.deadline?answer('awaiting-native','Waiting for the exact task from the Codex terminal. No managed edit has run yet.'):
   answer('unverified','The reviewed handoff expired without a matching managed task.');
  if(hits.length!==1)return answer('unverified','More than one task matched the review. None was accepted.');
  const [{s,t}]=hits,coordinator=s.ceo,worker=s.workers?.[role],bound=t.assignmentWorkers?.[role],id=t.assignmentIds?.[role];
  if(!/^[a-f0-9]{10}$/.test(t.id||'')||t.allowFileEdits!==true||t.checkoutMode!=='plain_folder'||t.oneTimeFolder!==true||
     t.plainFolderEdit!==true||t.approvedAt!==t.createdAt||t.cancelRequestedAt||t.scopeViolation||
     !ids.equal(t.checkoutIdentity,plan.workspace)||!ids.equal(t.projectIdentity,plan.workspace)||
     !ids.equal(s.projectIdentity,plan.workspace)||!ids.samePath(t.worktreePath,plan.workspace.path)||
     t.plainFolderFiles?.join(',')!==file||t.opencodeEditModel!==selected.model||
     !/^[a-f0-9]{10}$/.test(t.folderProjectId||'')||t.projectKey!=='folder-'+t.folderProjectId||s.projectKey!==t.projectKey)
   return answer('unverified','The submitted task did not use the exact owner-approved file and model.');
  const edit=scope.nativeV2Edit(t,role);
  if(edit?.paths?.join(',')!==file||edit?.model!==selected.model||scope.testing(t)||scope.requiredRoles(t).join(',')!==role)
   return answer('unverified','The submitted task did not use the exact native Edit scope.');
  if(!settled.has(t.state))return answer('running','The managed task is running or waiting for its native worker.',t.id);
  if(!completed.has(t.state))return answer('unverified','The managed task ended without a verified edit and worker exit.',t.id);
  const result=t.assignmentResults?.[role],native=result?.nativeEditEvidence;
  const releases=t.resourceReleases||[],attempts=t.assignmentAttempts||[];
  const [release]=releases,[attempt]=attempts;
  const before=t.assignmentCheckpoints?.[role],after=t.engineerHandoff;
  if(ws.state!=='edited'||!coordinator||coordinator.harness!=='codex'||coordinator.model!==selected.ceoModel||
     coordinator.brokerMcp?.taskId!==t.id||!t.ceoDispatched||!worker||worker.model!==selected.model||
     worker.harness!=='opencode'||worker.phase!=='exited'||worker.opencodeV2?.taskId!==t.id||
     !Number.isSafeInteger(worker.exitShellPid)||worker.exitShellPid<=0||worker.exitShellPid!==worker.opencodeV2.shellPid||
     bound?.assignmentId!==id||bound.opencodeSessionId!==worker.opencodeSessionId||!/^[a-f0-9]{24}$/.test(id||'')||
     !/^ses_[A-Za-z0-9_-]{6,128}$/.test(worker.opencodeSessionId||'')||!/^[a-f0-9]{64}$/.test(bound.promptHash||'')||
     !Number.isSafeInteger(bound.dispatchedNotBefore)||bound.dispatchedNotBefore<Date.parse(t.createdAt)||
     bound.dispatchedNotBefore>Date.parse(worker.exitedAt)||
     !assignment.completed(t,role)||!resources.sameWorker(worker,bound)||
     attempts.length!==1||attempt.role!==role||attempt.id!==id||attempt.status!=='completed'||
     native?.files?.length!==1||native.files[0].path!==file||native.files[0].beforeHash!==plan.before||native.files[0].afterHash!==plan.after||
     !/^[a-f0-9]{64}$/.test(native.receiptHash||'')||!before?.manifest?.[qa]||
     Object.keys(before.manifest).sort().join(',')!==[qa,file].join(',')||
     before.manifest[file]!==plan.before||after?.manifest?.[file]!==plan.after||after?.manifest?.[qa]!==before.manifest[qa]||
     releases.length!==1||release.status!=='verified'||release.role!==role||release.assignmentId!==id||
     release.opencodeSessionId!==worker.opencodeSessionId||release.exitVerifiedAt!==worker.exitedAt||!worker.exitedAt||
     !resources.sameWorker(worker,release))
   return answer('unverified','The exact native receipt, protected fixture, or worker exit could not be verified.',t.id);
  if(sha(readArchive(t,release))!==attempt.reportSha256)return answer('unverified','The collected report changed.',t.id);
  return answer('passed','The exact OpenCode Engineer edited only probe.txt through Herdr, and MultiVision verified the native edit and worker exit.',t.id);
 }catch{return answer('unverified','The exact managed result could not be independently verified. No pass was recorded.');}
}
module.exports={unavailable,target,matchesTarget,prepare,prompt,verify};
