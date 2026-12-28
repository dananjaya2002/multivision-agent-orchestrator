'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const R=require('../src/assignments/report-tool.cjs');
const id='a'.repeat(24),args={assignment_id:id,outcome:'completed',requests:[]};
const req=(name,arguments_)=>({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:arguments_}});
test('receipt-only server exposes one read-only tool and validates payload without lifecycle authority',()=>{
 const handle=R.createHandler('writer');
 const tools=handle({jsonrpc:'2.0',id:1,method:'tools/list'}).result.tools;
 assert.equal(tools.length,1);assert.equal(tools[0].name,R.TOOL);assert.equal(tools[0].annotations.readOnlyHint,true);
 assert.equal(handle(req(R.TOOL,args)).result.content[0].text,R.ACK);
 for(const invalid of [{...args,assignment_id:'bad'},{...args,requests:[{kind:'handover',requested_role:'ceo',reason:'bad',blocking:false}]},{...args,extra:'unsafe'}, {...args,outcome:'success'}])assert.equal(handle(req(R.TOOL,invalid)).result.isError,true);
 assert.equal(handle(req('start_worker',args)).result.isError,true);
 assert.equal(R.projectResult(args,'writer','b'.repeat(24),false),null);
 assert.equal(R.projectResult(args,'qa',id,true),null);
 const open=R.createHandler('notetaker','opencode');
 assert.equal(open({jsonrpc:'2.0',id:1,method:'tools/list'}).result.tools[0].name,R.OPEN_TOOL);
 assert.equal(open(req(R.OPEN_TOOL,{})).result.content[0].text,R.ACK);
 assert.equal(open(req(R.OPEN_TOOL,{assignment_id:id})).result.isError,true);
 assert.equal(open(req(R.TOOL,args)).result.isError,true);
 assert.equal(R.openCodeResult({},'notetaker',id).report.assignmentId,id);
});
test('native report is bound to one exact current turn and only before its final',()=>{
 const sid='native-thread',turnId='turn',context={sid,turnId,id,role:'writer',isCheck:false};
 const final={type:'response_item',payload:{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'Done.'}]}};
 const native={type:'event_msg',payload:{type:'item_completed',thread_id:sid,turn_id:turnId,started_at_ms:1,completed_at_ms:2,item:{type:'McpToolCall',id:'receipt',server:R.NAME,tool:R.TOOL,arguments:args,status:'completed',result:{content:[{type:'text',text:R.ACK}]}}}};
 const run=rows=>R.codexResult(rows,context);
 assert.deepEqual(run([native,final]).report,{assignmentId:id,outcome:'completed',requests:[],qa:null});
 assert.equal(run([final]),null);assert.equal(run([final,native]),null);assert.equal(run([native,native,final]),null);
 for(const mutate of [n=>n.payload.thread_id='other',n=>n.payload.turn_id='other',n=>n.payload.item.arguments.assignment_id='b'.repeat(24),n=>n.payload.item.result.content[0].text='fake',n=>n.payload.item.result.isError=true,n=>n.payload.item.status='failed']){const n=structuredClone(native);mutate(n);assert.equal(run([n,final]),null);}
 assert.equal(run([native,{type:'event_msg',payload:{type:'exec_command_end'}},final]),null);
});

test('case-insensitive specialist token is canonicalized without allowing coordinator or self requests',()=>{
 const report={...args,outcome:'failed',qa:{passed:false,commands:['npm.cmd test'],exitCodes:[0]},requests:[{kind:'handover',requested_role:'Engineer',reason:'Correct unsupported claims',blocking:true}]};
 const result=R.createHandler('qa')(req(R.TOOL,report)).result;
 assert.equal(result.content[0].text,R.ACK);
 assert.equal(R.projectResult(report,'qa',id,true).report.requests[0].targetRole,'engineer');
 for(const role of ['CEO','QA','Unverified Label','../engineer']){
  const bad=structuredClone(report);bad.requests[0].requested_role=role;assert.equal(R.createHandler('qa')(req(R.TOOL,bad)).result.isError,true);
 }
});
test('one exact rejected report may be corrected without changing the actual work or accepting duplicate success',()=>{
 const sid='native-thread',turnId='turn',context={sid,turnId,id,role:'writer',isCheck:false};
 const final={type:'response_item',payload:{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'Done.'}]}};
 const event=(itemId,start,status,result,arguments_)=>({type:'event_msg',payload:{type:'item_completed',thread_id:sid,turn_id:turnId,started_at_ms:start,completed_at_ms:start+1,item:{type:'McpToolCall',id:itemId,server:R.NAME,tool:R.TOOL,status,result,arguments:arguments_}}});
 const rejected=event('rejected',1,'failed',{isError:true,content:[{type:'text',text:R.INVALID}]},{...args,outcome:'oops'});
 const accepted=event('accepted',3,'completed',{content:[{type:'text',text:R.ACK}]},args);
 assert.equal(R.codexResult([rejected,accepted,final],context).report.outcome,'completed');
 assert.equal(R.codexResult([rejected,rejected,accepted,final],context),null);
 assert.equal(R.codexResult([accepted,accepted,final],context),null);
 const forged=structuredClone(rejected);forged.payload.item.result.content[0].text='Other failure';assert.equal(R.codexResult([forged,accepted,final],context),null);
});

test('receipt accepts an exact agent ID or capability recommendation without requiring a role name',()=>{
 for(const selector of [{requested_agent_id:'1'.repeat(16)},{requested_capability:'edit'}]){
  const report={...args,outcome:'failed',requests:[{kind:'handover',...selector,reason:'repair',blocking:true}]};
  assert.equal(R.createHandler('qa')(req(R.TOOL,report)).result.content[0].text,R.ACK);
  assert(R.projectResult(report,'qa',id,false,true));
  assert.equal(R.projectResult(report,'qa',id,false),null);
 }
 const bad={...args,requests:[{kind:'handover',requested_agent_id:'1'.repeat(16),requested_capability:'edit',reason:'ambiguous',blocking:true}]};
 assert.equal(R.createHandler('qa')(req(R.TOOL,bad)).result.isError,true);
});
