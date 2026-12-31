'use strict';
const readline=require('node:readline'),path=require('node:path');
const c=require('./common.cjs'),broker=require('./worker-bridge.cjs');
const {NAME,digest}=require('./ceo-broker-contract.cjs');
const claimedBindings=new WeakSet();
const isBound=value=>claimedBindings.has(value);
const GRANT=/^mvceo_[a-f0-9]{64}$/, HASH=/^[a-f0-9]{64}$/, OPENCODE_ID=/^ses_[A-Za-z0-9_-]{6,128}$/;
const OPEN_CODE_V2='opencode-v2';
const OPEN_CODE_ACTIONS=new Set(['list','request','delegate','status','read']);
const role={type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,23}$',description:'Use the exact pinned team agent_id from list_workers for ordinary directory tasks. Role tokens are only for legacy tasks.'};
const detail={type:'string',minLength:8,maxLength:10000};
const definitions=[
 ['list_workers','list','List the selected team, permitted capabilities, specialist selection guidance, current workers and live specialist capacity. Follow continuation entries for invalidated checks or verified failed checks requiring an eligible corrective editor.',{}],
 ['request_worker','request','Request one specialist from the owner-approved team and task scope.',{role,detail}],
 ['delegate_worker','delegate','Send a bounded assignment to an assigned specialist only after previous assignments have settled and their reports were collected. Ambiguous delivery preserves the existing assignment; check worker_status and never resend it.',{role,detail}],
 ['worker_status','status','Check the native worker and current assignment state. When waiting_for_dispatch, working or report_pending, keep bounded waiting; read only the current report when report_ready. Do not retry or resend an uncertain assignment.',{role}],
 ['wait_for_worker','wait','Wait read-only for a change in the exact active assignment. Returns compact state and revision; unchanged is not failure. When report_ready, read the report once.',{role,assignment_id:{type:'string',pattern:'^[a-f0-9]{24}$'},revision:{type:'string',pattern:'^[a-f0-9]{64}$'}}],
 ['read_worker_report','read',"Read the assigned specialist report and evidence once when ready. Follow broker corrective-edit advice.",{role}],
 ['retry_worker','retry','Retry a settled eligible CURRENT failed assignment within its existing scope. An invalidated check requires delegate_worker, not retry_worker. Routine permits at most two dispatched retries per task; after that stop for owner review.',{role,detail}],
 ['release_worker','release','Release one verified settled specialist after reading its report.',{role,detail}],
 ['decide_handover','handover','Record a decision for an assistance request. Accept before dispatch, or confirm an already collected corrective assignment of the requested specialist. If work was already collected, pass the exact completed_assignment_id and target_agent_id. No worker is started.',{
  request_id:{type:'string',pattern:'^[a-f0-9]{24}$'},decision:{type:'string',enum:['accept','reject','defer']},target_agent_id:{type:'string',pattern:'^[a-f0-9]{16}$',description:'When accepting a capability recommendation or linking completed work, select the eligible pinned member ID.'},completed_assignment_id:{type:'string',pattern:'^[a-f0-9]{24}$',description:'Only when accepting work already done: exact completed assignment ID from its report.'}
 }]
];
const attempt_id={type:'string',pattern:'^[a-f0-9]{24}$'};
const workflowDefinitions=[
 ['workflow_summary','summary','Read the exact owner-reviewed workflow graph, eligible specialist IDs, current attempts and real specialist capacity. Call this first.',{}],
 ['workflow_reserve_step','reserve','Reserve one ready reviewed step, with a stable request ID for exact replay. This does not start a worker. Use retry only for a verified failed same-specialist attempt.',{kind:{type:'string',enum:['reserve','retry']},request_id:{type:'string',pattern:'^[A-Za-z0-9_-]{8,64}$'},step_id:{type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}$'},agent_id:{type:'string',pattern:'^[a-f0-9]{16}$'}}],
 ['workflow_request_worker','request','Request the exact specialist of a reserved workflow attempt. No unreviewed replacement or goal.',{attempt_id}],
 ['workflow_dispatch_step','dispatch','Dispatch the exact reviewed goal once for a reserved attempt with its owned worker. Check the same attempt after uncertain delivery; never resend.',{attempt_id}],
 ['workflow_native_status','status','Inspect the current exact native assignment of this workflow attempt.',{attempt_id}],
 ['workflow_collect_step','read','Collect the current exact native final and verify the report, checkout, and native test evidence. No success from idle state alone.',{attempt_id}],
 ['workflow_release_worker','release','Release the verified completed exact workflow worker using the existing owned exit process.',{attempt_id}]
];
const toTools=definitions=>definitions.map(([name,,description,properties])=>({
 name,description,inputSchema:{type:'object',properties,required:Object.keys(properties).filter(k=>!['target_agent_id','completed_assignment_id','revision'].includes(k)),additionalProperties:false}
}));
const tools=toTools(definitions),workflowTools=toTools(workflowDefinitions);

function createSession(env,grant){
 const caller={HERDR_ENV:env.HERDR_ENV,HERDR_PANE_ID:env.HERDR_PANE_ID,HERDR_WORKSPACE_ID:env.HERDR_WORKSPACE_ID};
 const native=env.HSO_CEO_MCP_RUNTIME===OPEN_CODE_V2;
 const reportHome=native&&typeof env.HSO_CEO_CODEX_REPORT_HOME==='string'&&path.isAbsolute(env.HSO_CEO_CODEX_REPORT_HOME)?env.HSO_CEO_CODEX_REPORT_HOME:null;
 const expectedProfile=env.HSO_CEO_MCP_OPENCODE_APPROVAL_PROFILE===undefined?'standard':env.HSO_CEO_MCP_OPENCODE_APPROVAL_PROFILE;
 const available=native?definitions.filter(([,action])=>OPEN_CODE_ACTIONS.has(action)):definitions;
 let binding=null,initialized=false,listed=false,busy=false,waiting=null;
 async function verifyGrant({consume=false,nativeId=null}={}){
  if(binding||!GRANT.test(grant||'')||caller.HERDR_ENV!=='1'||!caller.HERDR_PANE_ID||!caller.HERDR_WORKSPACE_ID)
   throw new Error('CEO stdio broker launch is unauthorized');
  const hashed=digest(grant);
  const checked=await c.withState(st=>{
   const owners=Object.values(st.sessions).filter(s=>s.status==='active'&&!s.endRequestedAt&&s.ceo?.phase!=='exited'&&
    s.ceo?.paneId===caller.HERDR_PANE_ID&&s.ceo.workspaceId===caller.HERDR_WORKSPACE_ID);
   if(owners.length!==1)throw new Error('CEO stdio broker caller does not match its managed pane');
   const session=owners[0],rec=session.ceo,b=rec.brokerMcp;
   const task=session.tasks.find(t=>t.id===b?.taskId);
   const sameNative=native&&rec.harness==='opencode'&&b?.runtime===OPEN_CODE_V2&&
    require('./runtimes/opencode-v2-ceo-lane.cjs').matchesApprovalProfile(rec,task,expectedProfile)&&
    rec.opencodeV2?.ceo===true&&rec.opencodeV2.taskId===task?.id&&OPENCODE_ID.test(rec.opencodeSessionId||'')&&
    task?.harnessPlan?.ceo==='opencode'&&task.opencodeCeoModel===rec.model&&
    HASH.test(rec.permissionProfileIdentity||'')&&task.permissionProfilePlan?.ceo===rec.permissionProfileIdentity&&
    (!consume||nativeId===rec.opencodeSessionId)&&
    (!consume||task.state==='running'||task.state==='awaiting_report'&&task.ceoDispatched===true);
   const sameCodex=!native&&rec.harness==='codex'&&!b?.runtime;
   if((!sameNative&&!sameCodex)||!rec.allocationTerminalId||b?.digest!==hashed||
     !task||!['starting','running',...(native?['awaiting_report']:[])].includes(task.state)||
     task.cancelRequestedAt||task.ceoBrokerClaim===hashed||
     native&&task.background&&(!Number.isFinite(Date.parse(task.deadlineAt))||Date.now()>=Date.parse(task.deadlineAt)))
    throw new Error('CEO stdio broker grant is invalid, consumed, or stale');
   require('./project-identity.cjs').assertWorker(task,rec);
   const workflowFingerprint=task.workflow?.ledger?.plan?.fingerprint;
   if(Object.hasOwn(task,'workflow')&&(native||!HASH.test(workflowFingerprint||'')))throw Error('Reviewed workflow requires its exact Codex broker');
   if(consume)task.ceoBrokerClaim=hashed;
   return {taskId:task.id,digest:hashed,terminalId:rec.allocationTerminalId,ordinaryWait:!native&&!workflowFingerprint&&require("./tasks/task-scope.cjs").coordinatorReports(task),...(workflowFingerprint?{workflowFingerprint}:{}),
    ...(native?{runtime:OPEN_CODE_V2,nativeSessionId:rec.opencodeSessionId,model:rec.model,
      profileIdentity:rec.permissionProfileIdentity,approvalProfile:expectedProfile,reportHome}:{})};
  });
  if(consume)grant=null;
  return checked;
 }
 async function attach(nativeId){
  binding=Object.freeze(await verifyGrant({consume:true,nativeId}));
  claimedBindings.add(binding);
 }
 async function assignmentReply(output,role){
  const result=JSON.parse(output);
  if(result?.role!==role)throw new Error('Delegation response did not match the requested specialist.');
  const st=c.readState(),{task}=broker.assertCeoCaller(st,{...caller,ceoMcpBinding:binding});
  const assignmentId=task.assignmentIds?.[role];
  if(!/^[a-f0-9]{24}$/.test(assignmentId||'')||task.assignmentWorkers?.[role]?.assignmentId!==assignmentId)
   throw new Error('Delegation is not bound to a recorded specialist assignment.');
  return JSON.stringify({...result,assignment_id:assignmentId});
 }
 async function handle(q){
  if(q?.id===undefined){
   if(q?.method==='notifications/cancelled'&&waiting&&q.params?.requestId===waiting.id)waiting.controller.abort();
   return;
  }
  const response={jsonrpc:'2.0',id:q.id};
  if(q.method==='initialize'){
   try{if(busy)throw new Error('CEO stdio broker is busy');
    busy=true;
    try{
     if(initialized)throw new Error('CEO stdio broker has already been initialized');
     // OpenCode can connect while preparing the pane. No grant is consumed
     // until its first scoped tool call carries the verified native session.
     if(native)await verifyGrant();
     else await attach(null);
     initialized=true;
    }finally{busy=false;}
    return {...response,result:{protocolVersion:'2025-06-18',
     capabilities:{tools:{listChanged:false}},serverInfo:{name:'multivision-ceo-broker',version:'1'},
     instructions:binding?.workflowFingerprint?'This owner-reviewed workflow broker permits only exact graph steps and existing native worker permissions. Call workflow_summary first. Reserve and dispatch one ready attempt at a time, collect exact evidence, never resend an uncertain attempt, and release only verified finished workers. No free-form delegation or shell commands.':'This host-owned stdio broker applies to your assigned task and selected team only. Call list_workers first; request only listed members marked can_request. The tools cannot run shell commands. Worker execution remains in the native runtime under owner-approved scope.'}};
   }catch(e){return {...response,error:{code:-32000,message:e.message}};}
  }
  if(!initialized)return {...response,error:{code:-32000,message:'CEO stdio broker is not authenticated'}};
  if(q.method==='ping')return {...response,result:{}};
  if(q.method==='tools/list')return {...response,result:{tools:binding?.workflowFingerprint?workflowTools:tools.filter(t=>available.some(([name])=>t.name===name)&&(t.name!=='wait_for_worker'||binding?.ordinaryWait===true))}};
  if(q.method!=='tools/call')return {...response,error:{code:-32601,message:'Unknown method'}};
  const result=(text,isError=false)=>({...response,result:{...(isError?{isError:true}:{}),content:[{type:'text',text}]}});
  const isWait=q.params?.name==='wait_for_worker';
  if(busy||isWait&&waiting)return result('Previous scoped operation is still running',true);
  const wait=isWait?{id:q.id,controller:new AbortController()}:null;
  if(wait)waiting=wait;else busy=true;
  try{
   const definition=(binding?.workflowFingerprint?workflowDefinitions:available).find(([name])=>name===q.params?.name),args=q.params?.arguments??{};
   if(!definition||!args||typeof args!=='object'||Array.isArray(args))throw new Error('Unknown tool or invalid arguments');
   const [,action,,schema]=definition,keys=Object.keys(schema).filter(k=>!['target_agent_id','completed_assignment_id','revision'].includes(k)||Object.hasOwn(args,k));
   if(Object.hasOwn(args,'completed_assignment_id')&&!Object.hasOwn(args,'target_agent_id'))throw Error('Provide target_agent_id with completed_assignment_id');
   if(keys.length!==Object.keys(args).length||keys.some(k=>!Object.hasOwn(args,k)||typeof args[k]!=='string'||
    (schema[k].pattern&&!new RegExp(schema[k].pattern).test(args[k])||
     schema[k].enum&&!schema[k].enum.includes(args[k])||
     args[k].length<(schema[k].minLength??0)||args[k].length>(schema[k].maxLength??Infinity))))
    throw new Error('Invalid scoped tool arguments');
   if(!listed&&action!=='list'&&action!=='summary')throw new Error(binding?.workflowFingerprint?'Verify workflow_summary before dispatching specialists':'Verify list_workers before dispatching specialists');
   if(binding?.workflowFingerprint){const output=await broker.workflowCommand(action,args,{...caller,ceoMcpBinding:binding});if(action==='summary')listed=true;return result(output);}
   if(native){
    const id=q.params?._meta?.['ai.opencode/sessionID'];
    if(!OPENCODE_ID.test(id||'')||binding&&id!==binding.nativeSessionId)
     throw new Error('Scoped OpenCode CEO caller does not match its native session.');
    if(!binding)await attach(id);
   }
   let selectedArgs=args;
   if(Object.hasOwn(args,'role')){const st=c.readState(),{task}=broker.assertCeoCaller(st,{...caller,ceoMcpBinding:binding}),scope=require('./tasks/task-scope.cjs');
    if(scope.coordinatorReports(task)&&task.directoryAgentPlan&&!/^[a-f0-9]{16}$/.test(args.role))throw Error('Select the exact agent_id from list_workers, not its display name or role token.');
    if(/^[a-f0-9]{16}$/.test(args.role))selectedArgs={...args,role:require('./tasks/team-review-policy.cjs').resolveBrokerAgent(task,args.role,role=>scope.allowed(task,role))};
   }
   const scopedEnv={...caller,ceoMcpBinding:binding};
   if(action==='wait'&&!binding?.ordinaryWait)throw Error('Worker waiting is available only for the ordinary scoped directory task.');
   if(action==='wait')return result(await broker.waitForWorker(selectedArgs.role,args.assignment_id,args.revision,scopedEnv,{signal:wait.controller.signal}));
   const raw=await broker.command([action,...keys.map(k=>selectedArgs[k])],scopedEnv);
   let output=raw;
   if(action==='delegate'&&(native||binding?.ordinaryWait)){
    try{output=await assignmentReply(raw,selectedArgs.role);}catch(e){throw Error('Delegation may have been accepted. Current assignment binding could not be verified; use list_workers and worker_status to inspect it. Do not resend. '+e.message);}
   }
   if(action==='list')listed=true;
   return result(output);
  }catch(e){return result(String(e.message).slice(0,500),true);}
  finally{if(wait){if(waiting===wait)waiting=null;}else busy=false;}
 }
 handle.close=()=>waiting?.controller.abort();
 return handle;
}
if(require.main===module){
 const grant=process.env.HSO_CEO_MCP_GRANT;
 delete process.env.HSO_CEO_MCP_GRANT;
 const handle=createSession(process.env,grant);
 const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
 lines.on('close',()=>handle.close());
 lines.on('line',async line=>{
  let response;
  try{
   if(line.length>65536)throw new Error();
   const q=JSON.parse(line);
   if(!q||typeof q!=='object'||Array.isArray(q)||q.jsonrpc!=='2.0'||typeof q.method!=='string'){
    const id=q&&typeof q==='object'&&(typeof q.id==='string'||typeof q.id==='number')?q.id:null;
    response={jsonrpc:'2.0',id,error:{code:-32600,message:'Invalid Request'}};
   }else response=await handle(q);
  }
  catch{response={jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid request'}};}
  if(response)process.stdout.write(JSON.stringify(response)+'\n');
 });
}
module.exports={NAME,digest,isBound,createSession,OPEN_CODE_V2};
