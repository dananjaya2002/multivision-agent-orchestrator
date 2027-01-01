'use strict';
// Codex harness adapter. Herdr owns terminal processes and layout. This
// adapter translates trusted core requests to existing Herdr operations.
// Authorization, slot reservation and exit verification stay in the core.
const c=()=>require('../common.cjs');
const saved=()=>require('../sessions/saved-role-session.cjs');
const cli=require('./codex-cli.cjs');
const acknowledgment=()=>require('../sessions/role-acknowledgment.cjs');
const sandboxForRole=(role,mode)=>role==='ceo'?null:mode==='read_only'?'read-only':'workspace-write';
const {executableNames}=require('./codex-executable.cjs');
function baseArgs(role){
 const cfg=c().config(),a=c().roleForName(role),args=[];
 if(cfg.useModelOverrides)args.push('--model',a.model,'-c',`model_reasoning_effort="${a.effort}"`);
 if(a.appsEnabled===false)args.push('--disable','apps');
 return args;
}
function modelArgs(role,inventory){
 const a=c().roleForName(role),args=baseArgs(role);
 if(Object.hasOwn(a,'mcpToolSelection'))throw Error('Reviewed MCP tools require a scoped task launch.');
 args.push(...require('./codex-cli.cjs').mcpOverrideArgs(a.mcpServers,inventory,a.mcpSelectionOnly===true));
 return args.length?['--',...args]:[];
}
function contextKey(role,cwd,projectKey,sandboxMode){return saved().key(role,cwd,projectKey,sandboxMode);}
function candidateContext(session,role,cwd,sandboxMode){return saved().candidate(session,role,cwd,sandboxMode);}
// Fixed allowlist; adding a broker tool never grants it prompt-free approval.
const routineBrokerTools=Object.freeze([
 'list_workers','request_worker','worker_status','release_worker',
 'delegate_worker','read_worker_report','decide_handover'
]);
function brokerArgs(record,grant,batchEnv,task){
 const broker=require('../ceo-broker-contract.cjs');
 if(record.role!=='ceo'||!/^mvceo_[a-f0-9]{64}$/.test(grant||'')||
    record.brokerMcp?.digest!==broker.digest(grant))throw new Error('Scoped CEO broker launch is not authorized');
 const path=require('node:path'),base='mcp_servers.'+broker.NAME;
 const env={HSO_CONFIG:c().CONFIG_PATH,HSO_DATA_DIR:c().DATA_DIR,HSO_CEO_MCP_GRANT:grant};
 for(const key of ['HSO_HERDR_BIN','HERDR_CONFIG_PATH','XDG_CONFIG_HOME','HERDR_SESSION','HERDR_SOCKET_PATH','CODEX_HOME'])
  if(process.env[key])env[key]=process.env[key];
 if(!env.HERDR_SESSION&&!env.HERDR_SOCKET_PATH)
  throw new Error('Scoped CEO broker requires a pinned Herdr session or endpoint');
 if(batchEnv)Object.assign(env,batchEnv); // Exact private CEO grant verified immediately before this launch.
 const table='{'+Object.entries(env).map(([k,v])=>k+'='+JSON.stringify(v)).join(',')+'}';
 const settings={
  command: JSON.stringify(process.execPath),
  args: JSON.stringify([path.resolve(__dirname,'../ceo-broker-mcp.cjs')]),
  cwd: JSON.stringify(record.cwd),env:table,
  env_vars:JSON.stringify(['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID']),
  enabled:'true',required:'true',tool_timeout_sec:'300'
 };
 const args=Object.entries(settings).flatMap(([key,value])=>['-c',base+'.'+key+'='+value]);
 if(task?.workflow){
  if(task.workflow.schema!==1||task.workflow.ledger?.plan?.taskId!==task.id||!/^[a-f0-9]{64}$/.test(task.workflow.ledger.plan.fingerprint||'')||record.teamDispatchTaskId)throw Error('Reviewed workflow launch binding is invalid');
  const contract=require('../tasks/workflow-broker-contract.cjs');
  const routine=record.brokerMcp.routineApprovals===true&&require('../config/capability-approvals.cjs').workflowRoutineFor(task);
  args.push('-c',base+'.enabled_tools='+JSON.stringify(routine?contract.scopedRoutineNames:contract.names));
  // New workflow approvals require a schema-2 owner choice pinned at acceptance.
  // The old compound reserve/retry tool always prompts in the newly opted-in lane.
  if(routine){
   for(const tool of contract.routineNames)args.push('-c',base+'.tools.'+tool+'.approval_mode="approve"');
   args.push('-c',base+'.tools.workflow_reserve_step.approval_mode="prompt"');
  }
  return args;
 }
 if(record.teamDispatchTaskId)args.push('-c',base+'.enabled_tools='+JSON.stringify(['list_workers','request_worker','delegate_worker','worker_status','read_worker_report']));
 if(record.brokerMcp.routineApprovals===true){
  const allowed=record.teamDispatchTaskId?['list_workers','request_worker','worker_status','delegate_worker','read_worker_report']:require('../tasks/task-scope.cjs').coordinatorReports(task)?[...routineBrokerTools,'wait_for_worker']:routineBrokerTools;
  for(const tool of allowed)args.push('-c',base+'.tools.'+tool+'.approval_mode="approve"');
  const retryMode=require('../assignments/assignment-attempts.cjs').routineRetryEnabled(task,record)?'approve':'prompt';
  if(!record.teamDispatchTaskId)args.push('-c',base+'.tools.retry_worker.approval_mode='+JSON.stringify(retryMode));
 }
 return args;
}
function needsBroker(role,task){
 return role.role==='ceo'&&(role.ceoBrokerMcp===true||role.ceoBrokerRoutineApprovals===true||require('../config/capability-approvals.cjs').routineFor(task,role)||task?.codexFolderEdit===true||task?.directoryWork===true||!!require('../tasks/task-scope.cjs').nativeV2Edit(task,'engineer'));
}
function teamLaunchArgs(task){
 return task?.approvedTeam||task?.capabilityEditDiagnostic===true?['--disable','shell_tool','--disable','unified_exec','--disable','shell_snapshot','--disable','plugins',
  '--disable','hooks','--disable','multi_agent_v2','--disable','image_generation','--disable','memories',
  '-c','project_doc_max_bytes=0','-c','web_search="disabled"','-c','model_provider="openai"']:[];
}
async function launch(record,timeoutMs,{inventory=cli.listMcpServers,brokerGrant,task,registrationOptions,proxyVerificationOptions}={}){
 if(!Number.isInteger(timeoutMs)||timeoutMs<=3000||timeoutMs>300000)throw new Error('Invalid agent startup timeout');
 const role=c().roleForName(record.role);
 const scopePolicy=require('./codex-mcp-scope.cjs');
 const scoped=scopePolicy.scopeForTask(role,task,record.cwd);
 scopePolicy.assertRecord(record,scoped);
 if(scoped)await scopePolicy.verifyRegistration(scoped,registrationOptions);
 if(record.brokerMcp&&(!task||typeof task.id!=='string'||!task.id))
  throw new Error('Scoped CEO broker requires an active owner task');
 if(needsBroker(role,task)!==Boolean(record.brokerMcp)||record.brokerMcp&&record.brokerMcp.taskId!==task.id)
  throw new Error('CEO broker selection changed; retire the owned pane before startup.');
 if(record.brokerMcp&&(record.brokerMcp.routineApprovals===true)!==require('../config/capability-approvals.cjs').routineFor(task,role))
  throw new Error('CEO broker approval profile changed; retire the owned pane before startup.');
 const team=task?.approvedTeam;
 if(team){
  const teams=require('../tasks/task-team.cjs');
  teams.assertRole(task,record.role,c().config(),record);
  teams.assertExecutable(task,record.role);
  if(record.resumeSessionId)throw new Error('Reviewed teams must start fresh native roles.');
 }
 const batch=process.env.HSO_COMPAT_BATCH_TICKET?require('../setup/compatibility-codex-binding.cjs').launchArgs(record,task,{
  ticket:process.env.HSO_COMPAT_BATCH_TICKET,secret:process.env.HSO_COMPAT_BATCH_SECRET,configPath:c().CONFIG_PATH,
  data:c().DATA_DIR,endpoint:process.env.HERDR_SOCKET_PATH}):null;
 if(scoped&&batch)throw Error('Reviewed MCP tools are not available in a compatibility diagnostic.');
 const teamArgs=[...teamLaunchArgs(task),...(batch?.before||[])];
 const mcpPolicy=require('../config/owner-mcp.cjs');
 const report=require('../assignments/report-tool.cjs');
 if(record.reportTool===true&&(record.role==='ceo'||task?.directoryWork!==true||require('../config/capability-policy.cjs').capabilitiesFor(role).includes('delegate')))
  throw Error('The private reporting MCP requires an exact non-delegating directory assignment.');
 const injected=[...(record.brokerMcp?[require('../ceo-broker-contract.cjs').NAME]:[]),...(record.reportTool===true?[report.NAME]:[]),...(scoped?.alias?[scoped.alias]:[])];
 const verifyRows=rows=>{
  if(!Array.isArray(rows)||rows.some(row=>!row||typeof row.name!=='string'||typeof row.enabled!=='boolean')||new Set(rows.map(row=>row.name)).size!==rows.length)
   throw Error('Could not verify managed MCP inventory. No agent was started.');
  return rows;
 };
 // An inherited server under an injected name may keep unknown transport,
 // protocol, environment or tool settings after CLI overrides. Never merge it.
 const preflightInventory=async(cwd,options)=>{
  const rows=verifyRows(await inventory(cwd,options));
  if(rows.some(row=>injected.some(name=>row.name.toLowerCase()===name)))
   throw Error('Inherited reserved MCP name collision. Remove or rename the conflicting registration before starting this task.');
  return rows;
 };
 const overrides={...role.mcpServers,...Object.fromEntries(mcpPolicy.PROTECTED_MCP_NAMES.map(name=>[name,false]))};
 const selectedOverrides=scoped?{}:role.mcpServers;
 const args=role.mcpSelectionOnly===true ?
  ['--',...await require('./codex-cli.cjs').verifiedMcpSelection(record.cwd,selectedOverrides,[...baseArgs(record.role),...teamArgs],preflightInventory)] :
  !process.env.HSO_MOCK_HERDR
   ?['--',...await cli.verifiedMcpOverrides(record.cwd,overrides,baseArgs(record.role),preflightInventory)]
   :modelArgs(record.role);
 // Keep interactive updates out of managed pane startup without changing owner settings.
 args.push('-c','check_for_update_on_startup=false');
 if(scoped)args.push(...scopePolicy.proxyArgs(scoped));
 if(record.brokerMcp)args.push(...brokerArgs(record,brokerGrant,batch?.brokerEnv,task));
 if(record.reportTool===true&&record.role!=='ceo'){
  const name=report.NAME,base='mcp_servers.'+name;
  const settings={command:process.execPath,args:[require('node:path').resolve(__dirname,'../assignments/report-tool.cjs'),record.role],cwd:record.cwd,enabled:true,required:true,enabled_tools:[report.TOOL]};
  for(const [key,value] of Object.entries(settings))args.push('-c',base+'.'+key+'='+JSON.stringify(value));
  args.push('-c',base+'.tools.record_result.approval_mode="approve"');
 }
 if(injected.length&&!batch&&(role.mcpSelectionOnly===true||!process.env.HSO_MOCK_HERDR)){
  const rows=verifyRows(await inventory(record.cwd,{launchFlags:args.slice(1),timeoutMs:12000}));
  const enabled=rows.filter(row=>row.enabled).map(row=>row.name);
  if(injected.some(name=>!enabled.includes(name))||enabled.some(name=>mcpPolicy.isProtectedMcpServer(name)&&!injected.includes(name)))
   throw Error('Could not verify the exact scoped internal MCP inventory. No agent was started.');
  if(role.mcpSelectionOnly===true){
   const selected=Object.entries(selectedOverrides||{}).filter(([,value])=>value===true).map(([name])=>name);
   if(enabled.length!==selected.length+injected.length||[...selected,...injected].some(name=>!enabled.includes(name)))
    throw Error('Could not verify the reviewed MCP selection after scoped injection. No agent was started.');
  }
 }
 if(scoped)await scopePolicy.verifyProxy(scoped,args.slice(1),proxyVerificationOptions);
 if(batch){
  args.push(...batch.after);
  const effective=await inventory(record.cwd,{launchFlags:args.slice(1),timeoutMs:12000});
  if(!Array.isArray(effective)||effective.filter(x=>x?.enabled===true).map(x=>x.name).join(',')!==batch.expectedMcp)
   throw Error('The exact launch-local compatibility MCP discovery failed. No agent was started.');
 }
 if(task?.capabilityEditDiagnostic===true)args.push('-c','mcp_servers.multivision_ceo.enabled_tools='+
  JSON.stringify(['list_workers','request_worker','delegate_worker','worker_status','read_worker_report','release_worker']));
 return c().herdr(['agent','start',record.name,'--kind','codex','--pane',record.paneId,'--timeout',String(timeoutMs),...saved().launchArgs(record.role,record.resumeSessionId,record.sandboxMode,args)],{timeoutMs:timeoutMs+20000});
}
function start(record,timeoutMs,options){
 if(record.resumeSessionId)throw new Error('Use exact-context resume for a saved session');
 return launch(record,timeoutMs,options);
}
function resume(record,timeoutMs,options){
 if(!record.resumeSessionId||!saved().verifyTranscript(record.resumeSessionId,record.cwd))throw new Error('Saved Codex transcript is missing or ambiguous; inspect before restarting this role');
 return launch(record,timeoutMs,options);
}
function delegate(record,prompt,options={}){
 const args=['agent','prompt',record.name,prompt];
 if(options.waitMs!==undefined)args.push('--wait','--timeout',String(options.waitMs));
 return c().herdr(args,{timeoutMs:options.timeoutMs??20000});
}
function assertSession(record,live){const expected=[record.nativeSessionId,record.codexSessionId,record.resumeSessionId].filter(Boolean),advertised=live?.agent_session?.kind==='id'?live.agent_session.value:null;if(new Set(expected).size>1||advertised&&expected.some(id=>id!==advertised))throw new Error('Codex native session identity differs from stored owner record');}
async function getStatus(record,timeoutMs=5000){const live=(await c().herdr(['agent','get',record.name],{timeoutMs})).result?.agent;if(live)require('./agent-adapters.cjs').assertLive(record,live);return live;}
function getReport(record,source='recent-unwrapped',lines=160,options={}){return c().readHerdrAgent(record.name,source,lines,options);}
function stop(record,{verifiedFailedStartup=false}={}){
 // Internal callers must reserve retirement and verify identity/settlement.
 // The adapter never decides that a process has exited or frees capacity.
 return c().herdr(['agent','prompt',verifiedFailedStartup?record.paneId:record.name,'/exit'],{timeoutMs:20000});
}
function rememberContext(record,accepted){
 const id=accepted.agent_session?.kind==='id'?accepted.agent_session.value:accepted.acknowledgmentTranscriptId;
 if(record.resumeSessionId&&id!==record.resumeSessionId)throw new Error('Resumed Codex session identity was not verified; inspect the owned pane');
 if(accepted.agent_session?.kind==='id')record.nativeSessionId=accepted.agent_session.value;
 if(saved().verifyTranscript(id,record.cwd))record.codexSessionId=id;
}
function discoverContext(record,live){
 const id=record.codexSessionId||(live.agent_session?.kind==='id'?live.agent_session.value:null)||acknowledgment().transcriptAcknowledgment(record,record.initializationToken,live);
 return saved().verifyTranscript(id,record.cwd)?{codexSessionId:id}:{};
}
function archiveContext(session,record){return saved().archive(session,record);}
async function waitForAcknowledgment(record,token,options){const live=await acknowledgment().waitForAcknowledgment(record,token,options);require('./agent-adapters.cjs').assertLive(record,live);return live;}
function readOwnedPane(record,options){return acknowledgment().ownedPaneOutput(record,options);}
function assignmentFinal(record,task,role,home){return require('../evidence/qa-transcript.cjs').assignmentFinal(record,task,role,home);}
function legacyQaFinal(record,task){return require('../evidence/qa-transcript.cjs').qaFinal(record,task);}
function observeExecution(record,task,report){return {...require('../evidence/codex-execution-evidence.cjs').observe(record,task,report),source:'codex_native_events'};}
function interactiveBlocker(screen){return c().interactiveBlocker(screen);}
function inspectFailedStartup(record){return require('./failed-startup-exit.cjs').inspect(record,{herdr:(...args)=>c().herdr(...args),readHerdrPane:(...args)=>c().readHerdrPane(...args)});}
function getCapabilities(){return {harness:'codex',runtime:'herdr',enabled:true,launch:true,delegate:true,graceful_exit:true,context_resume:'verified_native_session_only',execution_evidence:'supported_native_shell_events',approval_handling:'owner_interactive_only',usage:'unavailable',live_acceptance:'required'};}
const {unavailableUsage:getUsage}=require('./usage.cjs');
module.exports=Object.freeze({needsBroker,teamLaunchArgs,id:'codex',contractVersion:1,herdrKind:'codex',assertSession,start,resume,delegate,getStatus,getReport,getCapabilities,getUsage,stop,sandboxForRole,contextKey,candidateContext,rememberContext,archiveContext,discoverContext,waitForAcknowledgment,readOwnedPane,assignmentFinal,legacyQaFinal,observeExecution,interactiveBlocker,inspectFailedStartup,modelArgs,executableNames});
