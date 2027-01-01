'use strict';
// Explicit reviewed native directory-work eligibility, not runtime detection
// and not a grant. Every actual task still pins owner/role/model permissions
// and requires native assignment, evidence and checkout verification.
const profiles=require('../config/capability-policy.cjs');
const {isBuiltIn}=require('./runtime-contract.cjs');
const policies=Object.freeze({
 codex:Object.freeze({
  supports:(_config,agent)=>profiles.supportsDirectoryRuntime(agent),
  coordinator:agent=>profiles.supportsDirectoryRuntime(agent)||
   profiles.capabilitiesFor(agent).length===1&&profiles.capabilitiesFor(agent)[0]==='delegate',
  solo:agent=>agent.role!=='ceo'&&profiles.supportsDirectoryRuntime(agent)&&profiles.capabilitiesFor(agent).includes('edit'),
  check:agent=>{if(agent.role==='ceo'||!profiles.supportsDirectoryRuntime(agent))return false;const caps=profiles.capabilitiesFor(agent);return caps.includes('test')&&!caps.includes('edit');}
 }),
 opencode:Object.freeze({
  supports:(config,agent,{git})=>!git&&require('./opencode-v2-eligibility.cjs').eligibleDirectoryEditor(config,agent.role),
  coordinator:()=>false,solo:()=>false,check:()=>false,
  maximum:1,limitReason:'Choose a team with at most one reviewed OpenCode directory editor for this workflow.'
 })
});
function policyFor(agent){
 if(!agent||typeof agent!=='object')return null;
 const id=agent.harness===undefined?'codex':agent.harness;
 return isBuiltIn(id)&&Object.hasOwn(policies,id)?policies[id]:null;
}
function supports(config,agent,{git=false}={}){return policyFor(agent)?.supports(config,agent,{git})===true;}
function canCoordinate(agent){return policyFor(agent)?.coordinator(agent)===true;}
function soloEditor(agent){return policyFor(agent)?.solo(agent)===true;}
function independentChecker(agent){return policyFor(agent)?.check(agent)===true;}
function assertLimits(supportedAgents){
 const counts=new Map();
 for(const agent of supportedAgents){
  const policy=policyFor(agent);
  if(!policy?.maximum)continue;
  const count=(counts.get(policy)||0)+1;
  if(count>policy.maximum)throw Error(policy.limitReason);
  counts.set(policy,count);
 }
}
module.exports={supports,canCoordinate,soloEditor,independentChecker,assertLimits};
