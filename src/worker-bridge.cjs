#!/usr/bin/env node
'use strict';
// Fixed command interface for Herdr-managed CEO -> owned specialist delegation.
// Never accept arbitrary Herdr commands, arbitrary agent names, or shell commands.
const c=require('./common.cjs');
const scope=require('./tasks/task-scope.cjs'),assignments=require('./assignments/assignment-evidence.cjs'),resources=require('./lifecycle/resource-lifecycle.cjs');
const nativeSandbox=require('./config/native-sandbox-policy.cjs').createNativeSandboxPolicy({scope:()=>require('./tasks/task-scope.cjs'),roleForName:role=>c.roleForName(role)});
const verification=require('./evidence/execution-verification.cjs'),attempts=require('./assignments/assignment-attempts.cjs');
const adapters=require('./agent-adapters.cjs'),projects=require('./project-identity.cjs');
const {roles,assertRole,validateLive,assertTeamAction,runSoloAssignment,createScopedWorkerTurn}=require('./assignments/worker-turn.cjs');
const {compactWorkerStatus,isWaitPending}=require('./assignments/worker-status.cjs');
const {requireEngineerForReview}=require('./assignments/assignment-review-policy.cjs');
const SUPPORTED=new Set(['list','status','read','delegate','retry','catalog','request','handover','release']);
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
  if(!isWaitPending(last.assignment_state)||baseline&&last.revision!==baseline)return JSON.stringify({...last,wait_outcome:'changed'});
  baseline??=last.revision;
  const remaining=deadline-Date.now();
  if(remaining<=0)break;
  await require('node:timers/promises').setTimeout(Math.min(pauseMs,remaining),undefined,{signal});
 }while(Date.now()<deadline);
 cancelled();verify();
 return JSON.stringify({...last,assignment_id:id,...(!last&&baseline?{revision:baseline}:{}),wait_outcome:'unchanged'});
}

function authenticateCeoCaller(state,env){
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
const workflowRoute=require('./tasks/workflow-native-route.cjs').createWorkflowRoute({authenticate:authenticateCeoCaller,readConfig:()=>c.rawConfig(),owner:()=>c.localOwnerId()});
function assertCeoCaller(state,env){
 const current=authenticateCeoCaller(state,env);
 if(Object.hasOwn(current.task,'workflow'))workflowRoute.assert(state,env);
 return current;
}
// The caller is the already claimed scoped stdio process. The internal
// route envelope is never serialized, returned to MCP, or accepted via argv.
async function workflowCommand(action,args,env){
 if(action==='summary'){
  const current=workflowRoute.session(c.readState(),env);
  return JSON.stringify({task_id:current.task.id,plan:current.workflow.ledger.plan,workflow:current.view,specialist_capacity:{reserved:require('./tasks/task-reservations.cjs').occupiedKeys(current.ctx.state).size,limit:require('./config/specialist-capacity.cjs').configuredLimit(current.ctx.config)}});
 }
 if(action==='reserve')return JSON.stringify(await c.withState(async state=>{
  const current=workflowRoute.session(state,env),before=await require('./tasks/task-workspace.cjs').capture(current.task);
  return require('./tasks/workflow-native-intent.cjs').reserve(current.ctx,{kind:args.kind,requestId:args.request_id,stepId:args.step_id,agentId:args.agent_id},before,c.ISO());
 }));
 if(!['request','dispatch','status','read','release'].includes(action))throw Error('Unknown scoped workflow operation');
 const grant=workflowRoute.bind(c.readState(),env,action,args.attempt_id);
 return command(grant.argv,grant.env);
}
const workflowHooks={
 dispatch(state,env,role,goal,assignmentId,before){const r=workflowRoute.assert(state,env);if(r.role!==role||r.operation!=='dispatch'||r.attempt.status!=='reserved')throw Error('Exact workflow dispatch route changed');return require('./tasks/workflow-native-intent.cjs').dispatch(r.ctx,{stepId:r.step.id,agentId:r.attempt.agentId,attemptId:r.attempt.attemptId,assignmentId},goal,before,c.ISO()).effect;},
 checkEffect(state,env,role,effect){const r=workflowRoute.assert(state,env);if(r.role!==role||r.operation!=='dispatch'||r.attempt.status!=='dispatch_pending'||effect.taskId!==r.task.id||effect.stepId!==r.step.id||effect.assignmentId!==r.attempt.assignmentId||effect.attemptId!==r.attempt.attemptId||effect.agentId!==r.attempt.agentId||effect.planFingerprint!==r.workflow.ledger.plan.fingerprint)throw Error('Committed workflow dispatch intent changed; do not resend');workflowRoute.execution(r);require('./tasks/workflow-native-intent.cjs').verifyBeforeEffect(r.ctx,effect,c.ISO());return r;},
 uncertain(state,env,role,assignmentId){const r=workflowRoute.assert(state,env);if(r.role!==role||r.operation!=='dispatch'||r.attempt.assignmentId!==assignmentId)throw Error('Exact workflow dispatch identity changed');return require('./tasks/workflow-native-intent.cjs').uncertain(r.ctx,{stepId:r.step.id,agentId:r.attempt.agentId,attemptId:r.attempt.attemptId,assignmentId},c.ISO());},
 record(state,env,role,worker,final,after){const r=workflowRoute.assert(state,env);if(r.role!==role||r.operation!=='read')throw Error('Exact workflow report route changed');return require('./tasks/workflow-receipts.cjs').record(r.task,r.pinned,role,worker,final,after,c.ISO());}
};

function assertCurrentTask(st,env,taskId){
 const current=assertCeoCaller(st,env);
 if(current.task.id!==taskId)throw new Error('Active task changed');
 if(current.task.background&&(current.task.cancelRequestedAt||Date.now()>=Date.parse(current.task.deadlineAt)))throw new Error('Task cancelled or deadline expired');
 return current;
}
const runScopedWorkerTurn=createScopedWorkerTurn(assertCurrentTask,workflowHooks);
async function command(argv,env=process.env){
  const [action,role,...message]=argv;
  if(!SUPPORTED.has(action))throw new Error('Usage: worker-bridge.cjs catalog | list | request ROLE "REASON" [REPLACE_ROLE] | status ROLE | read ROLE | delegate ROLE "TASK" | handover REQUEST_ID accept|reject|defer | release ROLE "REASON" | retry ROLE "TASK"');
  if(['list','catalog'].includes(action) && argv.length!==1)throw new Error('list takes no arguments');
  if(action==='handover'&&(!/^[a-f0-9]{24}$/.test(role||'')||(message.length<1||message.length>3)||!['accept','reject','defer'].includes(message[0])||message.length>=2&&(message[0]!=='accept'||!/^[a-f0-9]{16}$/.test(message[1]))||message.length===3&&!/^[a-f0-9]{24}$/.test(message[2])))throw new Error('handover requires a request ID and one decision');
  if(!['list','catalog','handover'].includes(action) && !roles().has(role))throw new Error('Invalid specialist role');
  if((action==='read'||action==='status') && argv.length!==2)throw new Error('Unexpected arguments');
  if(['delegate','retry'].includes(action) && message.length!==1)throw new Error('delegate or retry requires exactly one quoted task argument');
  if(action==='release' && message.length!==1)throw new Error('release requires one bounded reason');
  const state=c.readState(),{session,task}=assertCeoCaller(state,env);
  if(Object.hasOwn(task,'workflow'))workflowRoute.assertAction(state,env,argv);
  if(task.directoryCoordinatorRole&&!c.isTaskCoordinatorBound(task))return c.withTaskCoordinator(task,()=>command(argv,env));
  assertTeamAction(task,session,action,role,message);
  if(scope.fixedQa(task)&&(!['catalog','list','request','delegate','status','read','release'].includes(action)||action==='request'&&(message.length!==1||task.retiredRoles?.includes('qa'))))
   throw new Error('The fixed QA check permits one assignment to the scoped QA worker and no retries or replacements.');
  if(task.background&&(task.cancelRequestedAt||Date.now()>=Date.parse(task.deadlineAt)))throw new Error('Task cancelled or deadline expired');
  const archived=action==='read'&&scope.dynamic(task)&&!task.specialists.includes(role)?resources.latestReleased(task,role):null;
  if(!archived&&!['list','catalog','request','handover'].includes(action))assertRole(task,role);
  if(scope.dynamic(task)&&task.lifecycleRequest&&['read','delegate','retry','handover'].includes(action))throw new Error('Specialist lifecycle request is pending; finish exit verification first');
  if(['request','delegate','retry'].includes(action))scope.assertAllowed(task,role);
 if(['delegate','retry'].includes(action))requireEngineerForReview(task,role);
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
  return runScopedWorkerTurn({session,task,action,role,message,env,all,nativeFailures,nativeRetry});
}

async function main(){
  try{process.stdout.write((await command(process.argv.slice(2)))+'\n');}
  catch(e){console.error('BROKER REFUSED: '+String(e.message).slice(0,500));
    if(/permission.denied|access is denied|elevated server/i.test(e.message))
      console.error('Use the Codex command approval workflow to request this exact scoped broker command outside the sandbox. Existing rules may cover older actions only. Do not change server sharing, disable the sandbox, elevate the whole agent, or install broader rules automatically.');
    process.exitCode=1;}
}
if(require.main===module)main();
module.exports={runSoloAssignment,command,workflowCommand,assertCeoCaller,assertRole,validateLive,waitForWorker};
