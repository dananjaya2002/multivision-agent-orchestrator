#!/usr/bin/env node
'use strict';
const {SUBMIT_TOOL,canonicalTool}=require('./config/owner-mcp.cjs');
// Dependency-free MCP STDIO JSON-RPC server. One JSON object per line; stdout is protocol only.
const readline=require('node:readline');
const m=require('./manager.cjs');
const c=require('./common.cjs');
const history=require('./tasks/task-history.cjs');
const clients=require('./client-auth.cjs');
// Opt-in local profile, bound once per stdio process. Remove the credential
// path from inherited environment before any runner or command is spawned.
const credentialFile=process.env.HSO_CLIENT_CREDENTIAL_FILE;
delete process.env.HSO_CLIENT_CREDENTIAL_FILE;
let binding=null,profile=null;
if(credentialFile!==undefined){
 try{if(process.env.HERDR_ENV==='1')throw Error();binding=clients.readCredential(credentialFile);profile=clients.authenticate(binding);}
 catch{console.error('Local MCP client authentication failed; inspect the owner enrollment');process.exit(1);}
}
const baseTools=[
 {name:'multivision_work_here',title:'Work in the current directory',description:'Default for explicit MultiVision implementation in an empty or existing current directory (non-Git or an existing clean local Git root), including multi-file edits and creation. Send ONLY session_id, session_token, goal, and optional required_roles and team_id, or solo_agent_id alone. For an explicitly requested read-only inspection, pass read_only:true with the selected delegating team; no edits, tests or solo route. Omit read_only for ordinary delivery. Set verification to none or required only when the owner explicitly excludes or requires independent verification; omit for existing optional behavior. Resolve named targets with multivision_list_teams. Use exact returned IDs. Reject ambiguous or missing names. Pass team_id and required_roles with member IDs for explicit members. Never substitute the default for an unavailable selection. Never send project_key, path, task_scope, or task_workspace; the directory is already bound to SessionStart. Ask once through native owner elicitation to work in this directory, for the current task. Existing and new files are allowed under the assigned native agent capability; normal tool and sandbox approvals still apply. No file list, Git initialization, or separate approval of the implementation stages. The goal field contains only the project deliverable, not instructions addressed to the submitting conversation (call MultiVision or await approval). Include required_roles for every specialist explicitly requested by the owner. Use configured role identifiers; unambiguous case, space, dash and underscore variants are also recognized. Do not resubmit on a blocked or unsupported runtime.',annotations:{readOnlyHint:false,idempotentHint:false,destructiveHint:true,openWorldHint:false},inputSchema:{type:'object',additionalProperties:false,required:['session_id','session_token','goal'],properties:{session_id:{type:'string'},session_token:{type:'string'},goal:{type:'string'},required_roles:{type:'array',maxItems:24,uniqueItems:true,items:{type:'string'}},team_id:{type:'string',pattern:'^[a-f0-9]{16}$'},solo_agent_id:{type:'string',pattern:'^[a-f0-9]{16}$'},read_only:{type:'boolean',const:true,description:'Explicit owner-requested read-only inspection; no file edits or test execution.'},verification:{type:'string',enum:['none','required'],description:'Explicit owner instruction to exclude or require independent verification for delivery. Omit for existing optional behavior.'}}}},
 {name:'multivision_workflow_here',title:'Review and run a coordinated workflow',description:'Use only when the owner explicitly requests a reviewed multi-step workflow in the current local Codex directory. Propose a bounded dependency graph with actual goals, read/edit/test capabilities, exact step IDs and optional exact specialist agent IDs from multivision_list_teams. The graph and directory are shown to the owner for native approval before admission. The initial workflow supports a serial Codex coordinator, Codex specialists and at most one explicitly pinned reviewed OpenCode edit in a non-Git folder, with one independent Codex test step. In a mixed plan pin every edit to an exact agent. Use optional verification:none or verification:required only when explicitly requested by the owner. No solo or unsupported runtime substitution. No arbitrary command, file path, model, or permission fields. Use stable IDs; test steps follow every edit. Do not resubmit a declined, pending or already accepted task.',annotations:{readOnlyHint:false,idempotentHint:false,destructiveHint:true,openWorldHint:false},inputSchema:{type:'object',additionalProperties:false,required:['session_id','session_token','goal','workflow_plan'],properties:{session_id:{type:'string'},session_token:{type:'string'},goal:{type:'string'},required_roles:{type:'array',maxItems:24,uniqueItems:true,items:{type:'string'}},team_id:{type:'string',pattern:'^[a-f0-9]{16}$'},verification:{type:'string',enum:['none','required']},workflow_plan:{type:'object',additionalProperties:false,required:['schema','steps'],properties:{schema:{type:'integer',enum:[1]},steps:{type:'array',minItems:1,maxItems:24,items:{type:'object',additionalProperties:false,required:['id','goal','capability','dependsOn'],properties:{id:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}$'},goal:{type:'string',minLength:8,maxLength:1000},capability:{type:'string',enum:['read','edit','test']},dependsOn:{type:'array',maxItems:23,uniqueItems:true,items:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}$'}},agentId:{type:'string',pattern:'^[a-f0-9]{16}$'}}}}}}}}},
 {name:'multivision_list_teams',title:'List saved teams',description:'List solo agents, saved teams and members for the authenticated owner. Does not launch agents or authorize work.',annotations:{readOnlyHint:true},inputSchema:{type:'object',additionalProperties:false,required:['session_id','session_token'],properties:{session_id:{type:'string'},session_token:{type:'string'}}}},
 {"name":"multivision_edit_here","title":"Edit existing files in this folder","description":"Legacy exact-file workflow: use only if the owner explicitly requests this narrow edit operation. For ordinary current-folder changes, use multivision_work_here instead. Do not initialize Git or ask the owner for a SHA or worktree. Request edits for the current folder using the goal; do not ask for file names or substitute ordinary chat approval. MultiVision shows a native owner approval scoped to this folder and this task. No new files, shell, tests, or backups.","annotations":{"readOnlyHint":false,"idempotentHint":false,"destructiveHint":true,"openWorldHint":false},"inputSchema":{"type":"object","additionalProperties":false,"required":["session_id","session_token","goal"],"properties":{"session_id":{"type":"string"},"session_token":{"type":"string"},"goal":{"type":"string"},"existing_files":{"type":"array","minItems":1,"maxItems":8,"uniqueItems":true,"items":{"type":"string"}}}}},
 {name:'multivision_create_here',title:'Create files in this folder',description:'Legacy exact-file creation workflow: use only if the owner explicitly requests this narrow operation. For ordinary current-folder creation or editing use multivision_work_here instead, including empty directories. The first use asks the owner to trust the exact current folder for new-file creation. Use saved trust only for a new explicit user task; do not ask the owner to name an agent or repeat folder approval. No installs or tests. No changes if the owner declines.',annotations:{readOnlyHint:false,idempotentHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:'object',additionalProperties:false,required:['session_id','session_token','goal','new_files'],properties:{session_id:{type:'string'},session_token:{type:'string'},goal:{type:'string'},new_files:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string'}}}}},
 {name:'multivision_forget_folder',title:'Forget this folder',description:'On explicit owner request, revoke saved MultiVision trust for this chat’s current folder. Does not edit files, cancel a task or remove history.',annotations:{readOnlyHint:false,idempotentHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:'object',additionalProperties:false,required:['session_id','session_token'],properties:{session_id:{type:'string'},session_token:{type:'string'}}}},
 {name:'multivision_review_current_checkout',title:'Review current checkout',description:'Preview the folder this Codex chat opened in and find its Git baseline. Read-only. For an explicit MultiVision edit request, show the returned folder and branch and ask for owner approval; only then pass the returned task_workspace to multivision without asking the owner to copy a path or SHA. Default to the current folder. Only propose creating a worktree when requested. For a repository without commits follow the named-file instructions. Does not create a worktree, grant access or submit a task.',inputSchema:{type:'object',required:['session_id','session_token'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},edit_in_place:{type:'boolean',const:true},new_files:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string'},description:'For an empty non-Git folder, the exact new root files for owner review.'}}}},
 {name:'herdr_tasks_list',description:'Find persisted task history for this authenticated local owner, including tasks from older Codex conversations. Does not start agents.',inputSchema:{type:'object',required:['session_id','session_token'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},project_key:{type:'string'},status:{type:'string'},limit:{type:'integer',minimum:1,maximum:100}}}},
 {name:'herdr_task_status',description:'Check task progress, timings, milestones and blockers, including the exact task accepted on this still-connected owner conversation after its team closes. Set include_live=true for one owned roster observation; optionally include_process_metrics=true for a bounded foreground memory sample. No agents launched or background polling.',inputSchema:{type:'object',required:['session_id','session_token','task_id'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},task_id:{type:'string'},include_live:{type:'boolean',description:'Optional one-time live observation for an active task; defaults false.'},include_process_metrics:{type:'boolean',description:'Optional verified native foreground process memory; requires include_live=true. Unknown when unsupported.'}}}},
 {name:'herdr_task_report',description:'Read a report from persistent history, including the exact task accepted on this still-connected owner conversation after its team closes.',inputSchema:{type:'object',required:['session_id','session_token','task_id'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},task_id:{type:'string'}}}},
 {name:'herdr_task_cancel',description:'Explicitly request cancellation of a background task. Never force-stops running agents.',inputSchema:{type:'object',required:['session_id','session_token','task_id'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},task_id:{type:'string'}}}},
 {name:'herdr_task_resume',description:'Create a new task after verifying previous worker exit; inspect old report and checkout before continuing.',inputSchema:{type:'object',required:['session_id','session_token','task_id'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},task_id:{type:'string'}}}},
 {name:'herdr_orchestration_resume',description:'Resume an existing task with unfinished delegation or a verified blocked unstarted admission in the authorized checkout. Requires owner authorization; never answers dialogs or creates a new worktree.',inputSchema:{type:'object',required:['session_id','session_token','task_id'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},task_id:{type:'string'}}}},
 {name:'herdr_orchestration_wait',description:'Wait up to 20 seconds for a task report. Keep calling while wait_again is true, keeping the owner turn active, then report evidence or blockers without another user prompt. Does not launch agents.',inputSchema:{type:'object',required:['session_id','session_token','task_id'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},task_id:{type:'string'},timeout_ms:{type:'integer',minimum:0,maximum:25000}}}},
 {name:SUBMIT_TOOL,title:'MultiVision',description:'Submit a task to MultiVision. ONLY on the user\'s explicit request to use agent orchestration. Starts a persistent background task on an allowlisted project. Set allow_file_edits=true only for an explicit owner request to change files. Normal Codex command approvals remain active.',inputSchema:{type:'object',additionalProperties:false,required:['session_id','session_token','project_key','goal'],properties:{session_id:{type:'string',description:'Exact Codex session ID injected by the SessionStart hook'},session_token:{type:'string',description:'Private capability from SessionStart for THIS conversation; never show to another chat'},project_key:{type:'string',description:'Allowlisted project key, for example demo'},goal:{type:'string',description:'A bounded objective with acceptance criteria and safety limits'},specialists:{type:'array',items:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,23}$'},maxItems:require('./config/specialist-capacity.cjs').MAX_SPECIALISTS,description:'Up to eight specialist preferences; not a launch list for scoped tasks. The coordinator requests configured specialists as needed, within the live capacity limit.'},allow_file_edits:{type:'boolean',description:'True only for explicitly authorized source changes or new QA test files; otherwise false.'},task_workspace:{type:'object',additionalProperties:false,required:['path'],description:'Explicit owner approval of the existing checkout. Use the unchanged result from review for an existing linked worktree or explicit in-place approval.',properties:{path:{type:'string'},baseline:{type:'string'},edit_in_place:{type:'boolean',const:true,description:'Only for an explicitly approved direct edit of the active registered project in a local Codex chat.'},plain_folder:{type:'boolean',const:true},folder_fingerprint:{type:'string'},new_files:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string'}},create_branch:{type:'string',description:'Supply only for explicit owner approval to create this exact new branch and worktree at the approved path and baseline.'}}},task_scope:{type:'object',additionalProperties:false,required:['implementation','testing'],description:'Owner-authorized work stages. Omission retains the legacy workflow. For scoped tasks, set false for explicitly excluded or clearly unauthorized stages, never infer write permission.',properties:{implementation:{type:'boolean'},testing:{type:'boolean'},required_roles:{type:'array',maxItems:24,uniqueItems:true,items:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,23}$'}},excluded_roles:{type:'array',maxItems:24,uniqueItems:true,items:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,23}$'}},opencode_read:{type:'object',additionalProperties:false,required:['role','path'],properties:{role:{type:'string'},path:{type:'string'},version:{type:'string',enum:['2.5.0'],description:'Explicit Windows OpenCode 2.5 one-file local read pilot; omit for the existing v1 path.'}}},opencode_edit:{type:'object',additionalProperties:false,required:['role','version','model'],oneOf:[{required:['path']},{required:['paths']}],properties:{role:{type:'string',enum:['engineer']},path:{type:'string'},paths:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string',maxLength:240},description:'Exact owner-approved existing tracked files, relative to the linked worktree.'},version:{type:'string',enum:['2.5.0']},model:{type:'string'}}},qa_test_paths:{type:'array',maxItems:32,uniqueItems:true,items:{type:'string'},description:'Explicitly owner-authorized NEW files under tests/ only. Requires allow_file_edits=true. Existing files are protected.'}}}}}},
 {name:'herdr_orchestration_status',description:'See current session tasks, active agents, blockers, and report paths. No new agents launched.',inputSchema:{type:'object',required:['session_id','session_token'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'}}}},
 {name:'herdr_orchestration_report',description:'Read the preserved report for one task, including any limitations. Never claim completed work solely because the agent is idle.',inputSchema:{type:'object',required:['session_id','session_token','task_id'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},task_id:{type:'string'}}}},
 {name:'herdr_orchestration_release_worker',description:'Ask the cleanup sweeper to release one idle worker in this conversation, freeing a specialist slot; will never force-stop working or blocked agents.',inputSchema:{type:'object',required:['session_id','session_token','role'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'},role:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,23}$'}}}},
 {name:'herdr_orchestration_end',description:'Explicitly end only THIS conversation\'s managed team after pending work has settled. SessionEnd hook also calls cleanup automatically.',inputSchema:{type:'object',required:['session_id','session_token'],additionalProperties:false,properties:{session_id:{type:'string'},session_token:{type:'string'}}}}
];
// Existing Codex clients retain the exact schema and injected capability flow.
// Bound clients have no session ID/token inputs and cannot change identity.
const tools=binding?baseTools.filter(t=>clients.permittedTool(profile,t.name)).map(t=>{
 const {session_id,session_token,...properties}=t.inputSchema.properties;
 const required=t.inputSchema.required.filter(k=>!['session_id','session_token'].includes(k));
 if(t.name===SUBMIT_TOOL)required.push('task_scope','allow_file_edits');
 return {...t,description:t.name==='herdr_tasks_list'?'Find persisted reports for the enrolled project, including earlier authorized conversations. Does not launch agents.':t.name==='herdr_orchestration_end'?'End this enrolled client team after pending work settles. Does not revoke the client credential.':t.description,inputSchema:{...t.inputSchema,required,properties}};
}):baseTools;
function send(message){process.stdout.write(JSON.stringify(message)+'\n');}
function success(id,result){if(id!==undefined&&id!==null)send({jsonrpc:'2.0',id,result});}
function failure(id,message,code=-32603){if(id!==undefined&&id!==null)send({jsonrpc:'2.0',id,error:{code,message:String(message)}});}

const pendingApprovals=new Map();
const approvingSessions=new Set();
let canAskOwner=false,channelClosed=false;
// An in-memory, exact submission receipt belongs to this still-open transport.
// It is not a credential, cannot be provided by the caller, and is never saved.
const acceptedTasks=new Map();
const submissionTools=new Set([SUBMIT_TOOL,'multivision_work_here','multivision_workflow_here','multivision_create_here','multivision_edit_here']);
function submissionEpoch(name,args){
 if(binding||channelClosed||!submissionTools.has(name))return null;
 const session=c.readState().sessions[args.session_id];
 if(session?.id!==args.session_id||session.ownerId!==c.localOwnerId()||
  !session.lastHookAt||session.parentEndedAt||session.endRequestedAt||!['dormant','active'].includes(session.status))return null;
 return {sessionId:session.id,ownerId:session.ownerId,hookAt:session.lastHookAt};
}
function recordAccepted(epoch,result){
 if(!epoch||channelClosed||!result||!/^[a-f0-9]{10}$/.test(result.task_id||'')||result.state!=='queued')return;
 const session=c.readState().sessions[epoch.sessionId];
 if(session?.ownerId!==epoch.ownerId||session.lastHookAt!==epoch.hookAt||session.parentEndedAt||
  !session.tasks?.some(t=>t.id===result.task_id&&t.ownerId===epoch.ownerId))return;
 const receipt={...epoch,taskId:result.task_id};
 acceptedTasks.set(receipt.sessionId+':'+receipt.taskId,receipt);
 // Avoid unbounded retained history in an unusually long-lived connection.
 if(acceptedTasks.size>100)acceptedTasks.delete(acceptedTasks.keys().next().value);
}
function acceptedReceipt(args){
 return binding||channelClosed?null:acceptedTasks.get(args.session_id+':'+args.task_id)||null;
}
function askOwner(message,callerId){
 if(!canAskOwner||channelClosed)throw new Error('This client cannot show an in-chat approval. Nothing was submitted.');
 const id='mv-approval-'+require('node:crypto').randomBytes(12).toString('hex');
 return new Promise((resolve,reject)=>{
  const finish=answer=>{const item=pendingApprovals.get(id);if(!item)return;clearTimeout(item.timer);pendingApprovals.delete(id);if(answer instanceof Error)reject(answer);else resolve(answer);};
  const timer=setTimeout(()=>finish(new Error('Directory approval timed out. Nothing was submitted. Start a fresh request.')),90000);
  pendingApprovals.set(id,{callerId,finish,timer});
  send({jsonrpc:'2.0',id,method:'elicitation/create',params:{mode:'form',message,
   requestedSchema:{type:'object',properties:{},additionalProperties:false}}});
 });
}

async function dispatch(name,args,callerId){
 if(binding){
  const tool=tools.find(t=>t.name===name);
  if(!tool||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k))||tool.inputSchema.required.some(k=>!Object.hasOwn(args,k)))throw new Error('Invalid local MCP tool arguments; use the bound client schema');
  for(const [key,value] of Object.entries(args)){
   const type=tool.inputSchema.properties[key].type;
   if(type==='string'&&typeof value!=='string'||type==='boolean'&&typeof value!=='boolean'||type==='integer'&&!Number.isInteger(value)||type==='array'&&!Array.isArray(value)||type==='object'&&(!value||typeof value!=='object'||Array.isArray(value)))throw new Error('Invalid local MCP tool argument type');
  }
  args=clients.authorize(binding,name,args);
 }else c.verifyCapability(args.session_id,args.session_token);
 let epoch=null;
 try{epoch=submissionEpoch(name,args);}catch{/* The operation still performs its own authorization. */}
 const accepted=result=>{try{recordAccepted(epoch,result);}catch{/* Never turn an accepted task into a submission error. */}return result;};
 switch(name){
  case 'herdr_tasks_list':return history.list(args.session_id,{project_key:args.project_key,status:args.status,limit:args.limit});
  case 'herdr_task_status':return history.monitor(args.session_id,args.task_id,{include_live:args.include_live,include_process_metrics:args.include_process_metrics},binding,acceptedReceipt(args));
  case 'herdr_task_report':return history.report(args.session_id,args.task_id,acceptedReceipt(args));
  case 'herdr_task_cancel':return history.cancel(args.session_id,args.task_id,binding);
  case 'herdr_task_resume':return history.resume(args.session_id,args.task_id);
  case 'multivision_review_current_checkout':
   if(Object.keys(args).some(key=>!['session_id','session_token','edit_in_place','new_files'].includes(key))||args.edit_in_place!==undefined&&args.edit_in_place!==true)throw new Error('Review uses only the current Codex checkout, not a supplied path.');
   return require('./tasks/task-workspace.cjs').previewCurrentCheckout(args.session_id,args.edit_in_place,args.new_files);
  case 'multivision_forget_folder':
   if(binding||Object.keys(args).some(key=>!['session_id','session_token'].includes(key)))
    throw new Error('Forget trust uses only the current local Codex folder.');
   if(approvingSessions.has(args.session_id))throw new Error('Wait until the pending folder prompt is dismissed.');
   return require('./tasks/current-folder-task.cjs').forget(args.session_id);
  case 'multivision_list_teams':{
   if(binding||Object.keys(args).some(key=>!['session_id','session_token'].includes(key)))throw Error('Use the active local owner conversation.');
   const state=c.readState(),session=state.sessions[args.session_id];
   if(!session||session.ownerId!==c.localOwnerId()||session.parentEndedAt||session.endRequestedAt)throw Error('Use the active local owner conversation.');
   const catalog=require('./config/team-catalog.cjs'),cfg=c.config(),snapshot=catalog.snapshot(state,session.ownerId),agents=catalog.combined(snapshot,cfg),here=require('./tasks/directory-team-policy.cjs');
   const configured=catalog.rosterAgents(cfg);
   const solo_agents=configured.filter(a=>a.soloEnabled).map(a=>{
    const reason=here.soloReason(cfg,cfg.agents.find(row=>row.role===a.legacyRole));
    return {id:a.id,name:a.name,model:a.model,runtime:a.runtime,capabilities:a.requiredCapabilities,supported_directory_route:!reason,reason};
   });
   return {solo_agents,default_members:configured.filter(a=>!a.directoryOnly).map(a=>({id:a.id,name:a.name,capabilities:a.requiredCapabilities})),default_team_id:catalog.DEFAULT_TEAM_ID,default_team_enabled:snapshot.defaultTeamEnabled,teams:snapshot.teams.map(team=>{const {directoryReady:ready,readOnlyReady:readReady}=here.directoryReadiness(state,session.ownerId,cfg,team.id);return {id:team.id,name:team.name,mode:team.mode,coordinator_id:team.coordinator,supported_directory_route:ready,supported_read_only_route:readReady,members:team.agents.map(id=>{const a=agents.find(m=>m.id===id);return {id,name:a?.name||'Unavailable',capabilities:id===team.coordinator?['delegate']:a?.requiredCapabilities||[]};})};})};
  }
  case 'multivision_workflow_here':
  case 'multivision_work_here':{
   const structured=name==='multivision_workflow_here',allowed=['session_id','session_token','goal','required_roles','team_id',structured?'workflow_plan':'solo_agent_id','verification',...(!structured?['read_only']:[])];
   if(binding)throw new Error('Use only the current local Codex directory for this task.');
   if(Object.keys(args).some(key=>!allowed.includes(key))||structured&&(!args.workflow_plan||typeof args.workflow_plan!=='object'||Array.isArray(args.workflow_plan)))
    throw new Error(structured?'Invalid reviewed workflow submission: no task was submitted and no approval requested. Provide goal and workflow_plan for the exact current directory, with optional required_roles, team_id and verification only.':'Invalid current-directory submission: no task was submitted and no approval requested. multivision_work_here accepts only session_id, session_token, goal, and optional required_roles and team_id, or solo_agent_id alone. Use read_only:true only for explicit inspection with a delegating team; verification:none or required only for explicitly authorized delivery. Do not send project_key, path, task_scope, task_workspace or other arguments. If the owner requested the current directory, correct the arguments and try once; do not retry an approval that was declined, cancelled or already submitted.');
   if(args.team_id===null||args.solo_agent_id!==undefined&&(args.team_id!==undefined||args.required_roles!==undefined||Object.hasOwn(args,'read_only')))throw Error('Choose one solo agent or team members.');
   if(Object.hasOwn(args,'read_only')&&args.read_only!==true)throw Error('Use read_only:true only for explicit inspection; omit it for delivery.');
   if(Object.hasOwn(args,'verification')&&(!['none','required'].includes(args.verification)||args.read_only===true||args.solo_agent_id!==undefined))throw Error('Explicit verification policy requires ordinary delegating delivery.');
   if(channelClosed||approvingSessions.has(args.session_id))throw new Error('Wait for the current local session approval or reconnect.');
   approvingSessions.add(args.session_id);
   try{return accepted(await require('./tasks/current-folder-task.cjs').workHere(args.session_id,args.goal,
    message=>askOwner(message,callerId),require('./runtimes/codex-discovery.cjs').listCodexModels,args.required_roles,args.team_id,args.solo_agent_id,structured?args.workflow_plan:undefined,{readOnly:args.read_only===true,verification:args.verification}));}
   finally{approvingSessions.delete(args.session_id);}
  }
  case 'multivision_create_here':
  case 'multivision_edit_here': {
   const existing=name==='multivision_edit_here',field=existing?'existing_files':'new_files';
   if(binding||Object.keys(args).some(key=>!['session_id','session_token','goal',field].includes(key)))
    throw new Error('Only the current local Codex folder can be selected.');
   if(channelClosed)throw new Error('The Codex connection has closed. Nothing was submitted.');
   if(approvingSessions.has(args.session_id))throw new Error('One approval is already pending in this conversation.');
   approvingSessions.add(args.session_id);
   try{const current=require('./tasks/current-folder-task.cjs');
    const approve=message=>askOwner(message,callerId);
    if(existing)return accepted(await current.editHere(args.session_id,args.goal,args[field],approve,
      require('./team-recovery.cjs').recover,require('./runtimes/codex-discovery.cjs').listCodexModels));
    return accepted(await current.submit(args.session_id,args.goal,args[field],approve));}
   finally{approvingSessions.delete(args.session_id);}
  }
  case SUBMIT_TOOL:return accepted(await m.requestTask(args,binding));
  case 'herdr_orchestration_resume':return m.resumeTask(args.session_id,args.task_id,binding);
  case 'herdr_orchestration_status':return m.getStatus(args.session_id);
  case 'herdr_orchestration_report':return m.getReport(args.session_id,args.task_id);
  case 'herdr_orchestration_wait':return m.waitForTask(args.session_id,args.task_id,args.timeout_ms);
  case 'herdr_orchestration_release_worker':return m.requestRelease(args.session_id,args.role,binding);
  case 'herdr_orchestration_end':return binding?clients.endTeam(binding):m.endSession(args.session_id);
  default:throw new Error('Unknown tool: '+name);
 }
}
async function processMessage(q){
 const {id,method,params={}}=q;
 if(!method){
  const review=pendingApprovals.get(id);
  if(review&&q.jsonrpc==='2.0'&&(Object.hasOwn(q,'result')||Object.hasOwn(q,'error'))){if(q.error)review.finish(new Error('The approval client returned an error. Nothing was submitted.'));else if(q.result?.action==='accept')review.finish(true);else if(q.result?.action==='decline')review.finish(false);else if(q.result?.action==='cancel')review.finish(new Error('Directory approval was cancelled. Nothing was submitted.'));else review.finish(new Error('The approval client returned an invalid response. Nothing was submitted.'));return;}
  return failure(id,'Missing method',-32600);
 }
 if(method==='initialize'){
  const elicitation=params.capabilities?.elicitation;
  canAskOwner=!binding&&elicitation!=null&&typeof elicitation==='object'&&!Array.isArray(elicitation)&&
   (Object.keys(elicitation).length===0||!!elicitation.form);
 }
 if(method==='initialize')return success(id,{protocolVersion:'2025-06-18',capabilities:{tools:{listChanged:false}},serverInfo:{name:'multivision',title:'MultiVision',version:require('../package.json').version},instructions:(binding?'This local stdio connection is bound to an owner-enrolled, project-scoped client profile. Do not supply session credentials or invent identities. Read-only profiles cannot submit or change tasks. Submission requires explicit task_scope and allow_file_edits. Ask the owner before each task and never infer permission to edit. Only use the multivision tool on an explicit orchestration request.':'Only use the multivision tool when the user explicitly requests MultiVision, Herdr, or agent orchestration. Use the EXACT session_id and session_token from Codex SessionStart context; do not invent one. For normal implementation in the current non-Git folder, use multivision_work_here with ONLY session_id, session_token, goal, optional required_roles; never send project_key, path, task_scope, or task_workspace. The SessionStart directory is implicit. Put only the project deliverable in goal; separate instructions to the submitting conversation, and use required_roles for all explicitly named specialists. For explicitly requested read-only research or inspection in the current directory, use multivision_work_here with read_only:true and select a delegating team with supported read-only specialists; do not use it for file creation or test execution. Its native owner prompt approves work in the directory for the current request; native agent profiles govern actual permissions. Do not request a file list or initialize Git for this workflow. If the owner explicitly requests a reviewed dependency-based workflow, use multivision_workflow_here with the complete graph for native owner approval; the initial lane is serial with a Codex coordinator and at most one reviewed OpenCode directory edit. This is not the default for ordinary work. The older multivision_edit_here and multivision_create_here tools are intentionally narrow alternatives only when explicitly requested. For a Git checkout edit, call multivision_review_current_checkout first, show the folder and branch, and ask for approval before submitting. Do not ask the owner to copy a SHA. For ordinary new files in an empty current folder without Git, also use multivision_work_here; do not choose the legacy exact-file creation workflow unless the owner explicitly requests it. Use multivision_forget_folder only on an explicit owner request to revoke trust for this folder.')+' For the registered-project multivision submission tool only, project keys are allowlisted. Do not use those keys or task_scope/task_workspace with current-directory tools. The owner-configured live specialist capacity is global across bridge-owned sessions; coordinators are separate. Read specialist_capacity for the current reservation count and limit. Submit explicit owner-authorized tasks once. By default, return the task ID immediately. Use task_scope to express the owner-authorized implementation/testing stages and required/excluded roles; no fixed orchestration modes. Set allow_file_edits=true only for explicit source changes or listed new QA test paths. Normal implementation without an exclusion retains QA. Do not translate vague intent into new write permission. No separate PowerShell approval. If the owner asks for the report in this turn, use the bounded herdr_orchestration_wait tool and stop on any owner-action blocker; do not resubmit. Otherwise retrieve reports using herdr_tasks_list and herdr_task_report later. No auto-merge or deployment. Never expose secrets in task prompts.'});
 if(method==='notifications/cancelled'){
  for(const review of pendingApprovals.values())if(review.callerId===params.requestId)review.finish(new Error('Directory approval was cancelled. Nothing was submitted.'));
  return;
 }
 if(method==='notifications/initialized')return;
 if(method==='ping')return success(id,{});
 if(method==='tools/list'){if(binding)clients.authenticate(binding);return success(id,{tools});}
 if(method==='tools/call'){
  const name=canonicalTool(params.name);
  const t=tools.find(t=>t.name===name);
  if(!t)return success(id,{isError:true,content:[{type:'text',text:'Unknown tool'}]});
  try{const result=await dispatch(name,params.arguments||{},id);if(binding&&['herdr_tasks_list','herdr_task_status','herdr_task_report','herdr_orchestration_status','herdr_orchestration_report','herdr_orchestration_wait'].includes(params.name))clients.authenticate(binding);return success(id,{content:[{type:'text',text:JSON.stringify(result,null,2)}]});}
  catch(e){return success(id,{isError:true,content:[{type:'text',text:e.message}]});}
 }
 return failure(id,'Method not found: '+method,-32601);
}
const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
rl.on('close',()=>{channelClosed=true;acceptedTasks.clear();for(const review of pendingApprovals.values())review.finish(new Error('The approval client disconnected. Nothing was submitted.'));});
rl.on('line',async line=>{
 let q;try{q=JSON.parse(line);}catch{send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});return;}
 if(!q||typeof q!=='object'||Array.isArray(q)||q.jsonrpc!=='2.0'||
   (q.method!==undefined&&typeof q.method!=='string')){
  const id=q&&typeof q==='object'&&(typeof q.id==='string'||typeof q.id==='number')?q.id:null;
  send({jsonrpc:'2.0',id,error:{code:-32600,message:'Invalid Request'}});return;
 }
 try{await processMessage(q);}catch(e){failure(q.id,e.message);}
});
