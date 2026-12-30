#!/usr/bin/env node
'use strict';
// Fixed command interface for Herdr-managed CEO -> owned specialist delegation.
// Never accept arbitrary Herdr commands, arbitrary agent names, or shell commands.
const c=require('./common.cjs');
const fs=require('node:fs'),path=require('node:path');
const scope=require('./tasks/task-scope.cjs'),assignments=require('./assignments/assignment-evidence.cjs'),resources=require('./lifecycle/resource-lifecycle.cjs');
const nativeSandbox=require('./config/native-sandbox-policy.cjs').createNativeSandboxPolicy({scope:()=>require('./tasks/task-scope.cjs'),roleForName:role=>c.roleForName(role)});
const verification=require('./evidence/execution-verification.cjs'),attempts=require('./assignments/assignment-attempts.cjs');
const adapters=require('./agent-adapters.cjs'),projects=require('./project-identity.cjs'),owned=require('./sessions/owned-agent.cjs');
const SUPPORTED=new Set(['list','status','read','delegate','retry','catalog','request','handover','release']);
const roles=()=>new Set(c.config().agents.filter(a=>a.role!=='ceo').map(a=>a.role));
const SETTLED=new Set(['idle','done']);
const WAIT_PENDING=new Set(['working','waiting_for_dispatch','report_pending']);
const waitRevision=summary=>require('node:crypto').createHash('sha256').update(JSON.stringify(summary)).digest('hex');
function compactWorkerStatus(raw,assignmentId){
 const s=typeof raw==='string'?JSON.parse(raw):raw;
 const summary={assignment_id:assignmentId,status:s.status,assignment_state:s.assignment_state,report_ready:s.report_ready===true,report_state:s.report_state,interactive_ready:s.interactive_ready===true,next_action:s.next_action};
 if(WAIT_PENDING.has(summary.assignment_state))summary.next_action='wait_for_worker';
 return {...summary,revision:waitRevision(summary)};
}
// Read-only, bounded observations. No worker, assignment, dispatch or report is modified.
async function waitForWorker(role,id,revision,env,{signal,budgetMs=60000,pauseMs=3000,observe=()=>command(['status',role],env)}={}){
 const initial=assertCeoCaller(c.readState(),env),worker=initial.session.workers?.[role];
 const verify=()=>{
  const {session,task}=assertCurrentTask(c.readState(),env,initial.task.id),current=session.workers?.[role];
  if(!scope.coordinatorReports(task)||!env.ceoMcpBinding||env.ceoMcpBinding.runtime==='opencode-v2'||task.cancelRequestedAt||task.lifecycleRequest||!task.specialists.includes(role)||
     task.assignmentIds?.[role]!==id||!current||current.phase!=='ready'||current.exitRequestedAt||
     !resources.sameWorker(current,worker)||!resources.assignmentWorkerMatches(task,role,current))
   throw Error('Current assignment or worker changed; verify the selected task and agent before continuing.');
  return task;
 };
 verify();
 const taskDeadline=Date.parse(initial.task.deadlineAt);
 const deadline=Math.min(Date.now()+Math.max(1,Math.min(60000,budgetMs)),Number.isFinite(taskDeadline)?taskDeadline:Infinity);
 if(deadline<=Date.now())throw Error('Task deadline expired; inspect current assignment.');
 let baseline=revision,last;
 const cancelled=()=>{if(signal?.aborted)throw Error('Read-only wait cancelled; worker and task were not stopped.');};
 do{
  cancelled();verify();
  const remainingMs=deadline-Date.now();
  if(remainingMs<=0)break;
  let timer,abort;
  const timeout=Symbol('unchanged');
  const raw=await Promise.race([observe(),new Promise((resolve,reject)=>{
   timer=setTimeout(()=>resolve(timeout),remainingMs);
   abort=()=>reject(Error('Read-only wait cancelled; worker and task were not stopped.'));
   signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  })]).finally(()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);});
  cancelled();const current=verify();
  if(raw===timeout)break;
  const already=current.assignmentResults?.[role];
  const observation=already?.assignmentId===id&&current.reportsRead?.[role]?{...JSON.parse(typeof raw==='string'?raw:JSON.stringify(raw)),assignment_state:already.outcome==='completed'?'completed':'failed',report_ready:false,report_state:'collected',next_action:undefined}:raw;
  last=compactWorkerStatus(observation,id);
  if(!WAIT_PENDING.has(last.assignment_state)||baseline&&last.revision!==baseline)return JSON.stringify({...last,wait_outcome:'changed'});
  baseline??=last.revision;
  const remaining=deadline-Date.now();
  if(remaining<=0)break;
  await require('node:timers/promises').setTimeout(Math.min(pauseMs,remaining),undefined,{signal});
 }while(Date.now()<deadline);
 cancelled();verify();
 return JSON.stringify({...last,assignment_id:id,...(!last&&baseline?{revision:baseline}:{}),wait_outcome:'unchanged'});
}

function assertCeoCaller(state,env){
  if(env.HERDR_ENV!=='1' || !env.HERDR_PANE_ID)throw new Error('This broker may only run in a Herdr-managed CEO pane');
  const matches=Object.values(state.sessions).filter(s=>
    s.status==='active' && !s.endRequestedAt && s.ceo && s.ceo.phase!=='exited' &&
    s.ceo.paneId===env.HERDR_PANE_ID &&
    (!env.HERDR_WORKSPACE_ID || s.ceo.workspaceId===env.HERDR_WORKSPACE_ID));
  if(matches.length!==1)throw new Error('Caller CEO pane does not uniquely match an active bridge-owned session');
  const session=matches[0];
  const tasks=session.tasks.filter(t=>t.state==='running'||t.state==='awaiting_report'&&t.ceoDispatched===true);
  if(tasks.length!==1)throw new Error('A single active orchestration task is required');
  if(tasks[0].approvedTeam&&!session.ceo.brokerMcp)throw new Error('Team routing requires its private scoped broker.');
  if(session.ceo.opencodeV2?.ceo===true&&session.ceo.brokerMcp?.runtime!=='opencode-v2')
    throw new Error('A native OpenCode CEO requires the scoped stdio broker; no shell fallback is allowed.');
  if(session.ceo.brokerMcp){
    const binding=env.ceoMcpBinding;
    if(!require('./ceo-broker-mcp.cjs').isBound(binding)||binding.taskId!==tasks[0].id||binding.taskId!==session.ceo.brokerMcp.taskId||
       binding.digest!==session.ceo.brokerMcp.digest||binding.digest!==tasks[0].ceoBrokerClaim||
       binding.terminalId!==session.ceo.allocationTerminalId||
       binding.runtime!==session.ceo.brokerMcp.runtime||
       binding.runtime==='opencode-v2'&&(session.ceo.harness!=='opencode'||session.ceo.opencodeV2?.ceo!==true||
        session.ceo.opencodeV2.taskId!==tasks[0].id||
        !require('./runtimes/opencode-v2-ceo-lane.cjs').matchesApprovalProfile(session.ceo,tasks[0],binding.approvalProfile)||
        binding.nativeSessionId!==session.ceo.opencodeSessionId||binding.model!==session.ceo.model||
        binding.model!==tasks[0].opencodeCeoModel||binding.profileIdentity!==session.ceo.permissionProfileIdentity||
        binding.profileIdentity!==tasks[0].permissionProfilePlan?.ceo||tasks[0].harnessPlan?.ceo!=='opencode'))
      throw new Error('This task requires its current scoped CEO stdio broker');
  }
  projects.assertWorker(tasks[0],session.ceo);
  return {session,task:tasks[0]};
}
function assertRole(task,role){
  if(!roles().has(role))throw new Error('Unknown specialist role');
  if(!task.specialists.includes(role))throw new Error('Role is not assigned to this task');
}
async function validateLive(session,role,all){
  const rec=role==='ceo'?session.ceo:session.workers?.[role];
  if(!rec||rec.phase==='exited')throw new Error('No registered owned agent for this role');
  const live=owned.fromRoster(rec,all);
  return {rec,live};
}
function assertTeamAction(task,session,action,role,message){
 if(!Object.hasOwn(task,'approvedTeam'))return;
 const teams=require('./tasks/task-team.cjs'),cfg=c.config();
 scope.get(task);
 teams.assertRole(task,'ceo',cfg,session.ceo);
 if(!teams.BROKER_ACTIONS.includes(action)||action==='request'&&message.length!==1)
  throw new Error('Team review: only the approved scoped broker actions are available');
 for(const member of task.specialists)teams.assertRole(task,member,cfg,session.workers?.[member]);
 if(!['list','catalog'].includes(action))teams.assertRole(task,role,cfg,session.workers?.[role]);
}
function assertCurrentTask(st,env,taskId){
 const current=assertCeoCaller(st,env);
 if(current.task.id!==taskId)throw new Error('Active task changed');
 if(current.task.background&&(current.task.cancelRequestedAt||Date.now()>=Date.parse(current.task.deadlineAt)))throw new Error('Task cancelled or deadline expired');
 return current;
}
async function command(argv,env=process.env){
  const [action,role,...message]=argv;
  if(!SUPPORTED.has(action))throw new Error('Usage: worker-bridge.cjs catalog | list | request ROLE "REASON" [REPLACE_ROLE] | status ROLE | read ROLE | delegate ROLE "TASK" | handover REQUEST_ID accept|reject|defer | release ROLE "REASON" | retry ROLE "TASK"');
  if(['list','catalog'].includes(action) && argv.length!==1)throw new Error('list takes no arguments');
  if(action==='handover'&&(!/^[a-f0-9]{24}$/.test(role||'')||(message.length<1||message.length>3)||!['accept','reject','defer'].includes(message[0])||message.length>=2&&(message[0]!=='accept'||!/^[a-f0-9]{16}$/.test(message[1]))||message.length===3&&!/^[a-f0-9]{24}$/.test(message[2])))throw new Error('handover requires a request ID and one decision');
  if(!['list','catalog','handover'].includes(action) && !roles().has(role))throw new Error('Invalid specialist role');
  if((action==='read'||action==='status') && argv.length!==2)throw new Error('Unexpected arguments');
  if(['delegate','retry'].includes(action) && message.length!==1)throw new Error('delegate or retry requires exactly one quoted task argument');
  if(action==='release' && message.length!==1)throw new Error('release requires one bounded reason');
  const {session,task}=assertCeoCaller(c.readState(),env);
  if(task.directoryCoordinatorRole&&!c.isTaskCoordinatorBound(task))return c.withTaskCoordinator(task,()=>command(argv,env));
  assertTeamAction(task,session,action,role,message);
  if(scope.fixedQa(task)&&(!['catalog','list','request','delegate','status','read','release'].includes(action)||action==='request'&&(message.length!==1||task.retiredRoles?.includes('qa'))))
   throw new Error('The fixed QA check permits one assignment to the scoped QA worker and no retries or replacements.');
  if(task.background&&(task.cancelRequestedAt||Date.now()>=Date.parse(task.deadlineAt)))throw new Error('Task cancelled or deadline expired');
  const archived=action==='read'&&scope.dynamic(task)&&!task.specialists.includes(role)?resources.latestReleased(task,role):null;
  if(!archived&&!['list','catalog','request','handover'].includes(action))assertRole(task,role);
  if(scope.dynamic(task)&&task.lifecycleRequest&&['read','delegate','retry','handover'].includes(action))throw new Error('Specialist lifecycle request is pending; finish exit verification first');
  if(['request','delegate','retry'].includes(action))scope.assertAllowed(task,role);
 if(['delegate','retry'].includes(action))require('./lifecycle/specialist-lifecycle.cjs').requireEngineerForReview(task,role);
 const nativeFailures=require('./runtimes/opencode-v2-failures.cjs');
 const nativeRetry=action==='retry'&&nativeFailures.retryCandidate(task,role);
 if(action==='retry'&&!verification.required(task)&&!nativeRetry)throw new Error('Retry requires a verified unchanged native failure or a scoped evidence-tracked task');
  const raw=await c.herdr(['agent','list'],{timeoutMs:12000});
  const all=raw.result?.agents;
  if(!Array.isArray(all))throw new Error('Invalid Herdr agent roster');
  const ceoLive=await validateLive(session,'ceo',all);
  if(Object.hasOwn(task,'approvedTeam')){
   const current=assertCurrentTask(c.readState(),env,task.id);
   assertTeamAction(current.task,current.session,action,role,message);
  }
  if(env.ceoMcpBinding&&ceoLive.live.terminal_id!==env.ceoMcpBinding.terminalId)
    throw new Error('Live CEO terminal differs from the scoped stdio broker');
  adapters.assertTaskRole(task,'ceo',adapters.forRecord(ceoLive.rec).id);
  projects.assertWorker(task,ceoLive.rec,ceoLive.live);
  nativeSandbox.assertRecordedSandbox(task,'ceo',ceoLive.rec);
  const profile=require('./config/capability-policy.cjs');
  const decision=profile.brokerDecision(c.config().agents.find(a=>a.role==='ceo')||{role:'ceo'},action);
  if(task.permissionProfilePlan)c.appendLog('permission_profile_decision',{task:task.id,role:'ceo',action,decision,
    reason:decision==='allow'?'task coordination capability':'action unavailable to caller profile'});
  if(decision!=='allow')
    throw new Error('Permission profile blocks the requested worker broker action');
  if(archived)return resources.readArchive(task,archived).slice(-25000); // Historical read only; never advance current evidence.
  if(action==='release')return JSON.stringify(await resources.release(session,task,role,message,env));
  if(action==='catalog')return JSON.stringify(c.config().agents.filter(a=>a.role!=='ceo'&&scope.allowed(task,a.role)).map(a=>({role:a.role,description:a.description||a.role,harness:a.harness||'codex',capabilities:task.directoryCapabilityPlan?.[a.role]||require('./config/capability-policy.cjs').capabilitiesFor(a)})));
  if(action==='handover'){
    const result=await c.withState(st=>{const t=assertCurrentTask(st,env,task.id).task;if(t.lifecycleRequest)throw new Error('Specialist lifecycle request is pending');return assignments.decide(t,role,message[0],[...roles()],c.ISO(),message[1],message[2]);});
    return JSON.stringify({request:result,notice:result.targetAssignmentId&&scope.coordinatorReports(task)?'Decision recorded and associated with the completed target assignment. No agent was started or stopped.':'Decision recorded only; request and delegate an allowed role separately. No agent was started or stopped.'});
  }
  if(action==='request'){
    if(session.workers[role]&&session.workers[role].phase!=='exited'){
      const candidate=await validateLive(session,role,all);
      projects.assertWorker(task,candidate.rec,candidate.live);
      nativeSandbox.assertRecordedSandbox(task,role,candidate.rec);
    }
    return JSON.stringify(await require('./lifecycle/specialist-lifecycle.cjs').request(session,task,role,message,env));
  }
  if(action==='list'){
    const rows=[];
    for(const r of task.specialists){
      const rec=session.workers?.[r];
      if(scope.dynamic(task)&&task.lifecycleRequest?.action==='release'&&task.lifecycleRequest.role===r&&rec?.exitRequestedAt&&(!all.some(a=>a.name===rec.name)||resources.pendingCodexTransition(task,rec,all))){
       rows.push({role:r,status:'exit_pending_verification',interactive_ready:false});continue;
      }
      if(resources.unusedReplacementArchive(task,rec)){
       rows.push({role:r,status:'startup_unverified',interactive_ready:false,harness:adapters.forRecord(rec).id});continue;
      }
      const v=await validateLive(session,r,all);
      projects.assertWorker(task,v.rec,v.live);
      rows.push({role:r,status:v.live.agent_status,interactive_ready:!!v.live.interactive_ready,harness:adapters.forRecord(v.rec).id});
    }
    return JSON.stringify({task_id:task.id,project:task.projectKey,mode:task.mode,team:require('./tasks/task-team.cjs').brokerRoster(task,c.config(),role=>scope.allowed(task,role)),workers:rows,specialist_capacity:{reserved:require('./tasks/task-reservations.cjs').occupiedKeys(c.readState()).size,limit:require('./config/specialist-capacity.cjs').configuredLimit(c.config())},...(scope.dynamic(task)?{task_scope:scope.publicScope(task),handover_requests:assignments.publicRequests(task),milestones:require('./tasks/task-milestones.cjs').view(task),continuation:attempts.continuation(task),resources:resources.view(task),agent_adapters:adapters.list()}:{})},null,2);
  }
  return runWorkerTurn({session,task,action,role,message,env,all,nativeFailures,nativeRetry},assertCurrentTask);
}

// This entry point has no caller-supplied command, prompt or worker selector.
// Only the process holding the current runner reservation may use the pinned assignment.
async function runSoloAssignment(sid,taskId){
 const current=st=>{
  const session=st.sessions[sid],task=session?.tasks.find(t=>t.id===taskId);
  const role=task?.soloRole,worker=session?.workers?.[role],member=task?.directoryAgentPlan?.[role];
  if(!task?.soloAgentId||!task.directoryWork||!task.approvedAt||!task.allowFileEdits||task.directoryTeamId||
     session.runnerPid!==process.pid||session.ownerId!==c.localOwnerId()||task.ownerId!==session.ownerId||
     task.state!=='running'||task.cancelRequestedAt||session.endRequestedAt||!(Date.parse(task.deadlineAt)>Date.now())||
     task.specialists.length!==1||task.specialists[0]!==role||Object.keys(task.directoryAgentPlan||{}).length!==1||
     !worker||worker.phase!=='ready'||worker.exitRequestedAt||worker.harness!=='codex'||worker.agentId!==task.soloAgentId||
     member?.id!==task.soloAgentId||member.model!==worker.model||!scope.directoryCanEdit(task,role))
   throw Error('Solo assignment is no longer authorized or its worker changed.');
  const cfg=c.config(),agent=cfg.agents.find(a=>a.role===role);
  if(require('./tasks/current-folder-task.cjs').soloReason(cfg,agent))throw Error('Solo assignment settings changed.');
  adapters.assertTaskRole(task,role,'codex');
  return {session,task};
 };
 for(const action of ['delegate','read']){
  current(c.readState());
  const all=(await c.herdr(['agent','list'],{timeoutMs:12000})).result?.agents;
  const {session,task}=current(c.readState()),role=task.soloRole;
  if(action==='delegate'&&task.assignmentIds?.[role])throw Error('Solo assignment already dispatched.');
  const result=await runWorkerTurn({session,task,action,role,message:[task.goal],env:{},all},current);
  if(action==='delegate'){
   const dispatch=JSON.parse(result);
   if(dispatch.assignment_state==='report_invalid')throw Error('Current Codex specialist native final has no valid structured assignment report');
   if(!SETTLED.has(dispatch.status))
    throw Object.assign(Error('Solo worker needs inspection. Check its native approval prompt or status.'),{workerApprovalUnverified:true});
  }
 }
}
async function runWorkerTurn({session,task,action,role,message,env,all,nativeFailures,nativeRetry},assertCurrentTask){
  const {rec,live}=await validateLive(session,role,all),adapter=adapters.forRecord(rec);
  adapters.assertTaskRole(task,role,adapter.id);
  nativeSandbox.assertRecordedSandbox(task,role,rec);
  projects.assertWorker(task,rec,live);
  const compatibilityContext={ticket:process.env.HSO_COMPAT_BATCH_TICKET,secret:process.env.HSO_COMPAT_BATCH_SECRET,
   data:c.DATA_DIR,configPath:c.CONFIG_PATH,endpoint:process.env.HERDR_SOCKET_PATH};
  const batchBinding=(ss,t,r)=>require('./setup/compatibility-codex-binding.cjs').activeReadBinding(r,t,ss,compatibilityContext);
  const syntheticRead=compatibilityContext.ticket||compatibilityContext.secret?batchBinding(session,task,rec):null;
  const verifySynthetic=(ss,t,r)=>{
   if(syntheticRead&&JSON.stringify(batchBinding(ss,t,r))!==JSON.stringify(syntheticRead))throw Error('The isolated compatibility read scope changed.');
  };
  const nativeFinal=(r,t,ss,home)=>syntheticRead?require('./evidence/managed-codex-proof.cjs').currentReadReport(ss,t,home,syntheticRead):
   adapter.assignmentFinal(r,t,role,home);
  if(syntheticRead&&['delegate','retry'].includes(action)&&task.assignmentIds?.[role])
   throw Error('The isolated compatibility read has one assignment only. Do not resend.');
  if(action==='status'||action==='read'){
  const nativeCeo=typeof task.opencodeCeoModel==='string'&&env.ceoMcpBinding?.runtime==='opencode-v2';
  const nativeInspection=adapter.id==='codex'&&scope.dynamic(task)&&(!!syntheticRead||nativeCeo||!!task.approvedTeam||!!task.soloAgentId||task.directoryWork===true);
  const assignmentId=task.assignmentIds?.[role];
  const settledAndReady=a=>!!a?.interactive_ready&&SETTLED.has(a.agent_status);
  const assertInspection=()=>{
   const {session:currentSession,task:currentTask}=assertCurrentTask(c.readState(),env,task.id);
   const current=currentSession.workers?.[role];
   if(currentTask.cancelRequestedAt||currentTask.lifecycleRequest||!currentTask.specialists.includes(role)||
      currentTask.assignmentIds?.[role]!==assignmentId||!current||current.phase!=='ready'||current.exitRequestedAt||
      !resources.sameWorker(current,rec)||!resources.assignmentWorkerMatches(currentTask,role,current))
    throw new Error('The scoped specialist or assignment changed while waiting for its native report');
   nativeSandbox.assertRecordedSandbox(currentTask,role,current);
   if(currentTask.approvedTeam)assertTeamAction(currentTask,currentSession,action,role,message);
   verifySynthetic(currentSession,currentTask,current);
   return {session:currentSession,task:currentTask,worker:current};
  };
  const observeInspection=async(timeoutMs=5000)=>{
   const latest=await adapter.getStatus(rec,timeoutMs);
   await validateLive(session,role,latest?[latest]:[]);
   projects.assertWorker(task,rec,latest);
   if(!settledAndReady(latest))return null;
   const reportHome=env.ceoMcpBinding?.reportHome;
   if(nativeCeo&&!reportHome)throw new Error('No Codex transcript home was pinned by the scoped CEO broker.');
   const current=syntheticRead?assertInspection():{worker:rec,task,session};
   const final=await nativeFinal(current.worker,current.task,current.session,reportHome);
   if(!final)return null;
   const assignmentReport=assignments.parseCapturedReport(task,role,final,null,final);
   if(!assignmentReport)throw new Error('Current Codex specialist native final has no valid structured assignment report');
   return {latest,final,assignmentReport};
  };
  if(action==='status'){
   let reportState;
   const saved=task.assignmentResults?.[role];
   if(scope.coordinatorReports(task)&&assignmentId&&saved?.assignmentId===assignmentId&&task.reportsRead?.[role]){
    assertInspection();
    const summary={role,harness:adapter.id,status:live.agent_status,interactive_ready:!!live.interactive_ready,report_ready:false,report_state:'collected',assignment_state:saved.outcome==='completed'?'completed':'failed'};
    return JSON.stringify(env.ceoMcpBinding?.runtime==='opencode-v2'?summary:{...summary,...compactWorkerStatus(summary,assignmentId)});
   }
   if(nativeInspection){
    reportState='not_dispatched';
    if(assignmentId){
     assertInspection();
     try{reportState=settledAndReady(live)&&await observeInspection()?'ready':'pending';}
     catch(e){if(e.code!=='synthetic_native_read_unverified'&&e.message!=='Current Codex specialist native final has no valid structured assignment report')throw e;reportState='invalid';}
     assertInspection();
    }
   }
   const nativeOpenCode=adapter.id==='opencode'&&!!scope.nativeV2(task,role);
   if(nativeOpenCode){
    reportState=assignmentId?'pending':'not_dispatched';
    if(assignmentId){
     assertInspection();
     if(settledAndReady(live)){
      const final=await adapter.assignmentFinal(rec,task,role);
      if(final)reportState='ready';
      else if(await adapter.assignmentFailure?.(rec,task,role))reportState='failure_ready';
     }else if(live.agent_status==='blocked'&&live.interactive_ready&&await adapter.assignmentFailure?.(rec,task,role))reportState='failure_ready';
     assertInspection();
    }
   }
   const reportReady=reportState==='ready'||reportState==='failure_ready';
   const prior=task.assignmentResults?.[role],collected=assignmentId&&prior?.assignmentId===assignmentId&&task.reportsRead?.[role];
   const assignmentState=!assignmentId?'not_dispatched':collected?(prior.outcome==='completed'?'completed':'failed'):
    reportReady?'report_ready':reportState==='invalid'?'report_invalid':live.agent_status==='blocked'?'blocked':
    live.agent_status==='working'?'working':task.delegations?.[role]==='dispatch_uncertain'?'waiting_for_dispatch':'report_pending';
   const summary={role,harness:adapter.id,status:live.agent_status,interactive_ready:!!live.interactive_ready,
    ...(nativeInspection||nativeOpenCode?{report_ready:reportReady,report_state:reportState,assignment_state:assignmentState,
      next_action:assignmentState==='report_ready'?'read_worker_report':['working','waiting_for_dispatch','report_pending'].includes(assignmentState)?'wait_and_check_status':['blocked','report_invalid','failed'].includes(assignmentState)?'inspect_current_assignment':undefined}:{}),
    ...(attempts.freshAssignmentRequired(task,role)?{assignment_state:'invalidated',next_action:'delegate_worker',notice:'Native pane status is historical. Delegate a fresh check, not retry or read.'}:{}),
    ...(task.delegations?.[role]==='dispatch_uncertain'?{dispatch_state:'dispatch_uncertain',notice:'Inspect the existing native report. Do not resend.'}:{})};
   return JSON.stringify(scope.coordinatorReports(task)&&assignmentId&&env.ceoMcpBinding?.runtime!=='opencode-v2'?{...summary,...compactWorkerStatus(summary,assignmentId)}:summary,null,2);
  }
  if(action==='read'){
    if(nativeInspection&&!assignmentId)throw new Error('No current native specialist assignment to read');
    const scoped=scope.dynamic(task);
    if(scoped&&task.assignmentWorkers?.[role]&&!resources.assignmentWorkerMatches(task,role,rec))throw new Error('No current assignment for this worker process; delegate a fresh bounded task before reading current evidence');
    let transcript,latest,completed,scopedCheckpoint=null,assignmentReport=null,executionReceipt=null,nativeReadEvidence=null;
    if(nativeInspection){
      const result=await require('./evidence/assignment-final-wait.cjs').waitForAssignmentFinal({observe:observeInspection,reverify:assertInspection,pause:c.sleep});
      if(!result)throw new Error('Current Codex specialist native assignment final is not ready; do not resend the assignment');
      ({latest,final:transcript,assignmentReport}=result);completed=true;
      if(scope.needsCheckpoint(task))scopedCheckpoint=await require('./tasks/task-workspace.cjs').capture(task);
      if(scope.isCheckRole(task,role)&&!scope.fixedQa(task,role)&&!scope.coordinatorReports(task)&&!scope.qaCompatible(task,scopedCheckpoint,require('./tasks/git-checkpoint.cjs').qaCompatible))
       throw new Error('Unexpected checkout changes during scoped QA; preserve evidence and inspect');
      if(scope.isCheckRole(task,role)&&assignmentReport&&!scope.fixedQa(task,role)&&verification.required(task))
       executionReceipt=verification.capture(rec,task,assignmentReport,scopedCheckpoint,c.ISO());
    }else{
      transcript=await owned.read(rec,'recent-unwrapped',160,{timeoutMs:30000});
      latest=await adapter.getStatus(rec,5000);
      await validateLive(session,role,latest?[latest]:[]);
      const settled=settledAndReady(live)&&settledAndReady(latest);
      const screen=settled?await adapter.getReport(rec,'visible',120,{timeoutMs:10000}):'';
      completed=settled&&!adapter.interactiveBlocker(screen)&&(!scoped||!!assignmentId);
    }
    if(!nativeInspection&&!completed&&scoped&&adapter.id==='opencode'&&assignmentId&&latest?.interactive_ready===true&&latest.agent_status==='blocked'){
      const failure=await adapter.assignmentFailure?.(rec,task,role);
      if(failure){
        const recorded=await c.withState(async st=>{
          const {task:t,session:ss}=assertCurrentTask(st,env,task.id),current=ss.workers?.[role];
          if(t.assignmentIds?.[role]!==assignmentId||!current||!resources.sameWorker(current,rec)||current.phase!=='ready'||current.exitRequestedAt)
            throw Error('OpenCode assignment changed during failure verification');
          nativeSandbox.assertRecordedSandbox(t,role,current);
          const observed=await adapter.getStatus(current,5000);
          await validateLive(ss,role,observed?[observed]:[]);
          if(observed?.interactive_ready!==true||observed.agent_status!=='blocked')return null;
          const checkpoint=scope.needsCheckpoint(t)?await require('./tasks/task-workspace.cjs').capture(t):null;
          t.delegations[role]='blocked';
          if(t.reportsRead)delete t.reportsRead[role];
          const row=nativeFailures.record(t,role,failure,checkpoint,current.model,current.opencodeV2?.contextBudget,c.ISO());
          if(row)row.retryEligible=false;
          return row;
        });
        if(recorded)throw Error(nativeFailures.message(recorded));
      }
    }
    if(!nativeInspection&&completed&&scoped){
      const git=require('./tasks/git-checkpoint.cjs');
      if(scope.needsCheckpoint(task))scopedCheckpoint=await require('./tasks/task-workspace.cjs').capture(task);
      if(scope.isCheckRole(task,role)&&!scope.fixedQa(task,role)&&!scope.coordinatorReports(task)&&!scope.qaCompatible(task,scopedCheckpoint,git.qaCompatible))throw new Error('Unexpected checkout changes during scoped QA; preserve evidence and inspect');
      const final=await adapter.assignmentFinal(rec,task,role);
      if(adapter.id==='opencode'&&!final){
       const failure=await adapter.assignmentFailure?.(rec,task,role);
       const recorded=await c.withState(async st=>{
        const {task:t,session:ss}=assertCurrentTask(st,env,task.id);
        const current=ss.workers?.[role];
        if(t.assignmentIds?.[role]!==assignmentId||!current||!resources.sameWorker(current,rec)||current.phase!=='ready'||current.exitRequestedAt)throw Error('OpenCode assignment changed during failure verification');
        nativeSandbox.assertRecordedSandbox(t,role,current);
        if(t.reportsRead)delete t.reportsRead[role];
        if(failure){
         const observed=await adapter.getStatus(current,5000);
         await validateLive(ss,role,observed?[observed]:[]);
         if(!settledAndReady(observed))return null;
         t.delegations[role]=observed.agent_status;
         const checkpoint=scope.needsCheckpoint(t)?await require('./tasks/task-workspace.cjs').capture(t):null;
         return nativeFailures.record(t,role,failure,checkpoint,current.model,current.opencodeV2?.contextBudget,c.ISO());
        }
        return null;
       });
       throw new Error(nativeFailures.message(recorded));
      }
      if(final)transcript=typeof final==='string'?final:final.text;
      nativeReadEvidence=final?.evidence??null;
      assignmentReport=assignments.parseCapturedReport(task,role,transcript,scopedCheckpoint,final);
      if(scope.isCheckRole(task,role)&&assignmentReport&&!scope.fixedQa(task,role)&&verification.required(task))executionReceipt=verification.capture(rec,task,assignmentReport,scopedCheckpoint,c.ISO());
    }else if(!nativeInspection&&completed&&role==='qa'){
      const checkpoint=await require('./tasks/git-checkpoint.cjs').inspect(require('./tasks/task-workspace.cjs').resolve(task).path);
      if(!require('./tasks/git-checkpoint.cjs').qaCompatible(task.engineerHandoff,checkpoint,task.qaAllowedPaths||[]))throw new Error('Unexpected checkout changes during QA; preserve evidence and inspect');
      const final=adapter.legacyQaFinal(rec,task);
      if(final)transcript=final;
    }
    projects.assertWorker(task,rec,await owned.observe(rec));
    if(nativeInspection)assertInspection();
    const reportFile=task.createdAt&&/^[a-f0-9]{10}$/.test(task.id)
      ?require('./tasks/report-store.cjs').workerCapture(task,role,transcript)
      :(()=>{
       const dir=path.join(c.DATA_DIR,'reports',session.tag,task.id);
       fs.mkdirSync(dir,{recursive:true});
       const file=path.join(dir,role+'-read-'+Date.now()+'.txt');
       fs.writeFileSync(file,transcript,'utf8');return file;
      })();
    const engineerHandoff=completed&&!scoped&&(task.allowFileEdits||task.mode==='implementation')&&role==='engineer'
      ?await require('./tasks/git-checkpoint.cjs').inspect(require('./tasks/task-workspace.cjs').resolve(task).path):null;
    const qaCheckpoint=completed&&!scoped&&scope.testing(task)&&role==='qa'
     ?await require('./tasks/git-checkpoint.cjs').inspect(require('./tasks/task-workspace.cjs').resolve(task).path):null;
    if(qaCheckpoint&&!require('./tasks/git-checkpoint.cjs').qaCompatible(task.engineerHandoff,qaCheckpoint,task.qaAllowedPaths||[]))
     throw new Error('Unexpected checkout changes during QA; preserve evidence and inspect');
    await c.withState(async st=>{
      const t=assertCurrentTask(st,env,task.id).task;
      if(!t)return;
      if(nativeInspection&&t.cancelRequestedAt)throw new Error('Task was cancelled during native report capture');
      if(scoped){
       if(t.lifecycleRequest)throw new Error('Specialist lifecycle request is pending');
       const current=st.sessions[session.id].workers[role];
       if(!t.specialists.includes(role)||!resources.sameWorker(current,rec)||current.phase!=='ready'||current.exitRequestedAt||t.assignmentIds?.[role]!==assignmentId)throw new Error('Worker identity or assignment changed during report capture');
       if(syntheticRead){
        verifySynthetic(st.sessions[session.id],t,current);
        if(require('./evidence/managed-codex-proof.cjs').currentReadReport(st.sessions[session.id],t,env.ceoMcpBinding?.reportHome,syntheticRead)!==transcript)
         throw Error('The isolated native read report changed before collection.');
       }
      }
      if(scoped&&completed&&t.assignmentResults?.[role]?.assignmentId===assignmentId&&!assignmentReport){
       if(verification.required(t)&&scope.isCheckRole(t,role))delete t.qaExecutionEvidence;
       return; // preserve historical report, but never accept an unverified reread as current execution evidence
      }
      t.workerReports=t.workerReports||{};t.workerReports[role]=reportFile;
      if(completed){
        t.reportsRead=t.reportsRead||{};t.reportsRead[role]=c.ISO();
        if(Object.hasOwn(t.delegations||{},role))t.delegations[role]=latest.agent_status;
        if(scoped){
          if(assignmentReport){
           assignments.record(t,role,assignmentReport,scopedCheckpoint,c.ISO(),nativeReadEvidence);
           if((scope.nativeV2Edit(t,role)||scope.nativeDirectoryEdit(t,role))&&assignmentReport.outcome==='completed'&&t.assignmentResults?.[role]?.outcome!=='completed')
            t.scopeViolation=true;
           attempts.record(t,role,assignmentReport,transcript,reportFile,executionReceipt,c.ISO());
          }
        }else{
          if(engineerHandoff)t.engineerHandoff=engineerHandoff;
          if(role==='qa'){
           t.qaEvidence=require('./evidence/completion-evidence.cjs').parseQa(transcript,t.engineerHandoff);
           if(t.qaEvidence&&qaCheckpoint)t.qaEvidence.checkpoint=qaCheckpoint;
          }
        }
      }else if(t.reportsRead)delete t.reportsRead[role];
    });
    if(assignmentReport?.outcome==='completed'&&(scope.nativeV2Edit(task,role)||scope.nativeDirectoryEdit(task,role))&&
       c.readState().sessions[session.id]?.tasks.find(t=>t.id===task.id)?.assignmentResults?.[role]?.outcome!=='completed')
      throw new Error('Current OpenCode assignment has no verified native edit and matching directory changes');
    if(assignmentReport?.outcome==='completed'&&scope.nativeReadPath(task,role)&&!nativeReadEvidence)throw new Error('Current OpenCode assignment has no verified read of the owner-approved file');
    const currentTask=c.readState().sessions[session.id]?.tasks.find(t=>t.id===task.id);
    const repair=scope.isCheckRole(task,role)&&currentTask?attempts.repairAdvice(currentTask):null;
    const edits=currentTask?attempts.completedEditSummary(currentTask,role):null;
    const writeStatus=assignmentReport?.nativeWriteStatus;
    const writeNotice=writeStatus?'\n\nMULTIVISION NATIVE WRITE OBSERVATION (not worker report): '+writeStatus+(writeStatus==='unconfirmed_claim'||writeStatus==='evidence_unavailable'?'. An explicit edit claim was not confirmed. Do not treat this as completed. Use normal verified release only after the current report is collected and lifecycle permits it. Consider at most one narrowly scoped correction using an eligible editor within the existing approved team and assignment limits, or report the blocker to the owner. Do not blindly retry or resend a one-assignment native worker.':'. This observation is not proof of correctness.'):'';
    return transcript.slice(-25000)+writeNotice+(edits?'\n\nMULTIVISION OBSERVED EDIT PATHS (not worker report): '+JSON.stringify(edits):'')+(repair?'\n\nMULTIVISION BROKER FOLLOW-UP (not worker report): '+JSON.stringify(repair):'');
  }
  }
  // Delegate is scoped by role, live identity, task mode, project, and existing owner approval.
  if(!SETTLED.has(live.agent_status)||!live.interactive_ready)
    throw new Error('Worker is busy, blocked, or not interactive; owner must inspect its pane');
  const screen=await adapter.getReport(rec,'visible',120,{timeoutMs:10000});
  if(adapter.interactiveBlocker(screen))throw new Error('Worker has an interactive model/approval choice; owner inspection required');
  if((task.allowFileEdits||task.mode==='implementation') && !task.approvedAt)
    throw new Error('Implementation requires approval through the authenticated owner MCP');
   const scoped=scope.dynamic(task),assignmentId=scoped?assignments.newId():null,git=require('./tasks/git-checkpoint.cjs');
  const scopedCheckpoint=scoped&&scope.needsCheckpoint(task)?await require('./tasks/task-workspace.cjs').capture(task):null;
  if(scope.testing(task)&&scope.isCheckRole(task,role)&&!scope.coordinatorReports(task)){
    const checkpoint=scopedCheckpoint||await git.inspect(require('./tasks/task-workspace.cjs').resolve(task).path);
    if(!scope.qaCompatible(task,checkpoint,git.qaCompatible))
      throw new Error(scoped?'Git checkout differs from the authorized QA baseline':'Git checkout changed after Engineer handoff; get a fresh Engineer report before QA testing');
  }
  const reviewHandoff=resources.directoryReviewHandoff(task,role,scopedCheckpoint);
  const detail=message[0].trim();
  if(detail.length<8 || detail.length>10000)throw new Error('Specialist task must be 8 to 10,000 characters');
  const compactCreation=role==='engineer'&&task.checkoutMode==='plain_folder'&&scope.nativeV2Edit(task,role)&&rec.opencodeV2?.create===true;
  const compactEdit=role==='engineer'&&task.plainFolderEdit===true&&scope.nativeV2Edit(task,role)&&rec.opencodeV2?.plainEdit===true;
  const fixedQa=scope.fixedQa(task,role);
  const instruction=fixedQa?require('./runtimes/opencode-v2-managed-qa.cjs').instruction(assignmentId):compactCreation?require('./runtimes/opencode-v2-managed.cjs').creationPrompt(task,assignmentId):
   compactEdit?require('./runtimes/opencode-v2-managed.cjs').existingFolderPrompt(task,assignmentId):
   scope.nativeDirectoryEdit(task,role)?require('./runtimes/opencode-v2-managed.cjs').directoryPrompt(task,role,detail,
    rec.reportTool===true?assignments.assignmentInstruction(assignmentId,role,false,'opencode',scope.coordinatorReports(task)):'Report actual changes and blockers. End with HERDR_ASSIGNMENT_RESULT '+assignmentId+':{"outcome":"completed","requests":[]}. Use blocked or failed if incomplete.'
   ):[
    `TASK ${task.id} / PROJECT ${task.projectKey} / ROLE ${role} / MODE ${task.mode}`,
    `Assigned working directory: ${rec.cwd}`,
    task.checkoutMode==='plain_folder'?'Return the report in this chat. Do not write report or artifact files.':
      `Task artifact directory: ${task.artifactPath}. Write local outputs there only when already authorized. Return your durable task report in the normal broker workflow.`,
    `Delegated objective: ${detail}`,
    reviewHandoff,
    'Do not work outside this project or disclose secrets. Follow local AGENTS.md and the current harness permission prompts. Never auto-approve, launch subagents, or use hosted connectors.',
    'You are a managed child. Owner SessionStart credentials are intentionally absent; do not request or invent them, and do not use owner orchestration MCP tools. Their absence is not a task blocker.',
    scoped?scope.workerPolicy(task,role):task.mode==='read_only'
      ? 'STRICT READ-ONLY: no file edits, tests that write, builds, deployments, pushes, Git changes, or infrastructure changes.'
      : 'IMPLEMENTATION was approved in the isolated task worktree. QA may write tests after Engineer handoff. Do not stage, commit, reset, stash, deploy, push, merge, edit permissions, or modify production. Ask for approvals if required.',
    verification.required(task)&&scope.isCheckRole(task,role)&&!scope.coordinatorReports(task)?'Use authorized shell execution tools in the current assignment; report the exact command string and actual exit code for each claimed check, in execution order including repeated commands. Structured native execution events must corroborate the result. Do not claim browser/tool checks without a supported receipt; report limitations. Do not bypass normal approvals.':null,
    scope.nativeReadPath(task,role)?'Use the native OpenCode read tool once on this approved file: '+scope.nativeReadPath(task,role)+'. Report the observed result.':null,
    task.approvedTeam?'Analyze exactly the owner-supplied text below without reading files, running commands, invoking other tools, or requesting replacement agents.':null,
    task.opencodeCeoProbeMarker&&env.ceoMcpBinding?.runtime==='opencode-v2'?require('./runtimes/opencode-v2-ceo-probe.cjs').workerMarkerInstruction(task.opencodeCeoProbeMarker):null,
    scoped?assignments.assignmentInstruction(assignmentId,role,scope.isCheckRole(task,role),rec.reportTool===true?adapter.id:false,scope.coordinatorReports(task),scope.coordinatorReports(task)?Object.values(task.directoryAgentPlan||{}).filter(a=>a.role!==role&&scope.allowed(task,a.role)).map(a=>({agent_id:a.id,name:a.name,capabilities:a.capabilities})):null):'Return a concise report with evidence, tests actually run, and limitations. QA must include one machine-readable line HERDR_QA_RESULT: followed by JSON with passed (boolean), commands (nonempty array of commands actually executed), and exitCodes (matching array of integer exit codes). Report failures accurately; never claim unrun tests.'
  ].join('\n\n');
  await c.withState(async st=>{
    const active=assertCurrentTask(st,env,task.id),t=active.task;
    const routineRetry=attempts.routineRetryEnabled(t,active.session.ceo);
    if(scoped){
      if(t.lifecycleRequest)throw new Error('Specialist lifecycle request is pending');
      assertRole(t,role);
      if(t.soloAgentId&&t.assignmentIds?.[role])throw Error('Solo assignment already dispatched.');
      if(syntheticRead&&t.assignmentIds?.[role])throw Error('The isolated compatibility read has one assignment only. Do not resend.');
      const current=st.sessions[session.id].workers[role];
      if(!resources.sameWorker(current,rec)||current.phase!=='ready'||current.exitRequestedAt)throw new Error('Worker identity changed or retirement pending');
      require('./lifecycle/specialist-lifecycle.cjs').requireEngineerForReview(t,role);
      if(reviewHandoff){
        const currentCheckpoint=await require('./tasks/task-workspace.cjs').capture(t);
        if(!scope.sameCheckout(scopedCheckpoint,currentCheckpoint)||resources.directoryReviewHandoff(t,role,currentCheckpoint)!==reviewHandoff)
          throw new Error('Saved verification handoff or approved directory changed before dispatch; no assignment sent');
      }
      if(action==='retry'&&attempts.freshAssignmentRequired(t,role))throw new Error('Previous check was invalidated by a later edit; delegate a fresh assignment, not retry.');
   if(action==='retry'&&!resources.assignmentWorkerMatches(t,role,rec))throw new Error('Retry requires the same current owned specialist process');
      if(nativeRetry){
        // Re-export the same failed turn and recheck the whole approved
        // workspace under the state lock before the single explicit retry.
        const failure=await adapter.assignmentFailure?.(current,t,role);
        const prior=nativeFailures.current(t,role);
        const nowCheckpoint=await require('./tasks/task-workspace.cjs').capture(t);
        if(!failure||failure.evidenceSha256!==prior?.evidenceSha256||!nativeFailures.canRetry(t,role,nowCheckpoint)||!scope.sameCheckout(nowCheckpoint,scopedCheckpoint))
          throw Error('Safe OpenCode retry is no longer verified; inspect the current workspace and start a separately approved task');
        if(verification.required(t))attempts.begin(t,role,assignmentId,'retry',c.ISO(),{nativeRetry:true,routineRetry});
        assignments.start(t,role,assignmentId,nowCheckpoint,c.ISO(),{nativeRetry:true});
      }else{
        attempts.begin(t,role,assignmentId,action,c.ISO(),{routineRetry});
        assignments.start(t,role,assignmentId,scopedCheckpoint,c.ISO());
      }
      verifySynthetic(active.session,t,current);
      t.assignmentWorkers??={};t.assignmentWorkers[role]={assignmentId,...(rec.agentId?{agentId:rec.agentId}:{}),name:rec.name,paneId:rec.paneId,workspaceId:rec.workspaceId,initializationToken:rec.initializationToken,harness:adapter.id,projectIdentity:rec.projectIdentity,checkoutIdentity:rec.checkoutIdentity,...(rec.nativeSessionId?{nativeSessionId:rec.nativeSessionId}:{}),...(adapter.id==='opencode'?{promptHash:adapter.promptDigest(instruction),opencodeSessionId:rec.opencodeSessionId}:{}),...(rec.opencodeV2?{dispatchedNotBefore:Date.now()}:{}),...(syntheticRead?{promptHash:require('node:crypto').createHash('sha256').update(instruction).digest('hex'),dispatchedNotBefore:Date.now()}:{})};
    }else{
      if(role==='engineer'&&(task.allowFileEdits||task.mode==='implementation')){delete t.engineerHandoff;delete t.qaEvidence;if(t.reportsRead)delete t.reportsRead.qa;}
      if(role==='qa'){t.qaAllowedPaths=require('./tasks/git-checkpoint.cjs').qaPaths(detail);delete t.qaEvidence;}
      if(t.reportsRead)delete t.reportsRead[role];t.delegations=t.delegations||{};t.delegations[role]='running';
    }
    st.sessions[session.id].workers[role].lastUsedAt=c.ISO();
  });
  // The CEO is already running in a background task. Wait for the specialist's
  // turn before marking its delegation state; an immediate prompt ACK is not
  // proof that Engineer or QA finished the assignment.
  projects.assertWorker(task,rec,await owned.observe(rec));
  if(fixedQa){
   const v2=require('./runtimes/opencode-v2-managed.cjs');
   const baselineRaw=await v2.exportSession(rec,rec.opencodeSessionId);
   require('./runtimes/opencode-v2-managed-qa.cjs').arm({store:v2.managedQaStore(rec),sessionId:session.id,grant:task.capabilityQa,baselineRaw});
  }
  let response;
  const submittedAt=Date.now();
  const codexNativeDispatch=adapter.id==='codex'&&scoped&&(!!syntheticRead||task.directoryWork===true||!!task.approvedTeam||!!task.soloAgentId);
  const recheckDispatch=st=>{
   const {task:t,session:ss}=assertCurrentTask(st,env,task.id),current=ss.workers?.[role];
   if(t.cancelRequestedAt||t.lifecycleRequest||!t.specialists.includes(role)||t.assignmentIds?.[role]!==assignmentId||
      !current||current.phase!=='ready'||current.exitRequestedAt||!resources.sameWorker(current,rec)||
      !resources.assignmentWorkerMatches(t,role,current))
    throw new Error('Current worker/assignment changed; inspect the original worker, do not resend');
   nativeSandbox.assertRecordedSandbox(t,role,current);
   if(t.approvedTeam)assertTeamAction(t,ss,action,role,message);
   verifySynthetic(ss,t,current);
   return {t,current,ss};
  };
  const uncertain=async()=>c.withState(st=>{
   const {t}=recheckDispatch(st);
   assignments.markDispatchUncertain(t,role,assignmentId);
   return t.delegations?.[role]||'dispatch_uncertain';
  });
  try{
   response=await adapter.delegate(rec,instruction,{waitMs:240000,timeoutMs:260000});
   owned.assertIdentity(rec,response.result?.agent);
  }catch(error){
   if(!scope.nativeV2(task,role)&&!codexNativeDispatch)throw error;
   // Submission and waiting share one command. A failed response does not
   // prove non-delivery; preserve the exact assignment and never replay it.

   const status=await uncertain();
   c.appendLog('broker_dispatch_unconfirmed',{session:session.tag,task:task.id,role,status});
   if(!codexNativeDispatch)return JSON.stringify({role,status,notice:'Dispatch response not confirmed. Use status and read for this same worker. Do not resend.'});
  }
  let reportReady=false;
  // A Codex idle/done ACK can still be a startup acknowledgement. Require the
  // exact native assignment final, keeping the broker call bounded and scoped.
  if(codexNativeDispatch&&response?.result?.agent?.agent_status!=='blocked'){
   await uncertain();
   const current=()=>recheckDispatch(c.readState());
   const budget=Math.max(0,Math.min(90000,260000-(Date.now()-submittedAt),
    task.background?Date.parse(task.deadlineAt)-Date.now():Infinity));
   const found=await require('./evidence/assignment-final-wait.cjs').waitForAssignmentFinal({
    budgetMs:budget,reverify:current,pause:c.sleep,
    observe:async timeout=>{
     const latest=await adapter.getStatus(rec,timeout);
     owned.assertIdentity(rec,latest);const {t,current:worker,ss}=current();
     projects.assertWorker(t,worker,latest);
     if(latest.agent_status==='blocked'&&latest.interactive_ready)return {agent:latest,blocked:true};
     if(!latest.interactive_ready||!SETTLED.has(latest.agent_status))return null;
     let final;
     try{final=await nativeFinal(worker,t,ss,env.ceoMcpBinding?.reportHome);}
     catch(error){if(error.code==='synthetic_native_read_unverified')return {agent:latest,invalid:true};throw error;}
     if(!final)return null;
     if(!assignments.parseCapturedReport(t,role,final,null,final))return {agent:latest,invalid:true};
     return {agent:latest};
    }});
   if(!found||found.invalid){
    return JSON.stringify({role,status:'dispatch_uncertain',assignment_state:found?.invalid?'report_invalid':'report_pending',
     report_ready:false,next_action:found?.invalid?'inspect_current_assignment':'wait_and_check_status',
     notice:found?.invalid?'Current native final is not a valid assignment report; inspect it. Do not resend.':
      'Existing assignment may still be running. Use worker_status and read_worker_report for the same assignment; do not resend or treat an idle pane as completion.'});
   }
   response={result:{agent:found.agent}};reportReady=!found.blocked;
  }
  const status=response.result?.agent?.agent_status||'unknown';
  await c.withState(async st=>{const t=codexNativeDispatch?recheckDispatch(st).t:st.sessions[session.id].tasks.find(t=>t.id===task.id);if(scoped&&t.assignmentIds?.[role]!==assignmentId)throw new Error('Assignment changed before prompt returned');t.delegations[role]=status;});
  c.appendLog('broker_delegation',{session:session.tag,task:task.id,role,status,action});
  return JSON.stringify({role,status,...(codexNativeDispatch?{report_ready:reportReady,assignment_state:reportReady?'report_ready':status==='blocked'?'blocked':'report_pending',next_action:reportReady?'read_worker_report':status==='blocked'?'inspect_current_assignment':'wait_and_check_status'}:{}),notice:status==='blocked'
    ? (scope.nativeV2(task,role)?'OpenCode reported a blocker; inspect its native result. Do not assume an approval prompt or resend.':'Worker is blocked: do not answer its approval dialog automatically; notify the owner.')
    : 'Prompt returned; use read ROLE for actual output. Settled state alone is not proof of task completion.'});
}
async function main(){
  try{process.stdout.write((await command(process.argv.slice(2)))+'\n');}
  catch(e){console.error('BROKER REFUSED: '+String(e.message).slice(0,500));
    if(/permission.denied|access is denied|elevated server/i.test(e.message))
      console.error('Use the Codex command approval workflow to request this exact scoped broker command outside the sandbox. Existing rules may cover older actions only. Do not change server sharing, disable the sandbox, elevate the whole agent, or install broader rules automatically.');
    process.exitCode=1;}
}
if(require.main===module)main();
module.exports={runSoloAssignment,command,assertCeoCaller,assertRole,validateLive,waitForWorker};
