'use strict';
// A stateless receipt-only MCP tool. It cannot access projects or state, run
// commands, grant permissions, complete tasks, or start/stop workers. The
// broker must corroborate a native tool event and the existing evidence gates.
const NAME='multivision_report',TOOL='record_result',OPEN_NAME='mvreport',OPEN_TOOL='finish',NATIVE=OPEN_NAME+'_'+OPEN_TOOL;
const ACK='Assignment report received.';
const INVALID='Invalid assignment report. Check the exact assignment ID, outcome, agent ID or requested capability and result schema. Correct the report and retry the receipt once.';
const ID=/^[a-f0-9]{24}$/;
const rolePattern=/^[a-z][a-z0-9_-]{0,23}$/;
const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
const properties={assignment_id:{type:'string',pattern:'^[a-f0-9]{24}$'},outcome:{type:'string',enum:['completed','blocked','failed']},requests:{type:'array',maxItems:4,items:{type:'object',additionalProperties:false,required:['kind','reason','blocking'],anyOf:[{required:['requested_agent_id']},{required:['requested_capability']},{required:['requested_role']}],properties:{kind:{type:'string',enum:['assistance','handover']},requested_agent_id:{type:'string',pattern:'^[a-f0-9]{16}$',description:'Exact pinned team agent ID, if a specific member is necessary.'},requested_capability:{type:'string',enum:['read','edit','test'],description:'Recommend a capability when the coordinator should select the member.'},requested_role:{type:'string',pattern:'^[A-Za-z][A-Za-z0-9_-]{0,23}$',description:'Legacy token for older tasks only.'},reason:{type:'string',maxLength:500},blocking:{type:'boolean'}}}},qa:{type:'object',additionalProperties:false,required:['passed','commands','exitCodes'],properties:{passed:{type:'boolean'},commands:{type:'array',maxItems:32,items:{type:'string',maxLength:2000}},exitCodes:{type:'array',maxItems:32,items:{type:'integer',minimum:0}}}}};
const schema={type:'object',additionalProperties:false,required:['assignment_id','outcome','requests'],properties};
function projectResult(args,role,id,isCheck,allowReviewOnly=false){
 if(!object(args)||!ID.test(id||'')||args.assignment_id!==id||!rolePattern.test(role||'')||Object.keys(args).some(k=>!Object.hasOwn(properties,k))||!Array.isArray(args.requests))return null;
 if(Object.hasOwn(args,'qa')&&(!Array.isArray(args.qa?.exitCodes)||args.qa.exitCodes.some(code=>!Number.isInteger(code)||code<0)))return null;
 const entry={outcome:args.outcome,requests:args.requests,...(Object.hasOwn(args,'qa')?{qa:args.qa}:{})};
 const marker='HERDR_ASSIGNMENT_RESULT '+id+':'+JSON.stringify(entry);
 const report=require('./assignment-evidence.cjs').parseReport(marker,id,role,isCheck,allowReviewOnly);
 return report?{marker,report}:null;
}
// The local directory writer has no general QA shell lane. A no-argument
// receipt is bound by the native export's exact submitted prompt hash and
// current assignment, never by an ID claimed by the model. It is still a
// completion claim, not evidence that files changed or checks ran.
function openCodeResult(input,role,id){
 if(!object(input)||Object.keys(input).length)return null;
 return projectResult({assignment_id:id,outcome:'completed',requests:[]},role,id,false);
}
function createHandler(role,mode='codex'){
 const open=mode==='opencode';
 if(!rolePattern.test(role||'')||role==='ceo')throw Error('Invalid specialist reporting role');
 return request=>{
  if(!object(request)||request.jsonrpc!=='2.0'||!Object.hasOwn(request,'id'))return null;
  const reply=body=>({jsonrpc:'2.0',id:request.id,...body});
  switch(request.method){
   case 'initialize':return reply({result:{protocolVersion:request.params?.protocolVersion||'2025-06-18',capabilities:{tools:{}},serverInfo:{name:open?OPEN_NAME:NAME,version:'1.0.0'}}});
   case 'ping':return reply({result:{}});
   case 'tools/list':return reply({result:{tools:[{name:open?OPEN_TOOL:TOOL,description:open?'Acknowledge that your assigned file changes are complete. No arguments. Never call if work failed.':'Record your current assignment outcome and optional check results; this is a report, not approval or task completion.',inputSchema:open?{type:'object',properties:{},additionalProperties:false}:schema,annotations:{readOnlyHint:true}}]}});
   case 'tools/call':{
    const args=request.params?.arguments;
    if(open?(request.params?.name!==OPEN_TOOL||!object(args)||Object.keys(args).length>0):(request.params?.name!==TOOL||!projectResult(args,role,args?.assignment_id,Object.hasOwn(args||{},'qa'),true)))return reply({result:{isError:true,content:[{type:'text',text:INVALID}]}});
    return reply({result:{content:[{type:'text',text:ACK}]}});
   }
   default:return reply({error:{code:-32601,message:'Method unavailable.'}});
  }
 };
}
function acknowledged(content){return Array.isArray(content)&&content.length===1&&content[0]?.type==='text'&&content[0].text===ACK;}
// The caller provides an already verified native thread, current turn and
// assignment segment. Text alone (even a copied tool result) never suffices.
function codexResult(segment,{sid,turnId,id,role,isCheck,allowReviewOnly=false}){
 const finals=segment.map((r,i)=>r.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='assistant'&&r.payload.phase==='final_answer'?i:-1).filter(i=>i>=0);
 if(finals.length!==1||!sid||!turnId)return null;
 const items=segment.map((r,i)=>({r,i})).filter(({r})=>r.type==='event_msg'&&r.payload?.type==='item_completed'&&['McpToolCall','mcp_tool_call'].includes(r.payload.item?.type)&&r.payload.item.server===NAME&&r.payload.item.tool===TOOL);
 // An invalid stateless reporting receipt may be corrected once. Only one
 // successful receipt can be accepted; the prior rejection must be exact.
 if(items.length<1||items.length>2||items.at(-1).i>=finals[0])return null;
 const seen=new Set();
 for(const entry of items){
  const p=entry.r.payload,i=p.item;
  if(p.thread_id!==sid||p.turn_id!==turnId||typeof i.id!=='string'||!i.id||seen.has(i.id)||!Number.isSafeInteger(p.started_at_ms)||!Number.isSafeInteger(p.completed_at_ms)||p.completed_at_ms<p.started_at_ms)return null;
  seen.add(i.id);
 }
 if(items.length===2){
  const first=items[0].r.payload,last=items[1].r.payload,bad=first.item;
  if(first.completed_at_ms>last.started_at_ms||bad.status!=='failed'||bad.result?.isError!==true||bad.result?.content?.length!==1||bad.result.content[0]?.type!=='text'||bad.result.content[0].text!==INVALID)return null;
 }
 const last=items.at(-1),i=last.r.payload.item;
 if(i.status!=='completed'||i.result?.isError||!acknowledged(i.result?.content))return null;
 // No command or later native tool execution may occur after the receipt.
 if(segment.slice(last.i+1,finals[0]).some(r=>r.type==='event_msg'&&(r.payload?.type==='exec_command_end'||r.payload?.type==='item_completed'&&['CommandExecution','command_execution','McpToolCall','mcp_tool_call','FileChange','file_change'].includes(r.payload.item?.type))))return null;
 return projectResult(i.arguments,role,id,isCheck,allowReviewOnly);
}
function serve(role,mode){
 const handle=createHandler(role,mode),lines=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity});
 lines.on('line',line=>{if(line.length>65536){lines.close();process.stdin.destroy();return;}try{const response=handle(JSON.parse(line));if(response)process.stdout.write(JSON.stringify(response)+'\n');}catch{}});
}
if(require.main===module)serve(process.argv[2],process.argv[3]);
module.exports={NAME,TOOL,OPEN_NAME,OPEN_TOOL,NATIVE,ACK,INVALID,schema,acknowledged,projectResult,openCodeResult,createHandler,codexResult};
