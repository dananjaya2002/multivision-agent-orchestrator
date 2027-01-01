'use strict';
const {randomBytes}=require('node:crypto');
const {identity}=require('../src/config/capability-policy.cjs');
const {labels,exact,validId,failure,nameUnique,agentShape,teamShape,snapshot,roster,rosterAgents,combined,currentRevision,rosterId,DEFAULT_TEAM_ID}=require('../src/config/team-catalog.cjs');
function permissionFor(a,capability){
 if(!a)return false;
 try{
  const profiles=require('../src/config/capability-policy.cjs'),runtime=a.harness||'codex';
  if(!profiles.capabilitiesFor(a).includes(capability)||!(runtime==='codex'?profiles.supportsDirectoryRuntime(a):profiles.supportsRuntimeCapability(a,runtime)||profiles.supportsOpenCodeDirectoryEdit(a)))return false;
  if(capability==='edit'&&runtime==='opencode')return a.opencodeReviewed===true;
  if(capability==='delegate')return a.ceoBrokerMcp===true&&(runtime==='codex'||require('../src/runtimes/runtime-policy.cjs').configuredOpenCodeCoordinator(a));
  return true;
 }catch{/* Ineligible legacy profiles are never promoted. */}
 return false;
}
function proof(evidence,query){
 if(typeof evidence!=='function')return {lastPass:false,latest:null};
 const value=evidence(query);
 return {lastPass:!!value?.lastPass,latest:['passed','failed'].includes(value?.latestAttempt?.result)?value.latestAttempt.result:null};
}
function evaluate(agent,cfg,evidence,runtimeEvidence){
 const linked=(cfg?.agents||[]).find(row=>row.role===agent.legacyRole);
 const exactAssignment=!!linked&&(linked.harness||'codex')===agent.runtime&&linked.model===agent.model;
 const checks=agent.requiredCapabilities.map(capability=>{
  const query={runtime:agent.runtime,model:agent.model,capability};
  const permission=exactAssignment&&permissionFor(linked,capability);
  const direct=permission?proof(evidence,{...query,executionPath:'direct',role:linked.role,profileIdentity:identity(linked)}):{lastPass:false,latest:null};
  const executionPath=capability==='delegate'?'managed-coordinator':'managed-worker';
  const managed=permission?proof(evidence,{...query,executionPath,role:linked.role,profileIdentity:identity(linked)}):{lastPass:false,latest:null};
  const runtimeDiagnostics={direct:proof(runtimeEvidence,{...query,executionPath:'direct'}),managed:proof(runtimeEvidence,{...query,executionPath})};
  return {capability,permission:permission?'existing-profile':'not-established',executionPath,direct,managed,runtimeDiagnostics,
   eligible:permission&&managed.lastPass&&managed.latest!=='failed'};
 });
 return {...agent,checks,exactAssignment,canCoordinate:exactAssignment&&JSON.stringify([...agent.requiredCapabilities].sort())===JSON.stringify([...require('../src/config/capability-policy.cjs').capabilitiesFor(linked)].sort())&&require('../src/config/task-coordinator.cjs').eligible(linked),eligible:checks.every(row=>row.eligible)};
}
const starterTemplates=Object.freeze([
 {id:'quick-build',name:'Development Team',description:'A coordinator and one editor.',writers:1,checker:false},
 {id:'build-verify',name:'Engineering QA Team',description:'One editor and an independent checker.',writers:1,checker:true},
 {id:'demo-studio',name:'Product Delivery Team',description:'Two writers and an independent checker. Prefers reviewed mixed runtimes.',writers:2,checker:true}
]);
function templates(current,cfg){
 const here=require('../src/tasks/directory-team-policy.cjs'),profiles=require('../src/config/capability-policy.cjs'),coordinatorPolicy=require('../src/config/task-coordinator.cjs');
 const members=rosterAgents(cfg).filter(a=>{
  const native=cfg.agents.find(x=>x.role===a.legacyRole);
  return profiles.supportsDirectoryRuntime(native)||a.requiredCapabilities.includes('delegate')&&coordinatorPolicy.eligible(native)||require('../src/runtimes/opencode-v2-managed.cjs').eligibleDirectoryEditor(cfg,a.legacyRole);
 });
 const coordinators=members.filter(a=>a.requiredCapabilities.includes('delegate')&&coordinatorPolicy.eligible(cfg.agents.find(x=>x.role===a.legacyRole)));
 const coordinator=coordinators.find(a=>a.legacyRole==='ceo')||(coordinators.length===1?coordinators[0]:null);
 const editors=members.filter(a=>a.requiredCapabilities.includes('edit')&&!a.requiredCapabilities.includes('delegate'))
  .sort((a,b)=>Number(b.runtime==='codex')-Number(a.runtime==='codex'));
 const checkers=members.filter(a=>a.runtime==='codex'&&a.requiredCapabilities.includes('test')&&!a.requiredCapabilities.includes('edit')&&!a.requiredCapabilities.includes('delegate'));
 return starterTemplates.map(spec=>{
  const {writers,checker,...card}=spec;
  const existing=current.teams.find(t=>t.name.toLocaleLowerCase()===card.name.toLocaleLowerCase());
  let selected=null;
  if(coordinator){
   for(const first of editors){
    const alternatives=writers===1?[null]:editors.filter(a=>a.id!==first.id).sort((a,b)=>Number(b.runtime!==first.runtime)-Number(a.runtime!==first.runtime));
    for(const second of alternatives){
     for(const verifier of checker?checkers:[null]){
      const candidate=[coordinator,first,second,verifier].filter(Boolean);
      try{here.directoryPlan(cfg,[],{members:candidate.map(a=>({role:a===coordinator?'ceo':a.legacyRole})),...(coordinator.legacyRole!=='ceo'?{coordinatorRole:coordinator.legacyRole}:{})});selected=candidate;break;}catch{}
     }
     if(selected)break;
    }
    if(selected)break;
   }
  }
  const reason=existing?'Already saved in Your team.':current.teams.length>=24?'Remove an unused team before adding another.':
   !coordinator?'Choose a coordinator with Delegate and collect.':
   editors.length<writers?'Configure '+writers+' distinct Edit-capable '+(writers===1?'agent.':'agents.'):
   checker&&!checkers.length?'Assign Run checks to an independent Codex agent.':!selected?'Review the selected runtimes and capability assignments.':null;
  return {...card,available:!reason,reason,existingTeamId:existing?.id??null,coordinator:coordinator?.id??null,
   members:(selected||[]).map(a=>({id:a.id,name:a.name,runtime:a.runtime,model:a.model,capabilities:a.requiredCapabilities}))};
 });
}
function view(state,owner,cfg,{canEdit=false,evidence,runtimeEvidence}={}){
 const current=snapshot(state,owner),all=combined(current,cfg).map(a=>evaluate(a,cfg,evidence,runtimeEvidence));
 const agents=all.filter(a=>!a.builtIn),built=all.filter(a=>a.builtIn);
 const teams=current.teams.map(team=>{
  const members=team.agents.map(id=>all.find(agent=>agent.id===id));
  const coordinator=members.find(agent=>agent?.id===team.coordinator);
  const {directoryReady,readOnlyReady}=require('../src/tasks/directory-team-policy.cjs').directoryReadiness(state,owner,cfg,team.id);
  return {...team,coordinatorName:coordinator?.name??null,directoryReady,readOnlyReady,
   eligibility:members.every(agent=>agent?.eligible)&&
    (team.mode==='solo'||coordinator?.checks.some(row=>row.capability==='delegate'&&row.eligible))?'verified-capabilities':'not-verified'};
 });
 for(const agent of built)if(agent.soloEnabled)agent.soloReason=require('../src/tasks/directory-team-policy.cjs').soloReason(cfg,cfg.agents.find(a=>a.role===agent.legacyRole));
 const defaults=built.filter(a=>!a.directoryOnly);
 const defaultLead=defaults.find(a=>a.legacyRole==='ceo'&&a.requiredCapabilities.includes('delegate'))||built.find(a=>a.requiredCapabilities.includes('delegate'));
 const defaultTeam={id:DEFAULT_TEAM_ID,name:'Default Team',mode:defaults.length===1?'solo':'delegating',agents:defaults.map(a=>a.id),coordinator:defaultLead?.id??null,coordinatorName:defaultLead?.name??null,builtIn:true,enabled:current.defaultTeamEnabled,eligibility:current.defaultTeamEnabled?'existing-workflow':'disabled'};
 return {revision:currentRevision(current,cfg),canEdit:canEdit===true,agents,rosterAgents:built,defaultTeam,teams,roster:roster(cfg),
  capabilities:Object.entries(labels).map(([id,label])=>({id,label})),templates:templates(current,cfg),routing:'planning-only'};
}
function save(state,owner,input,cfg,{evidence,runtimeEvidence}={}){
 const current=snapshot(state,owner);
 if(!input||input.revision!==currentRevision(current,cfg))throw failure('Agent and team plans changed. Refresh and review again.',409);
 if(input.action==='apply-template'){
  if(!exact(input,['action','revision','id','template'])||input.id!==null)throw failure('Review the starter team template.');
  const choice=templates(current,cfg).find(row=>row.id===input.template);
  if(!choice)throw failure('Unknown starter team template.',404);
  if(!choice.available)throw failure(choice.reason||'Template unavailable.',409);
  return save(state,owner,{action:'save-team',revision:input.revision,id:null,name:choice.name,mode:'delegating',
   agents:choice.members.map(a=>a.id),coordinator:choice.coordinator},cfg,{evidence,runtimeEvidence});
 }
 const existingId=input.id!==null;
 if(existingId&&!validId(input.id))throw failure('Choose a valid saved plan.');
 if(input.action==='set-default-team-enabled'){
  if(!exact(input,['action','revision','id','enabled'])||input.id!==DEFAULT_TEAM_ID||typeof input.enabled!=='boolean')throw failure('Review the Default Team enabled setting.');
  current.defaultTeamEnabled=input.enabled;
 }else if(input.action==='save-agent'){
  if(!exact(input,['action','revision','id','name','instructions','runtime','model','requiredCapabilities','legacyRole']))throw failure('Review agent plan fields.');
  const {action,revision:ignored,...draft}=input,id=draft.id??randomBytes(8).toString('hex');
  const entry=agentShape({...draft,id});
  if(rosterAgents(cfg).some(row=>row.id===id))throw failure('Edit the existing agent in Default Team instead.',409);
  if(!entry)throw failure('Choose an agent name, bounded instructions, model and at least one capability.');
  if(existingId&&!current.agents.some(row=>row.id===id))throw failure('Agent plan not found.',404);
  if(!existingId&&current.agents.length>=24)throw failure('Keep at most 24 agent plans.');
  if(!nameUnique(current.agents,entry.name,id))throw failure('That planned agent name is already used.');
  if(entry.legacyRole!==null&&!roster(cfg).some(row=>row.role===entry.legacyRole))throw failure('Choose a role from the existing roster or leave it unlinked.');
  if(current.teams.some(team=>team.coordinator===id)&&!entry.requiredCapabilities.includes('delegate'))
   throw failure('Change the team coordinator first or keep this agent’s delegate capability.');
  current.agents=existingId?current.agents.map(row=>row.id===id?entry:row):[...current.agents,entry];
 }else if(input.action==='save-team'){
  if(!exact(input,['action','revision','id','name','mode','agents','coordinator']))throw failure('Review team plan fields.');
  const {action,revision:ignored,...draft}=input,id=draft.id??randomBytes(8).toString('hex');
  const entry=teamShape({...draft,id});
  const available=combined(current,cfg);
  if(id===DEFAULT_TEAM_ID||entry?.name.toLocaleLowerCase()==='default team')throw failure('Default Team is reserved for the existing roster.',409);
  if(!entry||!entry.agents.every(id=>available.some(row=>row.id===id)))throw failure('Choose members and a valid team mode.');
  if(new Set(entry.agents.map(id=>available.find(a=>a.id===id)).filter(a=>a.legacyRole!==null).map(a=>a.legacyRole)).size!==entry.agents.map(id=>available.find(a=>a.id===id)).filter(a=>a.legacyRole!==null).length)throw failure('A team can use each existing agent only once.');
  if(entry.mode==='delegating'){
   const selected=available.find(row=>row.id===entry.coordinator),native=cfg.agents.find(a=>a.role===selected?.legacyRole);
   if(!selected||!selected.requiredCapabilities.includes('delegate')&&!require('../src/config/task-coordinator.cjs').eligible(native))throw failure('Choose a member with Delegate and collect or a supported Codex team member as coordinator.');
  }
  if(existingId&&!current.teams.some(row=>row.id===id))throw failure('Team plan not found.',404);
  if(!existingId&&current.teams.length>=24)throw failure('Keep at most 24 team plans.');
  if(!nameUnique(current.teams,entry.name,id))throw failure('That planned team name is already used.');
  current.teams=existingId?current.teams.map(row=>row.id===id?entry:row):[...current.teams,entry];
 }else if(input.action==='delete-agent'||input.action==='delete-team'){
  if(!exact(input,['action','revision','id'])||!existingId)throw failure('Choose the saved plan to remove.');
  if(input.action==='delete-team'&&input.id===DEFAULT_TEAM_ID)throw failure('Default Team cannot be removed. Disable it instead.',403);
  const list=input.action==='delete-agent'?'agents':'teams';
  if(list==='teams'&&Object.values(state.sessions||{}).some(session=>session.tasks?.some(task=>
    (task.directoryTeamId===input.id||task.approvedTeam?.id===input.id||task.approvedTeam?.teamId===input.id)&&
    (['queued','starting','running','awaiting_report','awaiting_owner_approval'].includes(task.state)||
     [session.ceo,...Object.values(session.workers||{})].some(worker=>worker&&worker.phase!=='exited')))))
    throw failure('Finish the active task and release its agents before removing this team.',409);
  if(!current[list].some(row=>row.id===input.id))throw failure('Plan not found.',404);
  if(list==='agents'&&current.teams.some(team=>team.agents.includes(input.id)))
   throw failure('Remove this agent from each team plan before deleting it.',409);
  current[list]=current[list].filter(row=>row.id!==input.id);
 }else throw failure('Unknown planning action.');
 state.dashboardAgentPlans??=Object.create(null);
 state.dashboardAgentPlans[owner]=current;
 return view(state,owner,cfg,{canEdit:true,evidence,runtimeEvidence});
}
function select(state,owner,teamId,cfg){
 const current=snapshot(state,owner),matches=current.teams.filter(team=>team.id===teamId);
 if(matches.length!==1)throw failure('Choose an existing team template.',404);
 return {team:matches[0],agents:combined(current,cfg),revision:currentRevision(current,cfg)};
}
function referencedTeams(state,owner,cfg,role){
 const id=rosterId(role),current=snapshot(state,owner),linked=new Set([id,...current.agents.filter(a=>a.legacyRole===role).map(a=>a.id)]);
 return current.teams.filter(t=>t.agents.some(member=>linked.has(member))).map(t=>t.name);
}
module.exports={view,save,select,referencedTeams,rosterId,DEFAULT_TEAM_ID};
