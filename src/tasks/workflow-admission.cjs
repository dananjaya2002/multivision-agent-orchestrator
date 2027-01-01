'use strict';
// Explicit owner review before task admission. The private one-use grant is
// process-local and cannot be supplied as a serialized public task field.
const {isDeepStrictEqual}=require('node:util');
const authority=require('./workflow-authority.cjs'),plans=require('./workflow-plan.cjs'),ledger=require('./workflow-ledger.cjs');
const V=require('../evidence/execution-receipts.cjs'),{localOwnerId}=require('../local-owner-id.cjs'),{equal}=require('../project-identity-comparison.cjs');
const grants=new WeakMap(),fail=message=>{throw Error(message);};
function reviewIdentity(plan,owner){return V.digest({owner,sessionId:plan.id,taskId:plan.taskId,key:plan.key,identity:plan.identity,hookAt:plan.hookAt,goal:plan.goal,profile:plan.profile,fingerprint:plan.fingerprint,requiredRoles:plan.requiredRoles,teamId:plan.teamId||null,coordinatorRole:plan.coordinatorRole||null,git:plan.gitDirectory===true,expires:plan.expires});}
function proposalFrom(plan){return {schema:plan.schema,steps:plan.steps.map(({id,goal,capability,dependsOn,agentId})=>({id,goal,capability,dependsOn:[...dependsOn],...(agentId?{agentId}:{})}))};}
function prepare(plan,owner,rawConfig,scope,team,proposal){
 if(owner!==localOwnerId()||!plan?.directoryWork||plan.soloId||team?.soloId||!Number.isFinite(plan.expires)||Date.now()>=plan.expires)fail('Workflow review requires a current owner-approved directory context');
 const review=reviewIdentity(plan,owner),preview=authority.preview(plan.taskId,review,rawConfig,scope,team,{mixed:true,git:plan.gitDirectory===true}),graph=plans.create(proposal,preview.authority);
 authority.assertNativePlan(graph,preview.roster);
 const mixed=Object.values(preview.roster).some(a=>a.runtime==='opencode');
 const approvalPlan=require('../config/capability-approvals.cjs').plan(rawConfig);
 const autoReview=approvalPlan?.schema===2&&approvalPlan.profiles.delegate===true;
 const approvalDetail=autoReview?'Scoped Auto-review: the exact initial reservation, worker request, dispatch, status, collection and verified release may proceed without routine prompts. Retry and changes to scope require review. Native approvals are runtime-managed.':'Workflow Auto-review is manual. Native approvals are runtime-managed.';
 const descriptions=new Map(Object.values(preview.roster).map(a=>[a.id,a.name+' ('+a.runtime+', '+a.id+')']));
 const text=['','Workflow review ('+(mixed?'serial Codex coordinator with one reviewed OpenCode editor':'serial Codex team')+'; each listed step is reviewed):','Owner goal: '+plan.goal,...graph.steps.map(s=>s.id+' | '+s.capability+' | depends on: '+(s.dependsOn.join(', ')||'none')+'\n  '+s.goal+'\n  Specialist '+(s.agentId?'':'candidates: ')+s.candidateAgentIds.map(id=>descriptions.get(id)).join(', ')),'',approvalDetail,'Only this exact plan may be executed. Native tool approvals remain separate; blocked or changed work requires owner review.'].join('\n');
 if(text.length>12000)fail('Workflow review is too large to present clearly; use a smaller plan');
 const grant=Object.freeze({});grants.set(grant,{owner,review,expires:plan.expires,proposal:proposalFrom(graph),steps:structuredClone(graph.steps),approved:false,mixed,approvalPlan});return {grant,text};
}
function saved(grant,plan,owner){
 const s=grants.get(grant);
 if(!s||s.owner!==owner||owner!==localOwnerId()||Date.now()>=s.expires||s.review!==reviewIdentity(plan,owner))fail('Workflow owner review is missing, expired, consumed or changed');
 return s;
}
function approve(grant,plan,owner){const s=saved(grant,plan,owner);if(s.approved)fail('Workflow review was already approved');s.approved=true;}
function assertGrant(grant,plan,owner){if(!saved(grant,plan,owner).approved)fail('Workflow plan requires explicit owner approval');}
function consume(grant,plan,state,sessionId,task,rawConfig,owner){
 assertGrant(grant,plan,owner);const s=grants.get(grant);grants.delete(grant);
 if(task.id!==plan.taskId||task.ownerId!==owner||task.goal!==plan.goal||task.projectKey!==plan.key||!equal(task.projectIdentity,plan.identity)||task.gitCheckpoint?.fingerprint!==plan.fingerprint||task.state!=='queued'||task.admission?.phase!=='preparing'||Object.hasOwn(task,'workflow'))fail('Workflow approved task, checkout or admission changed');
 const approvals=require('../config/capability-approvals.cjs');
 if(!isDeepStrictEqual(s.approvalPlan,approvals.pinned(task))||!isDeepStrictEqual(s.approvalPlan,approvals.plan(rawConfig)))fail('Workflow approval preferences changed since owner review; review the workflow again');
 const pinned=authority.derive(state,sessionId,task.id,rawConfig,owner,{mixed:s.mixed}),graph=plans.create(s.proposal,pinned);
 authority.assertNativePlan(graph,task.directoryAgentPlan)
 if(!isDeepStrictEqual(graph.steps,s.steps))fail('Workflow reviewed goals or candidate specialists changed before admission');
 task.workflow={schema:1,approvedAt:task.approvedAt,authority:structuredClone(pinned),ledger:ledger.create(graph,pinned),...(s.mixed?{nativePolicy:'mixed-v1'}:{})};
}
module.exports={prepare,approve,assertGrant,consume};
