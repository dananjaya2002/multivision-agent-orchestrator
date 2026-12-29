'use strict';
// Launch-local fixed fixture registration for the exact private batch only.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const ids=require('../project-identity.cjs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const KEY='codex-probe',NAME=/^mv-managed-ceo-([a-f0-9]{24})$/,SECRET=/^[a-f0-9]{32}$/;
const ROUTINE_SCOPE='synthetic-fixed-tools-v1';
const CAPS=['list_workers','request_worker','delegate_worker','worker_status','read_worker_report','release_worker'];
const NEVER=['shell_tool','unified_exec','shell_snapshot','plugins','hooks','multi_agent_v2','image_generation','memories'];
function launchArgs(record,task,context={}){
 if(!context.ticket)return null;
 const {ticket,secret,configPath,data,endpoint}=context;
 try{
  const root=p.dirname(ticket),name=NAME.exec(p.basename(root));
  if(!name||!p.isAbsolute(root)||!ids.samePath(root,fs.realpathSync.native(root))||
     !ids.samePath(ticket,p.join(root,'batch-launch.json'))||!ids.samePath(configPath,p.join(root,'organization.json'))||
     !ids.samePath(data,p.join(root,'state'))||!SECRET.test(secret||'')||!p.isAbsolute(endpoint||'')||
     !endpoint.replaceAll('/','\\').toLowerCase().endsWith('\\sessions\\mv-codex-batch-'+name[1]+'\\herdr.sock'))throw Error();
  const st=fs.lstatSync(ticket),cs=fs.lstatSync(configPath);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>8192||
     !cs.isFile()||cs.isSymbolicLink()||cs.nlink!==1||cs.size>8192)throw Error();
  const v=JSON.parse(fs.readFileSync(ticket,'utf8'));
  if(v.schema!==1||v.routineScope!==ROUTINE_SCOPE||v.secretHash!==hash(secret)||v.configHash!==hash(fs.readFileSync(configPath))||
     !SECRET.test(v.nonce||'')||!/^[a-f0-9]{64}$/.test(v.fixtureHash||''))throw Error();
  const cwd=p.join(root,'mv-managed-codex-'+name[1]);
  const state=JSON.parse(fs.readFileSync(p.join(data,'state.json'),'utf8')),rows=Object.entries(state.sessions||{});
  const active=rows[0]?.[1],t=active?.tasks?.[0];
  if(rows.length!==1||rows[0][0]!==v.sessionId||active.ownerId!==v.ownerId||active.projectKey!==KEY||
     active.tasks.length!==1||t?.id!==task?.id||t.ownerId!==v.ownerId||task.ownerId!==v.ownerId||t.cancelRequestedAt||task.cancelRequestedAt||
     !['queued','starting','running','awaiting_report'].includes(t.state)||active.endRequestedAt||
     task.mode!=='read_only'||task.allowFileEdits!==false||task.projectKey!==KEY||require('../tasks/task-scope.cjs').get(task)?.implementation!==false||
     !ids.samePath(task.checkoutIdentity?.path,cwd)||!ids.samePath(record.cwd,cwd)||
     !['ceo','notetaker'].includes(record.role)||record.harness!=='codex'||record.model!==v.model||
     record.sandboxMode!=='read-only'||record.resumeSessionId)throw Error();
  const args=[...NEVER.flatMap(feature=>['--disable',feature]),'-c','project_doc_max_bytes=0','-c','web_search="disabled"',
   '-c','model_provider="openai"'];
  if(record.role==='ceo'){
   if(!record.brokerMcp?.routineApprovals||record.brokerMcp.taskId!==task.id)throw Error();
   return {before:args,after:['-c','mcp_servers.multivision_ceo.enabled_tools='+JSON.stringify(CAPS)],
    expectedMcp:'multivision_ceo',brokerEnv:Object.freeze({HSO_COMPAT_BATCH_TICKET:ticket,HSO_COMPAT_BATCH_SECRET:secret})};
  }
  const scope=require('../tasks/task-scope.cjs').get(task);
  if(scope?.required_roles?.join(',')!=='notetaker'||scope?.testing!==false)throw Error();
  const settings={command:process.execPath,args:[require.resolve('./managed-codex-fixture.cjs'),cwd,v.fixtureHash,p.join(data,'state.json'),v.nonce],
   cwd,enabled:true,required:true,enabled_tools:['read_fixture'],'tools.read_fixture.approval_mode':'approve',tool_timeout_sec:25};
  return {before:args,after:Object.entries(settings).flatMap(([k,x])=>['-c','mcp_servers.mvread.'+k+'='+JSON.stringify(x)]),expectedMcp:'mvread',readBinding:Object.freeze({sessionId:v.sessionId,taskId:task.id,directory:cwd,
    statePath:p.join(data,'state.json'),nonce:v.nonce,expectedHash:v.fixtureHash,selectedModel:v.model})};
 }catch{throw Error('The isolated compatibility Codex launch was not verified.');}
}
// Reuse the same private launch attestation for broker observation, never a
// project-name heuristic. The normal broker has no private batch ticket.
function activeReadBinding(record,task,session,context={}){
 if(!context.ticket&&!context.secret)return null;
 const lane=launchArgs(record,task,context)?.readBinding;
 if(!lane||lane.sessionId!==session?.id||!['running','awaiting_report'].includes(task?.state)||
    task.cancelRequestedAt||session.endRequestedAt)
  throw Error('The isolated compatibility read assignment was not verified.');
 return lane;
}
function runnerOptions(record,task,env=process.env){
 // Only this one native compatibility launch lane needs the task variable
 // even for non-CEO starts. The adapter revalidates the entire owner binding.
 if(record?.harness!=='codex'||!env.HSO_COMPAT_BATCH_TICKET||!['ceo','notetaker'].includes(record.role))return undefined;
 if(!task?.id||task.projectKey!==KEY)throw Error('The isolated compatibility Codex launch task is unavailable.');
 return {task};
}
module.exports={KEY,ROUTINE_SCOPE,launchArgs,runnerOptions,activeReadBinding};