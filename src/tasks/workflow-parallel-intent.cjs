'use strict';
// Offline-only reviewed parallel-read transaction. The embedding native
// route still refuses schema-2; this module does not request or prompt a worker.
// Its caller must hold the state lock before passing the current registry.
const {isDeepStrictEqual}=require('node:util'),{createHash}=require('node:crypto');
const authority=require('./workflow-authority.cjs'),ledger=require('./workflow-ledger.cjs'),receipts=require('./workflow-receipts.cjs'),scope=require('./task-scope.cjs'),workerProof=require('./workflow-native-worker.cjs');
const {context:capacityContext}=require('./workflow-parallel-capacity.cjs'),{observe}=require('./workflow-checkpoint.cjs'),directory=require('./directory-checkpoint.cjs');
const A=require('../assignments/assignment-evidence.cjs'),T=require('../assignments/assignment-attempts.cjs'),grant=require('../assignments/workflow-parallel-grant.cjs'),{samePath}=require('../path-comparison.cjs');
const fail=msg=>{throw Error(msg);};
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);
const text=v=>typeof v==='string'&&v.length>0;
function pendingRoles(task,role){return Object.keys(task.assignmentIds||{}).filter(r=>r!==role&&(!['idle','done'].includes(task.delegations?.[r])||!task.reportsRead?.[r]||task.assignmentResults?.[r]?.assignmentId!==task.assignmentIds?.[r]));}
function begin({state,sessionId,taskId,config,owner},selected,goal,before,prompt,now){
 const session=state?.sessions?.[sessionId],matches=(session?.tasks||[]).filter(t=>t.id===taskId),task=matches[0],workflow=task?.workflow,plan=workflow?.ledger?.plan;
 if(matches.length!==1||!session||session.status!=='active'||session.endRequestedAt||session.parentEndedAt&&!task.background||!['running','awaiting_report'].includes(task.state)||task.checkoutMode!=='plain_folder'||task.cancelRequestedAt||task.scopeViolation||task.lifecycleRequest||task.ceoStatus==='blocked'||!Number.isFinite(Date.parse(now))||!Number.isFinite(Date.parse(task.deadlineAt))||Date.parse(now)>=Date.parse(task.deadlineAt))fail('Parallel workflow owner task or checkout cannot start another read');
 if(workflow?.schema!==1||plan?.schema!==2||plan.executionPolicy?.mode!=='parallel-read-only'||plan.taskId!==taskId||workflow.nativePolicy)fail('Reviewed parallel read policy is unavailable');
 const pinned=authority.derive(state,sessionId,taskId,config,owner);
 if(!isDeepStrictEqual(pinned,workflow.authority))fail('Parallel workflow current owner authority changed');
 const view=ledger.view(workflow.ledger,pinned),step=plan.steps.find(s=>s.id===selected?.stepId),attempt=view.attempts.find(a=>a.attemptId===selected?.attemptId);
 if(!attempt||attempt.status!=='reserved'||attempt.stepId!==selected.stepId||attempt.agentId!==selected.agentId||!hex(selected.assignmentId,24)||step?.capability!=='read'||!step.candidateAgentIds.includes(selected.agentId))fail('Parallel workflow requires an exact new read reservation; no duplicate attempt');
 if(goal!==step.goal)fail('Parallel workflow goal differs from owner review');
 const roles=Object.entries(task.directoryAgentPlan||{}).filter(([,a])=>a.id===selected.agentId);
 if(roles.length!==1||roles[0][0]==='ceo'||roles[0][1].runtime!=='codex'||!isDeepStrictEqual(roles[0][1].capabilities,['read'])||roles[0][1].modelOverride!==true||!text(roles[0][1].model)||roles[0][1].model==='choose-with-codex')fail('Parallel workflow specialist read permission or model is unverified');
 const [role,agent]=roles[0],worker=session.workers?.[role];
 if(scope.assignmentIdentity(task,role)?.purpose!=='read'||!task.specialists?.includes(role)||task.assignmentIds?.[role]||!worker||worker.role!==role||worker.harness!=='codex'||worker.agentId!==agent.id||worker.model!==agent.model||worker.sandboxMode!=='read-only'||worker.phase!=='ready'||worker.exitRequestedAt||!text(worker.nativeSessionId)||worker.codexSessionId!==worker.nativeSessionId||!text(worker.allocationTerminalId)||!samePath(worker.cwd,task.worktreePath))fail('Parallel workflow worker identity or permission is unverified');
 const prefix='TASK '+task.id+' / PROJECT '+task.projectKey+' / ROLE '+role+' / MODE '+task.mode,marker='CURRENT ASSIGNMENT ID: '+selected.assignmentId+'.';
 if(typeof prompt!=='string'||prompt.length>120000||!prompt.startsWith(prefix)||prompt.split(marker).length!==2||!prompt.includes(goal))fail('Parallel workflow prompt differs from the exact reviewed goal or assignment');
 const actual=directory.inspect(task.worktreePath);observe(task,'read',before,actual);receipts.verify(task,pinned,actual);
 const pending=pendingRoles(task,role);
 for(const otherRole of pending){
  const otherAgent=task.directoryAgentPlan[otherRole],otherAssignment=task.assignmentIds[otherRole];
  const peers=view.attempts.filter(a=>a.assignmentId===otherAssignment),peer=peers[0],peerStep=plan.steps.find(s=>s.id===peer?.stepId);
  if(peers.length!==1||!peer.startReceiptSha256||!['transport_accepted','running'].includes(peer.status)||peerStep?.capability!=='read'||peer.agentId!==otherAgent?.id||!isDeepStrictEqual(otherAgent.capabilities,['read'])||otherAgent.runtime!=='codex')fail('Parallel workflow peer has no exact verified started read; preserve its current assignment');
  workerProof.assertBound(task,otherRole,session.workers?.[otherRole],peer.agentId,otherAssignment,'read');
  observe(task,'read',task.assignmentCheckpoints?.[otherRole],actual);
 }
 const command={kind:'dispatch',requestId:'dispatch-'+selected.assignmentId,stepId:selected.stepId,agentId:selected.agentId,attemptId:selected.attemptId,assignmentId:selected.assignmentId,expectedRevision:view.revision};
 const result=ledger.apply(workflow.ledger,pinned,command,capacityContext({state,sessionId,taskId,config,authority:pinned},now));
 if(result.replayed||!result.effect)fail('Parallel workflow dispatch attempt already exists');
 // Stage on a detached exact task. A failed lower guard cannot modify the
 // registry even if the embedding mock caller lacks automatic rollback.
 const next=structuredClone(task);T.begin(next,role,selected.assignmentId,'delegate',now);
 const token=grant.issue(next,role,selected.assignmentId,actual,pending,now);
 A.start(next,role,selected.assignmentId,actual,now,{parallelReadGrant:token});
 next.assignmentWorkers??={};next.assignmentWorkers[role]={assignmentId:selected.assignmentId,agentId:worker.agentId,name:worker.name,paneId:worker.paneId,workspaceId:worker.workspaceId,initializationToken:worker.initializationToken,harness:'codex',...(Object.hasOwn(worker,'runtimeContractVersion')?{runtimeContractVersion:worker.runtimeContractVersion}:{}),projectIdentity:worker.projectIdentity,checkoutIdentity:worker.checkoutIdentity,cwd:worker.cwd,nativeSessionId:worker.nativeSessionId,codexSessionId:worker.codexSessionId,allocationTerminalId:worker.allocationTerminalId,model:worker.model,sandboxMode:worker.sandboxMode,permissionProfileIdentity:worker.permissionProfileIdentity,promptHash:createHash('sha256').update(prompt).digest('hex'),dispatchedNotBefore:Date.parse(now)};
 workerProof.assertBound(next,role,worker,selected.agentId,selected.assignmentId,'read');
 next.workflow={...next.workflow,ledger:result.ledger};
 session.tasks[session.tasks.indexOf(task)]=next;return {receipt:result.receipt,effect:result.effect};
}
module.exports={begin};
