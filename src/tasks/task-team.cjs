'use strict';

const profiles=require('../config/capability-policy.cjs');
const {rosterId}=require('../config/agent-binding.cjs');
const {build,get,assertScope,assertRole,resolveBrokerAgent,fail}=require('./team-review-policy.cjs');
const reviews=new WeakMap();
const BROKER_ACTIONS=Object.freeze(['list','request','delegate','status','read']);

function issueReview({owner,enrollmentId,projectKey,projectIdentity,goal,pinned,latest,expires,runnerEnv}={}){
 if(typeof latest!=='function'||!pinned||!Number.isSafeInteger(expires))fail('missing trusted owner review');
 const grant=Object.freeze({});
 reviews.set(grant,{owner,enrollmentId,projectKey,projectIdentity,goal,pinned,latest,expires,runnerEnv});
 return grant;
}
function useReview(grant,{state,session,project,goal,cfg,now=Date.now()}){
 const saved=reviews.get(grant);
 if(!saved)fail('approval is missing, consumed, or not from the local dashboard');
 reviews.delete(grant);
 if(saved.expires<=now||saved.owner!==session.ownerId||saved.enrollmentId!==session.id||
    saved.projectKey!==project.key||saved.goal!==goal||
    !require('../project-identity-comparison.cjs').equal(saved.projectIdentity,project.identity))fail('approval expired or the owner, project or brief changed');
 if([session.ceo,...Object.values(session.workers||{})].some(role=>role&&role.phase!=='exited'))
  fail('retire this project session’s existing team before starting the reviewed read-only run');
 const latest=saved.latest(state,cfg,now);
 if(JSON.stringify(latest)!==JSON.stringify(saved.pinned))fail('the plan, model, profile or latest managed receipt changed; review again');
 return {approvedTeam:latest,runnerEnv:saved.runnerEnv};
}
function assertExecutable(task,role,fingerprint=require('../runtimes/runtime-binding.cjs').fingerprintCurrent){
 const approved=get(task)?.members.find(m=>m.role===role);
 if(approved&&fingerprint(approved.runtime,{id:approved.model})!==approved.runtimeFingerprint)
  fail('the verified native executable changed; refresh and review again');
}
// Descriptive selection hints only. Read an existing packaged instruction
// header under roles/, never project files; owner guidance comes from the
// approved directory binding, not a mutable configuration lookup.
const selectionText=(value,limit)=>typeof value==='string'?value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,limit):'';
function selectionContext(agent){
 const saved_guidance=selectionText(agent.guidance,1600);
 let role_instructions_excerpt='';
 const name=agent.instructions||agent.role+'.md';
 if(typeof name==='string'&&/^[a-z0-9_-]+[.]md$/i.test(name)){
  const fs=require('node:fs'),path=require('node:path');
  let fd;
  try{
   const root=fs.realpathSync(path.join(__dirname,'../../roles')),file=fs.realpathSync(path.join(root,name));
   if(path.dirname(file)===root&&fs.lstatSync(file).isFile()){
    fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    const buf=Buffer.alloc(2048),n=fs.readSync(fd,buf,0,buf.length,0);
    role_instructions_excerpt=selectionText(buf.subarray(0,n).toString('utf8'),720);
   }
  }catch{}finally{if(fd!==undefined)fs.closeSync(fd);}
 }
 return {saved_guidance,role_instructions_excerpt};
}
function brokerRoster(task,cfg,allowed){
 const selected=get(task),capabilityFor=a=>typeof profiles.capabilitiesFor==='function'?profiles.capabilitiesFor(a):[({ceo:'delegate',engineer:'edit',qa:'test','note-taker':'read','backend-engineer':'edit','ui-ux-engineer':'edit'})[profiles.resolve(a)]];
 if(selected){
  const coordinator=selected.members.find(m=>m.capability==='delegate');
  return {team_id:selected.teamId,name:selected.teamName||'Reviewed team',coordinator:coordinator.role,
   members:selected.members.map(m=>({role:m.role,...(m.agentId?{agent_id:m.agentId,name:m.agentName}:{}),runtime:m.runtime,model:m.model,capabilities:[m.capability],can_request:m.capability!=='delegate'&&allowed(m.role)}))};
 }
 if(task.directoryAgentPlan)return {team_id:task.directoryTeamId||null,name:task.directoryTeamName||'Default Team',coordinator:'ceo',coordinator_id:task.directoryAgentPlan.ceo?.id||null,members:Object.values(task.directoryAgentPlan).filter(a=>a.role==='ceo'||allowed(a.role)).map(a=>({role:a.role,agent_id:a.id,name:a.name,description:a.description,runtime:a.runtime,model:a.model,capabilities:a.capabilities,can_request:a.role!=='ceo',...(a.role==='ceo'?{}:{selection_context:selectionContext(a)})}))};
 return {team_id:null,name:'Default Team',coordinator:'ceo',members:(cfg.agents||[]).filter(a=>a.role==='ceo'||allowed(a.role)).map(a=>({role:a.role,agent_id:rosterId(a.role),name:a.displayName||a.name||a.role,description:a.description||a.role,runtime:a.harness||'codex',model:a.model,capabilities:task.directoryCapabilityPlan?.[a.role]||capabilityFor(a),can_request:a.role!=='ceo',...(task.directoryWork&&a.role!=='ceo'?{selection_context:selectionContext(a)}:{})}))};
}
module.exports={build,get,assertScope,assertRole,assertExecutable,issueReview,useReview,BROKER_ACTIONS,brokerRoster,resolveBrokerAgent};
