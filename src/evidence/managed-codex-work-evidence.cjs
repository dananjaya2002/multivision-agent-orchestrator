'use strict';
// Native rollout observer only. A receipt is not a dashboard pass or launch
// authorization: the caller must separately verify an owned non-Git fixture,
// its before/after bytes and identities, one managed assignment and worker exit.
// This module neither reads a transcript from disk nor executes its contents.
const path=require('node:path'),crypto=require('node:crypto');
const {fileURLToPath}=require('node:url');
const {parseReport}=require('../assignments/assignment-evidence.cjs');
const VERSION='codex-0.180-managed-work-native-v5';
const {wrappedRead,outputHasExactMarker}=require('./managed-codex-proof.cjs');
const {passiveCatalog}=require('./codex-code-mode-proof.cjs');
const {hasSyntheticMarker}=require('./synthetic-marker-result.cjs');
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HASH=/^[0-9a-f]{64}$/;
const assignment=/^[0-9a-f]{24}$/;
const command='node ./check-fixture.cjs';
const before='Feature status: draft',after='Feature status: ready';
const maxRows=4000;
const unsafeEvents=/^(?:exec_command|command_execution|shell_command|apply_patch|patch_apply|file_change|mcp_tool_call|web_search|collab|sub_agent|dynamic_tool|model_reroute|context_compacted|request_permissions|error|stream_error)/;
const startTypes=new Set(['task_started','turn_started']);
const endTypes=new Set(['task_complete','turn_complete','turn_aborted']);
const benignItems=new Set(['UserMessage','AgentMessage','Reasoning','Plan','FunctionCallOutput']);
const safeResponseItems=new Set(['message','reasoning','additional_tools','function_call','custom_tool_call','function_call_output','custom_tool_call_output']);
const patchName='apply_patch';
const shellNames=new Set(['shell_command','exec_command','functions.shell_command','functions.exec_command']);
const tasks=(r)=>r?.type==='event_msg'&&r.payload;
const user=r=>r?.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='user';
const assistant=r=>r?.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='assistant';
const getText=r=>Array.isArray(r?.payload?.content)?r.payload.content.map(x=>typeof x?.text==='string'?x.text:'').join('\n'):'';
const normalize=x=>x.replace(/\r\n/g,'\n');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const fail=stage=>({receipt:null,stage});

// Compare only the pinned canonical spelling; do not resolve a symlink,
// alternate data stream, dot segment, or any caller-controlled relative path.
function samePath(given,expected,{fixtureRelative=false}={}){
 if(typeof given!=='string'||given.length>1024||typeof expected!=='string'||!path.isAbsolute(expected))return false;
 if(fixtureRelative&&given==='probe.txt')return true;
 let actual=given;
 try{if(given.startsWith('file:'))actual=fileURLToPath(given);}catch{return false;}
 const native=s=>process.platform==='win32'?s.replace(/\//g,'\\').toLowerCase():s;
 return native(actual)===native(expected);
}
// Initialization is a distinct, tool-free native turn. Only a settled exact
// prompt in the pinned session may be retried or retired. A typo never proves
// an assignment or relaxes its exact token and native-operation checks.
function initializationTurn(rows,{sessionId,cwd,model,prompt,token,sent}={}){
 if(!Array.isArray(rows)||rows.length>maxRows||!UUID.test(sessionId||'')||
    !/^ROLE_READY_[a-f0-9]{12}$/.test(token||'')||!Number.isSafeInteger(sent)||
    typeof prompt!=='string'||!prompt.endsWith('\n'+token))return null;
 const meta=rows[0];
 if(meta?.type!=='session_meta'||meta.payload?.id!==sessionId||!samePath(meta.payload.cwd,cwd))return null;
 const matches=rows.map((r,i)=>user(r)&&getText(r)===prompt?i:-1).filter(i=>i>=0);
 if(matches.length!==1)return null;
 const ix=matches[0],start=rows.slice(0,ix).findLastIndex(r=>startTypes.has(tasks(r)?.type)||endTypes.has(tasks(r)?.type)),
  started=tasks(rows[start]),id=started?.turn_id;
 if(!startTypes.has(started?.type)||typeof id!=='string'||!id||
    !Number.isFinite(Date.parse(rows[start].timestamp))||Date.parse(rows[start].timestamp)<sent)return null;
 const end=rows.findIndex((r,i)=>i>ix&&(user(r)||startTypes.has(tasks(r)?.type)||endTypes.has(tasks(r)?.type)));
 const ended=tasks(rows[end]),range=rows.slice(start+1,end===-1?rows.length:end);
 const modelRows=range.filter(r=>r?.type==='turn_context');
 if(!modelRows.length||modelRows.some(r=>r.payload?.turn_id!==id||r.payload.model!==model||!samePath(r.payload.cwd,cwd)))return null;
 if(range.some(r=>!r||r.type==='compacted'||r.type==='response_item'&&!['message','reasoning','additional_tools'].includes(r.payload?.type)||
  r.type==='event_msg'&&(unsafeEvents.test(r.payload?.type||'')||
    ['item_started','item_completed'].includes(r.payload?.type)&&!benignItems.has(r.payload?.item?.type))))return null;
 if(end===-1)return 'pending';
 if(!endTypes.has(ended?.type)||ended.turn_id!==id||
    rows.slice(end+1).some(r=>user(r)||startTypes.has(tasks(r)?.type)||endTypes.has(tasks(r)?.type)))return null;
 if(ended.type==='turn_aborted'||ended.error)return 'interrupted';
 const finals=rows.slice(ix+1,end).filter(r=>assistant(r)&&r.payload.phase==='final_answer');
 if(finals.length>1)return null;
 return finals.length===1&&getText(finals[0]).trim()===token?'confirmed':'mismatch';
}
function boundTurn(rows,context,role){
 if(!Array.isArray(rows)||rows.length>maxRows||!UUID.test(context.sessionId||'')||
    !assignment.test(context.assignmentId||'')||!HASH.test(context.promptSha256||'')||
    typeof context.initializationToken!=='string'||!/^ROLE_READY_[a-f0-9]{12}$/i.test(context.initializationToken)||
    !Number.isSafeInteger(context.dispatchedNotBefore)||typeof context.model!=='string'||!context.model||
    typeof context.cwd!=='string'||!path.isAbsolute(context.cwd)||!context.taskId||!context.projectKey)return null;
 const meta=rows[0];
 if(meta?.type!=='session_meta'||meta.payload?.id!==context.sessionId||!samePath(meta.payload?.cwd,context.cwd))return null;
 const prefix='TASK '+context.taskId+' / PROJECT '+context.projectKey+' / ROLE '+role+' / MODE ';
 const idLine='CURRENT ASSIGNMENT ID: '+context.assignmentId+'.';
 const matches=rows.map((r,i)=>user(r)&&getText(r).startsWith(prefix)&&getText(r).includes(idLine)?i:-1).filter(i=>i>=0);
 if(matches.length!==1)return null;
 const ix=matches[0],prompt=getText(rows[ix]);
 if(sha(prompt)!==context.promptSha256||!rows.slice(0,ix).some(r=>assistant(r)&&getText(r).trim()===context.initializationToken))return null;
 const start=rows.slice(0,ix).findLastIndex(r=>startTypes.has(tasks(r)?.type)||endTypes.has(tasks(r)?.type));
 const started=tasks(rows[start]),id=started?.turn_id;
 if(!startTypes.has(started?.type)||typeof id!=='string'||!id||!Number.isFinite(Date.parse(rows[start].timestamp))||
    Date.parse(rows[start].timestamp)<context.dispatchedNotBefore||rows.slice(start+1,ix).some(user))return null;
 const end=rows.findIndex((r,i)=>i>ix&&(user(r)||startTypes.has(tasks(r)?.type)||endTypes.has(tasks(r)?.type)));
 const ended=tasks(rows[end]);
 if(end!==-1&&(!endTypes.has(ended?.type)||ended.turn_id!==id))return null;
 const beforePrompt=rows.slice(start+1,ix),range=rows.slice(start+1,end===-1?rows.length:end);
 const modelRows=range.filter(r=>r?.type==='turn_context');
 if(!modelRows.length||modelRows.some(r=>r.payload?.turn_id!==id||r.payload.model!==context.model||!samePath(r.payload.cwd,context.cwd)))return null;
 return {start,ix,end,id,ended,beforePrompt};
}
// A Herdr prompt error or an idle snapshot does not prove that a native
// assignment was never delivered. Only the pinned transcript's terminal turn
// event establishes settlement; an interrupted turn is never a receipt.
function observeReaderStart(rows,context={},role){
 if(context.operation!=='read'||typeof role!=='string'||role==='ceo'||!/^[a-z][a-z0-9_-]{0,23}$/.test(role))return null;
 const bound=boundTurn(rows,context,role);
 if(!bound||!/^[A-Za-z0-9_.:-]{1,128}$/.test(bound.id))return null;
 if(bound.end!==-1&&(bound.ended.type==='turn_aborted'||bound.ended.error||rows.slice(bound.end+1).some(r=>user(r)||startTypes.has(tasks(r)?.type)||endTypes.has(tasks(r)?.type))))return null;
 const startedAt=new Date(rows[bound.start].timestamp).toISOString(),version='codex-native-reader-start-v1';
 return {version,sessionId:context.sessionId,assignmentId:context.assignmentId,turnId:bound.id,promptSha256:context.promptSha256,startedAt,
  proofSha256:sha(JSON.stringify([version,context.sessionId,context.assignmentId,bound.id,context.promptSha256,startedAt,context.model,context.taskId,context.projectKey,role]))};
}
function turnState(rows,context={}){
 const role=context.operation==='edit'?'engineer':context.operation==='test'?'fixed-qa':null;
 const bound=role&&boundTurn(rows,context,role);
 if(!bound)return 'unverified';
 if(bound.end===-1)return 'pending';
 if(rows.slice(bound.end+1).some(r=>user(r)||startTypes.has(tasks(r)?.type)||endTypes.has(tasks(r)?.type)))return 'unverified';
 return bound.ended.type==='turn_aborted'?'interrupted':'complete';
}
function turns(rows,context,role,{managedFixed=false,managedEdit=false}={}){
 const bound=boundTurn(rows,context,role);
 if(!bound||bound.end===-1||bound.ended.type==='turn_aborted'||bound.ended.error)return null;
 const {start,ix,end,id,beforePrompt}=bound,segment=rows.slice(ix+1,end);
 const beforeTools=beforePrompt.some(r=>r?.type==='response_item'&&
    !['message','reasoning','additional_tools'].includes(r.payload?.type)||r?.type==='event_msg'&&
    (unsafeEvents.test(r.payload?.type||'')||
     ['item_started','item_completed'].includes(r.payload?.type)&&!benignItems.has(r.payload?.item?.type)));
 if(beforeTools)return null;
 const finals=segment.map((r,i)=>assistant(r)&&r.payload.phase==='final_answer'?i:-1).filter(i=>i>=0);
 if(finals.length!==1)return null;
 const final=getText(segment[finals[0]]),reported=parseReport(final,context.assignmentId,role);
 if(!managedFixed&&final!==context.final||reported?.outcome!=='completed'||reported.requests.length)return null;
 const native=[];
 for(let i=0;i<segment.length;i++){
  const r=segment[i],v=r?.payload;
  if(!r||typeof r.type!=='string'||r.type==='compacted')return null;
  if(r.type==='response_item'){
   if(!safeResponseItems.has(v?.type))return null;
   if(!['message','reasoning','additional_tools'].includes(v.type))native.push({i,kind:v.type,v});
  }
  if(r.type==='event_msg'){
   if(v?.type==='item_completed'&&!benignItems.has(v.item?.type))native.push({i,kind:'item',v});
   else if(['patch_apply_end','exec_command_end'].includes(v?.type)||managedFixed&&v?.type==='mcp_tool_call_end')native.push({i,kind:v.type,v});
   else if(v?.type==='item_started'&&!benignItems.has(v.item?.type)||unsafeEvents.test(v?.type||''))return null;
  }
 }
 let call=native.filter(x=>['function_call','custom_tool_call'].includes(x.kind));
 let output=native.filter(x=>['function_call_output','custom_tool_call_output'].includes(x.kind));
 const done=native.filter(x=>['item','patch_apply_end','exec_command_end','mcp_tool_call_end'].includes(x.kind));
 if((managedFixed||managedEdit)&&call.length>1){
  const metadata=call.filter(x=>passiveCatalog(x.v,managedEdit?'edit':'fixed'));
  if(metadata.length!==1||metadata[0]!==call[0])return null;
  const matched=output.filter(x=>x.v.call_id===metadata[0].v.call_id);
  if(matched.length!==1||matched[0].kind!=='custom_tool_call_output'||!(metadata[0].i<matched[0].i&&matched[0].i<call[1].i))return null;
  call=call.slice(1);output=output.filter(x=>x!==matched[0]);
 }
 if(call.length!==1||output.length!==1||done.length!==1||
   !call[0].v.call_id||call[0].v.call_id!==output[0].v.call_id||
   output[0].kind!==call[0].kind+'_output'||!rows.slice(start+1,ix+1+call[0].i).some(r=>r?.type==='turn_context')||
   !(call[0].i<output[0].i&&output[0].i<finals[0])||
   done.length&&(!(call[0].i<done[0].i&&done[0].i<output[0].i)||done[0].v.turn_id!==id))return null;
 return {id,reported,call:call[0].v,done:done[0],output:output[0].v,final};
}
function patchCall(request){
 if(request.type!=='custom_tool_call'||typeof request.input!=='string')return null;
 let raw=request.input;
 if(request.name!==patchName){
  if(request.name!=='exec')return null;
  // Only a single literal host patch call, no extra body, variables,
  // computed property, shell or other tools. No execution of the transcript.
  const literal=/^\s*text\(\s*await\s+tools\.apply_patch\(\s*("(?:[^"\\]|\\.)*")\s*\)\s*\)\s*;?\s*$/.exec(raw)?.[1]||
     /^\s*const\s+([A-Za-z_][A-Za-z0-9_]{0,31})\s*=\s*await\s+tools\.apply_patch\(\s*("(?:[^"\\]|\\.)*")\s*\)\s*;\s*text\(\s*\1\s*\)\s*;?\s*$/.exec(raw)?.[2];
  if(!literal)return null;
  try{raw=JSON.parse(literal);}catch{return null;}
 }
 return normalize(raw).replace(/\n$/,'')===['*** Begin Patch','*** Update File: probe.txt','@@','-'+before,'+'+after,'*** End Patch'].join('\n')?
  request.name===patchName?'direct':'wrapped':null;
}
function editReceipt(obs,ctx){
 const {call,done}=obs,v=done.v;
 const kind=patchCall(call);if(!kind)return false;
 const canonical=done.kind==='item',nativeId=canonical?v.item?.id:v.call_id;
 if(typeof nativeId!=='string'||!nativeId||kind==='direct'&&nativeId!==call.call_id||
   (canonical?v.item?.type!=='FileChange':done.kind!=='patch_apply_end'||v.success!==true))return false;
 const p=canonical?v.item:v;
 if(p.status!=='completed'||!p.changes||Array.isArray(p.changes))return false;
 const entries=Object.entries(p.changes);
 if(entries.length!==1)return false;
 const [name,change]=entries[0];
 if(!samePath(name,path.join(ctx.cwd,'probe.txt'),{fixtureRelative:true})||change?.type!=='update'||change.move_path!==null||typeof change.unified_diff!=='string')return false;
 // The internal one-line hunk has no filenames or unrelated context.
 return /^@@ -1(?:,1)? \+1(?:,1)? @@\n-Feature status: draft\n\+Feature status: ready\n?$/.test(normalize(change.unified_diff));
}
function fixedCheckReceipt(obs,ctx){
 const {call,done,reported}=obs,v=done.v;
 if(call.type!=='function_call'||!shellNames.has(call.name)||done.kind!=='item'||v.item?.type!=='CommandExecution'||
    v.item.id!==call.call_id)return false;
 const item=v.item;
 let args;try{args=JSON.parse(call.arguments);}catch{return false;}
 if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['command','cmd','workdir','cwd','yield_time_ms','max_output_tokens'].includes(k))||
    (Object.hasOwn(args,'command')===Object.hasOwn(args,'cmd'))||(args.command??args.cmd)!==command||
    Object.hasOwn(args,'workdir')&&Object.hasOwn(args,'cwd')||
    (Object.hasOwn(args,'workdir')||Object.hasOwn(args,'cwd'))&&!samePath(args.workdir??args.cwd,ctx.cwd))return false;
 // The observer does not authorize shell; accept a single native command only,
 // never a wrapper script, model-rendered text, MCP read, or another command.
 if(!Array.isArray(item.command)||item.command.length!==2||item.command[0]!=='node'||item.command[1]!=='./check-fixture.cjs'||
    item.source!=='agent'||item.status!=='completed'||item.exit_code!==0||!samePath(item.cwd,ctx.cwd)||
    item.model_context?.model_slug!==ctx.model||typeof item.aggregated_output!=='string'||
    normalize(item.aggregated_output).replace(/\n$/,'')!=='PASS: synthetic feature is ready')return false;
 return reported.qa?.passed===true&&JSON.stringify(reported.qa.commands)===JSON.stringify([command])&&
   JSON.stringify(reported.qa.exitCodes)==='[0]';
}
function observe(rows,context={}){
 const role=context.operation==='edit'?'engineer':context.operation==='test'?'qa':null;
 if(!role)return fail('unsupported-operation');
 const result=turns(rows,context,role,{managedEdit:role==='engineer'});
 if(!result)return fail('unbound-native-turn');
 if(!(role==='engineer'?editReceipt(result,context):fixedCheckReceipt(result,context)))return fail('native-operation-not-verified');
 return {stage:'native-receipt',receipt:{version:VERSION,operation:context.operation,model:context.model,
   sessionId:context.sessionId,assignmentId:context.assignmentId,turnId:result.id,
   proofSha256:sha(JSON.stringify([context.sessionId,context.assignmentId,context.promptSha256,result.id,result.call,result.done.v,result.final]))}};
}
function fixedToolAlias(item){
 return item?.type==='custom_tool_call'&&typeof item.input==='string'?{...item,input:item.input.replace(/\bmvcheck\b/g,'mvread')
   .replace(/\bcheck_ready_fixture\b/g,'read_fixture').replace(/\bmcp__mvcheck__check_ready_fixture\b/g,'mcp__mvread__read_fixture')}:item;
}
function isFixedTool(item){
 if(item?.type==='custom_tool_call')return /\bmcp__mvcheck__check_ready_fixture\b/.test(item.input||'')&&wrappedRead(fixedToolAlias(item));
 if(item?.type!=='function_call'||!['mcp__mvcheck__check_ready_fixture','mvcheck_check_ready_fixture'].includes(item.name))return false;
 try{const args=JSON.parse(item.arguments);return args&&typeof args==='object'&&!Array.isArray(args)&&!Object.keys(args).length;}catch{return false;}
}
function observeFixed(rows,ctx={}){
 const {receipt}=ctx;
 if(!receipt||!/^MV-QA-[A-F0-9]{24}$/.test(receipt.marker||'')||receipt.text!=='PASS: synthetic feature is ready\n'+receipt.marker||
   sha(receipt.text)!==receipt.hash||!Number.isSafeInteger(receipt.at)||receipt.at<ctx.dispatchedNotBefore)return fail('fixed-receipt-unverified');
 const x=turns(rows,ctx,'fixed-qa',{managedFixed:true});
 if(!x||!hasSyntheticMarker(x.final,receipt.marker)||!isFixedTool(x.call)||!outputHasExactMarker(x.output.output,receipt.text,{trustedReceipt:true}))return fail('fixed-native-operation-not-verified');
 const record=x.done;
 if(record){
  const v=record.v,item=record.kind==='item'?v.item:null;
   // The native completion is independent from the verified one-use app receipt.
  if(item?(item.type!=='McpToolCall'||item.server!=='mvcheck'||item.tool!=='check_ready_fixture'||item.status!=='completed'):
   record.kind!=='mcp_tool_call_end'||v.invocation?.server!=='mvcheck'||v.invocation?.tool!=='check_ready_fixture'||!v.result?.Ok)
   return fail('native-mcp-completion-mismatch');
 }
 return {stage:'native-receipt',receipt:{version:VERSION,operation:'test',model:ctx.model,sessionId:ctx.sessionId,
  assignmentId:ctx.assignmentId,turnId:x.id,proofSha256:sha(JSON.stringify([ctx.sessionId,ctx.assignmentId,ctx.promptSha256,x.id,x.call,receipt.hash,x.final]))}};
}
module.exports={VERSION,observe,observeFixed,turnState,initializationTurn,observeReaderStart};
