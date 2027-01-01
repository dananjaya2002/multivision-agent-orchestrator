'use strict';
// Derive from the existing owner registry and pinned directory task. This is
// an internal trusted seam, never a caller-supplied MCP permission snapshot.
const {createHash}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const scope=require('./task-scope.cjs'),syntax=require('./task-scope-syntax.cjs');
const directory=require('./directory-team-policy.cjs'),identities=require('../config/agent-identity.cjs');
const profiles=require('../config/capability-policy.cjs'),approvals=require('../config/capability-approvals.cjs');
const coordinator=require('../config/task-coordinator.cjs'),projects=require('../project-identity-comparison.cjs');
const {localOwnerId}=require('../local-owner-id.cjs');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex=(value,n)=>typeof value==='string'&&value.length===n&&/^[a-f0-9]+$/.test(value);
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const fail=message=>{throw Error(message);};
function boundFields({name,description,...authority}){return authority;}
function derive(state,sessionId,id,rawConfig,owner,{mixed=false}={}){
 if(!hex(owner,64)||owner!==localOwnerId()||!hex(id,10)||require('../session-identity.cjs').reservedClientId(sessionId)||!Object.hasOwn(state.sessions||{},sessionId))fail('Workflow requires the current local task owner');
 const session=state.sessions[sessionId],index=state.taskIndex?.[id];
 const hits=(session.tasks||[]).filter(t=>t.id===id),task=hits[0];
 if(hits.length!==1||session.id!==sessionId||session.ownerId!==owner||task.ownerId!==owner||index?.sessionId!==sessionId||index?.ownerId!==owner||session.projectKey!==task.projectKey||!projects.equal(session.projectIdentity,task.projectIdentity))fail('Workflow task index or owner/checkout changed');
 if(task.directoryWork!==true||task.oneTimeFolder!==true||task.directoryAssignmentVersion!==1||task.directoryReportPolicy!=='coordinator-v1'||task.directoryFilePolicy!==approvals.DIRECTORY_FILE_POLICY||task.soloAgentId||task.approvedTeam||task.capabilityEditDiagnostic||task.capabilityQa||task.opencodeCeoModel||task.allowFileEdits!==true||task.mode!=='implementation'||!timestamp(task.approvedAt)||!timestamp(task.deadlineAt)||!hex(task.gitCheckpoint?.fingerprint,64)||task.evidenceSchema!==1)fail('Workflow requires ordinary owner-approved delegating directory work');
 const plannedScope=scope.get(task);
 if(!plannedScope?.directory_work||!plannedScope.implementation||!task.directoryAgentPlan||!task.directoryCapabilityPlan||!task.permissionProfilePlan)fail('Workflow approval scope or pinned roster is missing');
 const checkout=require('./task-workspace.cjs').resolve(task);
 if(!projects.equal(checkout,task.checkoutIdentity))fail('Workflow checkout approval changed');
 const team=directory.selectDirectoryTeam(state,owner,rawConfig,task.directoryTeamId);
 if((team?.id??null)!==(task.directoryTeamId??null)||(team?.coordinatorRole??null)!==(task.directoryCoordinatorRole??null))fail('Workflow selected team or coordinator changed');
 const cfg=coordinator.project(rawConfig,team?.coordinatorRole),currentScope=syntax.normalize(directory.directoryPlan(rawConfig,plannedScope.required_roles,team,{git:task.checkoutMode==='in_place',verification:plannedScope.verification_policy}),true,cfg.agents.map(a=>a.role));
 if(!isDeepStrictEqual(currentScope,plannedScope))fail('Workflow approved directory scope changed; review again');
 const fresh=identities.directoryRoster(rawConfig,currentScope,team),roles=Object.keys(task.directoryAgentPlan).sort();
 if(!isDeepStrictEqual(roles,Object.keys(fresh).sort())||!roles.includes('ceo'))fail('Workflow team membership changed');
 const roster=[];const ids=new Set();
 for(const role of roles){
  const pinned=task.directoryAgentPlan[role],current=fresh[role],agent=cfg.agents.find(a=>a.role===role);
  if(!agent||!hex(pinned?.id,16)||ids.has(pinned.id)||!isDeepStrictEqual(boundFields(pinned),boundFields(current))||!isDeepStrictEqual(task.directoryCapabilityPlan[role],profiles.capabilitiesFor(agent))||task.permissionProfilePlan[role]!==profiles.identity(agent))fail('Workflow pinned agent, model or capability changed');
  require('../runtimes/runtime-contract.cjs').assertTaskVersion(task,role,pinned.runtime);
  // Initial integration admits only the already established Codex directory
  // lane. Never silently replace a selected mixed-runtime team member.
  const codex=pinned.runtime==='codex'&&(task.harnessPlan?.[role]||'codex')==='codex'&&profiles.supportsDirectoryRuntime(agent);
  const native=mixed&&role!=='ceo'&&pinned.runtime==='opencode'&&task.harnessPlan?.[role]==='opencode'&&require('../runtimes/opencode-v2-eligibility.cjs').eligibleDirectoryEditor(cfg,role)&&!!scope.nativeDirectoryEdit(task,role);
  if(!codex&&!native)fail('Workflow is not verified for this selected native runtime');
  ids.add(pinned.id);roster.push([role,boundFields(pinned)]);
 }
 const currentApproval=approvals.plan(cfg),pinnedApproval=approvals.pinned(task);
 if(!isDeepStrictEqual(currentApproval,pinnedApproval))fail('Workflow routine approval configuration changed');
 const scopeFingerprint=hash({owner,taskId:id,projectKey:task.projectKey,projectIdentity:task.projectIdentity,checkout,checkoutMode:task.checkoutMode,artifactIdentity:task.artifactIdentity,
  originalCheckpoint:task.gitCheckpoint.fingerprint,branch:task.branch||null,worktreeAdmin:task.worktreeAdmin||null,goal:task.goal,approvedAt:task.approvedAt,deadlineAt:task.deadlineAt,scope:plannedScope,
  filePolicy:task.directoryFilePolicy,teamId:task.directoryTeamId||null,coordinatorRole:task.directoryCoordinatorRole||null,roster,routineApproval:pinnedApproval,...(Object.hasOwn(task,'runtimeContractPlan')?{runtimeContractPlan:task.runtimeContractPlan}:{})});
 return graphAuthority(id,scopeFingerprint,task.directoryAgentPlan,plannedScope);
}
function graphAuthority(id,scopeFingerprint,directoryAgentPlan,plannedScope){
 const roles=Object.keys(directoryAgentPlan).sort(); const verifierRoles=plannedScope.testing?(plannedScope.testing_roles||[plannedScope.testing_role]):[];
 const coordinatorId=directoryAgentPlan.ceo.id;
 const members=roles.filter(role=>role!=='ceo').map(role=>{
  const pinned=directoryAgentPlan[role];
  if(pinned.capabilities.includes('delegate'))fail('Coordinator authority cannot become a workflow specialist');
  // Native directory assignments pin one purpose for a role. Do not advertise
  // a narrower workflow step while the worker would launch with edit/verify
  // authority. Verifier candidates stay reserved for verification even after a
  // different checker is selected; the authority fingerprint must not drift.
  const capabilities=pinned.capabilities.includes('edit')?['edit']:
   verifierRoles.includes(role)&&pinned.capabilities.includes('test')?['test']:
   pinned.capabilities.includes('read')?['read']:[];
  return {id:pinned.id,capabilities};
 }).filter(member=>member.capabilities.length).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const requiredAgentIds=plannedScope.required_roles.map(role=>{
  const pinned=directoryAgentPlan[role];if(!pinned||!members.some(m=>m.id===pinned.id))fail('Required workflow specialist is not eligible');return pinned.id;
 }).sort();
 const allowedCapabilities=['edit','read',...(plannedScope.testing?['test']:[])];
 const requiredCapabilities=['edit',...(plannedScope.testing&&(plannedScope.verification_policy==='required'||!plannedScope.testing_optional||verifierRoles.some(role=>plannedScope.required_roles.includes(role)))?['test']:[])];
 return {taskId:id,scopeFingerprint,coordinatorId,allowedCapabilities,requiredCapabilities,requiredAgentIds,members};
}
function preview(id,scopeFingerprint,rawConfig,plannedScope,team,{mixed=false,git=false}={}){
 if(team?.soloId)fail('Workflow requires a delegating Codex team, not solo work');
 const cfg=coordinator.project(rawConfig,team?.coordinatorRole),normalized=syntax.normalize(plannedScope,true,cfg.agents.map(a=>a.role)),roster=identities.directoryRoster(rawConfig,normalized,team),ids=new Set();
 if(!roster.ceo)fail('Workflow requires a reviewed coordinator');
 for(const [role,pinned] of Object.entries(roster)){
  const agent=cfg.agents.find(a=>a.role===role);
  const codex=pinned.runtime==='codex'&&agent&&profiles.supportsDirectoryRuntime(agent),openCode=mixed&&!git&&role!=='ceo'&&pinned.runtime==='opencode'&&require('../runtimes/opencode-v2-eligibility.cjs').eligibleDirectoryEditor(cfg,role);
  if(!agent||!hex(pinned.id,16)||ids.has(pinned.id)||!codex&&!openCode)fail('Workflow is not verified for this selected native runtime');
  ids.add(pinned.id);
 }
 if(Object.values(roster).filter(a=>a.runtime==='opencode').length>1)fail('Initial workflow supports at most one reviewed OpenCode editor');
 return {authority:graphAuthority(id,scopeFingerprint,roster,normalized),roster};
}
function assertNativePlan(plan,roster){
 if(plan?.schema!==1)fail('Native workflow policy is not verified; only the existing serial schema is enabled');
 if(plan.steps.some(s=>s.goal.length<8))fail('Initial native workflow requires a goal of at least eight characters per step');
 if(plan.steps.filter(s=>s.capability==='test').length>1)fail('Initial workflow supports one independent verification step');
 const native=Object.values(roster).filter(a=>a.runtime==='opencode').map(a=>a.id),edits=plan.steps.filter(s=>s.capability==='edit');
 if(native.length>1)fail('Initial workflow supports at most one reviewed OpenCode editor');
 if(native.length){
  if(edits.some(s=>!s.agentId))fail('Mixed workflow must pin every edit to its exact eligible specialist');
  if(edits.filter(s=>native.includes(s.agentId)).length>1)fail('Initial workflow supports one native OpenCode assignment only');
 }
 return plan;
}
// Initial reviewed parallel experiment: exact, pinned independent Codex reads
// only. No mixed native runtime, arbitrary concurrency or permissions granted.
function assertOfflineParallelPlan(plan,roster){
 if(plan?.schema!==2||plan.executionPolicy?.mode!=='parallel-read-only'||plan.executionPolicy.maxReaders!==2||Object.values(roster||{}).some(a=>a.runtime!=='codex'))fail('Offline parallel workflow requires the explicit reviewed Codex-only policy');
 const reads=plan.steps.filter(s=>s.capability==='read');
 if(reads.length!==2||reads.some(s=>s.dependsOn.length||!s.agentId||s.candidateAgentIds.length!==1)||reads[0].agentId===reads[1].agentId)fail('Initial offline parallel workflow requires two distinct pinned independent readers');
 for(const step of reads){const members=Object.entries(roster).filter(([,a])=>a.id===step.agentId),[role,agent]=members[0]||[];if(members.length!==1||role==='ceo'||!isDeepStrictEqual(agent.capabilities,['read'])||agent.modelOverride!==true||typeof agent.model!=='string'||!agent.model||agent.model==='choose-with-codex')fail('Offline parallel reader requires an exact reviewed read-only specialist and model');}
 if(plan.steps.some(s=>s.goal.length<8)||plan.steps.filter(s=>s.capability==='test').length>1)fail('Offline parallel workflow requires bounded goals and at most one independent verification step');
 const steps=new Map(plan.steps.map(s=>[s.id,s]));
 function depends(step,target){const seen=new Set(),queue=[...step.dependsOn];while(queue.length){const id=queue.pop();if(id===target)return true;if(seen.has(id))continue;seen.add(id);queue.push(...steps.get(id).dependsOn);}return false;}
 if(plan.steps.filter(s=>s.capability==='edit').some(s=>reads.some(read=>!depends(s,read.id))))fail('Offline parallel workflow writers must follow both reviewed reads');
 return plan;
}
module.exports={derive,preview,assertNativePlan,assertOfflineParallelPlan};
