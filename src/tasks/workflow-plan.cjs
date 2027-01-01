'use strict';
// Internal, pure plan contract. The authority projection must come from an
// authenticated, reviewed task; no proposal can grant runtime permissions.
const {createHash}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const {CAPABILITIES}=require('../config/capability-policy.cjs');
const SCHEMA=1,PARALLEL_SCHEMA=2,MAX_STEPS=24,MAX_MEMBERS=24;
const workerCapabilities=CAPABILITIES.filter(value=>value!=='delegate');
const agentId=value=>typeof value==='string'&&/^[a-f0-9]{16}$/.test(value);
const taskId=value=>typeof value==='string'&&/^[a-f0-9]{10}$/.test(value);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const stepId=value=>typeof value==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(value);
const goal=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=1000&&!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
const invalid=message=>{throw Error(message);};
function exact(record,required,optional=[]){
 if(!record||typeof record!=='object'||Array.isArray(record)||![Object.prototype,null].includes(Object.getPrototypeOf(record)))return false;
 const allowed=new Set([...required,...optional]);return required.every(key=>Object.hasOwn(record,key))&&Reflect.ownKeys(record).every(key=>allowed.has(key));
}
function list(value,valid,max,{nonempty=false}={}){
 if(!Array.isArray(value)||value.length>max||nonempty&&!value.length||[...value].some(item=>!valid(item))||new Set(value).size!==value.length)invalid('Invalid or duplicate workflow list value');
 return [...value].sort();
}
function normalizeAuthority(input){
 if(!exact(input,['taskId','scopeFingerprint','coordinatorId','allowedCapabilities','requiredCapabilities','requiredAgentIds','members'])||!taskId(input.taskId)||!hash(input.scopeFingerprint)||!agentId(input.coordinatorId))invalid('Invalid trusted workflow authority');
 const allowedCapabilities=list(input.allowedCapabilities,value=>workerCapabilities.includes(value),workerCapabilities.length,{nonempty:true});
 const requiredCapabilities=list(input.requiredCapabilities,value=>allowedCapabilities.includes(value),workerCapabilities.length);
 if(!Array.isArray(input.members)||!input.members.length||input.members.length>MAX_MEMBERS)invalid('Invalid workflow specialist roster');
 const members=[],seen=new Set();
 for(const member of input.members){
  if(!exact(member,['id','capabilities'])||!agentId(member.id)||member.id===input.coordinatorId||seen.has(member.id))invalid('Invalid or ambiguous workflow specialist identity');
  seen.add(member.id);members.push({id:member.id,capabilities:list(member.capabilities,value=>workerCapabilities.includes(value),workerCapabilities.length,{nonempty:true})});
 }
 members.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const requiredAgentIds=list(input.requiredAgentIds,value=>seen.has(value),MAX_MEMBERS);
 return {taskId:input.taskId,scopeFingerprint:input.scopeFingerprint,coordinatorId:input.coordinatorId,allowedCapabilities,requiredCapabilities,requiredAgentIds,members};
}
function create(proposal,trustedAuthority){
 const authority=normalizeAuthority(trustedAuthority);
 const parallel=proposal?.schema===PARALLEL_SCHEMA;
 if(!exact(proposal,parallel?['schema','steps','executionPolicy']:['schema','steps'])||!parallel&&proposal.schema!==SCHEMA||!Array.isArray(proposal.steps)||!proposal.steps.length||proposal.steps.length>MAX_STEPS)invalid('Invalid bounded workflow proposal');
 if(parallel&&(!exact(proposal.executionPolicy,['mode','maxReaders'])||proposal.executionPolicy.mode!=='parallel-read-only'||proposal.executionPolicy.maxReaders!==2))invalid('Invalid reviewed workflow execution policy');
 const byId=new Map(),steps=[];
 for(const input of proposal.steps){
  if(!exact(input,['id','goal','capability','dependsOn'],['agentId'])||!stepId(input.id)||byId.has(input.id)||!goal(input.goal)||!authority.allowedCapabilities.includes(input.capability))invalid('Invalid or unauthorized workflow step');
  const pinned=Object.hasOwn(input,'agentId')?input.agentId:null;
  if(Object.hasOwn(input,'agentId')&&!agentId(pinned))invalid('Invalid pinned workflow specialist');
  const candidates=authority.members.filter(member=>member.capabilities.includes(input.capability)&&(!parallel||input.capability!=='read'||member.capabilities.length===1)&&(input.capability!=='test'||!member.capabilities.includes('edit'))&&(!pinned||member.id===pinned)).map(member=>member.id);
  if(!candidates.length)invalid('No eligible specialist for the workflow step');
  const step={id:input.id,goal:input.goal,capability:input.capability,dependsOn:list(input.dependsOn,stepId,MAX_STEPS-1),agentId:pinned,candidateAgentIds:candidates};
  byId.set(step.id,step);steps.push(step);
 }
 for(const capability of authority.requiredCapabilities)if(!steps.some(step=>step.capability===capability))invalid('Workflow omits a required capability');
 for(const id of authority.requiredAgentIds)if(!steps.some(step=>step.agentId===id))invalid('Workflow omits a required pinned specialist');
 const ancestors=new Map(),visiting=new Set();
 function predecessors(id){
  if(ancestors.has(id))return ancestors.get(id);
  if(visiting.has(id))invalid('Workflow dependency cycle');
  const step=byId.get(id);if(!step)invalid('Unknown workflow dependency');
  visiting.add(id);const seen=new Set();
  for(const dep of step.dependsOn){seen.add(dep);for(const previous of predecessors(dep))seen.add(previous);}
  visiting.delete(id);ancestors.set(id,seen);return seen;
 }
 for(const step of steps)predecessors(step.id);
 // A shared checkout is not an isolation boundary for concurrent writes.
 // A check on this graph cannot validate a later or unordered edit.
 const writers=steps.filter(step=>step.capability==='edit');
 for(let i=0;i<writers.length;i++)for(let j=i+1;j<writers.length;j++)if(!ancestors.get(writers[i].id).has(writers[j].id)&&!ancestors.get(writers[j].id).has(writers[i].id))invalid('Shared-checkout workflow writers must be ordered');
 for(const step of steps)if(step.capability==='test'&&writers.some(writer=>!ancestors.get(step.id).has(writer.id)))invalid('Independent check must follow every edit in the workflow');
 steps.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 const plan={schema:proposal.schema,taskId:authority.taskId,authorityFingerprint:digest(authority),steps,...(parallel?{executionPolicy:{mode:'parallel-read-only',maxReaders:2}}:{})};
 return {...plan,fingerprint:digest(plan)};
}
function assertCurrent(plan,trustedAuthority){
 const parallel=plan?.schema===PARALLEL_SCHEMA;
 if(!exact(plan,parallel?['schema','taskId','authorityFingerprint','steps','fingerprint','executionPolicy']:['schema','taskId','authorityFingerprint','steps','fingerprint'])||!Array.isArray(plan.steps)||!plan.steps.length||plan.steps.length>MAX_STEPS||!hash(plan.fingerprint)||!hash(plan.authorityFingerprint))invalid('Invalid stored workflow plan');
 const draft={schema:plan.schema,...(parallel?{executionPolicy:plan.executionPolicy}:{}),steps:plan.steps.map(step=>({id:step.id,goal:step.goal,capability:step.capability,dependsOn:step.dependsOn,...(step.agentId===null?{}:{agentId:step.agentId})}))};
 const expected=create(draft,trustedAuthority);
 if(!isDeepStrictEqual(plan,expected))invalid('Workflow plan or approved task authority changed; review again');
 return expected;
}
module.exports={SCHEMA,MAX_STEPS,create,assertCurrent};
