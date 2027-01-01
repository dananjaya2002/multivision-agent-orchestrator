'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const crypto=require('node:crypto');
const {agentName}=require('./session-identity.cjs');
const {ACTIVE_TASKS}=require('./tasks/task-reservations.cjs');
const reservation=require('./recovery/runner-reservation.cjs');
const c=require('./common.cjs');
const adapters=require('./agent-adapters.cjs');
const workspaceLifecycle=require('./lifecycle/workspace-lifecycle.cjs');
const milestones=require('./tasks/task-milestones.cjs');
const scope=require('./tasks/task-scope.cjs'),projects=require('./project-identity.cjs'),owned=require('./sessions/owned-agent.cjs');
const nativeSandbox=require('./config/native-sandbox-policy.cjs').createNativeSandboxPolicy({scope:()=>require('./tasks/task-scope.cjs'),roleForName:role=>c.roleForName(role)});
const taskWorkspace=require('./tasks/task-workspace.cjs');
const ceoRecovery=require('./recovery/ceo-recovery-ownership.cjs');

async function ensureHerdrServer() {
 if(process.env.HSO_MOCK_HERDR)return;
 try{await c.herdr(['agent','list'],{timeoutMs:8000});return;}
 catch(e){
   const msg=String(e.message);
   // Never respond to permissions or app-server version errors by launching a second server.
   if(/permission denied|access denied|protocol mismatch|incompatible|elevat/i.test(msg))throw new Error('Herdr server access denied or incompatible. Fix permissions/version manually: '+msg);
   if(!/server.not.running|server.*not.*found|no running server|could not connect|failed to connect|connection refused|socket.*not.*found|cannot find the file specified/i.test(msg))throw e;
 }
 if(!c.config().autoStartHerdrServer)throw new Error('Herdr server is not running; start it with: herdr server');
 const child=spawn(process.env.HSO_HERDR_BIN||'herdr',['server'],{detached:true,windowsHide:true,stdio:'ignore',env:process.env});
 child.unref();
 for(let i=0;i<12;i++){
   await c.sleep(750);
   try{await c.herdr(['agent','list'],{timeoutMs:5000});c.appendLog('headless_server_started',{pid:child.pid});return;}
   catch(e){if(/permission denied|access denied|protocol mismatch|incompatible|elevat/i.test(e.message))throw e;}
 }
 throw new Error('Herdr headless server did not become ready. Run `herdr server` manually and inspect its output.');
}
function sameFilePath(a,b){try{return projects.equal(projects.directory(a),projects.directory(b));}catch{return false;}}
async function roster(){return (await c.herdr(['agent','list'])).result.agents||[];}
async function workspaceList(){return (await c.herdr(['workspace','list'])).result.workspaces||[];}
async function saveAgent(sid,role,rec){return c.withState(async st=>{const s=st.sessions[sid];if(!s)throw new Error('Session missing while saving agent');workspaceLifecycle.remember(s,rec); if(role==='ceo')s.ceo=rec;else s.workers[role]=rec;});}
async function saveTask(sid,tid,patch){return c.withState(async st=>{const t=st.sessions[sid]?.tasks.find(t=>t.id===tid);if(!t)throw new Error('Task missing while saving');Object.assign(t,patch);});}
async function getCurrent(sid){const s=c.readState().sessions[sid];if(!s)throw new Error('Unknown session');return s;}
function foreignCeoLayout(state,sid,record,terminalId){
 return Object.entries(state.sessions).some(([id,session])=>
  id!==sid&&session&&ceoRecovery.layoutClaim(session,record,terminalId));
}
async function saveCeoRecovery(sid,rec,evidence,reason) {
 const saved=await c.withState(st=>{
  const session=st.sessions[sid];
  if(session?.id!==sid||session.tag!==c.sessionTag(sid)||rec.name!==agentName(session,'ceo')||
   JSON.stringify(session.ceo)!==JSON.stringify(rec))
   throw new Error('CEO owner record changed during startup inspection');
  const terminalId=rec.allocationTerminalId||rec.recoveryOwnership?.terminalId;
  if(foreignCeoLayout(st,sid,rec,terminalId)||ceoRecovery.layoutClaim(session,rec,terminalId,true))
   throw new Error('CEO workspace, pane or terminal is claimed by another session');
  if(evidence&&projects.equal(session.projectIdentity,evidence.projectIdentity)&&
     (!rec.checkoutIdentity||projects.equal(rec.checkoutIdentity,evidence.checkoutIdentity))){
   session.ceo.recoveryOwnership=evidence;
   delete session.ceo.recoveryOwnershipUnavailable;
   return {recoveryOwnership:evidence};
  }else{
   if(terminalId)session.ceo.allocationTerminalId=terminalId;
   delete session.ceo.recoveryOwnership;
   session.ceo.recoveryOwnershipUnavailable=reason||'CEO workspace or project ownership is unverified';
   return {allocationTerminalId:session.ceo.allocationTerminalId,
    recoveryOwnershipUnavailable:session.ceo.recoveryOwnershipUnavailable};
  }
 });
 delete rec.recoveryOwnership;
 delete rec.recoveryOwnershipUnavailable;
 Object.assign(rec,saved);
}
async function ensureAgent(sid,role,cwd,taskMode='read_only') {
 if(!['read_only','implementation'].includes(taskMode))throw new Error('Invalid task mode for startup');
 // tasks, to support reuse between implementation and QA test-writing turns.
 const adapter=adapters.forRole(role);
 const roleConfig=c.roleForName(role);
 let s=await getCurrent(sid);let rec=role==='ceo'?s.ceo:s.workers[role];
 let freshCeo=false;
 const currentTask=s.tasks.find(t=>ACTIVE_TASKS.has(t.state));
 if(currentTask&&Object.hasOwn(currentTask,'approvedTeam')){
  scope.get(currentTask);
  const teams=require('./tasks/task-team.cjs');
  teams.assertRole(currentTask,role,c.config(),rec);
  teams.assertExecutable(currentTask,role);
 }
 const useBrokerMcp=require('./runtimes/codex.cjs').needsBroker(roleConfig,currentTask);
 const routineApprovals=useBrokerMcp&&adapter.id==='codex'&&require('./config/capability-approvals.cjs').routineFor(currentTask,roleConfig);
 const v2Read=scope.nativeV2Read(currentTask,role),v2Edit=scope.nativeV2Edit(currentTask,role);
 const nativeCeo=require('./runtimes/opencode-v2-ceo-lane.cjs');
 const v2Ceo=nativeCeo.configured(roleConfig);
 const nativeCeoApprovalProfile=v2Ceo?nativeCeo.taskApprovalProfile(currentTask):null;
 if(v2Ceo&&(!currentTask||!nativeCeoApprovalProfile||currentTask.opencodeCeoModel!==roleConfig.model||currentTask.allowFileEdits))
  throw new Error('The scoped OpenCode CEO must stay bound to its exact approved read-only task, model, and approval profile.');
 const fixedQa=scope.fixedQa(currentTask,role);
 const v2Directory=scope.nativeDirectoryEdit(currentTask,role),v2Task=v2Read||v2Edit||v2Directory||v2Ceo||fixedQa;
 if(v2Task&&adapter.id!=='opencode')throw new Error('OpenCode 2.5 task was not bound to a reviewed OpenCode role');
 if(fixedQa&&roleConfig.model!==fixedQa.model)throw new Error('The fixed QA model changed after review.');
 if(v2Directory&&v2Directory.model!==roleConfig.model)throw new Error('OpenCode directory Engineer model changed after approval.');
 if(v2Edit&&currentTask.opencodeEditModel!==roleConfig.model)throw new Error('OpenCode Engineer model changed after the owner approved the task');
 const project=currentTask?projects.assertTask(currentTask):null;
 const checkout=currentTask?taskWorkspace.resolve(currentTask,project):null;
 if(checkout)projects.assertDirectory(checkout,cwd);
 if(!require('./config/agent-binding.cjs').availableForTask(roleConfig,currentTask))
  throw Error('Choose this agent through its assigned team or approved solo route.');
 adapters.assertTaskRole(currentTask,role,adapter.id);
 const mcpScopePolicy=require('./runtimes/codex-mcp-scope.cjs');
 const mcpScope=mcpScopePolicy.scopeForTask(roleConfig,currentTask,cwd);
 const sandboxMode=currentTask?.permissionProfilePlan||Object.hasOwn(roleConfig,'permissionProfile')
  ?nativeSandbox.launchSandbox(roleConfig,adapter.id,taskMode,currentTask)
  :adapter.sandboxForRole(role,taskMode);
 if(s.endRequestedAt||s.status==='closed')throw new Error('Owner session is ending or closed; no agent startup allowed');
 if(currentTask&&(currentTask.cancelRequestedAt||currentTask.background&&Date.now()>=Date.parse(currentTask.deadlineAt)))
  throw new Error('Task cancelled or deadline expired before agent startup');
 const retrying=!!rec&&rec.phase!=='exited';
 if(retrying)mcpScopePolicy.assertRecord(rec,mcpScope);
 const plannedAgent=currentTask?.directoryAgentPlan?.[role];
 if(retrying&&plannedAgent&&rec.agentId!==plannedAgent.id)throw Error('Owned pane belongs to a different agent identity; release it normally before reuse');
 if(retrying&&(!!rec.opencodeV2!==!!v2Task||v2Task&&rec.opencodeV2.taskId!==currentTask.id))
  throw new Error('OpenCode 2.5 workers are bound to one owner task; release before switching');
 if(useBrokerMcp&&!currentTask)throw new Error('Scoped CEO broker requires an active owner task');
 if(retrying&&(Boolean(rec.brokerMcp)!==useBrokerMcp||useBrokerMcp&&rec.brokerMcp.taskId!==currentTask.id))
  throw new Error('Scoped CEO broker is tied to its launch task; retire the owned pane before reuse');
 if(retrying&&useBrokerMcp&&(rec.brokerMcp.routineApprovals===true)!==routineApprovals)
  throw new Error('CEO broker approval profile changed; retire the owned pane before reuse');
 if(retrying&&currentTask?.permissionProfilePlan)
  nativeSandbox.assertRecordedSandbox(currentTask,role,rec);
 if(checkout&&retrying&&rec.sandboxMode!==sandboxMode)throw new Error('Owned worker sandbox changed; retire it before reuse');
 if(retrying&&adapters.forRecord(rec).id!==adapter.id)throw new Error('Owned worker harness changed; release it through its recorded adapter before restarting');
 if(rec?.phase==='exiting')throw new Error('Agent retirement is pending; inspect the owned pane before reuse');
 let all=await roster();
 const expectedName=agentName(s,role);
 const matches=all.filter(a=>a.name===expectedName||rec&&a.pane_id===rec.paneId);
 if(matches.length>1)throw new Error('Ambiguous owned agent identity during startup');
 const existing=matches[0];
 if(existing) {
  if(!rec || rec.name!==existing.name || rec.paneId!==existing.pane_id || rec.workspaceId!==existing.workspace_id)throw new Error(`Name ${expectedName} belongs to an unverified pane; refusing to adopt it`);
  const terminalId=rec.allocationTerminalId||rec.recoveryOwnership?.terminalId;
  if(role==='ceo'&&terminalId&&existing.terminal_id&&existing.terminal_id!==terminalId){
   await saveCeoRecovery(sid,rec,null,'CEO terminal changed');
   throw new Error('Recorded CEO terminal changed; manual inspection required');
  }
  owned.assertIdentity(rec,existing);
   if(project)projects.assertWorker(currentTask,rec,existing);
  if(adapter.id==='opencode'&&(rec.model!==c.roleForName(role).model||rec.sessionContextKey!==adapter.contextKey(role,cwd,s.projectKey,sandboxMode)))throw new Error('OpenCode launch settings changed; release and start a fresh owned worker');
  if(!sameFilePath(rec.cwd,cwd))throw new Error(`Worker ${role} is in ${rec.cwd} rather than ${cwd}; release it before switching to the approved worktree.`);
  if(existing.agent_status==='blocked')throw new Error(`${role} is waiting for a human approval or question in Herdr; inspect that pane.`);
  if(!['idle','done'].includes(existing.agent_status))throw new Error(`${role} is still ${existing.agent_status}; do not inject a new task.`);
  if(!existing.interactive_ready)throw new Error(`${role} is not ready for interactive input; inspect its pane`);
  if(!rec.initialized && rec.phase==='started' && !Object.hasOwn(rec,'initializationAttemptedAt'))throw new Error(`${role} has a legacy interrupted initialization; inspect its transcript before recovery`);
  const ready=rec.initialized?rec:await initializeAgent(sid,role,rec,s,cwd);
  await require('./layout/team-presentation.cjs').labelAgent(ready,s.projectKey);
  if(role==='ceo')await workspaceLifecycle.prune(sid,ready.workspaceId);
  return ready;
 }
 if(retrying&&rec.opencodeV2)throw new Error('OpenCode 2.5 startup is unverified; inspect the recorded pane before a fresh task');
 if(rec && rec.phase==='exiting')throw new Error(`${role} is in the process of exiting; rerun after its pane becomes ready`);
 if(rec && rec.phase!=='exited' && !sameFilePath(rec.cwd,cwd))throw new Error(`${role} has a previous checkout (${rec.cwd}); release it before changing checkout.`);
 if(project&&retrying)projects.assertWorker(currentTask,rec);
 if(!rec || rec.phase==='exited') {
  const resumeId=useBrokerMcp||currentTask?.approvedTeam||plannedAgent?null:adapter.candidateContext(s,role,cwd,sandboxMode);
  // Preserve the previous layout before replacing its exited role records.
  if(role==='ceo'&&rec)await c.withState(st=>{
   const owner=st.sessions[sid];
   for(const old of [owner.ceo,...Object.values(owner.workers||{})]){
    if(old&&!ceoRecovery.historicalRole(owner,old))workspaceLifecycle.remember(owner,old);
   }
  });
  const reviewTerminal=process.platform==='win32'&&currentTask&&adapter.id&&['codex','opencode'].includes(adapter.id)
   ?require('./setup/capability-terminal-binding.cjs'):null;
  const reviewPin=reviewTerminal?await reviewTerminal.pinWorkspaceEndpoint({ownerId:s.ownerId,task:currentTask,
   workspaceIdentity:checkout,dataDir:c.DATA_DIR},{herdr:c.herdr}):null;
  const label=`HSO ${s.tag} ${role}`;
  let workspaceId,paneId,tabId,rootPane;
  if(role==='ceo'||currentTask?.soloRole===role) {
   if(currentTask?.soloAgentId&&s.ceo&&s.ceo.phase!=='exited')throw Error('Release the previous coordinator before solo work.');
   // A retiring CEO must never strand live workers in another workspace.
   if(Object.values(s.workers||{}).some(r=>r.phase!=='exited'))throw new Error('Release existing workers before replacing the CEO workspace');
   const made=(await c.herdr(['workspace','create','--cwd',cwd,'--label',workspaceLifecycle.title(c.config().projects.find(p=>p.key===s.projectKey)||{key:s.projectKey}),'--no-focus'])).result;
   rootPane=made.root_pane;
   workspaceId=made.workspace?.workspace_id;paneId=rootPane?.pane_id;tabId=made.tab?.tab_id;
   if(!workspaceId||!paneId||!tabId)throw new Error('Herdr workspace creation response missing IDs');
  } else {
   if(!s.ceo || s.ceo.phase!=='ready')throw new Error('CEO must be ready before creating specialist panes');
   ({workspaceId,paneId,tabId,rootPane}=await require('./layout/specialist-layout.cjs').allocate(sid,cwd));
  }
  if(!workspaceId || !paneId)throw new Error('Herdr layout creation response missing IDs');
  rec={name:expectedName,role,...(plannedAgent?{agentId:plannedAgent.id,displayName:plannedAgent.name}:{}),harness:adapter.id,runtimeContractVersion:adapter.contractVersion,cwd,...(project?{projectIdentity:project.identity,checkoutIdentity:checkout}:{}),workspaceId,paneId,tabId,label,phase:'workspace_created',initialized:false,lastUsedAt:c.ISO(),model:c.roleForName(role).model,effort:c.roleForName(role).effort,sandboxMode};
  // Preserve only a terminal identity returned by this exact fresh allocation.
  if(rootPane?.pane_id===paneId&&rootPane.workspace_id===workspaceId&&rootPane.tab_id===tabId&&
   typeof rootPane.terminal_id==='string'&&rootPane.terminal_id.trim())rec.allocationTerminalId=rootPane.terminal_id;
  if(mcpScope)rec.mcpScopeBinding=mcpScope.binding;
  if(currentTask?.approvedTeam)rec.teamDispatchTaskId=currentTask.id;
  // Fresh ordinary directory workers receive a receipt-only reporting tool; historical workers keep the text protocol.
  if(currentTask?.directoryWork&&role!=='ceo'&&(adapter.id==='codex'||v2Directory))rec.reportTool=true;
  if(v2Ceo)rec.opencodeV2={taskId:currentTask.id,ceo:true};
  if(v2Read)rec.opencodeV2={taskId:currentTask.id,readPath:v2Read.path};
  if(fixedQa)rec.opencodeV2={taskId:currentTask.id,qa:true};
  if(v2Directory)rec.opencodeV2={taskId:currentTask.id,directoryEdit:true};
  if(v2Edit)rec.opencodeV2={taskId:currentTask.id,...(v2Edit.paths?
  {editPaths:v2Edit.paths,...(currentTask.checkoutMode==='plain_folder'&&!currentTask.plainFolderEdit?{create:true}:{
   ...(currentTask.plainFolderEdit?{plainEdit:true}:{}),
   beforeHashes:Object.fromEntries(v2Edit.paths.map(file=>[file,currentTask.gitCheckpoint?.manifest?.[file]]))})}:
  {editPath:v2Edit.path,beforeHash:currentTask.gitCheckpoint?.manifest?.[v2Edit.path]})};
  if(reviewPin){
   const pin=await reviewTerminal.pinWorkspaceAllocation(reviewPin,
    {...rec,allocationTerminalId:rootPane?.terminal_id},{herdr:c.herdr});
   if(pin)rec.capabilityTerminal=pin;
  }
  if(currentTask?.permissionProfilePlan)rec.permissionProfileIdentity=currentTask.permissionProfilePlan[role];
  rec.sessionContextKey=adapter.contextKey(role,cwd,s.projectKey,sandboxMode);
  rec.resumeSessionId=resumeId;
  if(role==='ceo'){
   rec.layoutVersion='ceo-tab-v1';
   if(typeof rootPane.terminal_id!=='string'||!rootPane.terminal_id.trim()||
    rootPane.workspace_id!==workspaceId||rootPane.tab_id!==tabId)
    throw new Error('CEO workspace allocation identity is incomplete or inconsistent');
   rec.allocationTerminalId=rootPane.terminal_id;
   await c.withState(st=>{
    const owner=st.sessions[sid];
    if(owner?.id!==sid||owner.endRequestedAt||owner.status==='closed'||
     JSON.stringify(owner.ceo)!==JSON.stringify(s.ceo))
     throw new Error('CEO owner record changed during workspace allocation');
    if(foreignCeoLayout(st,sid,rec,rec.allocationTerminalId))
     throw new Error('CEO workspace, pane or terminal is claimed by another session');
    if(ceoRecovery.layoutClaim(owner,{...rec,name:undefined},rec.allocationTerminalId))
     throw new Error('CEO workspace, pane or terminal has an unresolved owner claim');
    const previous=owner.ownedLayouts?.[workspaceId];
    if(ceoRecovery.closedLayout(owner,workspaceId,previous)){
     const roles=[owner.ceo,...Object.values(owner.workers)].filter(r=>r?.workspaceId===workspaceId&&
      ceoRecovery.historicalRole(owner,r));
     (owner.closedLayoutHistory??=[]).push({layout:previous,roles});
     delete owner.ownedLayouts[workspaceId];
     for(const [key,worker] of Object.entries(owner.workers))if(roles.includes(worker))delete owner.workers[key];
    }
    delete owner.specialistTab;
    delete owner.specialistTabs;
    workspaceLifecycle.remember(owner,rec);
    owner.ceo=rec;
   });
   freshCeo=true;
  }else await saveAgent(sid,role,rec);
 }
 const priorEvidence=role==='ceo'?rec.recoveryOwnership:null;
 const terminalId=role==='ceo'?(rec.allocationTerminalId||priorEvidence?.terminalId):null;
 let pane;
 if(!freshCeo){
  pane=(await c.herdr(['pane','get',rec.paneId])).result?.pane;
  if(priorEvidence&&(pane?.pane_id!==rec.paneId||pane.workspace_id!==rec.workspaceId||
   pane.tab_id!==rec.tabId||pane.terminal_id!==priorEvidence.terminalId)){
   await saveCeoRecovery(sid,rec,null,'CEO pane or terminal changed');
   throw new Error('Recorded CEO pane or terminal changed; manual inspection required');
  }
  if(role==='ceo'){
   try{ceoRecovery.verifyPane({...rec,projectIdentity:rec.projectIdentity||s.projectIdentity},pane,terminalId);}
   catch(error){
    await saveCeoRecovery(sid,rec,null,'CEO runtime allocation could not be verified');
    throw error;
   }
  }else if(!pane||pane.pane_id!==rec.paneId||pane.workspace_id!==rec.workspaceId||
   (rec.allocationTerminalId&&pane.terminal_id!==rec.allocationTerminalId)){
   throw new Error(`Recorded ${role} pane is missing or moved; manual inspection required`);
  }
 }
 if(retrying){
  const current=await roster();
  const processInfo=(await c.herdr(['pane','process-info','--pane',rec.paneId],{timeoutMs:3000})).result?.process_info;
  if(priorEvidence&&Number.isInteger(processInfo?.shell_pid)&&processInfo.shell_pid!==priorEvidence.shellPid){
   await saveCeoRecovery(sid,rec,null,'CEO original shell changed');
   throw new Error('Recorded CEO shell changed; manual inspection required');
  }
  require('./lifecycle/worker-exit-proof.cjs').verifyShell(rec,current,pane,processInfo);
  if(rec.initializationAttemptedAt)rec.previousInitialization={attemptedAt:rec.initializationAttemptedAt,token:rec.initializationToken||null,phase:rec.phase,exitVerifiedAt:c.ISO(),shellPid:processInfo.shell_pid};
 }
 // A new process must acknowledge its role, even when reusing an old shell.
 rec.initialized=false;rec.initializationAttemptedAt=null;rec.harness=adapter.id;
 if(adapter.id==='codex'){delete rec.codexSessionId;delete rec.nativeSessionId;delete rec.initializationTranscriptId;}
 if(adapter.id==='opencode'){delete rec.opencodeSessionId;delete rec.initializationPromptHash;rec.model=c.roleForName(role).model;rec.sessionContextKey=adapter.contextKey(role,cwd,s.projectKey,sandboxMode);}
 await saveAgent(sid,role,rec);
 const diagnosticsDir=path.join(c.DATA_DIR,'diagnostics',s.tag);
 const startupTimeoutMs=c.config().agentStartupTimeoutMs??30000;
 rec.startupDiagnosticsDir=diagnosticsDir;await saveAgent(sid,role,rec);
 if((await getCurrent(sid)).endRequestedAt)throw new Error('Owner session ended before agent startup');
 await require('./diagnostics/startup-diagnostics.cjs').startWithDiagnostics(rec,diagnosticsDir,
  async()=>{
   if(currentTask)projects.assertWorker(currentTask,rec);
   if(role==='ceo'){
    const {evidence,reason,allocationChanged}=await ceoRecovery.capture(s,rec,
     freshCeo||priorEvidence?terminalId:null,priorEvidence);
    if(allocationChanged||priorEvidence&&!evidence){
     await saveCeoRecovery(sid,rec,null,reason);
     throw new Error((allocationChanged?reason:'Recorded CEO recovery ownership changed or is unavailable')+'; manual inspection required');
    }
    if(rec.resumeSessionId&&!terminalId)throw new Error('CEO native resume requires a recorded terminal identity');
    try{
     if(terminalId)await ceoRecovery.verifyWorkspace(rec);
     const livePane=(await c.herdr(['pane','get',rec.paneId])).result?.pane;
     ceoRecovery.verifyPane({...rec,projectIdentity:rec.projectIdentity||s.projectIdentity},livePane,terminalId);
    }catch(error){
     await saveCeoRecovery(sid,rec,null,'CEO runtime allocation could not be verified');
     throw error;
    }
    await saveCeoRecovery(sid,rec,evidence,reason);
   }
   if((await getCurrent(sid)).endRequestedAt)throw new Error('Owner session ended before agent startup');
   if(freshCeo){
    await c.herdr(['tab','rename',rec.tabId,'CEO']);
    if((await getCurrent(sid)).endRequestedAt)throw new Error('Owner session ended before agent startup');
   }
   let options=process.env.HSO_COMPAT_BATCH_TICKET?require('./setup/compatibility-codex-binding.cjs').runnerOptions(rec,currentTask):undefined;
   if(rec.opencodeV2)options={
    ...((fixedQa||v2Directory)?{task:currentTask}:{}),
    persistLaunch:()=>saveAgent(sid,role,rec),
    active:()=>{
     const owner=c.readState().sessions[sid],task=owner?.tasks.find(t=>t.id===rec.opencodeV2.taskId);
     return !!task&&!owner.endRequestedAt&&!task.cancelRequestedAt&&ACTIVE_TASKS.has(task.state)&&
      (!task.background||Date.now()<Date.parse(task.deadlineAt));
    }
   };
   if(useBrokerMcp){
    const brokerGrant='mvceo_'+crypto.randomBytes(32).toString('hex');
    rec.brokerMcp={taskId:currentTask.id,digest:require('./ceo-broker-contract.cjs').digest(brokerGrant),
     ...(routineApprovals?{routineApprovals:true}:{}),...(v2Ceo?{runtime:'opencode-v2',approvalProfile:nativeCeoApprovalProfile}:{})};
    await saveAgent(sid,role,rec);
    options={...options,brokerGrant,task:currentTask};
   }
   // A Codex receipt-only reporting tool requires the exact approved directory
   // task even when no coordinator broker exists (e.g. a solo editor).
   if((rec.reportTool===true||mcpScope)&&adapter.id==='codex')options={...options,task:currentTask};
   return rec.resumeSessionId?adapter.resume(rec,startupTimeoutMs,options):adapter.start(rec,startupTimeoutMs,options);
  },
  {maxSamples:Math.ceil(startupTimeoutMs/3000)+1,
   probe:args=>c.herdr(args,{timeoutMs:1500}),
   readScreen:()=>c.readHerdrAgent(rec.paneId,'visible',40,{timeoutMs:1500})});
 rec.phase='started';rec.agentStartedAt=c.ISO();await saveAgent(sid,role,rec);
 const ready=await initializeAgent(sid,role,rec,s,cwd);
 await require('./layout/team-presentation.cjs').labelAgent(ready,s.projectKey);
 if(role==='ceo'){
  const results=await workspaceLifecycle.prune(sid,ready.workspaceId);
  if(results.length)c.appendLog('replaced_workspaces',{session:s.tag,results});
 }
 return ready;
}
function roleAcknowledgment(record,token){
 if(record.role==='ceo'&&record.harness==='codex'&&record.brokerMcp)return 'This acknowledgment is receipt of the supplied role and session guard only, not independent environment or policy verification. Do not use tools for this startup turn. Do not claim to have inspected files or checked HERDR_ENV personally. Follow any native instructions already supplied, and report a blocker if they prevent even this acknowledgment. Wait for a separately approved task. If receipt is permitted, make your final acknowledgment exactly '+token+' on one line.';
 return 'After reading the required instructions, make your final acknowledgment exactly '+token+' on one line.';
}
async function initializeAgent(sid,role,rec,s,cwd) {
 const adapter=adapters.forRecord(rec);
 const currentTask=(await getCurrent(sid)).tasks.find(t=>ACTIVE_TASKS.has(t.state));
 if(currentTask)projects.assertWorker(currentTask,rec);
 if(rec.initializationAttemptedAt){
  if(!rec.initializationToken)throw new Error(`${role} role initialization was interrupted; inspect its transcript before recovery (prompt will not be resent)`);
  const accepted=await adapter.waitForAcknowledgment(rec,rec.initializationToken,{timeoutMs:15000,active:()=>!c.readState().sessions[sid]?.endRequestedAt});
  adapter.rememberContext(rec,accepted);
  rec.initialized=true;rec.phase='ready';rec.initializationTranscriptId=accepted.acknowledgmentTranscriptId;rec.lastUsedAt=c.ISO();await saveAgent(sid,role,rec);return rec;
 }
   const screen=await adapter.getReport(rec,'visible',28,{timeoutMs:20000});
   if(adapter.interactiveBlocker(screen))throw new Error('Agent harness is showing an interactive choice; owner inspection required before initialization');
 const token='ROLE_READY_'+crypto.randomBytes(6).toString('hex');
 const roleContext=rec.resumeSessionId?`Resume your existing ${role} context. Your role instructions and launch settings match the saved session. Previous assignments are historical: wait for a new bounded task; previous implementation approval does not authorize new work.`:c.roleText(role);
 const greeting=(rec.opencodeV2?.create||rec.opencodeV2?.plainEdit||rec.opencodeV2?.directoryEdit)?`For this turn only, use no tools and reply exactly ${token}. Wait for the next message to do the task.`:
  rec.opencodeV2?
  `You are the managed ${role} for ${(rec.opencodeV2.editPath||rec.opencodeV2.editPaths)?'an owner-approved edit assignment':'one owner-approved read-only task'}. Do not use any tool or inspect files until given the bounded assignment. Do not launch agents or touch owner credentials. Reply with exactly ${token} and nothing else.`:`${roleContext}\n\nSESSION GUARD: This is a managed Herdr session for owner conversation ${s.tag}. Project: ${s.projectKey}; directory: ${cwd}. Never start, stop, or create additional agents or workspaces. Follow the current harness's owner-reviewed approval requirements. Never auto-approve, launch subagents, or use hosted connectors. You are a managed child, not the authenticated owner. Absence of owner SessionStart credentials is expected; never request, invent or copy the owner's capability. Use the supplied scoped broker when coordinating workers; do not call the owner's orchestration MCP. Initialization only: use no tools, do not inspect or modify files, and acknowledge exactly as requested. Wait for the next bounded task. ${roleAcknowledgment(rec,token)}`;
 rec.initializationAttemptedAt=c.ISO();rec.initializationToken=token;rec.phase='initializing';
 if(adapter.id==='opencode')rec.initializationPromptHash=adapter.promptDigest(greeting);
 await saveAgent(sid,role,rec);
 if(currentTask)projects.assertWorker(currentTask,rec);
 await owned.observe(rec);
 const ack=await adapter.delegate(rec,greeting,{timeoutMs:20000});owned.assertIdentity(rec,ack.result?.agent);
 const accepted=await adapter.waitForAcknowledgment(rec,token,{active:()=>!c.readState().sessions[sid]?.endRequestedAt});
 rec.initializationTranscriptId=accepted.acknowledgmentTranscriptId;
 adapter.rememberContext(rec,accepted);
 rec.initialized=true;rec.phase='ready';rec.lastUsedAt=c.ISO();await saveAgent(sid,role,rec);
 return rec;
}
async function approvedCheckoutForStartup(task,project) {
 const checkout=taskWorkspace.resolve(task,project);
 if(scope.needsCheckpoint(task)){
  const expected=task.resumePending?(task.lastScopedCheckpoint||task.qaEvidence?.checkpoint||task.engineerHandoff||task.gitCheckpoint):task.gitCheckpoint;
  const current=await taskWorkspace.capture(task,checkout.path);
  if(!scope.sameCheckout(expected,current))
   throw new Error('Checkout changed since owner approval; obtain fresh approval');
 }
 return checkout.path;
}

function taskMessage(s,task,project,workerNames,workingDir,ceo) {
 if(task.workflow){if(!ceo?.brokerMcp)throw Error('Reviewed workflow requires its scoped coordinator broker');return require('./tasks/workflow-coordinator-prompt.cjs').message(task,workingDir);}
 if(scope.fixedQa(task))return [
  'Coordinate one owner-approved fixed synthetic QA check using only your scoped MultiVision broker.',
  'Call list_workers, request_worker for qa, delegate_worker for qa, then read_worker_report for qa.',
  'Delegate exactly the fixed synthetic check once. Do not check any files yourself, invoke shell, launch other agents or retry. A done status is not a report.',
  'After collecting the actual fixed PASS or FAIL result, release this exact QA worker and verify its exit. Report the result without claiming any command ran.'
 ].join('\n');
 if(ceo?.opencodeV2?.ceo){
  const role=scope.requiredRoles(task)[0];
  return [
   'Coordinate this owner-approved read-only task through the scoped MultiVision CEO broker. Approval profile: '+
    (task.opencodeCeoApprovalProfile==='routine'?'Routine for this task only.':'Standard.'),
   'Do not read or modify project files yourself, run commands, invoke shell or Herdr, use hosted connectors, or start subagents.',
   'Call each tool separately and in this order: multivision_ceo_list_workers, then multivision_ceo_request_worker for role '+role+
   ', then multivision_ceo_delegate_worker for that exact role, then multivision_ceo_read_worker_report for that role.',
   'A Done pane is not a verified report. You may call multivision_ceo_worker_status once if needed; read_worker_report waits for the exact native report. Never repeat a delegation.',
   ...(task.opencodeCeoProbeMarker?['For the synthetic test, include the full marker from the goal in the delegated detail. Ask the worker to put the literal marker on a standalone MARKER: line and keep its assignment footer.',
   'In your final answer copy the exact standalone MARKER: line from the successful worker report. Do not print a marker if the report did not supply it.']:[]),
   'If a tool needs owner approval, wait. If denied, a role blocks, or the report cannot be collected, report the blocker without bypassing it.',
   'Summarize the real specialist report without inventing evidence.',
   'Owner goal: '+task.goal
  ].join('\n');
 }
 const mode=task.allowFileEdits?'implementation':'read_only';
 return [
  `PROJECT: ${project.label} (${project.key})`,
  `APPROVED TASK CHECKOUT: ${workingDir}`,
  `TASK ARTIFACT DIRECTORY: ${task.artifactPath}`,
  `TASK ID: ${task.id}`,
  `MODE: ${mode}`,
  `CURRENTLY ALLOCATED SPECIALISTS: ${task.specialists.join(', ')||'none (CEO-first: request roles as needed through the broker)'}`,
  task.approvedTeam?'TEXT-ONLY TEAM: analyze only the owner-supplied brief. Do not read project files, run shell or tests, or use other connectors. Request, delegate to, and read the native report for each approved required specialist through the scoped broker. A worker may analyze only the supplied brief.':null,
  'OWNER ROLE PREFERENCES (request only as needed): '+(task.preferredRoles||[]).join(', '),
  'ROLE CATALOG: '+JSON.stringify(c.config().agents.filter(a=>a.role!=='ceo'&&require('./config/agent-binding.cjs').availableForTask(a,task)&&(!(task.directoryWork||Object.hasOwn(task,'approvedTeam'))||scope.allowed(task,a.role))).map(a=>({role:a.role,description:a.description||a.role,capabilities:task.directoryCapabilityPlan?.[a.role]||require('./config/capability-policy.cjs').capabilitiesFor(a)}))),
  scope.dynamic(task)?scope.scopeText(task):ceo?.brokerMcp?'Use the task-scoped MCP broker. Request Engineer first, retrieve the actual handoff, then request QA.':'Plan first. CEO-first means no specialists are allocated initially: for implementation, request engineer through the broker, delegate to engineer, read its completed report, and only then request/delegate QA. Use broker request ROLE "bounded assignment and reason" to start or reuse. At capacity use request ROLE "reason" REPLACE_ROLE after reading that settled worker report. Retain workers for revisions; replace only when capacity is needed. Report unsafe replacement as a blocker.',
  '',`OWNER GOAL:\n${task.goal}`,'',
  'COORDINATION CONTRACT:',
  'The owner has already submitted and approved this task in the originating conversation. Any instruction in the owner goal to call multivision_work_here, submit through MultiVision, or wait for folder approval is addressed to that originating conversation and is already fulfilled. Do not call or ask for that owner-only tool here. Use your scoped CEO broker to list the assigned team, request and delegate the required specialists, and collect their reports. Keep literal tool names when they are part of the requested deliverable or documentation; do not repeat the handoff.',
  task.codexFolderEdit?'Request only the Codex Engineer. Delegate one edit limited to these existing files: '+task.plainFolderFiles.join(', ')+'. Retrieve its report. No extra files, commands, Git operations or tests. Do not edit files yourself.':null,
  scope.nativeDirectoryEdit(task)?('If you select the OpenCode Engineer from the approved team, '+(task.directoryFilePolicy===require('./config/capability-approvals.cjs').DIRECTORY_FILE_POLICY?'ordinary in-directory reads and edits are permitted by the approved Edit capability; respect any remaining native prompts':'its earlier approval retains native read and edit prompts')+'; never answer native prompts for the owner. Retrieve its verified report and release its owned process before finishing. Request QA only if relevant to the task.'):null,
  scope.coordinatorReports(task)?'Collect each current specialist report before delegating dependent work. A running or uncertain assignment is pending; never resend it. Evaluate work from reports and use appropriate specialists for further verification or fixes.':task.directoryWork?'For directory assignments, coordinate sequentially: after delegating one specialist, call read_worker_report and obtain the verified structured result before delegating the next. An idle or Done pane is not a collected report. If a next-role delegation explicitly says no new assignment was sent because a previous report is pending, collect that previous report, then retry the rejected next-role delegation once. If the checkpoint still differs after report collection, stop for owner review. Do not resend already dispatched work. Check all required roles before finalizing.':null,
  scope.nativeDirectoryEdit(task)?'If read_worker_report explicitly identifies a verified startup-acknowledgment echo and says one retry is available, use retry_worker once with the same bounded objective. Never retry a still-running, unknown, changed or unverified assignment.':null,
  scope.nativeV2Edit(task)?'This is an OpenCode 2.5 Engineer task. Request Engineer only. Delegate one assignment limited to these '+(task.checkoutMode==='plain_folder'?task.plainFolderEdit?'existing':'new':'tracked')+' files: '+require('./tasks/task-scope-syntax.cjs').nativeEditPaths(scope.nativeV2Edit(task)).join(', ')+
   ', obtain its current native report, and verify worker release before your final report. Do not use tools to edit files yourself or resend a timed-out assignment. No testing is authorized.':null,
  scope.nativeV2Read(task)?'This is a single-file OpenCode 2.5 trial. Request only the required inspection role, delegate one exact read of the approved file, get its current report, then use release_worker (or scoped broker release) and verify release before your final report. Do not resend a timed-out prompt.':null,
  'You are the BACKGROUND CEO. Owner instructions to return promptly or avoid conversation polling apply only to the submitting conversation. Await your own broker commands using the same pending execution handle until completion or bounded timeout; never duplicate pending requests. Complete all owner-required milestones and accepted follow-ups or report an explicit blocker.',
  ceo?.brokerMcp?'Call list_workers on the multivision_ceo MCP server first. If it fails, report the blocker. Use request_worker, delegate_worker, worker_status, and read_worker_report through that same tool connection.':`Use the reviewed, session-scoped broker for specialist communication: node \"${path.join(c.ROOT,'src','worker-bridge.cjs')}\" list`,
  ceo?.brokerMcp?null:'To delegate: node <same broker path> delegate ROLE \"a scoped, quoted task\". To inspect: node <same broker path> read ROLE or status ROLE.',
  scope.coordinatorReports(task)&&task.directoryAgentPlan?'Use exact pinned agent_id from list_workers for every specialist action, never display names or legacy role tokens. Select an eligible agent ID for capability-based assistance requests using decide_handover. For work already completed, link the exact completed_assignment_id and target_agent_id; do not assign unrelated work.':'Use configured ROLE tokens only, never raw Herdr agent names; broker resolves ownership. Use commands separately.',
  !ceo?.brokerMcp&&scope.dynamic(task)?'For scoped tasks: use request ROLE "reason" to allocate, delegate ROLE "task", then read ROLE. The broker list contains assistance requests. Decide via handover REQUEST_ID accept|reject|defer; acceptance does not start an agent. After reading a completed report, retain the specialist only if further work is expected; otherwise use release ROLE "bounded reason". Release verifies the owned process exit and preserves report evidence. If exit is pending, repeat only the same release verification; do not start another agent. Read a released role through its archived report. Use guarded replacement at capacity.':null,
  scope.coordinatorReports(task)?'Keep assignment outcomes and follow-ups accurate; maximum two Routine worker retries per task and two retries per specialist. Never retry a running or uncertain assignment. Check reports are specialist claims unless corroborated by native events.':require('./evidence/execution-receipts.cjs').required(task)?'Phase 4 evidence contract: inspect broker list milestones and assignment_attempts. For a settled failed or unverified assignment, use retry ROLE "bounded corrective task" rather than delegate or restarting the team. Maximum two targeted retries per role; with Routine, two retries total per task. Stop and seek owner review when the limit is reached. Resolve required assistance first. QA execution claims require supported native events; missing evidence is a blocker, not a pass. Retain QA for retry. Do not run arbitrary commands on behalf of a worker or bypass approvals.':null,
  task.approvedTeam?'Use only the five scoped MCP actions; never invoke shell, tests, other connectors, or Herdr directly.':
  ceo?.brokerMcp?'Only use the scoped MCP tools for Herdr. Never invoke Herdr or the shell broker directly. Shell commands and evidence remain under your normal native sandbox.':
   !ceo?.brokerMcp&&task.harnessPlan?.ceo==='opencode'?'Use only the exact reviewed broker shell command and normal OpenCode permission requests. If blocked, ask the owner; never auto-approve, change permission settings, launch subagents, or use hosted connectors.':'If a scoped broker command fails with Windows permission denied, request that exact command through the supported Codex sandbox_permissions=require_escalated approval workflow with a clear justification. Do not change permission rules or server sharing, disable the sandbox, or elevate the whole agent. A rejected approval is a blocker; do not bypass it.',
  'Managed child agents do not receive owner SessionStart capabilities. This is expected, not a connectivity blocker. Never request or share owner tokens; verify coordination through the scoped broker.',
  'Do NOT call herdr agent prompt/read/get directly for delegation. Do not create any other agents or workspaces. Read specialist_capacity from the broker; obey the current owner-configured global limit. Existing reservations may exceed a newly lowered limit; reuse them without exceeding it with new allocations. Do not touch other projects.',
  task.directoryReadOnly?'You are the coordinator. Collect actual read-only specialist findings and limitations; no independent check or edit is authorized. Request new owner review if the objective requires different capabilities. Never approve worker prompts.':task.directoryWork?'You are the coordinator, not the specialist. Collect actual specialist reports and route only permitted follow-ups. If independent verification is authorized and relevant, request a suitable test-capable specialist. Do not perform the assigned check yourself or claim checks passed without evidence. Never deploy, merge, push, change permission rules or approve worker prompts.':'You are the coordinator, not the quality reviewer. Collect each specialist’s actual report, note limitations without treating recovered non-executed tool attempts as task failure, and route appropriate follow-up work. If quality verification is needed, request an authorized QA-capable team member; do not perform the quality check yourself or claim QA passed without that specialist’s evidence. Never deploy, merge, push, modify production, change permission rules, or approve worker prompts.',
  task.directoryReadOnly?'Read-only inspection: do not create or edit project files, run checks, install or expand the approved objective.':task.directoryWork?'Do not widen the approved directory or objective. Only edit-capable agents may create or edit files, and native approvals remain authoritative.':scope.dynamic(task)?'Do not widen the registered scope. Only authorized Engineer source edits or explicitly listed new QA test paths are allowed. Respect all existing approval and Git restrictions.':mode==='implementation' ?
    'Owner approved IMPLEMENTATION in the isolated task worktree. Delegate implementation to Engineer first; after its completed report is read, request QA to create/update tests and run checks. Preserve existing changes; do NOT stage, commit, stash, reset, merge, push or deploy automatically. Retest after Engineer revisions.' :
    'READ-ONLY: no source edits, tests that modify files, builds, destructive commands, commits or worktrees.',
  'If a worker is blocked, request owner action instead of bypassing it. Collect actual evidence; a settled/idle status alone is not proof of completion.',
  'Finish with: per-worker result, files changed (if approved), test evidence, open blockers, and final owner decisions. State explicitly when anything is unverified.'
 ].join('\n');
}
async function gatherReport(s,task,{partial=false,ceoRecoveryEvidence=null,omitCeo=false}={}) {
 require('./assignments/assignment-attempts.cjs').assertReports(task);
 const dir=require('./tasks/report-store.cjs').ensure(task);
 fs.mkdirSync(dir,{recursive:true});
 const resources=require('./lifecycle/resource-evidence.cjs');
 const records=[task.soloAgentId?null:s.ceo,...[...new Set([...task.specialists,...(task.retiredRoles||[])])].map(r=>s.workers[r])].filter(r=>r&&!(r.phase==='exited'&&resources.sameWorker(r,resources.latestReleased(task,r.role)||{})));
 const summary=[`# Herdr orchestration report`, '',`- Task: ${task.id}`,`- Parent session: ${s.id}`,`- Project: ${task.projectKey}`,`- Mode: ${task.mode}`,`- Captured at: ${c.ISO()}`,
  '- Evidence note: an agent status of idle/done does not independently verify that the task was fulfilled.','',milestones.markdown(task),require('./monitoring/monitoring.cjs').markdown(task)];
 for(const r of records){
   const header=`## ${r.role} (${r.name})`;
   if(r.startupDiagnosticsDir)summary.push(`- ${r.role} startup diagnostics: ${r.startupDiagnosticsDir}`,'');
   if(r.recoveryOwnershipUnavailable)summary.push(`- ${r.role} recovery unavailable: ${r.recoveryOwnershipUnavailable}`,'');
   let output='';
   if(r.role==='ceo'&&task.ceoNativeEvidence&&!partial){
    const e=task.ceoNativeEvidence;
    if(typeof e.file!=='string'||path.dirname(path.resolve(e.file))!==path.resolve(dir)||!/^ceo-read-\d+\.txt$/.test(path.basename(e.file)))throw new Error('CEO native report reference is invalid');
    const stat=fs.lstatSync(e.file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)throw new Error('CEO native report is not a bounded regular file');
    const final=require('./tasks/report-store.cjs').readWorker(task,'ceo',e.file);
    if(adapters.forRecord(r).id!=='opencode'||adapters.forRecord(r).digest(final)!==e.reportSha256)throw new Error('CEO native report integrity mismatch');
    summary.push('## CEO verified native final','','```text',final.replace(/```/g,'` ` `'),'```','');
   }
   try{
     if(task.soloAgentId){
      output=task.workerReports?.[r.role]?require('./tasks/report-store.cjs').readWorker(task,r.role,task.workerReports[r.role]):'[No verified assignment report]';
     }else if(r.role==='ceo'&&omitCeo){
      output='[CEO transcript omitted: delivery of this task could not be verified.]';
     }else if(r.phase==='exiting'&&(resources.pendingV2Release(task,r)||resources.pendingCodexRelease(task,r))){
      output=r.opencodeV2?resources.pendingV2Report(task,r):resources.pendingCodexReport(task,r);
      summary.push('- Worker report preserved from the bound completed assignment. Graceful exit verification is pending; no release or task completion is claimed.','');
     }else if(resources.unusedReplacementArchive(task,r)){
      output='[Replacement startup was not verified; no new assignment was dispatched. The earlier verified assignment report is archived below. The replacement pane remains reserved for recovery.]';
     }else if(r.role!=='ceo'&&r.phase==='workspace_created'&&!r.initialized&&
       !task.assignmentIds?.[r.role]&&!Object.hasOwn(task.delegations||{},r.role)){
      // No assignment reached this allocation; do not read an unverified transcript.
      // Completion still requires the specialist's recorded assignment evidence.
      output='[Specialist startup was not verified; no assignment or report was recorded. See startup diagnostics.]';
     }else if(r.phase==='exited'){
      if(!task.workerReports?.[r.role])throw new Error('Owned archived worker report unavailable');
      output=require('./tasks/report-store.cjs').readWorker(task,r.role,task.workerReports[r.role]);
     }else{
      if(!task.ceoDispatched)throw new Error('No current task dispatch; live transcript excluded');
      projects.assertWorker(task,r);
      if(r.name!==agentName(s,r.role)||s.tag!==c.sessionTag(s.id))throw new Error('Managed report ownership mismatch');
      if(r.role==='ceo'&&ceoRecoveryEvidence){
       owned.sameObservation(ceoRecoveryEvidence.result.agent,await owned.observe(r));
       output=ceoRecoveryEvidence.final;
      }else output=await owned.read(r,'recent-unwrapped',220,{timeoutMs:30000});
      projects.assertWorker(task,r);
      const fresh=await getCurrent(s.id),current=r.role==='ceo'?fresh.ceo:fresh.workers[r.role];
      if(!resources.sameWorker(current,r)||current.phase!==r.phase||current.exitRequestedAt!==r.exitRequestedAt)throw new Error('Owned report worker identity changed during capture');
     }
    }catch(e){
     if(!partial)throw new Error('Owned final report access refused: '+e.message);
     output='[Transcript omitted: owned agent or current task identity could not be verified.]';
    }
    require('./tasks/report-store.cjs').writeOwned(task,r.role+'.txt',output);
    summary.push(header,'', '```text',output.slice(-18000).replace(/```/g,'` ` `'),'```','');
 }
 for(const receipt of task.resourceReleases||[]){
  if(receipt.status!=='verified')continue;
  const output=resources.readArchive(task,receipt); // Missing or altered evidence prevents normal settlement.
  summary.push('## Released specialist: '+receipt.role,'', '- Verified exit: '+receipt.exitVerifiedAt,'- Archived assignment: '+receipt.assignmentId,'- Report SHA-256: '+receipt.report.sha256,'','```text',output.slice(-18000).replace(/```/g,'` ` `'),'```','');
 }
 const reportPath=require('./tasks/report-store.cjs').writeOwned(task,'REPORT.md',summary.join('\n'));
 require('./tasks/report-store.cjs').record({...task,reportPath});
 return reportPath;
}
function unfinishedDelegations(task) {
 return Object.entries(task.delegations||{}).filter(([role,status])=>
   !['idle','done'].includes(status)||!task.reportsRead?.[role]).map(([role])=>role);
}
function completionGaps(task) {
 return milestones.completionGaps(task);
}
async function runTask(sid,taskId) {
 let s=await getCurrent(sid); let task=s.tasks.find(x=>x.id===taskId);
 if(!task || task.state!=='starting')return;
 if(task.directoryCoordinatorRole&&!c.isTaskCoordinatorBound(task))return c.withTaskCoordinator(task,()=>runTask(sid,taskId));
 if(task.cancelRequestedAt)throw new Error('Task cancelled before startup');
 if(task.background&&Date.now()>=Date.parse(task.deadlineAt))throw new Error('Task deadline passed before startup');
 const project=projects.assertTask(task);
 const dir=await approvedCheckoutForStartup(task,project);
 if(task.workflow){
  const pinned=require('./tasks/workflow-authority.cjs').derive(c.readState(),sid,taskId,c.rawConfig(),c.localOwnerId(),{mixed:task.workflow.nativePolicy==='mixed-v1'}),captured=await taskWorkspace.capture(task,dir);
  require('./tasks/workflow-receipts.cjs').verify(task,pinned,captured);
 }
 if(task.resumePending&&(task.oneTimeFolder||c.roleForName('ceo').ceoBrokerRoutineApprovals===true||require('./config/capability-approvals.cjs').routineFor(task,c.roleForName('ceo'))))Object.assign(process.env,await require('./setup/herdr-task-environment.cjs').taskEnvironment(c.config(),{requireBroker:true}));
 await ensureHerdrServer();
 const active=s.endRequestedAt;
 if(active)throw new Error('Team explicitly stopped before starting work');
 s=await getCurrent(sid);task=s.tasks.find(x=>x.id===taskId);
 if(task.soloAgentId){
  const role=task.soloRole,config=c.config();
  const selected=require('./tasks/directory-team-policy.cjs').selectDirectoryTeam({},s.ownerId,config,undefined,task.soloAgentId);
  if(selected.members[0].role!==role||task.cancelRequestedAt||s.endRequestedAt||s.runnerPid!==process.pid||task.specialists.length!==1||task.specialists[0]!==role||
     task.directoryAgentPlan?.[role]?.id!==task.soloAgentId||!scope.directoryCanEdit(task,role))throw Error('Invalid solo worker reservation.');
  const worker=await ensureAgent(sid,role,dir,task.mode);
  await c.withState(st=>{
   const session=st.sessions[sid],current=session?.tasks.find(t=>t.id===taskId);
   if(session?.runnerPid!==process.pid||session.endRequestedAt||current?.state!=='starting'||current.cancelRequestedAt||
      !require('./lifecycle/resource-evidence.cjs').sameWorker(session.workers[role],worker))throw Error('Solo reservation changed during startup.');
   Object.assign(current,{state:'running',startedAt:c.ISO()});
  });
  await require('./assignments/worker-turn.cjs').runSoloAssignment(sid,taskId);
  s=await getCurrent(sid);task=s.tasks.find(x=>x.id===taskId);
  const reportPath=await gatherReport(s,task,{partial:completionGaps(task).length>0});
  return settleTask(sid,taskId,s,reportPath,task.delegations?.[role],worker);
 }
 const ceo=await ensureAgent(sid,'ceo',dir,task.mode);
 for(const role of task.resumePending?[]:task.specialists) {
  if((task.allowFileEdits||task.mode==='implementation')&&scope.isCheckRole(task,role))continue; // Verification starts only after implementation handoff.
  await ensureAgent(sid,role,dir,task.mode);
  await c.withState(async st=>{if(st.sessions[sid]?.workers[role])st.sessions[sid].workers[role].lastUsedAt=c.ISO();});
 }
 const resuming=!!task.resumePending;
 await saveTask(sid,taskId,{state:'running',startedAt:c.ISO()});
 const workerNames=task.specialists.map(r=>agentName(s,r));
 let prompt=resuming&&task.workflow?require('./tasks/workflow-coordinator-prompt.cjs').message(task,dir,{continuation:true}):resuming?`Continue the existing task ${task.id} in its approved checkout ${dir}. The authorized output location is ${task.artifactPath}. Your earlier turn ended with unfinished delegation or evidence. The original owner handoff is already complete; do not call or ask for multivision_work_here. Use only the current task broker. Inspect existing milestones and attempt history; preserve passed stages. For evidence-tracked tasks, retry ROLE only when a CURRENT assignment exists and its settled report failed or is unverified, within the retry limit. An invalidated check with no current assignment REQUIRES a new delegate_worker, not retry_worker or reading its old report. A native pane marked done is not a current assignment. ${require('./assignments/assignment-attempts.cjs').continuation(task).map(x=>x.role+': '+x.reason).join(' ')} On Windows, use npm.cmd test when the authorized check is npm test; do not change execution policy. Use the scoped worker broker to inspect each assigned worker's status and read its actual report once settled. Do not resend an assignment to a working or blocked worker, do not answer dialogs, and report blockers. Complete the original owner goal and required evidence, retaining the same checkout and approval. ${scope.dynamic(task)?scope.scopeText(task):'Legacy implementation requires independent QA.'} ${ceo.brokerMcp?'Use only the multivision_ceo MCP tools for coordination. Start with list_workers.':''} Do not merge, push, deploy, or change permissions. Original goal: ${task.goal}`:taskMessage(s,task,project,workerNames,dir,ceo);
 // This runs in the detached task runner, NOT the parent Codex conversation.
 // HERDR's unawaited prompt acknowledgement can report an idle/done snapshot
 // before the CEO actually executes its queued turn. Without --wait the task
 // can settle early, causing worker-bridge to reject legitimate delegation.
 const ceoAdapter=adapters.forRecord(ceo);
 const deadline=Math.min(Date.now()+1200000,task.background?Date.parse(task.deadlineAt):Infinity);
 const approvalContinuation=require('./tasks/approval-continuation.cjs');
 const followedAssignments=new Set();
 let result,ceoRecoveryEvidence=null;
 for(;;){
 if(Date.now()>=deadline)throw new Error('Task approval deadline reached; inspect the existing agents.');
 ceoRecoveryEvidence=null;
 const codexTurnTag=ceoAdapter.id==='codex'?'HERDR CEO TURN ID: '+crypto.randomBytes(12).toString('hex'):null;
 if(codexTurnTag)prompt+='\n\n'+codexTurnTag;
 if(ceoAdapter.id==='opencode'){
  // Distinguish repeated continuation turns without relying on transcript recency.
  prompt+='\n\nHERDR CEO TURN ID: '+crypto.randomBytes(12).toString('hex');
  await saveTask(sid,taskId,{ceoPromptHash:ceoAdapter.promptDigest(prompt),ceoNativeEvidence:null,
   ...(ceo.opencodeV2?.ceo?{ceoV2DispatchedNotBefore:Date.now()}: {})});
 }
 projects.assertWorker(task,ceo);
 const before=await owned.observe(ceo);
 const currentTask=async()=>{
  const ss=await getCurrent(sid),tt=ss.tasks.find(t=>t.id===taskId);
  if(!tt||ss.endRequestedAt||tt.cancelRequestedAt)throw new Error('Task cancelled or session ended during CEO dispatch');
  projects.assertWorker(tt,ceo);
  if(!require('./lifecycle/resource-evidence.cjs').sameWorker(ss.ceo,ceo)||ss.ceo.phase!==ceo.phase)throw new Error('CEO ownership changed during dispatch');
  return {ss,tt};
 };
 const updateAwaiting=async status=>{
  const {ss,tt}=await currentTask();
  if(tt.ceoStatus===status&&tt.state==='awaiting_report')return;
  const reportPath=status==='blocked'?await gatherReport(ss,tt,{partial:true}):tt.reportPath;
  await saveTask(sid,taskId,{state:'awaiting_report',ceoStatus:status,reportPath});
 };
 const dispatchId=crypto.randomBytes(12).toString('hex');
 // Persist intent before native dispatch; an interruption must not imply delivery.
 await c.withState(st=>{const ss=st.sessions[sid],tt=ss?.tasks.find(t=>t.id===taskId);
  if(!tt||ss.endRequestedAt||tt.cancelRequestedAt||Date.now()>=deadline||tt.ceoDispatchAttempt?.state==='pending'||!require('./lifecycle/resource-evidence.cjs').sameWorker(ss.ceo,ceo))throw Error('Coordinator dispatch is unavailable or unverified');
  tt.ceoDispatched=true;tt.resumePending=false;tt.ceoDispatchAttempt={id:dispatchId,state:'pending',turnTag:codexTurnTag,promptHash:crypto.createHash('sha256').update(prompt).digest('hex'),recordedAt:c.ISO()};
 });
 try{await currentTask();const remaining=Math.max(1,deadline-Date.now());result=(await ceoAdapter.delegate(ceo,prompt,{waitMs:remaining,timeoutMs:remaining+30000})).result;}
 catch(error){
  if(!codexTurnTag)throw error;
  try{ceoRecoveryEvidence=await require('./recovery/ceo-prompt-recovery.cjs').recover(ceo,before,codexTurnTag,{deadline,active:currentTask,update:updateAwaiting});}
  catch(recoveryError){
   if(recoveryError.verifiedNativeTurnRejected)await c.withState(st=>{const t=st.sessions[sid]?.tasks.find(t=>t.id===taskId);if(t?.ceoDispatchAttempt?.id===dispatchId){t.ceoDispatchAttempt.state='rejected';t.ceoDispatchAttempt.observedAt=c.ISO();}});
   recoveryError.ceoDispatchUnverified=true;throw recoveryError;
  }
  result=ceoRecoveryEvidence.result;
 }
 owned.assertIdentity(ceo,result?.agent);
 await c.withState(st=>{const ss=st.sessions[sid],tt=ss?.tasks.find(t=>t.id===taskId);
  if(!tt||tt.ceoDispatchAttempt?.id!==dispatchId||!require('./lifecycle/resource-evidence.cjs').sameWorker(ss.ceo,ceo))throw Error('Coordinator dispatch identity changed');
  tt.ceoDispatchAttempt.state='observed';tt.ceoDispatchAttempt.observedAt=c.ISO();
 });
 if(result?.agent?.agent_status==='working'){
  while(Date.now()<deadline){
   const current=await getCurrent(sid),currentTask=current.tasks.find(t=>t.id===taskId);
   if(current.endRequestedAt||currentTask.cancelRequestedAt)throw new Error('Task cancellation requested; stop delegation and inspect owned agents');
   await c.sleep(1500);
   const fresh=await ceoAdapter.getStatus(ceo,7000);
   if(!fresh||fresh.name!==ceo.name||fresh.pane_id!==ceo.paneId||fresh.workspace_id!==ceo.workspaceId)
    throw new Error('CEO identity changed during background task');
   if(['idle','done','blocked'].includes(fresh.agent_status)&&fresh.interactive_ready){result={agent:fresh};break;}
  }
  if(result?.agent?.agent_status==='working')throw new Error('Task execution deadline reached; worker state requires inspection');
 }
 result=await require('./tasks/approval-continuation.cjs').follow(result,{
  record:ceo,
  active:async()=>{const ss=await getCurrent(sid);const tt=ss.tasks.find(t=>t.id===taskId);return !ss.endRequestedAt&&!tt.cancelRequestedAt&&(!tt.background||Date.now()<Date.parse(tt.deadlineAt));},
  observe:async()=> ceoAdapter.getStatus(ceo,5000),
  update:updateAwaiting,timeoutMs:Math.max(0,deadline-Date.now()),sleep:ms=>(0,c.sleep)(ms)
 });
 s=await getCurrent(sid);task=s.tasks.find(x=>x.id===taskId);
 taskWorkspace.resolve(task);owned.assertIdentity(ceo,result?.agent);await owned.observe(ceo);
 const pending=approvalContinuation.pendingWorkers(task).filter(role=>!followedAssignments.has(task.assignmentIds[role]));
 if(!pending.length)break;
 for(const role of pending){
  const record=s.workers[role],assignmentId=task.assignmentIds[role],resources=require('./lifecycle/resource-evidence.cjs');
  const compatibilityContext={ticket:process.env.HSO_COMPAT_BATCH_TICKET,secret:process.env.HSO_COMPAT_BATCH_SECRET,
   data:c.DATA_DIR,configPath:c.CONFIG_PATH,endpoint:process.env.HERDR_SOCKET_PATH};
  const batchBinding=(ss,tt,worker)=>require('./setup/compatibility-codex-binding.cjs').activeReadBinding(worker,tt,ss,compatibilityContext);
  const syntheticRead=compatibilityContext.ticket||compatibilityContext.secret?batchBinding(s,task,record):null;
  const currentWorker=async()=>{
   const {ss,tt}=await currentTask(),worker=ss.workers[role];
   if(tt.assignmentIds?.[role]!==assignmentId||!resources.sameWorker(worker,record)||!resources.assignmentWorkerMatches(tt,role,worker)||
      worker.phase!=='ready'||worker.exitRequestedAt)throw Error('Specialist assignment changed while awaiting native approval');
   projects.assertWorker(tt,worker);
   if(syntheticRead&&JSON.stringify(batchBinding(ss,tt,worker))!==JSON.stringify(syntheticRead))throw Error('The isolated compatibility read scope changed.');
   return {worker,tt,ss};
  };
  try{
   await currentWorker();
   const adapter=adapters.forRecord(record);
   await approvalContinuation.followWorker({record,deadline,sleep:c.sleep,
    active:async()=>{await currentWorker();return true;},
    observe:async()=>{const {worker}=await currentWorker();return owned.observe(worker);},
    terminalFailure:async()=>{const {worker,tt}=await currentWorker();return adapter.id==='opencode'&&!!await adapter.assignmentFailure?.(worker,tt,role);},
    ...(syntheticRead?{settled:async()=>{const {ss,tt}=await currentWorker();
     return !!require('./evidence/managed-codex-proof.cjs').currentReadReport(ss,tt,undefined,syntheticRead);}}:{}),
    update:async status=>{await c.withState(st=>{
     const ss=st.sessions[sid],tt=ss?.tasks.find(t=>t.id===taskId),worker=ss?.workers[role];
     if(!tt||ss.endRequestedAt||tt.cancelRequestedAt||tt.assignmentIds?.[role]!==assignmentId||!resources.assignmentWorkerMatches(tt,role,worker))
      throw Error('Specialist assignment changed while recording approval status');
     tt.state='awaiting_report';tt.ceoStatus=result.agent.agent_status;
     // The private one-time read remains armed for the same exact pending
     // assignment; a stale initialization idle/done snapshot cannot disarm it.
     if(syntheticRead&&JSON.stringify(batchBinding(ss,tt,worker))!==JSON.stringify(syntheticRead))throw Error('The isolated compatibility read scope changed.');
     tt.delegations[role]=syntheticRead?(status==='blocked'?'blocked':'dispatch_uncertain'):status;
    });}
   });
  }catch(error){error.workerApprovalUnverified=true;throw error;}
  followedAssignments.add(assignmentId);
 }
 // Resume the coordinator only after observing the same specialist assignment.
 // This is not a new specialist dispatch; it collects the existing native report.
 prompt=task.workflow?require('./tasks/workflow-coordinator-prompt.cjs').message(task,dir,{continuation:true}):'Continue the existing task '+taskId+' after a native specialist approval pause. The owner already submitted and approved this task; do not call multivision_work_here. The existing assignment(s) for '+pending.join(', ')+' have been observed. Use list_workers, worker_status and read_worker_report to collect those exact assignments; do not resend or replace them. Verify their actual evidence, release completed owned workers through the scoped broker, and then complete the remaining owner-required roles. Tell the owner if evidence is blocked. Do not approve prompts, edit files yourself, or exceed the original directory and capability scope. Original goal: '+task.goal;
 await saveTask(sid,taskId,{state:'running',ceoStatus:'working'});
 }
 if(ceoAdapter.id==='opencode'&&!task.cancelRequestedAt&&['idle','done'].includes(result?.agent?.agent_status)){
  const final=ceo.opencodeV2?.ceo?await ceoAdapter.nativeCeoFinal(ceo,task):await ceoAdapter.nativeFinal(ceo,task.ceoPromptHash);
  if(final){const file=require('./tasks/report-store.cjs').workerCapture(task,'ceo',final);await saveTask(sid,taskId,{ceoNativeEvidence:{promptHash:task.ceoPromptHash,reportSha256:ceoAdapter.digest(final),file,observedAt:c.ISO()}});}
  s=await getCurrent(sid);task=s.tasks.find(x=>x.id===taskId);
 }
 const ceoState=result?.agent?.agent_status||'unknown';
 if(task.workflow){
  // A detached capture snapshot can describe the final evidence. The actual
  // registry is revalidated again under the settlement lock after report I/O.
  const snapshot=c.readState();s=snapshot.sessions[sid];task=s.tasks.find(t=>t.id===taskId);
  await verifyWorkflowCompletion(snapshot,sid,taskId,ceoState);
 }
 const reportPath=await gatherReport(s,task,{ceoRecoveryEvidence,partial:completionGaps(task).length>0});
 taskWorkspace.resolve(task);
 return settleTask(sid,taskId,s,reportPath,ceoState);
}
async function verifyWorkflowCompletion(state,sid,taskId,ceoState){
 const session=state.sessions[sid],task=session?.tasks.find(t=>t.id===taskId);
 if(!task?.workflow)return;
 delete task.workflow.completion;delete task.workflow.completionFailure;
 if(task.cancelRequestedAt||!['idle','done'].includes(ceoState))return;
 try{
  const pinned=require('./tasks/workflow-authority.cjs').derive(state,sid,taskId,c.rawConfig(),c.localOwnerId(),{mixed:task.workflow.nativePolicy==='mixed-v1'}),checkout=await taskWorkspace.capture(task);
  require('./tasks/workflow-completion.cjs').certify(session,task,pinned,checkout,c.ISO(),require('./lifecycle/resource-evidence.cjs').readArchive);
 }catch(error){
  const message=String(error.message);
  if(/checkout continuity|checkout identity|index changed/i.test(message))task.scopeViolation=true;
  task.workflow.completionFailure=/release|exit/i.test(message)?'reviewed workflow verified worker releases remain incomplete':/graph.*not verified complete/i.test(message)?'reviewed workflow has unresolved steps':'reviewed workflow final native evidence requires owner inspection';
 }
}
async function settleTask(sid,taskId,s,reportPath,ceoState,soloWorker){
 const resources=require('./lifecycle/resource-evidence.cjs');
 // Report capture can await I/O while an owner cancels the task. Decide from the
 // persisted task under the same lock used by cancellation, not the capture snapshot.
 const settled=await c.withState(async st=>{
  const current=st.sessions[sid]?.tasks.find(t=>t.id===taskId);
  if(!current)throw new Error('Task missing while settling');
  if(soloWorker){
   const session=st.sessions[sid],worker=session.workers[current.soloRole];
   if(session.runnerPid!==process.pid||current.state!=='running'||!resources.sameWorker(worker,soloWorker))
    throw Error('Solo worker changed before settlement.');
   worker.releaseRequestedAt=c.ISO();
  }
  if(!current.cancelRequestedAt&&scope.needsCheckpoint(current)&&!completionGaps(current).length){
   const expected=scope.testingRequired(current)?(scope.dynamic(current)?current.qaFinalCheckpoint:current.qaEvidence?.checkpoint):current.engineerHandoff;
   let checkout;
   try{checkout=await taskWorkspace.capture(current);}
   catch{current.scopeViolation=true;}
   if(!scope.sameCheckout(expected,checkout))current.scopeViolation=true;
  }
  if(current.workflow)await verifyWorkflowCompletion(st,sid,taskId,ceoState);
  const unfinished=completionGaps(current);
  const timedOut=(current.background||current.workflow)&&Date.now()>=Date.parse(current.deadlineAt);
  const state=current.cancelRequestedAt?'cancelled':timedOut?'needs_attention':ceoState==='blocked'?'needs_attention':!['idle','done'].includes(ceoState)||unfinished.length?'incomplete':scope.testing(current)&&require('./evidence/execution-receipts.cjs').passed(current)?'completed':'reported';
  const nativeFailure=Object.entries(current.nativeAssignmentFailures||{}).find(([role,row])=>row.assignmentId===current.assignmentIds?.[role])?.[1];
  const error=state==='cancelled'?'Cancelled by owner':unfinished.length&&nativeFailure?require('./runtimes/opencode-v2-failures.cjs').message({...nativeFailure,retryEligible:false}):unfinished.length&&soloWorker?'Solo assignment incomplete: '+unfinished.join(', '):unfinished.length?`CEO stopped before delegated work was completed and its report read: ${unfinished.join(', ')}. Inspect the owned workers before continuing.`:null;
  Object.assign(current,{state,error,settledAt:c.ISO(),...(soloWorker?{soloStatus:ceoState}:{ceoStatus:ceoState}),reportPath});
  return current;
 });
 require('./tasks/report-store.cjs').record(settled);
 c.appendLog('task_settled',{session:s.tag,task:taskId,ceoState,reportPath});
}
async function runSession(sid){
 c.assertSessionId(sid);
 // When launched multiple times, only one runner is allowed per conversation.
 const acquired=await c.withState(async st=>{
  const s=st.sessions[sid];if(!s)return false;
  const launchId=process.env.HSO_RUNNER_LAUNCH_ID;
  // Late children cannot claim a newer reservation or start after recovery.
  if(!reservation.canClaim(s,launchId,process.pid,c.runnerActive))return false;
  s.runnerPid=process.pid;delete s.runnerLaunch;return true;
 });
 if(!acquired)return;
 try{
  while(true){
   const taskId=await c.withState(async st=>{
     const s=st.sessions[sid];if(!s)return null;
     // Publish the idle handoff in the same transaction as the empty queue check.
     // A concurrent accept can then reserve a new runner instead of trusting one exiting.
     const release=()=>{if(s.runnerPid===process.pid)s.runnerPid=null;return null;};
     if(s.endRequestedAt)return release();
     const t=s.tasks.find(require('./tasks/task-admission.cjs').runnable);if(!t)return release();
     if(t.cancelRequestedAt){t.state='cancelled';t.settledAt=c.ISO();return release();}
     if(t.background&&Date.now()>=Date.parse(t.deadlineAt)){t.state='needs_attention';t.error='Task execution deadline expired';t.settledAt=c.ISO();require('./tasks/report-store.cjs').record(t);return release();}
     t.state='starting';t.startedAt=c.ISO();delete t.admission;return t.id;
   });
   if(!taskId)break;
   try{await runTask(sid,taskId);}catch(e){
     c.appendLog('task_failed',{session:c.sessionTag(sid),task:taskId,error:e.message});
     let reportPath=null;try{const s=await getCurrent(sid);reportPath=await gatherReport(s,s.tasks.find(t=>t.id===taskId),{partial:true,omitCeo:e.ceoDispatchUnverified===true});}catch{}
     await c.withState(async st=>{
      const t=st.sessions[sid]?.tasks.find(t=>t.id===taskId);
      if(t)Object.assign(t,{state:t.cancelRequestedAt?'cancelled':(e.workerApprovalUnverified||t.ceoDispatchAttempt?.state==='pending'||/deadline|cancelled/i.test(e.message))?'needs_attention':t.resumePending&&e.message==='Agent retirement is pending; inspect the owned pane before reuse'?'incomplete':'failed',error:t.cancelRequestedAt?'Cancelled by owner':e.message,reportPath:reportPath||t.reportPath,settledAt:c.ISO()});
     });
     try{require('./tasks/report-store.cjs').record(c.readState().sessions[sid].tasks.find(t=>t.id===taskId));}catch{}
   }
  }
 }finally {await c.withState(async st=>{const s=st.sessions[sid];if(s&&s.runnerPid===process.pid)s.runnerPid=null;});}
}
function validatedAgent(s,r,all) {
 if(!r||r.phase==='exited')return null;
 if(r.name!==agentName(s,r.role) || s.tag!==c.sessionTag(s.id))throw new Error('Managed session ownership mismatch');
 if(all.filter(a=>a.name===r.name).length>1)throw new Error('Ambiguous agent identity');
 const a=all.find(a=>a.name===r.name);
 if(!a)return {record:r,agent:null};
 if(a.pane_id!==r.paneId || a.workspace_id!==r.workspaceId)throw new Error('Agent identity mismatch for '+r.name+'; refusing to interfere');
 adapters.assertLive(r,a);
 return {record:r,agent:a};
}
async function markRoleExited(sid,role,shellPid,shellOutputHash) {
 await c.withState(async st=>{const s=st.sessions[sid];if(!s)return;const r=role==='ceo'?s.ceo:s.workers[role];if(r){r.resumeArchived=adapters.forRecord(r).archiveContext(s,r);r.phase='exited';r.exitedAt=c.ISO();r.exitShellPid=shellPid;r.exitShellOutputHash=shellOutputHash;workspaceLifecycle.remember(s,r);}});
}
async function tryRetire(sid,role,session,all,workspaces) {
 if(session.id!==sid)throw new Error('Session registry ownership mismatch');
 const r=role==='ceo'?session.ceo:session.workers[role];
 const resources=require('./lifecycle/resource-evidence.cjs');
 const releasing=(session.tasks||[]).filter(t=>resources.pendingV2Release(t,r)||resources.pendingCodexRelease(t,r));
 if(releasing.length>1)throw Error('Ambiguous pending owned release');
 const pending=releasing[0];
 if(r?.opencodeV2&&r.phase==='exiting'&&(session.tasks||[]).some(t=>t.lifecycleRequest?.action==='release'&&t.lifecycleRequest.role===role)&&!pending)throw Error('Pending OpenCode exit reservation is not verified');
 if(r?.harness==='codex'&&r.phase==='exiting'&&(session.tasks||[]).some(t=>scope.coordinatorReports(t)&&t.lifecycleRequest?.action==='release'&&t.lifecycleRequest.role===role)&&!pending)throw Error('Pending Codex exit reservation is not verified');
 if(pending&&(r.name!==agentName(session,r.role)||session.tag!==c.sessionTag(session.id)))throw Error('Managed session ownership mismatch');
 if(pending&&(!['running','awaiting_report'].includes(pending.state)||session.endRequestedAt||pending.cancelRequestedAt||pending.background&&Date.now()>=Date.parse(pending.deadlineAt)))return false;
 if(pending){
  if(r.opencodeV2){resources.pendingV2Report(pending,r);if(resources.pendingV2Transition(pending,r,all))return false;}
  else{resources.pendingCodexReport(pending,r);if(resources.pendingCodexTransition(pending,r,all))return false;}
 }
 const looked=validatedAgent(session,r,all);
 if(!looked)return true;
 const adapter=adapters.forRecord(r);
 if(looked.agent) {
  const a=looked.agent;
  if(!['idle','done'].includes(a.agent_status) || !a.interactive_ready) return false;
  if(r.exitRequestedAt)return false; // never repeat an uncertain /exit
  try {
    const screen=await adapter.getReport(r,'visible',30,{timeoutMs:20000});
    if(adapter.interactiveBlocker(screen)) {
       await c.withState(async st=>{const rr=role==='ceo'?st.sessions[sid]?.ceo:st.sessions[sid]?.workers[role];if(rr)rr.cleanupBlocker=adapter.interactiveBlocker(screen);});
       c.appendLog('exit_requires_manual_review',{session:session.tag,role});return false;
    }
    const live=await adapter.getStatus(r,5000);
    validatedAgent(session,r,live?[live]:[]);
    if(!live || !['idle','done'].includes(live.agent_status)||!live.interactive_ready)return false;
    const output=await adapter.getReport(r,'recent-unwrapped',220,{timeoutMs:10000});
    const context=adapter.discoverContext(r,live);
    const reportDir=path.join(c.DATA_DIR,'reports',session.tag,'cleanup');
    fs.mkdirSync(reportDir,{recursive:true});
    fs.writeFileSync(path.join(reportDir,role+'.txt'),output,'utf8');
    await c.withState(async st=>{const rr=role==='ceo'?st.sessions[sid]?.ceo:st.sessions[sid]?.workers[role];if(rr){Object.assign(rr,context);rr.exitRequestedAt=c.ISO();rr.phase='exiting';}});
    await adapter.stop(r);
  }catch(e){throw new Error('Retirement verification or exit failed');}
  return false;
 }
 // Agent already gone: only mark this owned record exited, never another user agent.
 // An interrupted startup without a registered agent is ambiguous. Retain its
 // capacity until the owner inspects the pane rather than creating another worker without confirmed capacity.
 if(!r.exitRequestedAt){
  // Explicit owner release only: never silently adopt or retire an unnamed
  // process merely because a startup record exists.
  if(!r.releaseRequestedAt)return false;
  if(!await adapter.inspectFailedStartup(r)||!await adapter.inspectFailedStartup(r))return false;
  await c.withState(async st=>{const rr=role==='ceo'?st.sessions[sid]?.ceo:st.sessions[sid]?.workers[role];if(rr){rr.exitRequestedAt=c.ISO();rr.phase='exiting';rr.exitVerification='explicit_failed_startup_release';}});
  await adapter.stop(r,{verifiedFailedStartup:true});
  return false;
 }
 const pane=(await c.herdr(['pane','get',r.paneId],{timeoutMs:5000})).result?.pane;
 if(!pane || pane.pane_id!==r.paneId || pane.workspace_id!==r.workspaceId)return false;
 const processInfo=(await c.herdr(['pane','process-info','--pane',r.paneId],{timeoutMs:3000})).result?.process_info;
 try{
  require('./lifecycle/worker-exit-proof.cjs').verifyShell(r,all,pane,processInfo);
  if((session.tasks||[]).some(t=>t.lifecycleRequest?.action==='release'&&t.lifecycleRequest.role===role)){
   const latest=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
   if(pending){
    // Do not reuse the first pane or process sample when proving this exit.
    const secondPane=(await c.herdr(['pane','get',r.paneId],{timeoutMs:5000})).result?.pane;
    const secondProcess=(await c.herdr(['pane','process-info','--pane',r.paneId],{timeoutMs:3000})).result?.process_info;
    const verify=require('./lifecycle/worker-exit-proof.cjs');
    const verifyPending=r.opencodeV2?verify.verifyPendingV2Exit:verify.verifyPendingCodexExit;
    verifyPending(r,{roster:all,pane,processInfo},{roster:latest,pane:secondPane,processInfo:secondProcess});
    const finalRoster=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
    require('./lifecycle/worker-exit-proof.cjs').verifyShell(r,finalRoster,secondPane,secondProcess);
   }else require('./lifecycle/worker-exit-proof.cjs').verifyShell(r,latest,pane,processInfo);
  }
 }catch{return false;}
 let shellOutputHash=null;
 try{shellOutputHash=workspaceLifecycle.outputHash(await c.readHerdrPane(r.paneId,'recent-unwrapped',220,{timeoutMs:5000}));}catch{}
 // Verified process exit releases capacity even when layout evidence is unreadable.
 // That workspace will be retained rather than closed automatically.
 await markRoleExited(sid,role,processInfo.shell_pid,shellOutputHash);
 // Deliberately retain the now-empty managed workspace. The owner may close it manually.
 // We cannot prove an unrelated shell command is absent merely from the agent roster.
 return true;
}
async function sweepLocked(state,result) {
 const now=Date.now();let all;const ws=[];
 const sessions=Object.values(state.sessions);
 if(sessions.some(s=>!s || !Array.isArray(s.tasks)||!s.workers || s.id===undefined))throw new Error('Invalid session registry');
 result.sessions_inspected=sessions.length;
 const runnerStates=new Map(sessions.map(session=>[session,reservation.inspect(session,c.runnerActive)]));
 if([...runnerStates.values()].includes('unverified'))throw Error('Unverified runner reservation; preserve saved state for owner review.');
 const localActions=require('./client-auth.cjs').expireProfiles(state);
 // A finite execution lease prevents a forgotten background task from
 // indefinitely delegating more work. Never force-kill an active agent.
 for(const sess of sessions)for(const t of sess.tasks||[]){
  if(!t.background||!ACTIVE_TASKS.has(t.state)||!t.deadlineAt||now<Date.parse(t.deadlineAt))continue;
  if(!t.cancelRequestedAt)t.cancelRequestedAt=c.ISO();
  if(t.state==='queued'){
   t.state='needs_attention';t.error='Execution deadline expired before startup';t.settledAt=c.ISO();
  }else t.deadlineReachedAt=t.deadlineReachedAt||c.ISO();
  // The admitted record is authoritative even when its derived metadata cannot be written.
  if(t.state==='needs_attention'&&Object.hasOwn(t,'admission')){
   try{require('./tasks/report-store.cjs').record(t);}catch{localActions.push(sess.tag+':'+t.id+':admission_metadata_unavailable');}
  }else require('./tasks/report-store.cjs').record(t);
  localActions.push(sess.tag+':'+t.id+':deadline');
 }
 // The admitting process may die after committing the task but before launch.
 // Do not guess about a reserved or active runner; its existing fence owns recovery.
 const admission=require('./tasks/task-admission.cjs');
 for(const s of sessions)if(s.status==='active'&&!s.endRequestedAt&&runnerStates.get(s)==='idle'){
  for(const t of s.tasks){
   const a=t.admission;
   if(admission.valid(a)&&['preparing','ready'].includes(a.phase)&&t.state==='queued'&&!t.startedAt&&!t.ceoDispatched&&!t.ceoDispatchAttempt&&!c.runnerActive(a.ownerPid)&&admission.block(t,a.id,'preparation_interrupted'))
    localActions.push(`${s.tag}:${t.id}:admission_interrupted`);
  }
 }
 // Reclaim only a fenced launch whose recorded launcher is demonstrably dead.
 // An old unfenced -1 reservation remains ambiguous and requires owner review.
 for(const s of sessions)if(runnerStates.get(s)==='fenced_dead'){
  delete s.runnerLaunch;s.runnerPid=null;runnerStates.set(s,'idle');localActions.push(s.tag+':runner_launch_interrupted');
  for(const t of s.tasks)if(t.state==='queued'){t.state='needs_attention';t.error='Runner launch interrupted before execution; inspect and resume this task';t.runnerLaunchInterruptedAt=c.ISO();t.settledAt=c.ISO();try{require('./tasks/report-store.cjs').record(t);}catch{localActions.push(s.tag+':'+t.id+':launch_metadata_unavailable');}}
 }
 for(const s of sessions)if(s.status!=='closed' && reservation.idle(runnerStates.get(s))){
  // The child may have claimed the fence, then died before the first task claim.
  // Block only an exact never-started ready admission; no native retry or new authority.
  if(s.status==='active'&&!s.endRequestedAt&&!s.runnerLaunch&&Number.isInteger(s.runnerPid)&&s.runnerPid>0)
   for(const t of s.tasks)if(admission.valid(t.admission)&&t.admission.phase==='ready'&&t.state==='queued'&&
    !t.startedAt&&!t.ceoDispatched&&!t.ceoDispatchAttempt&&!t.reportPath&&!t.lifecycleRequest&&!t.scopeViolation&&
    !Object.keys(t.assignmentIds||{}).length&&admission.block(t,t.admission.id,'runner_launch_failed'))
    localActions.push(s.tag+':'+t.id+':runner_claim_interrupted');
  for(const t of s.tasks)if(['starting','running','awaiting_report'].includes(t.state)){
   t.state='needs_attention';t.error='Runner interrupted; inspect saved reports and owned panes before retrying';
   localActions.push(`${s.tag}:runner_interrupted`);
  }
  s.runnerPid=null;delete s.runnerLaunch;runnerStates.set(s,'idle');
 }
 for(const s of sessions)if(s.status!=='closed' && s.endRequestedAt && reservation.idle(runnerStates.get(s)) &&
  !s.tasks.some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval') &&
  ![s.ceo,...Object.values(s.workers)].some(r=>r&&r.phase!=='exited')){
   s.status='closed';s.closedAt=c.ISO();localActions.push(`${s.tag}:closed`);
 }
 if(!sessions.some(s=>s.status!=='closed' && (s.endRequestedAt || [s.ceo,...Object.values(s.workers||{})].some(r=>r&&r.phase!=='exited'))))return {actions:localActions,outcome:localActions.length?'completed':'no_work'};
 try{
  const response=await c.herdr(['agent','list'],{timeoutMs:5000});
  all=response.result?.agents;
  if(!Array.isArray(all))throw new Error('Invalid roster');
  result.herdr='reachable';
 }catch(e){result.herdr='unavailable';return {actions:localActions,outcome:'deferred',pending_cleanup:sessions.filter(s=>s.status!=='closed'&&s.endRequestedAt).length,reason:'server_unavailable',error_category:/permission|access.denied/i.test(e.message)?'permission':'connection_or_protocol'};}
 result.agent_states={};
 const count=key=>{result.agent_states[key]=(result.agent_states[key]||0)+1;};
 for(const s of sessions)for(const rec of [s.ceo,...Object.values(s.workers)].filter(r=>r&&r.phase!=='exited')){
  const hits=all.filter(a=>a.name===rec.name),a=hits[0];
  if(hits.length>1 || a&&(a.pane_id!==rec.paneId||a.workspace_id!==rec.workspaceId))count('identity_mismatch');
  else if(!a)count(rec.exitRequestedAt?'exit_pending_verification':'unknown');
  else count(['working','idle','done','blocked'].includes(a.agent_status)?a.agent_status:'unknown');
 }
 if(!Object.keys(result.agent_states).length)result.reason='no_managed_agents';
 const summary=[...localActions];
 for(const [sid,s] of Object.entries(state.sessions)) {
   if(s.status==='closed'||s.status==='dormant')continue;
   if(!reservation.idle(reservation.inspect(s,c.runnerActive))){summary.push(s.tag+':runner_pending:deferred');continue;}
   // Do not shut down any agents while a bridge task is still active or a human approval is pending.
   // Recover only a queued continuation with no active runner from the old race.
   // It has not dispatched, so remove it from the execution queue, not its history.
   if(s.endRequestedAt&&s.runnerPid!==-1&&!c.runnerActive(s.runnerPid)){
    for(const t of s.tasks)if(t.state==='queued'&&t.resumePending===true){t.state='incomplete';t.error='Continuation waiting for previous team retirement';require('./tasks/report-store.cjs').record(t);}
   }
   const active=s.tasks.some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval');
   if(active){summary.push(`${s.tag}:active_task:deferred`);continue;}
   if(s.parentEndedAt&&!s.endRequestedAt){s.endRequestedAt=c.ISO();s.status='ending';summary.push(`${s.tag}:background_settled_cleanup`);}
   const ownerEnded=!!s.endRequestedAt;
   const ceoAgent=s.ceo?all.find(a=>a.name===s.ceo.name):null;
   const ceoBusy=ceoAgent && !['idle','done'].includes(ceoAgent.agent_status);
   for(const [role,r] of Object.entries(s.workers||{})) {
     if(r.phase==='exited')continue;
     const settled=Math.max(0,...s.tasks.map(t=>Date.parse(t.settledAt||'')).filter(Number.isFinite));
     const idleSince=Math.max(Date.parse(r.lastUsedAt||s.lastTouchedAt||''),settled);
     const idleLong=Number.isFinite(idleSince)&&now-idleSince>c.config().idleWorkerMinutes*60000;
     const pendingExit=r.phase==='exiting'&&r.exitRequestedAt;
     if(!ownerEnded && !r.releaseRequestedAt && !pendingExit && !idleLong)continue;
     if(!ownerEnded && ceoBusy)continue;
     try {const ok=await tryRetire(sid,role,s,all,ws);summary.push(`${s.tag}:${role}:${ok?'released':'deferred'}`);}
     catch(e){result.failures=(result.failures||0)+1;summary.push(`${s.tag}:${role}:deferred`);}
   }
   if(ownerEnded){
     // Never close a CEO while any worker is still live.
     const fresh=state.sessions[sid];
     if(Object.values(fresh.workers||{}).every(r=>r.phase==='exited')){
       try{const ok=await tryRetire(sid,'ceo',s,all,ws);summary.push(`${s.tag}:ceo:${ok?'released':'deferred'}`);}
       catch(e){result.failures=(result.failures||0)+1;summary.push(`${s.tag}:ceo:deferred`);}
     }
     const latest=state.sessions[sid];
     if((!latest.ceo||latest.ceo.phase==='exited') && Object.values(latest.workers||{}).every(r=>r.phase==='exited')) {
       await c.withState(async st=>{if(st.sessions[sid]){st.sessions[sid].status='closed';st.sessions[sid].closedAt=c.ISO();}});
     }
   }
 }
 return {actions:summary,outcome:result.failures?'partial_failure':summary.some(x=>x.endsWith(':deferred'))?'deferred':summary.length?'completed':'no_work',exit_code:result.failures?1:0,workers_retired:summary.filter(x=>!x.includes(':ceo:')&&x.endsWith(':released')).length,pending_cleanup:summary.filter(x=>x.endsWith(':deferred')).length};
}
// Owner-dashboard periodic cleanup deliberately does not perform the broad
// recovery sweep (deadline mutation, profile expiration, ending sessions).
// Evaluate candidates under the existing non-blocking state lock. Only normal
// graceful exits of verified local idle specialists are allowed.
async function sweepIdleLocked(state,result){
 const now=Date.now(),owner=c.localOwnerId(),minutes=c.config().idleWorkerMinutes,eligible=[];
 if(!Number.isFinite(minutes)||minutes<=0)throw Error('Invalid idle cleanup limit');
 for(const [sid,s] of Object.entries(state.sessions)){
  if(s?.id!==sid||s.ownerId!==owner||s.status!=='active'||s.endRequestedAt||!reservation.idle(reservation.inspect(s,c.runnerActive))||!Array.isArray(s.tasks)||!s.workers)continue;
  if(s.tasks.some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'||t.lifecycleRequest!=null||!['completed','failed','cancelled','reported','incomplete','needs_review','needs_attention'].includes(t.state)||!Number.isFinite(Date.parse(t.settledAt||''))))continue;
  const lastSettled=Math.max(0,...s.tasks.map(t=>Date.parse(t.settledAt||'')).filter(Number.isFinite));
  for(const [role,r] of Object.entries(s.workers)){
   if(!r||role==='ceo'||r.role!==role||!['ready','exiting'].includes(r.phase))continue;
   const at=Math.max(Date.parse(r.lastUsedAt||s.lastTouchedAt||''),lastSettled);
   if(r.phase==='exiting'&&r.exitRequestedAt||r.phase==='ready'&&Number.isFinite(at)&&now-at>minutes*60000)eligible.push({sid,s,role,r});
  }
 }
 result.sessions_inspected=new Set(eligible.map(x=>x.sid)).size;
 if(!eligible.length)return {outcome:'no_work',actions:[]};
 let all;
 try{all=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;if(!Array.isArray(all))throw Error('Invalid roster');result.herdr='reachable';}
 catch{return {outcome:'deferred',herdr:'unavailable',pending_cleanup:eligible.length,reason:'server_unavailable',actions:[]};}
 const actions=[];let failed=0,retired=0,pending=0;
 for(const {sid,s,role} of eligible){
  const lead=s.ceo&&all.find(a=>a.name===s.ceo.name);
  if(s.ceo&&s.ceo.phase!=='exited'&&(!lead||lead.pane_id!==s.ceo.paneId||lead.workspace_id!==s.ceo.workspaceId||!['idle','done'].includes(lead.agent_status))){pending++;continue;}
  try{const released=await tryRetire(sid,role,s,all,[]);if(released)retired++;else pending++;actions.push(s.tag+':'+role+':'+(released?'released':'deferred'));}
  catch{failed++;pending++;actions.push(s.tag+':'+role+':deferred');}
 }
 return {actions,workers_retired:retired,pending_cleanup:pending,outcome:failed?'partial_failure':pending?'deferred':'completed',exit_code:failed?1:0};
}
async function sweepIdle(){
 const started=Date.now(),result={timestamp:c.ISO(),source:'dashboard_periodic',herdr:'not_checked',sessions_inspected:0,workers_retired:0,pending_cleanup:0,exit_code:0};
 try{Object.assign(result,await c.withState(st=>sweepIdleLocked(st,result),0));}
 catch(e){Object.assign(result,{outcome:/State busy/.test(e.message)?'already_running':'unexpected_failure',exit_code:/State busy/.test(e.message)?0:1});}
 result.duration_ms=Date.now()-started;require('./diagnostics/cleanup-log.cjs').record(result);return result;
}
async function sweep(){
 const started=Date.now();const result={timestamp:c.ISO(),herdr:'not_checked',sessions_inspected:0,workers_retired:0,pending_cleanup:0,exit_code:0};
 try{Object.assign(result,await c.withState(st=>sweepLocked(st,result),0));}
 catch(e){Object.assign(result,{outcome:/State busy/.test(e.message)?'already_running':'unexpected_failure',error_category:/State busy/.test(e.message)?'lock_busy':'state_or_io',exit_code:/State busy/.test(e.message)?0:1});}
 result.duration_ms=Date.now()-started;
 require('./diagnostics/cleanup-log.cjs').record(result);return result;
}
async function main() {
 const action=process.argv[2];try{if(action==='run')await runSession(process.argv[3]);else if(action==='sweep')process.exitCode=(await followCleanup(process.argv[3])).exit_code;else throw new Error('usage: runner.cjs run <session> | sweep');}
 catch(e){c.appendLog('runner_crash',{action,error:e.stack||e.message});process.exitCode=1;}
}
async function followCleanup(sid,options={}) {
 if(sid)c.assertSessionId(sid);
 const step=options.step||sweep,read=options.read||c.readState,pause=options.sleep||c.sleep,now=options.now||Date.now;
 const deadline=now()+(options.timeoutMs??30000);
 let result;
 do {
  result=await step();
  if(!sid||result.herdr==='unavailable'||result.outcome==='unexpected_failure')return result;
  const s=read().sessions[sid];
  if(!s?.endRequestedAt||s.status==='closed'||now()>=deadline)return result;
  await pause(Math.min(1000,deadline-now()));
 }while(now()<=deadline);
 return result;
}
if(require.main===module)main();
module.exports={roleAcknowledgment,ensureHerdrServer,agentName,runSession,runTask,settleTask,ensureAgent,sweep,sweepIdle,tryRetire,unfinishedDelegations,completionGaps,followCleanup};
