'use strict';
// A fresh authenticated owner conversation may access local-owner task history.
// The task ID alone is not a bearer credential.
const c=require('../common.cjs'),fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const ACTIVE=new Set(['queued','starting','running','awaiting_report']);
const milestones=require('./task-milestones.cjs'),scope=require('./task-scope.cjs'),resources=require('../lifecycle/resource-release-records.cjs');
const clients=require('../client-auth.cjs'),admission=require('./task-admission.cjs');
const reservation=require('../recovery/runner-reservation.cjs');
function assertCaller(id,state=c.readState()){
 c.assertSessionId(id);
 const session=state.sessions[id];
 if(clients.reserved(id)){
  clients.assertActive(session); // An enrolled client can read history after its team has closed.
  return session.ownerId;
 }
 if(!session||session.parentEndedAt||session.endRequestedAt||session.status==='closed'||session.ownerId!==c.localOwnerId())
  throw new Error('A live authenticated local-owner session is required for task history. Resume or open a fresh local Codex conversation to reauthenticate, or view the saved task in the owner dashboard. Do not resubmit.');
 return session.ownerId;
}
function locate(taskId,ownerId,state=c.readState()){
 if(typeof taskId!=='string'||!/^[a-f0-9]{10}$/.test(taskId))throw new Error('Invalid task ID');
 const indexed=state.taskIndex?.[taskId];
 const candidates=indexed&&state.sessions[indexed.sessionId]?
  [state.sessions[indexed.sessionId]]:Object.values(state.sessions);
 const matches=candidates.flatMap(s=>(s.tasks||[]).filter(t=>t.id===taskId&&t.ownerId===ownerId).map(t=>({session:s,task:t})));
 if(matches.length!==1)throw new Error('Task not found for this authorized local owner');
 return matches[0];
}
// Only the stdio process that accepted this task can supply a private receipt.
// Team retirement is not the end of the owner conversation. A real SessionEnd
// (including its pending marker), disconnected client, or changed hook epoch
// invalidates the narrow exception. Never use it to obtain cross-team history.
function acceptedTaskAfterTeamClose(callerId,taskId,state,receipt){
 const caller=state.sessions[callerId];
 if(!receipt||receipt.sessionId!==callerId||receipt.taskId!==taskId||
  clients.reserved(callerId)||caller?.id!==callerId||caller.ownerId!==c.localOwnerId()||
  receipt.ownerId!==caller.ownerId||!receipt.hookAt||caller.lastHookAt!==receipt.hookAt||
  caller.parentEndedAt||!caller.endRequestedAt||!['ending','closed'].includes(caller.status))return null;
 try{if(fs.readFileSync(c.pendingEndPath(callerId),'utf8').trim()!=='owner')return null;}
 catch(e){if(e.code!=='ENOENT')return null;}
 const found=locate(taskId,caller.ownerId,state);
 if(found.session!==caller||found.task.ownerId!==caller.ownerId)return null;
 return found;
}
function locateForRead(callerId,taskId,state,receipt){
 const accepted=acceptedTaskAfterTeamClose(callerId,taskId,state,receipt);
 return accepted?{...accepted,teamRetired:true}:locateForCaller(callerId,taskId,state);
}
function locateForCaller(callerId,taskId,state=c.readState(),mutate=false){
 const ownerId=assertCaller(callerId,state),found=locate(taskId,ownerId,state);
 if(clients.reserved(callerId)){
  const caller=state.sessions[callerId];
  if(found.task.projectKey!==caller.projectKey||!require('../project-identity-comparison.cjs').equal(caller.projectIdentity,found.task.projectIdentity)||mutate&&found.session.id!==callerId)throw new Error('Task is outside this client profile');
  if(mutate)clients.requireMutation(caller);
 }
 return found;
}
function list(callerId,options={},dashboard=null){
 const state=dashboard?.state||c.readState(),ownerId=assertCaller(callerId,state);
 const ownerView=dashboard?.allOwnerProjects===true&&ownerId===c.localOwnerId();
 if(clients.reserved(callerId)&&!ownerView){
  const project=state.sessions[callerId].projectKey;
  if(options.project_key!==undefined&&options.project_key!==project)throw new Error('Client profile is limited to its enrolled project');
  options={...options,project_key:project};
 }
 if(options.project_key!==undefined)c.projectForKey(options.project_key);
 const identity=clients.reserved(callerId)&&!ownerView?state.sessions[callerId].projectIdentity:undefined;
 const needIdentity=clients.reserved(callerId)&&!ownerView;
 return taskList(state,ownerId,options,dashboard,ownerView?c.config().projects:null,needIdentity?task=>require('../project-identity-comparison.cjs').equal(identity,task.projectIdentity):()=>true);
}

// Only the authenticated local owner dashboard may call this no-project view.
function dashboardLocalList(state,projects,options={}){
 return taskList(state,c.localOwnerId(),{limit:100},options,projects,()=>true);
}
function folderId(value){
 if(typeof value!=='string'||!path.isAbsolute(value)||value.length>4096)return null;
 const normalized=path.resolve(value);
 const key=process.platform==='win32'?normalized.toLowerCase():normalized;
 return createHash('sha256').update(key).digest('hex').slice(0,24);
}
function taskList(state,ownerId,options,dashboard,projects,permitted){
 if(options.status!==undefined&&!/^[a-z_]{3,32}$/.test(options.status))throw new Error('Invalid status filter');
 const limit=options.limit??20;
 if(!Number.isInteger(limit)||limit<1||limit>100)throw new Error('History limit must be 1 to 100');
 const labels=projects&&new Map(projects.map(p=>[p.key,p.label||p.key]));
 const registered=projects&&new Map(projects.map(p=>[p.key,p]));
 // Local to this projection: repeated exact paths need only one normalization/hash.
 // No cached owner, task, or permission data crosses requests.
 const folders=new Map(),folderFor=new Map(),folderIds=new Map();
 // A synchronous authorized history snapshot may project the same workflow
 // for a row, its attention badge and the aggregate counts. Reuse its
 // validated read model only within this request, never across state changes.
 const workflowViews=new WeakMap(),sessionSettled=createRecordedSessionReview();
 const summaryFor=task=>{
  if(!task.workflow)return null;
  if(!workflowViews.has(task))workflowViews.set(task,workflowSummary(task));
  return workflowViews.get(task);
 };
 const addFolder=(directory,label)=>{
  if(!folderIds.has(directory))folderIds.set(directory,folderId(directory));
  const id=folderIds.get(directory);
  if(id&&!folders.has(id))folders.set(id,{id,label:String(label||path.basename(directory)||directory).slice(0,120),directory});
  return id;
 };
 if(projects)for(const project of projects)addFolder(project.path,project.label||project.key);
 const taskSessions=new Map(),tasks=[];
 for(const s of Object.values(state.sessions))for(const t of s.tasks||[]){
  if(t.ownerId!==ownerId||!permitted(t)||(options.project_key&&t.projectKey!==options.project_key)||(options.status&&t.state!==options.status))continue;
  tasks.push(t);
  if(dashboard&&projects)taskSessions.set(t,s);
 }
 if(projects)for(const t of tasks){
  const directory=t.projectIdentity?.path||(!t.oneTimeFolder?registered.get(t.projectKey)?.path:null);
  folderFor.set(t,addFolder(directory,dashboardLabel(t,labels)));
 }
 const visible=dashboard?tasks.filter(t=>Boolean(t.dashboardArchivedAt)===dashboard.archived&&
   (!projects||!dashboard.folder||folderFor.get(t)===dashboard.folder)):tasks;
 const entries=visible.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)).slice(0,limit)
  .map(t=>({task_id:t.id,project:t.projectKey,created_at:t.createdAt,status:t.state,owner_action_required:milestones.requiresOwnerReview(t)||admission.blocked(t)||workflowRequiresReview(t,summaryFor),...admission.view(t),
   background:!!t.background,deadline_at:t.deadlineAt||null,report_path:t.reportPath||null,
   parent_task:t.resumeOf||null,milestone_summary:milestones.summary(t),...(t.workflow?{workflow_summary:summaryFor(t)}:{}),
   ...(dashboard?{...deliveryStatus(t),archived:!!t.dashboardArchivedAt,can_archive:dashboard.canArchive!==false&&canArchive(t,projects?taskSessions.get(t):null,summaryFor,sessionSettled),attention:dashboardAttention(t,summaryFor),
     goal_preview:typeof t.goal==='string'?t.goal.trim().replace(/\s+/g,' ').slice(0,140):null}:{}),
   ...(projects?{project_label:dashboardLabel(t,labels),one_off:t.oneTimeFolder===true,folder_id:folderFor.get(t)||null}:{})}));
 return {tasks:entries,total:visible.length,...(dashboard?{summary:dashboardCounts(tasks.filter(t=>!t.dashboardArchivedAt),summaryFor)}:{}),
  ...(projects?{folders:[...folders.values()].sort((a,b)=>a.label.localeCompare(b.label)||a.directory.localeCompare(b.directory))}:{})};
}
function dashboardCounts(tasks,summaryFor){
 const counts={started:0,in_progress:0,queued:0,needs_attention:0,completed:0,failed:0};
 for(const task of tasks){
  if(task.startedAt)counts.started++;
  if(task.state==='failed')counts.failed++;
  else if(['needs_attention','needs_review','blocked'].includes(task.state)||dashboardAttention(task,summaryFor)||milestones.requiresOwnerReview(task)||admission.blocked(task))counts.needs_attention++;
  else if(task.state==='queued')counts.queued++;
  else if(ACTIVE.has(task.state))counts.in_progress++;
  else if(['completed','reported'].includes(task.state))counts.completed++;
 }
 return counts;
}
function deliveryStatus(task){
 return task.state==='awaiting_report'&&task.ceoStatus==='waiting_for_response'&&!task.cancelRequestedAt?
  {waiting_for_response:true}:{};
}
function workflowSummary(task){return task.workflow?require('./workflow-status.cjs').view(task,{summary:true}):null;}
function workflowRequiresReview(task,summaryFor=workflowSummary){return summaryFor(task)?.requires_owner_review===true;}
function dashboardAttention(task,summaryFor=workflowSummary) {
 if(task.state==='awaiting_owner_approval')return {kind:'owner_review',roles:[]};
 if(task.state==='cancelled'&&task.workflow&&summaryFor(task)?.cleanup_pending)return {kind:'owner_review',roles:[]};
 if(!ACTIVE.has(task.state)||task.cancelRequestedAt)return null;
 const roles = [...new Set([
  ...(task.ceoStatus==='blocked'?['ceo']:[]),
  ...Object.entries(task.delegations||{}).filter(([role,state])=>/^[a-z][a-z0-9_-]{0,23}$/.test(role)&&state==='blocked').map(([role])=>role)
 ])].sort((a,b)=>(a==='ceo'?-1:b==='ceo'?1:a.localeCompare(b)));
 return roles.length?{kind:'terminal_input',roles:roles.slice(0,32)}:admission.blocked(task)||workflowRequiresReview(task,summaryFor)?{kind:'owner_review',roles:[]}:null;
}
// Pure recorded session checks can be reused within a synchronous owner review.
// Live runner observations remain fresh at each archive decision.
function recordedSessionSettled(session){
 return Array.isArray(session.tasks)&&session.tasks.every(t=>!ACTIVE.has(t.state)&&!milestones.requiresOwnerReview(t)&&t.lifecycleRequest==null)&&
  [session.ceo,...Object.values(session.workers||{})].every(r=>!r||r.phase==='exited');
}
function createRecordedSessionReview(){
 const settled=new WeakMap();
 return session=>{
  if(!settled.has(session))settled.set(session,recordedSessionSettled(session));
  return settled.get(session);
 };
}
function canArchive(task,session=null,summaryFor=workflowSummary,sessionSettled=recordedSessionSettled){
 // A terminal task can retain a native attempt or invalid workflow proof.
 // Hiding its record must not make unresolved work disappear from history.
 if(task.workflow){const workflow=summaryFor(task);if(!workflow||workflow.cleanup_pending||workflow.graph_status==='unverified'||workflow.status==='awaiting_final_verification')return false;}
 if(task.lifecycleRequest!=null||milestones.requiresOwnerReview(task))return false;
 if(['completed','failed','cancelled','reported'].includes(task.state))return true;
 // A closed historical task can be hidden without accepting its report or
 // deleting its evidence. Never hide outstanding approval or live work.
 return ['needs_review','needs_attention','incomplete'].includes(task.state)&&!!task.settledAt&&!!(task.reportPath||task.error)&&
  session?.status==='closed'&&!!session.endRequestedAt&&reservation.idle(reservation.inspect(session,c.runnerActive))&&
  sessionSettled(session);
}
function dashboardArchive(callerId,taskId,archived,state){
 const {task}=locateForCaller(callerId,taskId,state);
 if(archived&&!canArchive(task))return null;
 if(archived)task.dashboardArchivedAt??=c.ISO();
 else delete task.dashboardArchivedAt;
 return {task_id:task.id,archived};
}
// The local owner dashboard can hide settled task records across projects
// without granting a project-scoped client additional mutation rights.
function ownerArchivePlan(state,owner,{ids,all=false}={}){
 // Read-only request-local index. Never reuse an owner/task decision across
 // snapshots or let a stored index choose between duplicate owner records.
 const allTasks=[],byId=new Map(),sessionSettled=createRecordedSessionReview();
 for(const [key,session] of Object.entries(state.sessions||{}))for(const task of session.tasks||[]){
  if(task.ownerId!==owner)continue;
  const entry={key,session,task};allTasks.push(entry);
  byId.set(task.id,byId.has(task.id)?null:entry);
 }
 const lookup=id=>{
  if(typeof id!=='string'||!/^[a-f0-9]{10}$/.test(id))throw Error('Invalid task ID');
  const entry=byId.get(id),index=state.taskIndex?.[id];
  if(!entry||index&&(index.ownerId!=null&&index.ownerId!==owner||state.sessions[index.sessionId]&&entry.key!==index.sessionId))
   throw Error('Task not found or ambiguous for this authorized local owner');
  return entry;
 };
 let candidates;
 if(all===true&&ids===undefined)candidates=allTasks.filter(({task})=>!task.dashboardArchivedAt).map(({task})=>lookup(task.id));
 else{
  if(all!==false||!Array.isArray(ids)||ids.length<1||ids.length>100||new Set(ids).size!==ids.length||ids.some(id=>!/^[a-f0-9]{10}$/.test(id)))throw Error('Choose current task records.');
  candidates=ids.map(lookup);
 }
 const entries=candidates.filter(({task,session})=>!task.dashboardArchivedAt&&canArchive(task,session,undefined,sessionSettled))
  .map(({task})=>task).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,100);
 const records=entries.map(t=>({id:t.id,project:t.projectKey,state:t.state}));
 const proof=createHash('sha256').update(JSON.stringify(entries.map(t=>[t.id,t.ownerId,t.projectKey,t.state,t.createdAt,t.reportPath||null,t.dashboardArchivedAt||null]))).digest('hex');
 return {records,proof,blocked:candidates.length-records.length};
}
function ownerArchiveApply(state,owner,plan){
 const fresh=ownerArchivePlan(state,owner,{ids:plan.records.map(t=>t.id)});
 if(fresh.proof!==plan.proof)throw Error('Tasks changed; review them again.');
 for(const {id} of fresh.records)locate(id,owner,state).task.dashboardArchivedAt=c.ISO();
 return {archived:fresh.records.length};
}
function ownerRestore(state,owner,id){
 const {task}=locate(id,owner,state);
 if(!task.dashboardArchivedAt)throw Error('Task is not archived.');
 delete task.dashboardArchivedAt;
 return {task_id:id,archived:false};
}
function dashboardLabel(task,labels){
 const label=task.oneTimeFolder===true?(task.folderLabel||path.basename(task.checkoutIdentity?.path||task.projectIdentity?.path||task.worktreePath||'')||'Folder').replace(/^Current folder: /i,'').replace(/\s*\(\s*one\s*-\s*off\s*\)\s*$/i,''):labels?.get(task.projectKey)||task.projectKey;
 return String(label||'Unknown project').slice(0,120);
}
// Called only by the private owner-token HTTP routes, never an enrolled MCP tool.
function dashboardOwnerRead(callerId,taskId,state,{overview=false,reportOnly=false}={}){
 const owner=assertCaller(callerId,state);
 if(owner!==c.localOwnerId())throw new Error('Local dashboard owner does not match task history');
 const caller=state.sessions[callerId],entry=locate(taskId,owner,state);
 const inProject=!overview&&entry.task.projectKey===caller.projectKey&&
  require('../project-identity-comparison.cjs').equal(entry.task.projectIdentity,caller.projectIdentity);
 return ownerTaskView(entry,c.config().projects,inProject,reportOnly);
}
function dashboardLocalRead(taskId,state,projects,reportOnly=false){
 return ownerTaskView(locate(taskId,c.localOwnerId(),state),projects,false,reportOnly);
}
function ownerTaskView({session,task},projects,inProject,reportOnly){
 const labels=new Map(projects.map(p=>[p.key,p.label||p.key]));
 const view=statusView(session,task),summaryFor=()=>view.workflow,dashboard={project_label:dashboardLabel(task,labels),one_off:task.oneTimeFolder===true,
  working_directory:task.checkoutIdentity?.path||task.worktreePath||task.projectIdentity?.path||null,
  ceo_dispatched:!!task.ceoDispatched,ceo_status:['idle','done','working','blocked','starting','unknown','waiting_for_response'].includes(task.ceoStatus)?task.ceoStatus:null,ceo_runtime:task.harnessPlan?.ceo||null,
  folder_edit:task.oneTimeFolder===true&&(task.plainFolderEdit===true||task.directoryWork===true),
  in_project:inProject,archived:!!task.dashboardArchivedAt,can_archive:canArchive(task,session,summaryFor),
  attention:dashboardAttention(task,summaryFor),goal:typeof task.goal==='string'?task.goal.slice(0,4000):null};
 if(!reportOnly)return {view:{...view,dashboard},inProject};
 const content=require('./report-files.cjs').readFinal(task,session);
 return {...view,report_excerpt:content.slice(-16000),report_available:!!content};
}
function dashboardDetails(callerId,taskId,state){
 const {task}=locateForCaller(callerId,taskId,state),workflow=workflowSummary(task),summaryFor=()=>workflow;
 return {archived:!!task.dashboardArchivedAt,can_archive:canArchive(task,null,summaryFor),attention:dashboardAttention(task,summaryFor),
  goal:typeof task.goal==='string'?task.goal.slice(0,4000):null};
}
function statusView(session,task){
 const view=milestones.view(task),workflow=task.workflow?require('./workflow-status.cjs').view(task):null;
 return {...deliveryStatus(task),task_id:task.id,session_status:session.status,project:task.projectKey,state:task.state,owner_action_required:milestones.requiresOwnerReview(task)||admission.blocked(task)||workflow?.requires_owner_review===true,...admission.view(task),
  background:!!task.background,created_at:task.createdAt,deadline_at:task.deadlineAt||null,
  cancel_requested:!!task.cancelRequestedAt,report_path:task.reportPath||null,reason:task.error||null,milestones:view,...(task.workflow?{workflow}:{}),monitoring:require('../monitoring/monitoring.cjs').snapshot(task,{milestones:view}),...(scope.dynamic(task)?{resources:resources.view(task)}:{})};
}
function status(callerId,taskId){
 const {session,task}=locateForCaller(callerId,taskId);return statusView(session,task);
}
async function monitor(callerId,taskId,options={},binding=null,acceptedReceipt=null){
 for(const key of ['include_live','include_process_metrics'])if(options[key]!==undefined&&typeof options[key]!=='boolean')throw new Error(key+' must be boolean');
 if(options.include_process_metrics===true&&options.include_live!==true)throw new Error('include_process_metrics requires include_live=true');
 const auth=()=>{
  const state=c.readState();
  if(clients.reserved(callerId))clients.assertBinding(state.sessions[callerId],binding,state);
  return {state,...locateForRead(callerId,taskId,state,binding?null:acceptedReceipt)};
 };
 const first=auth(),M=require('../monitoring/monitoring.cjs');
 // A retired team only has persisted task evidence. Do not inspect any
 // current roster on the retired team's behalf, even when live was requested.
 if(!options.include_live||first.teamRetired)return statusView(first.session,first.task);
 const key=M.identityKey(first.session,first.task);
 const live=await M.observe(first.session,first.task,{processMetrics:options.include_process_metrics===true});
 const fresh=auth(); // Expiry, revocation, project and owner checks repeated.
 const result=statusView(fresh.session,fresh.task);
 if(fresh.teamRetired)return result;
 result.monitoring.live=key===M.identityKey(fresh.session,fresh.task)?live:{status:'state_changed',observed_at:c.ISO(),agents:[],note:'Task or agent identity changed during observation; request a fresh status if needed.'};
 result.monitoring.global_specialist_capacity=require('./task-reservations.cjs').capacityView(fresh.state,require('../config/specialist-capacity.cjs').configuredLimit(c.config()));
 return result;
}
function report(callerId,taskId,acceptedReceipt=null){
 const {session,task}=locateForRead(callerId,taskId,c.readState(),acceptedReceipt);
 const content=require('./report-files.cjs').readFinal(task,session);
 return {...statusView(session,task),report_excerpt:content.slice(-16000),
  report_available:!!content,notice:'Saved reports can outlive their agents. Verify claimed test results before merging.'};
}
async function cancel(callerId,taskId,clientBinding=null){
 const state=c.readState();
 if(clients.reserved(callerId))clients.assertBinding(state.sessions[callerId],clientBinding,state);
 const {task}=locateForCaller(callerId,taskId,state,true);
 if(!ACTIVE.has(task.state))return {task_id:taskId,state:task.state,owner_action_required:milestones.requiresOwnerReview(task)||admission.blocked(task)||workflowRequiresReview(task),...admission.view(task),already_settled:true};
 await c.withState(st=>{
  if(clients.reserved(callerId))clients.assertBinding(st.sessions[callerId],clientBinding,st);
  const {task:current}=locateForCaller(callerId,taskId,st,true);
  if(!ACTIVE.has(current.state))return;
  current.cancelRequestedAt=c.ISO();
  if(current.state==='queued'){current.state='cancelled';current.error='Cancelled by owner before startup';current.settledAt=c.ISO();}
 });
 return {task_id:taskId,state:'cancel_requested',notice:'No new delegations allowed. Active agents require verified safe completion/cleanup; no force-stop.'};
}
async function resume(callerId,taskId){
 if(clients.reserved(callerId))throw new Error('Cross-conversation resume requires the owner Codex workflow; submit a fresh explicit scoped task instead');
 const {session,task}=locateForCaller(callerId,taskId);
 if(Object.hasOwn(task,'workflow'))throw new Error('Reviewed workflow recovery requires its exact saved plan; legacy resubmission is unavailable.');
 if(task.checkoutMode==='plain_folder')throw new Error('Inspect partial files before retrying a plain-folder task; it cannot be resumed automatically.');
 if(!['incomplete','needs_attention','failed'].includes(task.state))throw new Error('Only interrupted, failed or attention-required tasks can be resumed');
 if(!reservation.idle(reservation.inspect(session,c.runnerActive)))throw new Error('Old task runner still active or unverified; inspect before resuming');
 if([session.ceo,...Object.values(session.workers||{})].filter(Boolean).some(r=>r.phase!=='exited'))
  throw new Error('Old task agents have not verified exit; inspect before resuming in a new conversation');
 const checkout=require('./task-workspace.cjs').resolve(task);
 const checkpoint=task.allowFileEdits?await require('./git-checkpoint.cjs').inspect(checkout.path):null;
 const manager=require('../manager.cjs');
 const prefix='Continue interrupted Herdr task '+task.id+'. Inspect current checkout and saved report before doing any new work. Do not blindly replay completed steps. Original objective: ';
 const created=await manager.requestTask({session_id:callerId,project_key:task.projectKey,
  goal:(prefix+task.goal).slice(0,12000),allow_file_edits:!!task.allowFileEdits,
  task_workspace:{path:checkout.path,...(task.allowFileEdits?{baseline:task.gitCheckpoint.head}:{})},
  specialists:task.preferredRoles||[],...(Object.hasOwn(task,'taskScope')?{task_scope:task.taskScope}:{})},null,task);
 await c.withState(st=>{
  const current=st.sessions[callerId]?.tasks.find(t=>t.id===created.task_id);
  if(current){current.resumeOf=taskId;if(checkpoint)current.resumeCheckout=checkpoint;}
 });
 return {...created,resumes_task:taskId,notice:'New scoped task created after verified old-agent exit; existing changes and reports must be inspected before continuing.'};
}
module.exports={ownerArchivePlan,ownerArchiveApply,ownerRestore,dashboardLocalList,dashboardLocalRead,dashboardArchive,dashboardDetails,dashboardOwnerRead,assertCaller,locate,list,status,monitor,report,cancel,resume};
