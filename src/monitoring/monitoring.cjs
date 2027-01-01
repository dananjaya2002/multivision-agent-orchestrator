'use strict';
// Read-only, on-demand monitoring. No scheduler, new agents, provider calls,
// native transcript scans, or registry mutations. Observations never advance
// a completion gate or authorize lifecycle actions.
const c=()=>require('../common.cjs');
const admission=require('../tasks/task-admission.cjs'),adapters=require('../agent-adapters.cjs'),M=require('../tasks/task-milestones.cjs');
const ACTIVE=new Set(['queued','starting','running','awaiting_report']);
const LIVE_TASK=new Set(['starting','running','awaiting_report']);
const ROLE=/^[a-z][a-z0-9_-]{0,23}$/;
const ID=/^[a-f0-9]{24}$/;
const STATUSES=new Set(['idle','done','working','blocked','starting','unknown']);
const STAGES=new Set(['pending','running','passed','failed','blocked','invalidated','excluded','not_required']);
const LIMIT=64;
function stamp(value){if(typeof value!=='string')return null;const ms=Date.parse(value);return Number.isFinite(ms)?new Date(ms).toISOString():null;}
function duration(from,to){const a=stamp(from),b=stamp(to);return a&&b&&Date.parse(b)>=Date.parse(a)?Date.parse(b)-Date.parse(a):null;}
function nonnegative(value){return Number.isSafeInteger(value)&&value>=0?value:null;}
function validRole(role){return typeof role==='string'&&ROLE.test(role);}
function timing(task,now=c().ISO()){
 const created=stamp(task.createdAt),started=stamp(task.startedAt),settled=stamp(task.settledAt),deadline=stamp(task.deadlineAt),observed=stamp(now);
 const active=ACTIVE.has(task.state);
 const endpoint=active?observed:settled;
 const queueEnd=started||endpoint;
 return {created_at:created,started_at:started,settled_at:active?null:settled,deadline_at:deadline,
  elapsed_ms:duration(created,endpoint),queue_ms:duration(created,queueEnd),
  run_ms:started?duration(started,endpoint):null,
  deadline_remaining_ms:active&&deadline&&observed?Math.max(0,Date.parse(deadline)-Date.parse(observed)):null,
  note:'Elapsed wall time; not model compute time. Run time uses the recorded start (latest start on continuation). Missing or inconsistent timestamps remain unknown.'};
}
function blockers(task,v){
 const result=[];
 const add=(code,role=null)=>{if(!result.some(x=>x.code===code&&x.role===role))result.push({code,role});};
 if(task.cancelRequestedAt)add('cancellation_requested');
 if(admission.blocked(task))add('task_launch_blocked');
 if(task.scopeViolation)add('checkout_integrity');
 if(task.ceoStatus==='blocked')add('owner_approval_required','ceo');
 if(task.lifecycleRequest)add(task.lifecycleRequest.action==='release'?'exit_verification_pending':'allocation_pending',validRole(task.lifecycleRequest.role)?task.lifecycleRequest.role:null);
 for(const [role,status] of Object.entries(task.delegations||{}))if(validRole(role)&&status==='blocked')add('owner_approval_required',role);
 for(const row of v.rows)if(row.gate&&['blocked','failed','invalidated'].includes(row.status))add(row.status==='invalidated'?'evidence_superseded':row.id==='qa_execution'?'qa_execution_unverified_or_failed':'required_milestone_'+row.status,validRole(row.role)?row.role:null);
 if(['failed','needs_attention','incomplete'].includes(task.state))add('owner_review_required');
 return result.slice(0,LIMIT);
}
function timeline(task,v,now){
 const events=[];
 function add(type,at,fields={}){
  const ts=stamp(at);
  if(ts)events.push({at:ts,type,...fields});
 }
 add('task_registered',task.createdAt);add('task_started',task.startedAt);if(!ACTIVE.has(task.state))add('task_settled',task.settledAt);add('cancellation_requested',task.cancelRequestedAt);
 if(task.lifecycleRequest)add('lifecycle_pending',task.lifecycleRequest.at,{role:validRole(task.lifecycleRequest.role)?task.lifecycleRequest.role:null});
 for(const a of (task.assignmentAttempts||[]).slice(-LIMIT)){
  if(!validRole(a.role)||!ID.test(a.id||''))continue;
  const fields={role:a.role,assignment_id:a.id};
  add(a.kind==='retry'?'retry_started':'assignment_started',a.startedAt,fields);
  add('assignment_report_recorded',a.recordedAt,{...fields,outcome:['completed','blocked','failed'].includes(a.status)?a.status:'unknown'});
  add('assignment_evidence_superseded',a.invalidatedAt,fields);
 }
 for(const r of (task.resourceReleases||[]).slice(-LIMIT)){
  if(!validRole(r.role)||!ID.test(r.id||''))continue;
  const fields={role:r.role,release_id:r.id};
  add('release_requested',r.requestedAt,fields);add('exit_requested',r.exitRequestedAt,fields);
  if(r.status==='verified')add('exit_verified',r.exitVerifiedAt,fields);
 }
 // Only the most recent recorded transition for each derived milestone;
 // this is a bounded projection, not a complete event journal.
 for(const row of v.rows.slice(0,128))if(STAGES.has(row.status))add('milestone_observed',row.changed_at||row.observed_at,{milestone_id:row.id,status:row.status});
 const unique=[...new Map(events.map(e=>[JSON.stringify(e),e])).values()].sort((a,b)=>a.at.localeCompare(b.at)||a.type.localeCompare(b.type));
 return {events:unique.slice(-LIMIT),omitted:Math.max(0,unique.length-LIMIT),observed_at:stamp(now),note:'Recent recorded timestamps only; not a full chronological log. Dynamic milestones may be invalidated or added.'};
}
function snapshot(task,options={}){
 const now=options.now||c().ISO(),v=options.milestones||M.view(task);
 const gates=v.rows.filter(row=>row.gate&&row.status!=='excluded'&&row.status!=='not_required');
 const count=status=>gates.filter(r=>r.status===status).length;
 const passed=count('passed');
 const attempts=(task.assignmentAttempts||[]).slice(-LIMIT).filter(a=>validRole(a.role)&&ID.test(a.id||''));
 const releases=(task.resourceReleases||[]).slice(-LIMIT).filter(r=>validRole(r.role)&&r.status==='verified');
 const runtime=releases.map(r=>nonnegative(r.runtimeMs)).filter(x=>x!==null);
 const roles=[...new Set([...(task.specialists||[]),...(task.retiredRoles||[]),...Object.keys(task.delegations||{}),...attempts.map(a=>a.role)])].filter(validRole).sort();
 return {schema:1,observed_at:stamp(now),state:task.state,active:ACTIVE.has(task.state),timing:timing(task,now),
  progress:{passed_required:passed,total_required:gates.length,pending_required:count('pending'),running_required:count('running'),blocked_required:count('blocked'),failed_required:count('failed'),invalidated_required:count('invalidated'),excluded:v.rows.filter(r=>r.status==='excluded').length,ready_for_owner_review:v.rows.some(r=>r.id==='owner_review'&&r.status==='passed'),note:'Evidence gates, not percentage of work or forecast. Excluded milestones are never passed.'},
  blockers:blockers(task,v),roles:roles.map(role=>({role,harness:task.harnessPlan?.[role]||task.assignmentWorkers?.[role]?.harness||'codex',
   allocation:(task.specialists||[]).includes(role)?'reserved':(task.retiredRoles||[]).includes(role)?'released':'not_reserved',
   recorded_status:STATUSES.has(task.delegations?.[role])?task.delegations[role]:task.delegations?.[role]==='running'?'working':null,
   current_report_read:!!task.reportsRead?.[role],attempt_count:attempts.filter(a=>a.role===role).length,retry_count:attempts.filter(a=>a.role===role&&a.kind==='retry').length})),
  attempts:{recorded:attempts.length,retries:attempts.filter(a=>a.kind==='retry').length,reports_captured:attempts.filter(a=>!!a.recordedAt).length,
   recent:attempts.slice(-12).map(a=>({role:a.role,assignment_id:a.id,kind:a.kind,status:a.status,turnaround_ms:duration(a.startedAt,a.recordedAt),superseded:!!a.invalidatedAt}))},
  resources:{task_reserved_roles:[...new Set(task.specialists||[])].filter(validRole),verified_release_count:releases.length,releases_with_runtime:runtime.length,observed_released_worker_lifetime_ms:runtime.length?runtime.reduce((a,b)=>a+b,0):null,
   note:'Released worker lifetimes may overlap or include previous tasks; not task-exclusive compute, memory savings, or billed time.'},
  timeline:timeline(task,v,now),
  usage:{input_tokens:null,output_tokens:null,cost:null,available:false,note:'No independently verified harness usage totals or billing adapter.'}};
}
function rosterObservation(record,all){
 if(!Array.isArray(all))return {status:'unavailable',live:null};
 if(!record)return {status:'unallocated',live:null};
 if(![record.name,record.paneId,record.workspaceId].every(x=>typeof x==='string'&&x.length>0))return {status:'identity_mismatch',live:null};
 const hits=all.filter(a=>a&& (a.name===record.name||a.pane_id===record.paneId));
 if(hits.length===0)return {status:record.phase==='exited'?'exit_verified':'not_registered',live:null};
 if(hits.length!==1||record.phase==='exited')return {status:'identity_mismatch',live:null};
 const live=hits[0];
 if(live.name!==record.name||live.pane_id!==record.paneId||live.workspace_id!==record.workspaceId)return {status:'identity_mismatch',live:null};
 try{adapters.assertLive(record,live);}catch{return {status:'identity_mismatch',live:null};}
 return {status:STATUSES.has(live.agent_status)?live.agent_status:'unknown',live};
}
function currentTask(session,task){
 const active=(session.tasks||[]).filter(t=>ACTIVE.has(t.state));
 return !!task&&LIVE_TASK.has(task.state)&&session.status!=='closed'&&active.length===1&&active[0].id===task.id;
}
function taskRecords(session,task){
 if(!currentTask(session,task))return [];
 return [{role:'ceo',record:session.ceo||null},...[...new Set(task.specialists||[])].filter(r=>r!=='ceo'&&validRole(r)).sort().slice(0,2).map(role=>({role,record:session.workers?.[role]||null}))];
}
function identityKey(session,task){
 return JSON.stringify([session.id,session.status,task.id,task.state,task.startedAt,task.ceoPromptHash,task.cancelRequestedAt,task.specialists,task.assignmentIds,taskRecords(session,task).map(({role,record:r})=>[role,r?.name,r?.paneId,r?.workspaceId,r?.phase,r?.initializationToken,r?.harness,r?.opencodeSessionId,r?.agentStartedAt,r?.exitRequestedAt])]);
}
function publicAgent(role,record,observation,now){
 const live=observation.live;
 let harness=null;try{if(record)harness=adapters.forRecord(record).id;}catch{}
 return {role,harness,phase:record?.phase||null,live_status:observation.status,interactive_ready:live?live.interactive_ready===true:null,
  observed_at:stamp(now),process_lifetime_ms:live?duration(record.agentStartedAt,now):null,
  action:observation.status==='identity_mismatch'?'Inspect owned identity; do not adopt or release the mismatched agent.':observation.status==='not_registered'?'Registration missing; verify exit before freeing capacity.':observation.status==='blocked'?'Owner action required; never auto-approve.':null};
}
async function roster(){
 try{const a=(await c().herdr(['agent','list'],{timeoutMs:3000})).result?.agents;return Array.isArray(a)?a:null;}catch{return null;}
}
const processMetrics=()=>require('./process-metrics.cjs');
async function observe(session,task,options={}){
 const now=c().ISO();
 if(!currentTask(session,task))return {status:'historical_or_not_started',observed_at:stamp(now),agents:[],process_metrics_requested:options.processMetrics===true,note:'No live probe for queued or historical tasks.'};
 const all=await roster(),records=taskRecords(session,task);
 if(!all)return {status:'unavailable',observed_at:stamp(c().ISO()),agents:[],process_metrics_requested:options.processMetrics===true,note:'Herdr roster unavailable; persisted evidence remains available.'};
 const rows=await Promise.all(records.map(async({role,record})=>{
  const observed=rosterObservation(record,all),row=publicAgent(role,record,observed,c().ISO());
  if(options.processMetrics)row.process_metrics=await processMetrics().sample(record,observed.live);
  return row;
 }));
 return {status:'observed',observed_at:stamp(c().ISO()),agents:rows,process_metrics_requested:options.processMetrics===true,note:'Roster observations are point-in-time, not verified task completion or process exit. Optional memory samples cover one verified foreground process only.'};
}
function markdown(task){
 const m=snapshot(task),ms=x=>x===null?'unknown':String(x)+' ms';
 return ['## Monitoring (report capture snapshot)','',
  '- Required evidence gates passed: '+m.progress.passed_required+'/'+m.progress.total_required+'; excluded: '+m.progress.excluded,
  '- Recorded wall time: '+ms(m.timing.elapsed_ms)+'; latest-start run time: '+ms(m.timing.run_ms),
  '- Assignment attempts: '+m.attempts.recorded+'; retries: '+m.attempts.retries,
  '- Verified specialist releases: '+m.resources.verified_release_count,
  '- Released worker lifetime sum: '+ms(m.resources.observed_released_worker_lifetime_ms),
  '',m.resources.note,'',m.usage.note,''].join('\n');
}
module.exports={timing,snapshot,rosterObservation,publicAgent,currentTask,taskRecords,identityKey,observe,markdown};
