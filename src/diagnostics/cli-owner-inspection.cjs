'use strict';
// Local-owner saved status only. No runner, roster, configuration or mutation.
const {assertSessionId,sessionTag}=require('../session-identity.cjs');
const {readState}=require('../state-repository.cjs');
const {localOwnerId}=require('../local-owner-id.cjs');
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const states=new Set(['awaiting_owner_approval','queued','starting','running','awaiting_report','completed','reported','failed','cancelled','incomplete','needs_review','needs_attention']);
const statusHelp='Usage: multivision task status TASK_ID [--json] (exact ten-character hexadecimal ID)';
const listHelp='Usage: multivision task list [--json]';
const sessionHelp='Usage: multivision session status SESSION_TAG [--json] (exact ten-character hexadecimal tag)';
function scan(state,onlyId){
 if(!record(state?.sessions))return {error:'state_unverified'};
 const matches=new Map();
 for(const [key,session] of Object.entries(state.sessions)){
  if(!record(session)||!Array.isArray(session.tasks)||session.tasks.some(t=>!record(t)))return {error:'state_unverified'};
  for(const task of session.tasks){
   if(onlyId!==undefined&&task.id!==onlyId)continue;
   if(!matches.has(task.id))matches.set(task.id,[]);
   matches.get(task.id).push({key,session,task});
  }
 }
 return {matches};
}
function verify(state,id,owner,matches){
 if(!matches?.length)return {error:'task_not_found'};
 if(matches.length!==1)return {error:'task_identity_unverified'};
 const {key,session,task}=matches[0],index=state.taskIndex?.[id];
 if(session.ownerId!==owner||task.ownerId!==owner)return {error:'task_not_found'};
 try{assertSessionId(key);}catch{return {error:'task_identity_unverified'};}
 if(typeof id!=='string'||!/^[a-f0-9]{10}$/.test(id)||!record(index)||index.sessionId!==key||index.ownerId!==owner||session.id!==key||session.tag!==sessionTag(key)||!states.has(task.state))
  return {error:'task_identity_unverified'};
 return {session,task};
}
const reportRecorded=task=>typeof task.reportPath==='string'&&task.reportPath.length>0;
function select(state,id,owner){
 const scanned=scan(state,id);if(scanned.error)return scanned;
 const found=verify(state,id,owner,scanned.matches.get(id));if(found.error)return found;
 const {session,task}=found;
 const workflow=task.workflow?require('../tasks/workflow-status.cjs').view(task,{summary:true}):null;
 return {task:{task_id:id,session_tag:session.tag,state:task.state,report_recorded:reportRecorded(task),workflow,observation:observe(task,workflow)}};
}
function list(state,owner){
 const scanned=scan(state);if(scanned.error)return scanned;
 const tasks=[];
 for(const [id,entries] of scanned.matches){
  if(!entries.some(entry=>entry.session.ownerId===owner||entry.task.ownerId===owner))continue;
  const found=verify(state,id,owner,entries);
  if(found.error)return {error:'task_identity_unverified'};
  const {session,task}=found,time=typeof task.createdAt==='string'?Date.parse(task.createdAt):NaN;
  tasks.push({task_id:id,session_tag:session.tag,state:task.state,created_at:Number.isFinite(time)?new Date(time).toISOString():null,report_recorded:reportRecorded(task)});
 }
 tasks.sort((a,b)=>(b.created_at||'').localeCompare(a.created_at||'')||a.task_id.localeCompare(b.task_id));
 return {tasks};
}
function inspectSession(state,tag,owner){
 if(!record(state?.sessions))return {error:'state_unverified'};
 const matches=Object.entries(state.sessions).filter(([,session])=>session?.tag===tag);
 if(!matches.length)return {error:'session_not_found'};
 if(matches.length!==1)return {error:'session_identity_unverified'};
 const [key,session]=matches[0];
 if(session.ownerId!==owner)return {error:'session_not_found'};
 try{assertSessionId(key);}catch{return {error:'session_identity_unverified'};}
 if(session.id!==key||sessionTag(key)!==tag||!['active','dormant','ending','closed','idle'].includes(session.status))return {error:'session_identity_unverified'};
 const entries=require('../setup/integration-blockers.cjs').recordedSessions(state,require('../common.cjs').runnerActive);
 if(!entries)return {error:'state_unverified'};
 const row=entries.find(entry=>entry.id===key);
 if(!row)return {error:'session_identity_unverified'};
 return {session:{session_tag:tag,state:session.status,task_count:(session.tasks||[]).length,recorded_retained_agents:[session.ceo,...Object.values(session.workers||{})].filter(agent=>agent&&agent.phase!=='exited').length,recorded_blockers:row.reasons}};
}
function observe(task,workflow){
 if(task.ceoDispatchAttempt?.state==='pending')return 'delivery_uncertain';
 if(task.lifecycleRequest!=null||task.ceoStatus==='blocked'||['awaiting_owner_approval','needs_review','needs_attention','incomplete'].includes(task.state)||
  require('../tasks/task-admission.cjs').blocked(task)||workflow?.requires_owner_review||workflow?.cleanup_pending||
  ['needs_attention','awaiting_final_verification','cancelling'].includes(workflow?.status)||
  Object.hasOwn(task,'workflow')&&!workflow)return 'owner_review_required';
 if(task.state==='cancelled'||task.state==='failed')return task.state;
 if(['completed','reported'].includes(task.state))return workflow?.completion_verified&&workflow.status==='completed'?'workflow_completion_recorded':'completion_unverified';
 return task.cancelRequestedAt?'owner_review_required':'pending';
}
const guidance={
 delivery_uncertain:'Inspect the existing assignment; do not resend.',
 owner_review_required:'Open the owner dashboard and inspect this task and its retained resources before new work.',
 completion_unverified:'Review the saved report and independent evidence before accepting the result.',
 workflow_completion_recorded:'Recorded workflow receipts and exits were verified; review the actual result for correctness.',
 pending:'Use the owner dashboard to observe progress; do not create a replacement task.',
 failed:'Review the saved failure before deciding whether to retry.',
 cancelled:'The task is recorded cancelled; inspect retained resources before new work.'
};
function run(args,{stdout,stderr,env}=process,group='task'){
 const json=args.includes('--json'),reply=(result,code=0)=>{
  if(json)stdout.write(JSON.stringify({schema:1,...result})+'\n');
  else if(code)stderr.write('ERROR: '+result.message+'\n');
  else if(result.session)stdout.write('Session '+result.session.session_tag+'\nSaved session state: '+result.session.state+'\nSaved tasks: '+result.session.task_count+'\nRecorded retained agents: '+result.session.recorded_retained_agents+'\nRecorded blockers: '+(result.session.recorded_blockers.join(', ')||'none recorded')+'\nInspect setup blockers and owner dashboard; recorded state is not proof of native exit.\n');
  else if(Array.isArray(result.tasks))stdout.write('Saved owner tasks (not live state)\n'+(result.tasks.length?result.tasks.map(row=>row.task_id+'  '+row.state+'  '+(row.created_at||'date unverified')).join('\n')+'\n':'No saved owner tasks.\n')+'Inspect an exact task: multivision task status TASK_ID\n');
  else stdout.write('Task '+result.task.task_id+'\nSaved state: '+result.task.state+'\nObservation: '+result.task.observation.replaceAll('_',' ')+'\nReport recorded: '+(result.task.report_recorded?'yes':'no')+'\n'+(result.task.workflow?'Workflow: '+result.task.workflow.status+'\n':'')+guidance[result.task.observation]+'\nSaved status is not proof of native execution or correctness.\n');
  return code;
 };
 const fail=(reason,message,code=1)=>reply({status:'error',reason,message},code);
 const sessionGroup=group==='session',listing=!sessionGroup&&args[0]==='list';
 if(args.length===1&&args[0]==='--help'){stdout.write((sessionGroup?sessionHelp:listHelp+'\n'+statusHelp)+'\n');return 0;}
 if(args.length===2&&(args[0]==='status'||listing)&&args[1]==='--help'){stdout.write((sessionGroup?sessionHelp:listing?listHelp:statusHelp)+'\n');return 0;}
 if(listing?!(args.length===1||args.length===2&&args[1]==='--json'):args[0]!=='status'||!(args.length===2||args.length===3&&args[2]==='--json')||!/^[a-f0-9]{10}$/.test(args[1]||''))return fail('invalid_usage',sessionGroup?sessionHelp:listing?listHelp:statusHelp,2);
 if(env.HERDR_ENV||env.HERDR_PANE_ID||env.HERDR_WORKSPACE_ID||env.HERDR_TAB_ID)return fail('owner_terminal_required','Use a local owner terminal outside Herdr.');
 let found;try{const state=readState(),owner=localOwnerId();found=sessionGroup?inspectSession(state,args[1],owner):listing?list(state,owner):select(state,args[1],owner);}catch{return fail('state_unverified','Saved state could not be verified. Preserve the registry and inspect it.');}
 if(found.error)return fail(found.error,found.error==='task_not_found'?'Task not found for this local owner.':found.error==='session_not_found'?'Session not found for this local owner.':'Saved identity or registry could not be verified. Preserve the registry and inspect it.');
 return reply({status:'ok',...found});
}
module.exports={run};
