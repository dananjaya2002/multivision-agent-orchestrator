'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),c=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {contextProfile}=require('../src/runtimes/opencode-v2-context.cjs');
const model={id:'localtrial/qwen3-instruct-4b',baseURL:'http://127.0.0.1:18084/v1',context:4096};
const response=n=>new Response(JSON.stringify({default_generation_settings:{n_ctx:n}}));
test('all roles share the verified local context, Engineer reserves 2048 output and bounded compaction',async()=>{
 const fetchProps=async(url,o)=>{assert.equal(url,'http://127.0.0.1:18084/props');assert.equal(o.redirect,'error');return response(8192)};
 const edit=await contextProfile(model,{role:'engineer',fetchProps});
 assert.deepEqual(edit.limit,{context:8192,input:6144,output:2048});assert.equal(edit.source,'verified_native');
 assert.equal(edit.compaction.auto,true);assert.equal(edit.compaction.background,false);
 assert.ok(edit.compaction.buffer+edit.compaction.keep.tokens<edit.limit.input);
 for(const role of ['reader','qa','ceo'])assert.deepEqual((await contextProfile(model,{role,fetchProps})).limit,{context:8192,input:7168,output:1024});
 assert.deepEqual((await contextProfile(model,{role:'engineer',fetchProps:async()=>response(2048)})).limit,{context:2048,input:1536,output:512});
 assert.equal((await contextProfile({...model,context:32768,baseURL:'https://foreign.invalid/v1'},{role:'engineer',fetchProps:()=>{throw Error('must not contact')}})).limit.context,4096);
 assert.equal((await contextProfile({...model,context:512},{role:'engineer',fetchProps:async()=>response(null)})).limit.context,512);
});
const h=x=>c.createHash('sha256').update(x).digest('hex'),session='ses_fixture_output_limit',nativeModel={providerID:'localtrial',id:'qwen3-instruct-4b',variant:'default'},prompt='Approved synthetic creation';
function failed(cwd,{code='output-limit',mutated=false,compacted=false}={}){
 const tools=[{id:'bad',type:'tool',name:'write',state:{status:'error',error:'Incomplete JSON tool call'}}];
 if(mutated)tools.push({id:'good',type:'tool',name:'write',state:{status:'completed',input:{path:'index.html'}}});
 const msgs=[{id:'msg_user_0001',type:'user',text:prompt,files:[],time:{created:101}},
  {id:'msg_assistant_0001',type:'assistant',agent:'build',model:nativeModel,finish:code==='output-limit'?'length':'tool-calls',rawFinish:code==='output-limit'?'length':'tool-calls',error:{type:code},time:{created:102,completed:104},content:tools}];
 if(compacted)msgs.push({id:'msg_compaction_001',type:'compaction',time:{created:105}});
 msgs.push({id:'msg_idle_0001',type:'idle',outcome:'failed',time:{created:106}});
 return {info:{id:session,location:{directory:cwd},agent:'build',model:nativeModel,outcome:'failed',time:{idle:106}},messages:msgs};
}
function classify(cwd,x){
 return require('../src/runtimes/opencode-v2-session.cjs').classifyV2Failure(JSON.stringify(x),session,cwd,{hash:h(prompt),model:model.id,agent:'build',notBefore:100});
}
test('terminal native failure classifies output-limit, context-overflow and repeated malformed calls without raw details',t=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-output-fail-'));t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const output=classify(cwd,failed(cwd,{mutated:true,compacted:true}));
 assert.equal(output.code,'output-limit');assert.equal(output.completedMutations,1);assert.equal(output.compactions,1);
 assert.equal(output.lengths,1);assert.doesNotMatch(JSON.stringify(output),/Incomplete JSON|index\.html|Approved synthetic/);
 assert.equal(classify(cwd,failed(cwd,{code:'context_length_exceeded'})).code,'context-overflow');
 const malformed=failed(cwd,{code:'tool_failure'});malformed.messages[1].content.push({id:'bad2',type:'tool',name:'write',state:{status:'error',error:'Truncated JSON'}});
 assert.equal(classify(cwd,malformed).code,'malformed-call');
 const stale=failed(cwd);stale.messages[0].text='unrelated';
 assert.equal(classify(cwd,stale),null);
 const wrong=failed(cwd);wrong.info.outcome='succeeded';assert.equal(classify(cwd,wrong),null);
});
test('native retry requires zero mutation, no lost compaction evidence, unchanged exact checkpoint and consumes one retry',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-native-retry-')));t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const folder=require('../src/tasks/folder-checkpoint.cjs'),failures=require('../src/runtimes/opencode-v2-failures.cjs'),assign=require('../src/assignments/assignment-evidence.cjs');
 const before=folder.inspect(cwd),assignment='a'.repeat(24);
 const task={id:'abcdefabcd',state:'running',checkoutMode:'plain_folder',plainFolderFiles:['index.html'],allowFileEdits:true,approvedAt:'2026-01-01',gitCheckpoint:before,
  assignmentIds:{engineer:assignment},assignmentCheckpoints:{engineer:before},delegations:{engineer:'idle'},specialists:['engineer'],
  taskScope:{implementation:true,testing:false,required_roles:['engineer'],excluded_roles:['qa'],qa_test_paths:[],opencode_edit:{role:'engineer',version:'2.5.0',model:model.id,paths:['index.html']}}};
 const partial=classify(cwd,failed(cwd,{mutated:true,compacted:true}));
 let row=failures.record(task,'engineer',partial,before,model.id,null,'now');
 assert.equal(row.retryEligible,false);assert.match(failures.message(row),/partial files/);
 assert.throws(()=>assign.start(task,'engineer','b'.repeat(24),before,'now',{nativeRetry:true}),/no longer verified/);
 const exact=classify(cwd,failed(cwd));row=failures.record(task,'engineer',exact,before,model.id,null,'now');
 assert.equal(row.retryEligible,true);
 const rechecked={...folder.inspect(cwd),recordedAt:'later'};assert.equal(failures.canRetry(task,'engineer',rechecked),true);
 fs.writeFileSync(path.join(cwd,'index.html'),'partial content');assert.equal(failures.canRetry(task,'engineer',folder.inspect(cwd)),false);
 fs.unlinkSync(path.join(cwd,'index.html'));
 assign.start(task,'engineer','b'.repeat(24),rechecked,'now',{nativeRetry:true});
 assert.equal(task.nativeSafeRetries.engineer,1);assert.equal(task.nativeAssignmentFailureHistory.length,1);
 assert.equal(task.assignmentIds.engineer,'b'.repeat(24));assert.equal(failures.retryCandidate(task,'engineer'),false);
});

test('directory readiness echo is exact native no-tool evidence, not completion, and permits a single unchanged retry',t=>{
 const cwd=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-native-echo-')));t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const evidence=require('../src/runtimes/opencode-v2-session.cjs'),failures=require('../src/runtimes/opencode-v2-failures.cjs'),
  assignments=require('../src/assignments/assignment-evidence.cjs'),attempts=require('../src/assignments/assignment-attempts.cjs'),
  checkpoint=require('../src/tasks/directory-checkpoint.cjs'),scope=require('../src/tasks/task-scope.cjs');
 const token='ROLE_READY_012345abcdef',goal='Do the approved synthetic file edit.',before=checkpoint.inspect(cwd);
 const native={info:{id:session,location:{directory:cwd},agent:'build',model:nativeModel,outcome:'succeeded',time:{idle:106}},
  messages:[{id:'msg_user_echo',type:'user',text:goal,files:[],time:{created:101}},
   {id:'msg_reply_echo',type:'assistant',agent:'build',model:nativeModel,finish:'stop',time:{created:102,completed:104},content:[{type:'text',text:token}]},
   {id:'msg_idle_echo',type:'idle',outcome:'succeeded',time:{created:106}}]};
 const opts={hash:h(goal),model:model.id,agent:'build',initializationToken:token,notBefore:100};
 const classify=(data=native,overrides={})=>evidence.classifyV2ReadinessEcho(JSON.stringify(data),session,cwd,{...opts,...overrides});
 const failure=classify();assert.equal(failure.code,'readiness-echo');assert.equal(failure.completedMutations,0);
 assert.equal(classify(native,{notBefore:102}),null);
 assert.equal(classify(native,{initializationToken:'ROLE_READY_aaaaaaaaaaaa'}),null);
 const withTool=structuredClone(native);withTool.messages[1].content.push({type:'tool',name:'write',state:{status:'completed'}});assert.equal(classify(withTool),null);
 const changedPrompt=structuredClone(native);changedPrompt.messages[0].text='different prompt';assert.equal(classify(changedPrompt),null);
 const task={id:'abcdefabcd',state:'running',directoryWork:true,oneTimeFolder:true,checkoutMode:'plain_folder',allowFileEdits:true,approvedAt:'now',gitCheckpoint:before,
  evidenceSchema:1,harnessPlan:{engineer:'opencode'},opencodeDirectoryEditModel:model.id,directoryCapabilityPlan:{engineer:['edit']},
  assignmentIds:{engineer:'a'.repeat(24)},assignmentCheckpoints:{engineer:before},delegations:{engineer:'done'},specialists:['engineer'],
  assignmentAttempts:[{id:'a'.repeat(24),role:'engineer',kind:'initial',status:'dispatched'}],
  taskScope:scope.normalize({implementation:true,testing:false,directory_work:true,required_roles:['engineer']},true)};
 const row=failures.record(task,'engineer',failure,before,model.id,null,'now');
 assert.equal(row.retryEligible,true);assert.equal(task.assignmentAttempts[0].status,'unverified');assert.equal(failures.canRetry(task,'engineer',before),true);
 assert.equal(task.assignmentResults?.engineer,undefined);
 fs.writeFileSync(path.join(cwd,'partial.txt'),'unexpected');assert.equal(failures.canRetry(task,'engineer',checkpoint.inspect(cwd)),false);
 fs.unlinkSync(path.join(cwd,'partial.txt'));
 attempts.begin(task,'engineer','b'.repeat(24),'retry','now',{nativeRetry:true});
 assignments.start(task,'engineer','b'.repeat(24),checkpoint.inspect(cwd),'now',{nativeRetry:true});
 assert.equal(task.assignmentAttempts.at(-1).id,'b'.repeat(24));assert.equal(task.nativeSafeRetries.engineer,1);assert.equal(failures.retryCandidate(task,'engineer'),false);
});