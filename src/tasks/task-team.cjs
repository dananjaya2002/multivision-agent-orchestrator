'use strict';

const profiles=require('../config/capability-policy.cjs');
const {rosterId}=require('../config/agent-binding.cjs');
const reviews=new WeakMap();
const BROKER_ACTIONS=Object.freeze(['list','request','delegate','status','read']);

const ID=/^[a-f0-9]{16}$/;
const HASH=/^[a-f0-9]{64}$/;
const ROLE=/^[a-z][a-z0-9_-]{0,23}$/;
const MODEL=/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;
const VERSION=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const RECEIPT=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const CAPABILITIES=['delegate','read'];
const MAX_AGE=24*60*60*1000;
const own=(value,key)=>Object.hasOwn(value,key);
const teamName=v=>typeof v==='string'&&v.trim()===v&&/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,59}$/u.test(v);
const text=(value,pattern)=>typeof value==='string'&&pattern.test(value);
const exact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).length===fields.length&&fields.every(key=>own(value,key));
const memberFields=['role','runtime','model','capability','executionPath','profileIdentity','diagnosticProfileIdentity','runtimeFingerprint','version','receiptId','verifiedAt'];
const fail=message=>{throw Object.assign(new Error('Team review: '+message),{status:409});};

function pin(role,cfg){
 const matches=(cfg?.agents||[]).filter(a=>a.role===role);
 const a=matches.length===1?matches[0]:null;
 if(!a||!['codex','opencode'].includes(a.harness||'codex')||!text(a.model,MODEL))fail('role binding is missing, ambiguous, or unsupported');
 const runtime=a.harness||'codex';
 let profile;
 try{profile=profiles.resolve(a);}catch{fail('role permission profile is unsupported');}
 if(cfg.useModelOverrides!==true||a.appsEnabled!==false||Object.keys(a.mcpServers||{}).length||runtime==='codex'&&a.mcpSelectionOnly!==true)
  fail('linked roles must already have explicit model overrides, apps off, and no extra MCP tools');
 const capability=profiles.capabilitiesFor(a)[0],policy=require('../config/capability-approvals.cjs'),explicit=Object.hasOwn(cfg,'capabilityApprovals'),routine=explicit&&policy.settings(cfg).profiles.delegate;
 if(!profiles.supportsLegacyLane(a)||(capability==='delegate'?(role!=='ceo'||a.ceoBrokerMcp!==true&&!(runtime==='codex'&&routine)||!explicit&&a.ceoBrokerRoutineApprovals===true||runtime==='opencode'&&!require('../runtimes/runtime-policy.cjs').configuredOpenCodeCoordinator(a)):(capability!=='read'||runtime!=='codex'||a.ceoBrokerMcp===true)))
  fail('role permission is not supported by this read-only team path');
 return {role,runtime,model:a.model,capability,
  executionPath:capability==='delegate'?'managed-coordinator':'managed-worker',profileIdentity:profiles.identity(a)};
}
function verifyReceipt(value,target,now){
 const latest=value?.latest,pass=value?.lastPass;
 if(!pass||!latest||!text(pass.taskId,RECEIPT)||latest.taskId!==pass.taskId||
    latest.result!=='passed'||pass.result!=='passed'||latest.finishedAt!==pass.finishedAt||
    !Object.entries(target).every(([key,want])=>value.target?.[key]===want))
  fail('an exact managed capability receipt is required for each role');
 const verifiedAt=Date.parse(pass.finishedAt);
 if(!Number.isFinite(verifiedAt)||verifiedAt>now||now-verifiedAt>MAX_AGE)fail('managed capability receipt is stale');
 return {receiptId:pass.taskId,verifiedAt};
}

// Called only from a trusted owner-review boundary. The callback must supply an
// application-owned current managed contract and owner-scoped receipt. No such
// provider is wired for these production Codex profiles yet.
function build({owner,team,agents,revision,reviewedRevision,cfg,lookup,contract,now=Date.now()}={}){
 if(typeof owner!=='string'||!owner||!text(revision,HASH)||revision!==reviewedRevision||
    !Number.isFinite(now)||!team||!text(team.id,ID)||team.mode!=='delegating'||
    !Array.isArray(agents)||!Array.isArray(team.agents)||team.agents.length<2||team.agents.length>3||
    new Set(team.agents).size!==team.agents.length||!team.agents.every(id=>text(id,ID))||
    !team.agents.includes(team.coordinator)||typeof lookup!=='function'||typeof contract!=='function')
  fail('select and review one coordinator and one or two linked read-only specialists');
 const members=team.agents.map(id=>{
  const matches=agents.filter(a=>a.id===id),planned=matches[0];
  if(matches.length!==1||!text(planned.legacyRole,ROLE))fail('all members must link to one existing role');
  const bound=pin(planned.legacyRole,cfg);
  if((id===team.coordinator)!==(bound.capability==='delegate')||planned.runtime!==bound.runtime||
     planned.model!==bound.model||!Array.isArray(planned.requiredCapabilities)||
     planned.requiredCapabilities.length!==1||planned.requiredCapabilities[0]!==bound.capability)
   fail('the plan must match the configured coordinator or read-only specialist');
  const checked=contract(bound);
  if(!text(checked?.version,VERSION)||!text(checked.profileIdentity,HASH)||!text(checked.runtimeFingerprint,HASH))
   fail('refresh Connections and verify the selected model on its managed capability path');
  const {runtime,model,capability,executionPath}=bound;
  const target={runtime,model,capability,executionPath,version:checked.version,
   profileIdentity:checked.profileIdentity,runtimeFingerprint:checked.runtimeFingerprint};
  return Object.freeze({...bound,...(text(planned.id,ID)&&teamName(planned.name)?{agentId:planned.id,agentName:planned.name}:{}),version:target.version,diagnosticProfileIdentity:target.profileIdentity,
   runtimeFingerprint:target.runtimeFingerprint,...verifyReceipt(lookup(owner,target),target,now)});
 }).sort((a,b)=>a.role.localeCompare(b.role));
 if(new Set(members.map(a=>a.role)).size!==members.length)fail('duplicate role bindings are not supported');
 if(members.some(m=>m.runtime==='opencode')&&(members.length!==2||members.filter(m=>m.runtime==='opencode'&&m.capability==='delegate').length!==1))fail('the scoped OpenCode coordinator requires exactly one Codex reader');
 return Object.freeze({schema:1,teamId:team.id,revision,...(teamName(team.name)?{teamName:team.name}:{}),members:Object.freeze(members)});
}

function get(task){
 if(!task||!own(task,'approvedTeam'))return null;
 const t=task.approvedTeam;
 if(!t||!exact(t,['schema','teamId','revision','members',...(own(t,'teamName')?['teamName']:[])])||own(t,'teamName')&&!teamName(t.teamName)||t.schema!==1||!text(t.teamId,ID)||
    !text(t.revision,HASH)||!Array.isArray(t.members)||t.members.length<2||t.members.length>3||
    !t.members.every(m=>exact(m,[...memberFields,...(m&&own(m,'agentId')?['agentId','agentName']:[])])&&(!own(m,'agentId')||text(m.agentId,ID)&&teamName(m.agentName))&&text(m.role,ROLE)&&['codex','opencode'].includes(m.runtime)&&text(m.model,MODEL)&&
     CAPABILITIES.includes(m.capability)&&m.capability===(m.role==='ceo'?'delegate':'read')&&
     !['qa','engineer'].includes(m.role)&&(m.runtime==='codex'||m.capability==='delegate')&&
     m.executionPath===(m.role==='ceo'?'managed-coordinator':'managed-worker')&&text(m.profileIdentity,HASH)&&
     text(m.diagnosticProfileIdentity,HASH)&&text(m.runtimeFingerprint,HASH)&&
     text(m.version,VERSION)&&text(m.receiptId,RECEIPT)&&Number.isSafeInteger(m.verifiedAt)&&m.verifiedAt>0)||
    !t.members.some(m=>m.role==='ceo')||new Set(t.members.map(m=>m.role)).size!==t.members.length||t.members.some(m=>m.runtime==='opencode')&&t.members.length!==2)
  fail('persisted member roster is invalid');
 return t;
}
function assertScope(task,scope){
 const t=get(task);
 if(!t)return;
 const roles=t.members.filter(m=>m.role!=='ceo').map(m=>m.role).sort();
 if(!scope||scope.implementation||scope.testing||scope.opencode_read||scope.opencode_edit||
    task.allowFileEdits===true||task.mode!=='read_only'||scope.qa_test_paths.length||
    JSON.stringify(scope.required_roles)!==JSON.stringify(roles))
  fail('persisted scope does not match the read-only member roster');
}
function assertRole(task,role,cfg,record){
 const t=get(task);
 if(!t)return;
 const approved=t.members.find(a=>a.role===role);
 if(!approved)fail('role is outside the approved member roster');
 const current=pin(role,cfg);
 if(!Object.entries(current).every(([key,value])=>approved[key]===value))
  fail('the approved role model or permission profile changed');
 if(record&&record.phase!=='exited'&&(record.harness!==approved.runtime||record.model!==approved.model||record.teamDispatchTaskId!==task.id||
    record.permissionProfileIdentity!==approved.profileIdentity||record.sandboxMode!==(approved.runtime==='codex'?'read-only':null)))
  fail('the existing pane does not match the approved role and native sandbox');
}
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
    !require('../project-identity.cjs').equal(saved.projectIdentity,project.identity))fail('approval expired or the owner, project or brief changed');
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
function resolveBrokerAgent(task,selector,allowed=role=>role!=='ceo'&&!task.taskScope?.excluded_roles?.includes(role)){
 const team=get(task);if(!team){
  if(task.directoryReportPolicy==='coordinator-v1'&&task.directoryAgentPlan&&!/^[a-f0-9]{16}$/.test(selector))fail('select the exact pinned agent ID, not a display name or role token');
  if(!task.directoryCapabilityPlan||!/^[a-f0-9]{16}$/.test(selector))return selector;
  const matches=Object.keys(task.directoryAgentPlan||task.directoryCapabilityPlan).filter(role=>(task.directoryAgentPlan?.[role]?.id||rosterId(role))===selector&&allowed(role));
  if(matches.length!==1)fail('select an eligible agent from the pinned team');
  return matches[0];
 }
 const matches=team.members.filter(m=>m.capability!=='delegate'&&(m.role===selector||m.agentId===selector));
 if(matches.length!==1)fail('select an agent from this approved team');
 return matches[0].role;
}
module.exports={build,get,assertScope,assertRole,assertExecutable,issueReview,useReview,BROKER_ACTIONS,brokerRoster,resolveBrokerAgent};
