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
 const review=reviewIdentity(plan,owner),preview=authority.preview(plan.taskId,review,rawConfig,scope,team),graph=plans.create(proposal,preview.authority);
 if(graph.steps.some(s=>s.goal.length<8)||graph.steps.filter(s=>s.capability==='test').length>1)fail('Initial native workflow requires bounded goals and at most one independent verification step');
 const descriptions=new Map(Object.values(preview.roster).map(a=>[a.id,a.name+' ('+a.id+')']));
 const text=['','Workflow review (serial Codex team; each listed step is reviewed):','Owner goal: '+plan.goal,...graph.steps.map(s=>s.id+' | '+s.capability+' | depends on: '+(s.dependsOn.join(', ')||'none')+'\n  '+s.goal+'\n  Specialist '+(s.agentId?'':'candidates: ')+s.candidateAgentIds.map(id=>descriptions.get(id)).join(', ')),'','Only this exact plan may be executed. Native tool approvals remain separate; blocked or changed work requires owner review.'].join('\n');
 if(text.length>12000)fail('Workflow review is too large to present clearly; use a smaller plan');
 const grant=Object.freeze({});grants.set(grant,{owner,review,expires:plan.expires,proposal:proposalFrom(graph),steps:structuredClone(graph.steps),approved:false});return {grant,text};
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
 const pinned=authority.derive(state,sessionId,task.id,rawConfig,owner),graph=plans.create(s.proposal,pinned);
 if(!isDeepStrictEqual(graph.steps,s.steps))fail('Workflow reviewed goals or candidate specialists changed before admission');
 task.workflow={schema:1,approvedAt:task.approvedAt,authority:structuredClone(pinned),ledger:ledger.create(graph,pinned)};
}
module.exports={prepare,approve,assertGrant,consume};
