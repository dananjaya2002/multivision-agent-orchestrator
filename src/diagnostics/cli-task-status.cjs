'use strict';
// Local-owner saved status only. No runner, roster, configuration or mutation.
const {assertSessionId,sessionTag}=require('../session-identity.cjs');
const {readState}=require('../state-repository.cjs');
const {localOwnerId}=require('../local-owner-id.cjs');
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const states=new Set(['awaiting_owner_approval','queued','starting','running','awaiting_report','completed','reported','failed','cancelled','incomplete','needs_review','needs_attention']);
const help='Usage: multivision task status TASK_ID [--json] (exact ten-character hexadecimal ID)';
function select(state,id,owner){
 if(!record(state?.sessions))return {error:'state_unverified'};
 const matches=[];
 for(const [key,session] of Object.entries(state.sessions)){
  if(!record(session)||!Array.isArray(session.tasks)||session.tasks.some(t=>!record(t)))return {error:'state_unverified'};
  for(const task of session.tasks)if(task.id===id)matches.push({key,session,task});
 }
 if(!matches.length)return {error:'task_not_found'};
 if(matches.length!==1)return {error:'task_identity_unverified'};
 const {key,session,task}=matches[0],index=state.taskIndex?.[id];
 // A foreign task must not disclose its identity or data.
 if(session.ownerId!==owner||task.ownerId!==owner)return {error:'task_not_found'};
 try{assertSessionId(key);}catch{return {error:'task_identity_unverified'};}
 if(!record(index)||index.sessionId!==key||index.ownerId!==owner||session.id!==key||session.tag!==sessionTag(key)||!states.has(task.state))
  return {error:'task_identity_unverified'};
 const workflow=task.workflow?require('../tasks/workflow-status.cjs').view(task,{summary:true}):null;
 const observation=observe(task,workflow);
 return {task:{task_id:id,session_tag:session.tag,state:task.state,report_recorded:typeof task.reportPath==='string'&&task.reportPath.length>0,
  workflow,observation}};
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
function run(args,{stdout,stderr,env}=process){
 const json=args.includes('--json'),reply=(result,code=0)=>{
  if(json)stdout.write(JSON.stringify({schema:1,...result})+'\n');
  else if(code)stderr.write('ERROR: '+result.message+'\n');
  else stdout.write('Task '+result.task.task_id+'\nSaved state: '+result.task.state+'\nObservation: '+result.task.observation.replaceAll('_',' ')+'\nReport recorded: '+(result.task.report_recorded?'yes':'no')+'\n'+(result.task.workflow?'Workflow: '+result.task.workflow.status+'\n':'')+guidance[result.task.observation]+'\nSaved status is not proof of native execution or correctness.\n');
  return code;
 };
 const fail=(reason,message,code=1)=>reply({status:'error',reason,message},code);
 if(args.length===1&&args[0]==='--help'||args.length===2&&args[0]==='status'&&args[1]==='--help'){stdout.write(help+'\n');return 0;}
 if(args[0]!=='status'||!(args.length===2||args.length===3&&args[2]==='--json')||!/^[a-f0-9]{10}$/.test(args[1]||''))return fail('invalid_usage',help,2);
 if(env.HERDR_ENV||env.HERDR_PANE_ID||env.HERDR_WORKSPACE_ID||env.HERDR_TAB_ID)return fail('owner_terminal_required','Use a local owner terminal outside Herdr.');
 let found;try{found=select(readState(),args[1],localOwnerId());}catch{return fail('state_unverified','Saved task state could not be verified. Preserve the registry and inspect it.');}
 if(found.error)return fail(found.error,found.error==='task_not_found'?'Task not found for this local owner.':'Saved task identity or registry could not be verified. Preserve the registry and inspect it.');
 return reply({status:'ok',task:found.task});
}
module.exports={run};
