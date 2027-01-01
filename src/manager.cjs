'use strict';
const fs=require('node:fs');
const crypto=require('node:crypto');
const c=require('./common.cjs');
const reservation=require('./recovery/runner-reservation.cjs');
const {ACTIVE_TASKS,reservesCheckout,terminalStatuses,isLiveRecord,occupiedKeys,capacityView,createReservationPolicy}=require('./tasks/task-reservations.cjs');
const {specialistLimit,assertCapacity}=createReservationPolicy(()=>c.config());
const taskHistory=require('./tasks/task-history.cjs'),reportStore=require('./tasks/report-store.cjs');
const milestones=require('./tasks/task-milestones.cjs');
const scope=require('./tasks/task-scope.cjs'),resources=require('./lifecycle/resource-release-records.cjs'),projects=require('./project-identity.cjs');
function executionMinutes(){
 const n=c.config().backgroundTasks?.maxExecutionMinutes??180;
 if(!Number.isInteger(n)||n<5||n>1440)throw new Error('Background execution deadline must be 5 to 1440 minutes');
 return n;
}
function hasBackground(s){return (s.tasks||[]).some(t=>t.background&&ACTIVE_TASKS.has(t.state)&&!t.cancelRequestedAt);}

function rolesFrom(input) {
 if(input===undefined || input===null) return [];
 if(!Array.isArray(input)) throw new Error('specialists must be an array, e.g. ["engineer","qa"]');
 const roles=[...new Set(input)];
 if(roles.length>require('./config/specialist-capacity.cjs').MAX_SPECIALISTS) throw new Error('At most eight specialist preferences per task');
 roles.forEach(role=>{c.assertRole(role);if(role==='ceo') throw new Error('ceo is not a specialist');});
 return roles;
}
function sessionPublic(s) {
 return {session_id:s.id,client_source:s.source==='local_mcp_client'?'local_mcp_client':'codex_hook',...(s.clientProfile?{client_profile:require('./client-auth.cjs').publicProfile(s)}:{}),project:s.projectKey||null,status:s.status,task_count:(s.tasks||[]).length,
  workers:Object.fromEntries(Object.entries(s.workers||{}).map(([role,a])=>[role,{name:a.name,pane_id:a.paneId,workspace_id:a.workspaceId,phase:a.phase,model:a.model,effort:a.effort,harness:require('./agent-adapters.cjs').forRecord(a).id,usage:require('./agent-adapters.cjs').forRecord(a).getUsage(a),agent_started_at:a.agentStartedAt||null,exit_verified_at:a.exitedAt||null}])),
  ceo:s.ceo?{name:s.ceo.name,pane_id:s.ceo.paneId,workspace_id:s.ceo.workspaceId,phase:s.ceo.phase,harness:require('./agent-adapters.cjs').forRecord(s.ceo).id}:null,
  cleanup:{requested:!!s.endRequestedAt,processes_exited:[s.ceo,...Object.values(s.workers||{})].filter(Boolean).every(r=>r.phase==='exited'),layout_policy:'retain_until_safe_replacement'},
  workspace_history:Object.values(s.ownedLayouts||{}).map(w=>({workspace_id:w.workspaceId,closed:!!w.closedAt,retired:!!w.retiredAt,reason:w.blocker||null})),
  last_touched_at:s.lastTouchedAt,ending:!!s.endRequestedAt,
  tasks:(s.tasks||[]).slice(-8).map(t=>({id:t.id,state:t.state,mode:t.mode,roles:t.specialists,report_path:t.reportPath||null,reason:t.error||null,milestone_summary:milestones.summary(t),...(scope.dynamic(t)?{resources:resources.view(t)}:{})}))};
}
async function registerSession(payload) {
 const id=payload.session_id; c.assertSessionId(id);
 if(require('./session-identity.cjs').reservedClientId(id))throw new Error('Local MCP client session IDs are reserved for explicit owner enrollment');
 const session=await c.withState(async st=>{
  // Backfill private local-owner registry records without moving historical reports.
  const ownerId=c.localOwnerId();st.taskIndex=st.taskIndex||{};
  for(const prev of Object.values(st.sessions)){
   if(!prev.ownerId)prev.ownerId=ownerId;
   for(const t of prev.tasks||[]){
    if(!t.ownerId)t.ownerId=prev.ownerId;
    if(/^[a-f0-9]{10}$/.test(t.id)&&!st.taskIndex[t.id])st.taskIndex[t.id]={sessionId:prev.id,ownerId:t.ownerId};
   }
  }
  const old=st.sessions[id];
  if(old) {if(old.ownerId&&old.ownerId!==c.localOwnerId())throw new Error('Local owner changed');old.ownerId=old.ownerId||c.localOwnerId();old.lastHookAt=c.ISO();old.cwd=payload.cwd||old.cwd;
    old.parentEndedAt=null; // Fresh SessionStart reauthenticates resumed owner context.
    fs.rmSync(c.pendingEndPath(id),{force:true});
    // Reconnect authenticates the parent, not the old agent processes.
    const live=[old.ceo,...Object.values(old.workers||{})].some(r=>r&&r.phase!=='exited');
    if(old.endRequestedAt&&live){old.status='ending';}
    else if(old.status==='closed'||old.endRequestedAt){old.status='dormant';old.endRequestedAt=null;}
    return old;
  }
  const s={id,tag:c.sessionTag(id),ownerId:c.localOwnerId(),source:payload.source||'startup',cwd:payload.cwd||null,
    registeredAt:c.ISO(),lastHookAt:c.ISO(),lastTouchedAt:c.ISO(),projectKey:null,status:'dormant',endRequestedAt:null,
    ceo:null,workers:{},tasks:[],runnerPid:null};
  st.sessions[id]=s;return s;
 });
 return sessionPublic(session);
}
function assertCheckoutAvailable(st,id,edit,identity){
 const {overlaps}=require('./project-identity-comparison.cjs');
 for(const other of Object.values(st.sessions)){
  const sameOwner=st.sessions[id]?.ownerId&&st.sessions[id].ownerId===other.ownerId;
  const tag=sameOwner&&/^[a-f0-9]{10}$/.test(other.tag||'')?' Team '+other.tag+'.':'';
  if(other.tasks?.some(task=>reservesCheckout(task)&&(edit||task.allowFileEdits||task.mode==='implementation')&&overlaps(task.checkoutIdentity,identity)))
   throw new Error('Approved task checkout is already in use.'+tag+' Wait for the active task to finish before retrying.');
  if(edit&&other.id!==id&&[other.ceo,...Object.values(other.workers||{})].some(record=>
   record&&record.phase!=='exited'&&overlaps(record.checkoutIdentity||record.projectIdentity,identity))){
   const pending=(other.tasks||[]).some(reservesCheckout);
   const next=pending?' Wait for its pending work or decide the pending approval in the original owner session.':
    other.endRequestedAt?' Cleanup was requested; wait for verified agent exit. If exit cannot be verified, keep the checkout blocked.':
     ' Review that team in the original owner session and end only that team if idle.';
   const error=new Error('Retire the other checkout occupants through their owner session before implementation.'+tag+next+' Retry only after the occupants are verified exited.');
   if(tag&&!pending)error.reservationTeam=other.tag;
   throw error;
  }
 }
}
async function requestTask(arg,clientBinding=null,previousTask=null,oneTimeFolder=null,{opencodeCeoApprovalProfile,opencodeCeoProbeMarker,teamReview,capabilityEditReview,capabilityQaReview}={}) {
 const id=arg.session_id;c.assertSessionId(id);
 if(['soloAgentId','soloRole','solo_agent_id','approvedTeam','approved_team','team_review','routineApprovalPlan','routine_approval_plan','directoryCapabilityPlan','directory_capability_plan','directoryAgentPlan','directory_agent_plan','directoryCheckRole','directoryTeamId','directoryCoordinatorRole','directoryReadOnly','directory_read_only','verificationPolicy','verification_policy','directoryAssignmentVersion','opencodeDirectoryEditRole','capabilityEditReview','capability_edit_review','capabilityQa','capability_qa','capabilityQaReview','capability_qa_review','workflow','workflowPlan','workflow_plan','workflowLedger','workflow_ledger','runtimeContractPlan','runtime_contract_plan','runtimeContractVersion','runtime_contract_version'].some(key=>Object.hasOwn(arg,key)))throw new Error('Task routing requires a private dashboard approval.');
 const capabilityGrant=require('./tasks/capability-edit-grant.cjs');
 if(previousTask?.capabilityQa)throw new Error('Create a fresh owner review for another fixed QA check.');
 if(previousTask&&Object.hasOwn(previousTask,'workflow'))throw new Error('Reviewed workflow recovery cannot be submitted as a new legacy task.');
 const qaGrant=capabilityQaReview===undefined?null:require('./tasks/capability-qa-grant.cjs');
 const fixedTaskId=qaGrant?.prepare(capabilityQaReview,{arg,clientBinding,previousTask,oneTimeFolder,teamReview,capabilityEditReview,
  opencodeCeoApprovalProfile,opencodeCeoProbeMarker,appData:c.DATA_DIR,configPath:c.CONFIG_PATH});
 const fixtureRun=/^qa-fixture-([a-f0-9]{10})$/.exec(arg.project_key||'')?.[1];
 if(fixtureRun&&!qaGrant&&require('node:path').basename(require('node:path').dirname(c.DATA_DIR))==='capability-qa-'+fixtureRun)
  throw new Error('This isolated fixture requires a private dashboard fixed QA approval.');
 const diagnostic=capabilityEditReview!==undefined;
 if(diagnostic)oneTimeFolder=capabilityGrant.prepare(capabilityEditReview,{arg,clientBinding,previousTask,oneTimeFolder,teamReview,
  opencodeCeoApprovalProfile,opencodeCeoProbeMarker,appData:c.DATA_DIR,configPath:c.CONFIG_PATH});
 const project=oneTimeFolder?{key:oneTimeFolder.key,path:oneTimeFolder.identity.path,identity:oneTimeFolder.identity,label:oneTimeFolder.label}:projects.resolve(arg.project_key);

 const preferredRoles=rolesFrom(arg.specialists);
 const goal=String(arg.goal||'').trim();
 if(goal.length<12||goal.length>12000)throw new Error('goal must contain 12 to 12,000 characters');
 const edit=arg.allow_file_edits===true || (arg.mode==='implementation');
 if(arg.allow_file_edits!==undefined&&typeof arg.allow_file_edits!=='boolean')throw new Error('allow_file_edits must be boolean');
 if(arg.mode!==undefined&&!['read_only','implementation'].includes(arg.mode))throw new Error('Unsupported legacy mode');
 let taskScope=arg.task_scope===undefined?null:require('./tasks/task-scope-syntax.cjs').normalize(arg.task_scope,arg.allow_file_edits,c.config().agents.map(a=>a.role));
 if(taskScope&&arg.mode!==undefined)throw new Error('Do not mix explicit task_scope with legacy mode');
 if(taskScope?.opencode_read&&!c.config().agents.some(a=>a.role===taskScope.opencode_read.role&&a.harness==='opencode'))throw new Error('opencode_read requires an OpenCode inspection role');
 const config=require('./config/task-coordinator.cjs').project(c.config(),oneTimeFolder?.directoryWork===true?oneTimeFolder.coordinatorRole:null),approvalPolicy=require('./config/capability-approvals.cjs'),routineApprovalPlan=approvalPolicy.plan(config);
 const nativeCeo=require('./runtimes/opencode-v2-ceo-lane.cjs');
 const ceo=config.agents.find(a=>a.role==='ceo'),openCodeCeo=nativeCeo.configured(ceo);
 if((opencodeCeoApprovalProfile!==undefined||opencodeCeoProbeMarker!==undefined)&&(!openCodeCeo||!clientBinding||!require('./session-identity.cjs').reservedClientId(id)))
  throw new Error('An explicit OpenCode CEO approval profile requires the enrolled local owner task flow.');
 if(teamReview!==undefined&&(!clientBinding||!require('./session-identity.cjs').reservedClientId(id)||previousTask||oneTimeFolder||edit||
    arg.task_workspace!==undefined||preferredRoles.length||opencodeCeoApprovalProfile!==undefined||opencodeCeoProbeMarker!==undefined))
  throw new Error('Team routing is limited to a fresh, reviewed read-only dashboard task.');
 const nativeCeoApprovalProfile=openCodeCeo?nativeCeo.selectApprovalProfile(opencodeCeoApprovalProfile??(routineApprovalPlan?.profiles.delegate?'routine':'standard')):null;
 if(opencodeCeoProbeMarker!==undefined&&(!require('./runtimes/opencode-v2-ceo-probe.cjs').validProbeMarker(opencodeCeoProbeMarker)||
   !goal.includes(opencodeCeoProbeMarker)))throw new Error('The synthetic CEO test goal must include its exact approved marker.');
 if(openCodeCeo){
  if(edit||oneTimeFolder||previousTask||arg.task_workspace)
   throw new Error('The scoped OpenCode CEO pilot only accepts a fresh registered read-only checkout.');
  taskScope=nativeCeo.scoped(config,taskScope);
 }
 const directoryWork=oneTimeFolder?.directoryWork===true, directoryReadOnly=directoryWork&&oneTimeFolder.directoryReadOnly===true;
 if((arg.task_workspace?.directory_read_only===true)!==directoryReadOnly||directoryReadOnly&&(edit||taskScope?.implementation||taskScope?.testing||oneTimeFolder.soloId!==undefined||Object.hasOwn(oneTimeFolder,'workflowReview')))throw Error('Read-only directory work requires the exact private owner approval.');
 if((arg.task_workspace?.directory_work===true)!==directoryWork||(taskScope?.testing_optional||taskScope?.directory_work)&&!directoryWork)
  throw new Error('Directory work requires a private in-chat owner approval.');
 const plain=arg.task_workspace?.plain_folder===true;
 const inPlace=plain||arg.task_workspace?.edit_in_place===true;
 const plainOpenCode=plain&&!!oneTimeFolder?.editScope;
 const plainExisting=plain&&Object.hasOwn(arg.task_workspace,'existing_files');
 if(plainExisting&&!oneTimeFolder?.existing)throw new Error('Existing-folder edits require exact in-chat approval.');
 if(plain&&!directoryWork){
  if(!taskScope?.implementation||taskScope.testing||taskScope.opencode_read||
     !!taskScope.opencode_edit!==plainOpenCode||
     taskScope.required_roles.some(role=>role!=='engineer'))throw new Error('Plain-folder tasks require the reviewed Engineer only, with testing off.');
  taskScope={...taskScope,excluded_roles:config.agents.map(a=>a.role).filter(role=>!['ceo','engineer'].includes(role)).sort()};
 }
 if(inPlace&&(!diagnostic&&(clientBinding||require('./session-identity.cjs').reservedClientId(id))||previousTask||!taskScope?.implementation||
    config.agents.some(agent=>(agent.harness||'codex')!=='codex'&&
     !((plainOpenCode&&agent.role==='engineer'||directoryWork&&plain&&require('./runtimes/opencode-v2-eligibility.cjs').eligibleDirectoryEditor(config,agent.role))&&agent.harness==='opencode')&&
     (agent.role==='ceo'||!directoryWork&&agent.role==='engineer'||!taskScope.excluded_roles.includes(agent.role)))))
  throw new Error(plainOpenCode?'OpenCode folder edits require a local Codex chat and the reviewed worker scope.':
    'In-place editing is limited to a fresh local Codex task with explicit scope and Codex workers.');
 require('./runtimes/opencode-v2-managed.cjs').validateSelection(config,taskScope);
 const defaultRoute=!directoryWork&&teamReview===undefined;
 const roster=defaultRoute?config.agents.filter(a=>!a.directoryOnly):config.agents;
 if(defaultRoute&&[...preferredRoles,...(taskScope?.required_roles||[])].some(role=>config.agents.some(a=>a.role===role&&a.directoryOnly)))
  throw Error('Choose this agent through its assigned team or approved solo route.');
 const harnessPlan=qaGrant?{ceo:'codex',qa:'opencode'}:require('./runtimes/runtime-policy.cjs').plan({...config,agents:roster},taskScope);
 const runtimeContractPlan=require('./runtimes/runtime-contract.cjs').taskPlan(harnessPlan??Object.fromEntries(roster.map(a=>[a.role,'codex'])));
 const permissionProfilePlan=require('./config/capability-policy.cjs').plan(config);
 const directoryEditors=directoryWork?config.agents.filter(a=>harnessPlan?.[a.role]==='opencode'&&!taskScope.excluded_roles.includes(a.role)):[];
 if(directoryEditors.length>1)throw Error('Choose one reviewed OpenCode directory editor');
 const directoryEditor=directoryEditors[0];
 if(taskScope){
  const scoped={taskScope,allowFileEdits:edit,...(directoryWork?{directoryWork:true}:{})};
  for(const role of preferredRoles)scope.assertAllowed(scoped,role);
 }else if(edit&&preferredRoles.length&&!preferredRoles.includes('engineer'))throw new Error('Development task preferences must include engineer');
 const solo=directoryWork&&oneTimeFolder.soloId!==undefined;
 const specialists=solo?[...taskScope.required_roles]:taskScope?[]:edit? (c.config().ceoFirst?[]:preferredRoles.filter(r=>r!=='qa')):(c.config().ceoFirst?[]:preferredRoles);
 // VS Code and the dashboard can have different environments. Pin the
 // verified local endpoint before recording an approved create-here task.
 let runnerEnv=teamReview===undefined&&(oneTimeFolder||openCodeCeo||routineApprovalPlan?.profiles.delegate||config.agents.some(a=>a.role==='ceo'&&a.ceoBrokerRoutineApprovals===true))?await require('./setup/herdr-task-environment.cjs').taskEnvironment(config,{requireBroker:directoryWork||plainOpenCode||plainExisting||openCodeCeo||routineApprovalPlan?.profiles.delegate===true}):{};
 const createdAt=c.ISO(),deadlineAt=new Date(Date.now()+executionMinutes()*60000).toISOString();
 const admission=require('./tasks/task-admission.cjs').begin(crypto.randomBytes(12).toString('hex'),process.pid,createdAt,require('./tasks/task-admission.cjs').fingerprint(config));
 const task=await c.withState(async st=>{
  if(JSON.stringify(approvalPolicy.plan(c.config()))!==JSON.stringify(routineApprovalPlan))throw Object.assign(new Error('Routine approval preferences changed. Submit the task again.'),{status:409});
  const session=st.sessions[id];
  if(!session)throw new Error('SessionStart registration not found. Start a new Codex session with Herdr hooks.');
  if(session.ownerId!==c.localOwnerId())throw new Error('Local task owner mismatch');
  if(defaultRoute&&!diagnostic&&!qaGrant&&!require('./config/team-catalog.cjs').snapshot(st,session.ownerId).defaultTeamEnabled)throw Error('Default Team is disabled. Choose an enabled saved team or solo agent.');
  if(require('./session-identity.cjs').reservedClientId(id)){
   const clients=require('./client-auth.cjs');clients.assertBinding(session,clientBinding,st);clients.requireSubmission(session,arg);
  }
  if(['unverified','legacy_reserved','fenced_dead'].includes(reservation.inspect(session,c.runnerActive)))throw Error('Previous runner reservation is unverified or interrupted; inspect saved work before starting another task.');
  let approvedTeam,directoryTeam=null;
  const capabilityQa=qaGrant?.consume(capabilityQaReview,{session,state:st,cfg:c.config(),project});
  if(teamReview!==undefined){
   const fresh=c.config(),teams=require('./tasks/task-team.cjs');
   if(session.runnerPid===-1||c.runnerActive(session.runnerPid))throw Object.assign(new Error('Team review: the previous runner has not settled'),{status:409});
   ({approvedTeam,runnerEnv}=teams.useReview(teamReview,{state:st,session,project,goal,cfg:fresh}));
   const allowed=approvedTeam.members.map(m=>m.role);
   if(openCodeCeo!==approvedTeam.members.some(m=>m.runtime==='opencode'&&m.capability==='delegate'))throw Object.assign(new Error('Team review: coordinator runtime changed'),{status:409});
   if(!taskScope||JSON.stringify(taskScope.excluded_roles)!==JSON.stringify(fresh.agents.map(a=>a.role)
     .filter(role=>!allowed.includes(role)).sort()))throw Object.assign(new Error('Team review: roster exclusion changed; review again'),{status:409});
   teams.assertScope({approvedTeam,allowFileEdits:false,mode:'read_only'},taskScope);
  }
  if(session.parentEndedAt)throw new Error('Parent Codex conversation ended; start a new Codex conversation to submit tasks');
  if(!diagnostic&&require('./tasks/capability-reservation-lock.cjs').blocked(c.DATA_DIR,project.identity.path))
   throw Object.assign(new Error('The dedicated test workspace is reserved by an exact managed compatibility check.'),{status:409});
  if(session.projectKey&&session.projectKey!==project.key)throw new Error('Conversation already bound to another project');
   if(oneTimeFolder){
    if(oneTimeFolder.id!==id||Date.now()>oneTimeFolder.expires)throw new Error('One-time folder approval expired or changed.');
    const folderPolicy=require('./tasks/folder-approval-policy.cjs'),here=folderPolicy.createFolderApprovalGuards(c,projects),directoryPolicy=require('./tasks/directory-team-policy.cjs');
    if(diagnostic)capabilityGrant.consume(capabilityEditReview,{session,state:st,cfg:c.config(),probe:project});
    else if(plainExisting||directoryWork)here.assertEditable(id,session,oneTimeFolder);
    else{here.assertFresh(id,session,oneTimeFolder);here.assertTrust(st,oneTimeFolder);}
    if(directoryWork){
     directoryTeam=directoryPolicy.selectDirectoryTeam(st,session.ownerId,c.config(),oneTimeFolder.teamId,oneTimeFolder.soloId);
     if(Object.hasOwn(oneTimeFolder,'workflowReview'))require('./tasks/workflow-admission.cjs').assertGrant(oneTimeFolder.workflowReview,oneTimeFolder,session.ownerId);
     if(directoryTeam?.coordinatorRole!==oneTimeFolder.coordinatorRole)throw Error('Coordinator selection changed. Nothing was submitted.');
     if(solo&&(specialists.length!==1||specialists[0]!==directoryTeam.members[0].role||
        [session.ceo,...Object.values(session.workers||{})].some(isLiveRecord)))throw Error('Release active workers before starting a solo assignment.');
     if(diagnostic||previousTask||clientBinding||(directoryReadOnly?inPlace||edit:(!plain&&!inPlace)||plain===!!oneTimeFolder.gitDirectory||!edit)||goal!==oneTimeFolder.goal||
        oneTimeFolder.profile!==directoryPolicy.directoryBinding(c.config(),oneTimeFolder.requiredRoles,directoryTeam,{git:oneTimeFolder.gitDirectory===true,readOnly:directoryReadOnly,verification:oneTimeFolder.verificationPolicy})||
        JSON.stringify(taskScope)!==JSON.stringify(require('./tasks/task-scope-syntax.cjs').normalize(directoryPolicy.directoryPlan(c.config(),oneTimeFolder.requiredRoles,directoryTeam,{git:oneTimeFolder.gitDirectory===true,readOnly:directoryReadOnly,verification:oneTimeFolder.verificationPolicy}),!directoryReadOnly,c.config().agents.map(a=>a.role)))||
        arg.task_workspace.folder_fingerprint!==oneTimeFolder.fingerprint)
      throw new Error('Directory approval or configured capability profiles changed. Nothing was submitted.');
    }else{
    const fresh=folderPolicy.engineerPlan(c.config(),oneTimeFolder.filenames,plainExisting),requested=taskScope?.opencode_edit||null;
    if(plainExisting&&!diagnostic&&oneTimeFolder.models!==folderPolicy.editModels(c.config())||
      JSON.stringify(fresh)!==JSON.stringify(oneTimeFolder.editScope)||
      (fresh&&(fresh.model!==requested?.model||JSON.stringify(fresh.paths)!==JSON.stringify(requested.paths)))||
      JSON.stringify(oneTimeFolder.filenames)!==JSON.stringify(plainExisting?arg.task_workspace.existing_files:arg.task_workspace?.new_files)||
      plainExisting&&arg.task_workspace.folder_fingerprint!==oneTimeFolder.fingerprint)
     throw new Error('The Engineer or file list changed during review. Nothing was submitted.');
    }
   }else projects.assertBinding(project.key,project.identity);
   if(session.projectIdentity&&!projects.equal(session.projectIdentity,project.identity))throw new Error('Project directory binding differs from this owner context; use a fresh owner context');
   if(!session.projectIdentity&&[session.ceo,...Object.values(session.workers||{})].some(r=>r&&r.phase!=='exited'))throw new Error('Project directory binding of existing workers is unverified; retire old team first');
  if(session.endRequestedAt&&session.status!=='closed')throw new Error('Team cleanup is still pending; inspect before restarting');
  if(session.status==='closed')await reopenClosedTeam(session);
  if((session.tasks||[]).some(t=>ACTIVE_TASKS.has(t.state)))throw new Error('Another task is active for this team');
  if(session.ceo&&session.ceo.phase!=='exited'&&session.tasks.some(t=>t.ceoDispatchAttempt?.state==='pending'))throw new Error('A previous coordinator dispatch is unverified. Review and retire the owned team before starting another task.');
  assertCapacity(st,id,specialists);
  const workspace=require('./tasks/task-workspace.cjs');
  const idForTask=fixedTaskId||oneTimeFolder?.taskId||crypto.randomBytes(5).toString('hex');
  if(previousTask)workspace.resolve(previousTask);
  if(inPlace)assertCheckoutAvailable(st,id,edit,project.identity);
  const binding=await workspace.bind(project,idForTask,edit,arg.task_workspace,taskScope?taskScope.implementation||taskScope.testing:edit,taskScope,{ownerCwd:inPlace||directoryReadOnly?diagnostic?project.identity.path:session.cwd:null,codexEdit:plainExisting&&!plainOpenCode,assertAvailable:identity=>assertCheckoutAvailable(st,id,edit,identity)});
  if(previousTask&&!projects.equal(previousTask.checkoutIdentity,binding.checkoutIdentity))throw new Error('Approved workspace changed before continuation');
  assertCheckoutAvailable(st,id,edit,binding.checkoutIdentity);
  const t={id:idForTask,...binding,goal,projectKey:project.key,projectIdentity:project.identity,ownerId:session.ownerId,
   ...(diagnostic?{capabilityEditDiagnostic:true}:{}),...(capabilityQa?{capabilityQa}:{}),...(oneTimeFolder?{oneTimeFolder:true,folderLabel:project.label,...((plainExisting||directoryWork)?{folderProjectId:oneTimeFolder.folderProjectId}:{})}:{}),
   specialists,preferredRoles,allowFileEdits:edit,mode:edit?'implementation':'read_only',background:true,...(approvedTeam?{approvedTeam}:{}),...(routineApprovalPlan?{routineApprovalPlan}:{}),...(directoryWork?{directoryFilePolicy:require('./config/capability-approvals.cjs').DIRECTORY_FILE_POLICY,directoryAssignmentVersion:1,directoryReportPolicy:'coordinator-v1',directoryAgentPlan:require('./config/agent-identity.cjs').directoryRoster(config,taskScope,directoryTeam),...(solo?{soloAgentId:directoryTeam.soloId,soloRole:specialists[0]}:directoryTeam?{directoryTeamId:directoryTeam.id,directoryTeamName:directoryTeam.name,...(directoryTeam.coordinatorRole?{directoryCoordinatorRole:directoryTeam.coordinatorRole}:{})}:{}),directoryCapabilityPlan:Object.fromEntries(config.agents.map(a=>[a.role,require('./config/capability-policy.cjs').capabilitiesFor(a)]))}:{}),
   ...(directoryEditor?{opencodeDirectoryEditRole:directoryEditor.role,opencodeDirectoryEditModel:directoryEditor.model}:{}),
   state:'queued',admission,createdAt,deadlineAt,approvedAt:edit||directoryReadOnly?createdAt:null,
   error:null,reportPath:null,permissionProfilePlan,runtimeContractPlan,...(openCodeCeo?{opencodeCeoModel:ceo.model,opencodeCeoApprovalProfile:nativeCeoApprovalProfile,...(opencodeCeoProbeMarker?{opencodeCeoProbeMarker}:{})}:{}),...(taskScope?.opencode_edit?{opencodeEditModel:taskScope.opencode_edit.model}:{}),milestoneSchema:milestones.SCHEMA,...(taskScope?{taskScope,evidenceSchema:1}:{}),...(harnessPlan?{harnessPlan}:{})};
  session.projectKey=project.key;session.projectIdentity=project.identity;session.lastTouchedAt=c.ISO();session.tasks.push(t);
  st.taskIndex=st.taskIndex||{};st.taskIndex[t.id]={sessionId:id,ownerId:t.ownerId};
  if(session.status==='dormant')session.status='active';
  if(directoryWork&&Object.hasOwn(oneTimeFolder,'workflowReview'))require('./tasks/workflow-admission.cjs').consume(oneTimeFolder.workflowReview,oneTimeFolder,st,id,t,c.rawConfig(),session.ownerId);
  return t;
 });
 const accepted=await prepareAcceptedTask(id,task,runnerEnv,'task_created');
 return {session_id:id,task_id:task.id,project:project.key,
  background:true,allow_file_edits:edit,checkout:task.worktreePath,artifact_path:task.artifactPath,deadline_at:deadlineAt,...(harnessPlan?{harness_plan:harnessPlan}:{}),...(task.workflow?{workflow:{plan_fingerprint:task.workflow.ledger.plan.fingerprint,step_count:task.workflow.ledger.plan.steps.length}}:{}),milestones:milestones.view(task),...accepted};
}
async function prepareAcceptedTask(id,task,runnerEnv,event){
 const admission=require('./tasks/task-admission.cjs'),attempt=task.admission.id;
 const lookup=st=>{const session=st.sessions[id],current=session?.tasks.find(t=>t.id===task.id);return {session,current};};
 const view=()=>{try{return lookup(c.readState()).current;}catch{return null;}};
 const receipt=(current,uncertain=false)=>{
  const saved=current||task,status=admission.view(saved),needsAction=uncertain||admission.blocked(saved);
  return {state:saved.state,...status,...(uncertain?{launch_status:'unverified',launch_reason:'runner_launch_unverified'}:{}),...(needsAction?{owner_action_required:true}:{}),
   message:needsAction?'Task accepted and saved. Inspect and resume or cancel this exact task; do not submit again.':saved.state==='cancelled'?'Task accepted and then cancelled before startup.':'Task accepted. Background execution is independent of polling. Retrieve results later with herdr_tasks_list and herdr_task_report.'};
 };
 let phase='preparing',preparationReason='report_preparation_failed';
 try{
  reportStore.record(task);
  if(task.gitCheckpoint)reportStore.gitState(task,task.gitCheckpoint);
  c.appendLog(event,{session:c.sessionTag(id),task:task.id,project:task.projectKey,edit:task.allowFileEdits});
  if(event==='task_admission_recovered')preparationReason='recovery_review_failed';
  const ready=await c.withState(st=>{const {session,current}=lookup(st);if(!session||session.endRequestedAt||current?.ownerId!==task.ownerId||session.parentEndedAt&&!current.background)return false;
   if(event==='task_admission_recovered'&&admission.same(current,attempt,'preparing')&&!current.cancelRequestedAt)assertAdmissionRecovery(st,session,current);
   return admission.ready(current,attempt);});
  if(!ready){const current=view();return receipt(current,!current||current.state==='queued');}
  phase='ready';
  await scheduleRunner(id,runnerEnv,{taskId:task.id,attempt});
  const current=view();return receipt(current,!current);
 }catch{
  // Admission was already persisted. A failed response is not proof of non-delivery.
  try{await c.withState(st=>{const {session,current}=lookup(st);if(!session||!admission.same(current,attempt)||current.startedAt)return;
   if(current.admission.phase==='preparing'||current.admission.phase==='ready'&&session.runnerPid==null&&!session.runnerLaunch)
    admission.block(current,attempt,phase==='preparing'?preparationReason:'runner_launch_failed');
  });}catch{} // The original accepted identity remains the source of truth.
  const current=view();return receipt(current,!current||current.state==='queued'&&!admission.blocked(current));
 }
}
async function reopenClosedTeam(s){
 if(s.tag!==c.sessionTag(s.id))throw new Error('Owner identity mismatch');
 if(s.status!=='closed')throw new Error('Team must be fully closed before reopening');
 const records=[s.ceo,...Object.values(s.workers||{})].filter(Boolean);
 if(records.some(r=>r.phase!=='exited')||(s.tasks||[]).some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'))
  throw new Error('Team has unverified exits or pending work; refusing restart');
 if(!reservation.idle(reservation.inspect(s,c.runnerActive)))throw new Error('Previous runner is still active or unverified; retry after it settles');
 const all=(await c.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
 if(!Array.isArray(all))throw new Error('Cannot verify live agent roster before reopening');
 const expectedNames=new Set(c.config().agents.map(a=>require('./session-identity.cjs').agentName(s,a.role)));
 for(const r of records)expectedNames.add(r.name);
 if(all.some(a=>expectedNames.has(a.name)))throw new Error('A previous team name is still live; inspect ownership before restarting');
 fs.rmSync(c.pendingEndPath(s.id),{force:true});
 s.previousClosedAt=s.closedAt||null;delete s.closedAt;
 s.endRequestedAt=null;s.status='dormant';s.runnerPid=null;s.reopenedAt=c.ISO();
 // Preserve exited role records and all reports. ensureAgent will allocate a
 // fresh workspace, never adopt a retained terminal that may have been reused.
 return {session_tag:s.tag,status:s.status,ready_for_task:true};
}
async function reopenTeam(id){
 c.assertSessionId(id);
 return c.withState(async st=>{const s=st.sessions[id];if(!s)throw new Error('Unknown owner session');return reopenClosedTeam(s);});
}
async function scheduleRunner(id,runnerEnv={},expectedAdmission=null) {
 if (process.env.HSO_TEST_MODE==='1') return false; // explicit test harness owns runner execution
 const launchId=crypto.randomBytes(16).toString('hex');
 let should=false;
 await c.withState(async st=>{
  const s=st.sessions[id];if(!s || s.endRequestedAt)return;
  if(expectedAdmission){const task=s.tasks.find(t=>t.id===expectedAdmission.taskId);if(!require('./tasks/task-admission.cjs').same(task,expectedAdmission.attempt,'ready')||task.cancelRequestedAt)return;}
  const runner=reservation.inspect(s,c.runnerActive);
  if(['unverified','legacy_reserved','fenced_dead'].includes(runner))throw Error('Previous runner reservation is unverified or interrupted; inspect before launching.');
  if(!reservation.idle(runner))return;
  s.runnerPid=-1;s.runnerLaunch={id:launchId,ownerPid:process.pid,createdAt:c.ISO()};should=true;
 });
 if(!should)return false;
 try{
  const pid = c.spawnRunner(id,false,{...runnerEnv,HSO_RUNNER_LAUNCH_ID:launchId});
  await c.withState(async st=>{const s=st.sessions[id];if(s?.runnerLaunch?.id===launchId&&s.runnerPid===-1)s.runnerPid=pid;});
  return true;
 }catch(e){await c.withState(async st=>{const s=st.sessions[id];if(s?.runnerLaunch?.id===launchId&&s.runnerPid===-1){s.runnerPid=null;delete s.runnerLaunch;}});throw e;}
}
function assertAdmissionRecovery(st,s,t){
 const admission=require('./tasks/task-admission.cjs'),cfg=c.config(),marker=t.admission;
 if(!admission.valid(marker)||t.state!=='queued'||!['blocked','preparing'].includes(marker.phase)||s.status!=='active'||s.endRequestedAt||s.parentEndedAt||t.ownerId!==s.ownerId||s.ownerId!==c.localOwnerId()||st.taskIndex?.[t.id]?.sessionId!==s.id||st.taskIndex?.[t.id]?.ownerId!==t.ownerId)
  throw Error('Saved admission identity or owner session changed; inspect or cancel this task.');
 if(t.startedAt||t.ceoDispatched||t.ceoDispatchAttempt||Object.keys(t.assignmentIds||{}).length||t.reportPath||t.cancelRequestedAt||t.scopeViolation||t.lifecycleRequest||!Number.isFinite(Date.parse(t.deadlineAt))||Date.now()>=Date.parse(t.deadlineAt))
  throw Error('Task is no longer a verified unstarted admission; inspect its saved state.');
 // Recover only the ordinary registered read-only route. Reviewed/one-time,
 // native coordinator and other scoped launches need their original approval.
 if(t.mode!=='read_only'||t.allowFileEdits!==false||t.oneTimeFolder||t.directoryWork||t.approvedTeam||t.capabilityEditDiagnostic||t.capabilityQa||t.opencodeCeoModel||t.soloAgentId||t.taskScope?.testing||t.taskScope?.opencode_read||t.taskScope?.opencode_edit||t.routineApprovalPlan?.profiles?.delegate||cfg.agents.some(a=>a.role==='ceo'&&a.ceoBrokerRoutineApprovals===true)||Object.values(t.harnessPlan||{}).some(h=>h!=='codex'))
  throw Error('This task requires fresh owner review. Cancel the unstarted task before submitting a new one.');
 if(admission.fingerprint(cfg)!==marker.configFingerprint||!require('./config/team-catalog.cjs').snapshot(st,s.ownerId).defaultTeamEnabled)
  throw Error('Configuration or approved team changed; cancel and review a fresh task.');
 if(s.runnerPid!=null||s.runnerLaunch||[s.ceo,...Object.values(s.workers||{})].some(isLiveRecord)||s.tasks.some(other=>other!==t&&(ACTIVE_TASKS.has(other.state)||other.state==='awaiting_owner_approval')))
  throw Error('Previous runner or owned team is not verified idle; inspect before recovering.');
 if(require('./tasks/capability-reservation-lock.cjs').blocked(c.DATA_DIR,t.checkoutIdentity?.path))throw Error('A managed compatibility check reserves this test workspace.');
 const checkout=require('./tasks/task-workspace.cjs').resolve(t);assertCheckoutAvailable(st,s.id,false,checkout);assertCapacity(st,s.id,t.specialists);
}
async function resumeTask(id,taskId,clientBinding=null) {
 c.assertSessionId(id);
 const queued=await c.withState(async st=>{
  const s=st.sessions[id];if(!s||s.parentEndedAt||!['active','dormant','ending','closed'].includes(s.status))throw new Error('Owner session is not active');
  const t=s.tasks.find(x=>x.id===taskId);if(!t)throw new Error('Task not found in this session');
  if(Object.hasOwn(t,'workflow'))throw new Error('Reviewed workflow continuation requires its own verified recovery; legacy resume is unavailable.');
  if(t.soloAgentId)throw Error('Submit a new owner-reviewed solo assignment instead of resuming.');
  if(t.approvedTeam||t.capabilityEditDiagnostic===true||t.capabilityQa)throw new Error('A reviewed team or diagnostic run cannot be resumed without a fresh owner review.');
  if(require('./tasks/capability-reservation-lock.cjs').blocked(c.DATA_DIR,t.checkoutIdentity?.path))throw new Error('A managed compatibility check reserves this test workspace.');
  if(t.opencodeCeoModel)throw new Error('The scoped OpenCode CEO probe cannot be resumed; inspect its saved result and use a fresh approved task.');
  if(require('./session-identity.cjs').reservedClientId(id)){
   const clients=require('./client-auth.cjs');clients.assertBinding(s,clientBinding,st);clients.requireContinuation(s,t);
  }
  if(require('./tasks/task-admission.cjs').blocked(t)){
   const admission=require('./tasks/task-admission.cjs');assertAdmissionRecovery(st,s,t);
   t.admission=admission.begin(crypto.randomBytes(12).toString('hex'),process.pid,c.ISO(),t.admission.configFingerprint);
   t.error=null;return t;
  }
  const checkout=require('./tasks/task-workspace.cjs').resolve(t);
  const evidenceTracked=require('./evidence/execution-receipts.cjs').required(t);
  const unfinished=Object.keys(t.delegations||{}).some(role=>!['idle','done'].includes(t.delegations[role])||!t.reportsRead?.[role]);
  const retryable=evidenceTracked&&milestones.completionGaps(t).length>0&&!t.scopeViolation&&!t.lifecycleRequest&&!t.cancelRequestedAt&&(!t.background||Date.now()<Date.parse(t.deadlineAt));
  const interruptedRetirement=t.state==='failed'&&t.resumePending===true&&t.error==='Agent retirement is pending; inspect the owned pane before reuse';
  const interruptedLaunch=t.state==='needs_attention'&&!!t.runnerLaunchInterruptedAt&&!t.cancelRequestedAt&&!t.scopeViolation&&!t.lifecycleRequest&&(!t.background||Date.now()<Date.parse(t.deadlineAt));
  if(!interruptedLaunch&&(!(['incomplete','needs_review'].includes(t.state)||interruptedRetirement)||!t.ceoDispatched||!(evidenceTracked?retryable:unfinished)))throw new Error('Task has no unfinished delegation or evidence gate eligible for continuation');
  if(t.ceoDispatchAttempt?.state==='pending')throw new Error('Coordinator dispatch is unverified; inspect the exact native turn before continuing');
  if(s.tasks.some(x=>x!==t&&(ACTIVE_TASKS.has(x.state)||x.state==='awaiting_owner_approval')))throw new Error('Another task is pending');
  if(!reservation.idle(reservation.inspect(s,c.runnerActive)))throw new Error('Previous runner is still active or unverified');
  // Do not queue behind retirement: active tasks intentionally prevent cleanup.
  // A previous release could erase the end flag while the CEO was exiting.
  if(s.status!=='closed'&&s.ceo?.phase==='exiting'&&!s.endRequestedAt){s.endRequestedAt=c.ISO();s.status='ending';}
  if(s.endRequestedAt&&s.status!=='closed')return false;
  if(s.status==='closed')await reopenClosedTeam(s);
  if(s.status==='dormant'&&[s.ceo,...Object.values(s.workers||{})].some(r=>r&&r.phase!=='exited'))throw new Error('Dormant team has unverified exits');
  assertCheckoutAvailable(st,id,t.allowFileEdits||t.mode==='implementation',checkout);
  s.status='active';t.state='queued';t.resumeRequestedAt=c.ISO();t.resumePending=t.ceoDispatched===true;delete t.runnerLaunchInterruptedAt;t.error=null;return true;
 });
 if(queued&&typeof queued==='object')return {task_id:taskId,...await prepareAcceptedTask(id,queued,{},'task_admission_recovered')};
 if(!queued){
  if(process.env.HSO_TEST_MODE!=='1')c.spawnRunner(id,true);
  return {task_id:taskId,state:'cleanup_pending',message:'The previous team is still retiring. No task was queued or retried. Wait for verified exit, then resume this same task.'};
 }
 await scheduleRunner(id);
 return {task_id:taskId,state:'queued',message:'Continuation queued; report can be retrieved from task history later.'};
}
async function approveTask(){throw new Error('Separate Herdr PowerShell approval has been removed. Submit a scoped task through authenticated Codex MCP.');}
async function markSessionEnd(id,source='owner') {
 c.assertSessionId(id);
 if(!['hook','owner'].includes(source))throw new Error('Invalid session-end source');
 if(source==='hook'&&require('./session-identity.cjs').reservedClientId(id))throw new Error('Codex SessionEnd cannot end an enrolled local MCP client');
 const current=c.readState().sessions[id];
 if(!current)return {found:false,closing:false};
 if(source==='hook'){
  // Record intent before attempting the lock so a short SessionEnd hook never blocks teardown.
  const background=hasBackground(current);
  fs.mkdirSync(c.DATA_DIR,{recursive:true});fs.writeFileSync(c.pendingEndPath(id),background?'hook-background\n':'hook\n');
  try{await c.withState(st=>{
   const s=st.sessions[id];if(!s)return;
   s.parentEndedAt=c.ISO();
   if(hasBackground(s))s.detachedAt=c.ISO();
   else {s.endRequestedAt=s.endRequestedAt||c.ISO();s.status='ending';}
  },1200);}catch(e){if(!/State busy/.test(e.message))throw e;}
  if(!background){
   if(process.env.HSO_TEST_MODE!=='1')c.spawnRunner(id,true);
   return {found:true,closing:true,message:'No active background task; cleanup requested'};
  }
  return {found:true,closing:false,background_preserved:true,message:'Owner conversation ended; authorized background task remains active'};
 }
 if(current.status==='closed')return {found:true,closing:false,status:'closed'};
 // Explicit owner stop requires cancelling work through the task-history
 // cancellation API first; it never silently cancels an accepted task.
 if(hasBackground(current))throw new Error('Active background task: cancel it explicitly before ending this team');
 fs.mkdirSync(c.DATA_DIR,{recursive:true});fs.writeFileSync(c.pendingEndPath(id),'owner\n');
 try{await c.withState(st=>{const s=st.sessions[id];if(!s)return;s.endRequestedAt=c.ISO();s.status='ending';},1200);}catch(e){if(!/State busy/.test(e.message))throw e;}
 if(process.env.HSO_TEST_MODE!=='1')c.spawnRunner(id,true);
 return {found:true,closing:true,message:'Verified cleanup requested'};
}
async function endSession(id) {return markSessionEnd(id,'owner');}

async function getStatus(id) {
 c.assertSessionId(id); const registry=c.readState(),s=registry.sessions[id];if(!s)throw new Error('Unknown Codex session');
 const specialist_capacity=capacityView(registry,specialistLimit());
 const monitor=require('./monitoring/monitoring.cjs'),active=(s.tasks||[]).filter(t=>ACTIVE_TASKS.has(t.state));
 const monitoring=active.length===1?monitor.snapshot(active[0]):null;
 let live=null;try {const result=(await c.herdr(['agent','list'],{timeoutMs:3000})).result?.agents;if(Array.isArray(result))live=result;}catch{}
 if(!live)return {...sessionPublic(s),specialist_capacity,monitoring,warning:'Cannot query Herdr roster; persisted evidence remains available.'};
 const owned=[['ceo',s.ceo],...Object.entries(s.workers||{})].filter(([,record])=>!!record);
 const liveOwned=owned.map(([role,x])=>{
  const observed=monitor.rosterObservation(x,live),a=observed.live,status=observed.status;
  return {...monitor.publicAgent(role,x,observed,c.ISO()),name:x.name,phase:x.phase,herdr_status:status==='exit_verified'?'not_registered':status,
   lifecycle:status==='identity_mismatch'?'identity_needs_inspection':x.phase==='exited'?'exit_verified_layout_retained':!a?(x.exitRequestedAt?'exit_awaiting_verification':'startup_needs_inspection'):x.exitRequestedAt?'exit_requested':!x.initialized?'role_initialization_pending':'registered',
   action:status==='identity_mismatch'?'Inspect the owned agent identity; never adopt it.':!a&&x.phase!=='exited'&&!x.exitRequestedAt?'Inspect the owned pane: registration is missing; capacity remains reserved.':status==='blocked'?'Owner action required; never auto-approve.':null};
 });
 return {...sessionPublic(s),specialist_capacity,monitoring,live_agents:liveOwned};
}
function getReport(id,taskId) {
 c.assertSessionId(id);const s=c.readState().sessions[id];if(!s)throw new Error('Unknown session');
 const task=s.tasks.find(t=>t.id===taskId);if(!task)throw new Error('Task not found in this session');
 const text=reportStore.readFinal(task,s);
 const admission=require('./tasks/task-admission.cjs');
 return {...admission.view(task),...(admission.blocked(task)?{owner_action_required:true}:{}),task_id:taskId,state:task.state==='awaiting_report'&&task.ceoStatus==='blocked'?'needs_attention':task.state,project:task.projectKey,mode:task.mode,reason:task.error||null,
   report_path:task.reportPath||null,report_excerpt:text.slice(-16000),monitoring:require('./monitoring/monitoring.cjs').snapshot(task),milestones:milestones.view(task),...(scope.dynamic(task)?{resources:resources.view(task)}:{}),
   caution:'Herdr settled/idle states are not proof that all requested work is complete. Review evidence and tests before merge/deployment.'};
}
async function waitForTask(id,taskId,timeoutMs=20000) {
 c.assertSessionId(id);
 if(!Number.isInteger(timeoutMs)||timeoutMs<0||timeoutMs>25000)throw new Error('timeout_ms must be an integer from 0 to 25000');
 const deadline=Date.now()+timeoutMs;
 while(true){
  const t=c.readState().sessions[id]?.tasks.find(t=>t.id===taskId);
  if(!t)throw new Error('Task not found in this session');
  const admissionBlocked=require('./tasks/task-admission.cjs').blocked(t);
  const active=ACTIVE_TASKS.has(t.state)&&!admissionBlocked&&!(t.state==='awaiting_report'&&t.ceoStatus==='blocked');
  // Poll only persisted state; read the report and derive its evidence once.
  if(!active || Date.now()>=deadline)return {...getReport(id,taskId),wait_again:active,
   next_action:active?'Call herdr_orchestration_wait again; keep the owner turn active.':admissionBlocked?'Inspect and resume or cancel this exact saved task with owner authorization; do not submit again.':'Review report evidence and report results or the required owner action now.'};
  await c.sleep(Math.min(250,Math.max(0,deadline-Date.now())));
 }
}
async function requestRelease(id,role,clientBinding=null) {
 c.assertSessionId(id);c.assertRole(role);if(role==='ceo')throw new Error('CEO remains until session end or explicit stop');
 await c.withState(async st=>{
  const s=st.sessions[id];if(!s || s.endRequestedAt)throw new Error('Unknown or ending session');
  if(clientBinding){const clients=require('./client-auth.cjs');if(clients.authenticate(clientBinding,st)!==s)throw new Error('Client identity changed');clients.requireMutation(s);}
  if((s.tasks||[]).some(t=>ACTIVE_TASKS.has(t.state)||t.state==='awaiting_owner_approval'))throw new Error('A task is still pending: cannot release workers');
  if(!s.workers?.[role])throw new Error('No managed worker with that role');
  s.workers[role].releaseRequestedAt=c.ISO();
 });
 if(process.env.HSO_TEST_MODE!=='1')c.spawnRunner(null,true);return {release_requested:role,warning:'Only idle/done agents can exit automatically; blocked/working agents are preserved.'};
}
module.exports={ACTIVE_TASKS,terminalStatuses,rolesFrom,occupiedKeys,specialistLimit,assertCapacity,assertCheckoutAvailable,registerSession,requestTask,resumeTask,scheduleRunner,approveTask,markSessionEnd,endSession,getStatus,getReport,waitForTask,requestRelease,sessionPublic,reopenTeam};
