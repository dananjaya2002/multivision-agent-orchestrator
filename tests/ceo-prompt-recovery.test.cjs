'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('late Codex reply survives a failed Herdr wait without sending the task twice',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hso-ceo-prompt-')),project=path.join(home,'repo');
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 fs.mkdirSync(project);
 process.env.CODEX_HOME=path.join(home,'codex');
 process.env.HSO_CONFIG=path.join(home,'organization.json');
 process.env.HSO_DATA_DIR=path.join(home,'hso');
 process.env.HSO_TEST_MODE='1';
 process.env.HSO_MOCK_HERDR=path.join(home,'mock.cjs');
 process.env.HSO_MOCK_HERDR_STATE=path.join(home,'mock.json');
 const marker='FIXTURE_LATE_README_98371';
 fs.writeFileSync(path.join(project,'README.md'),marker+'\n');
 fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:false,
  agents:['ceo','qa','engineer'].map(role=>({role,model:'gpt-6.1-sol',effort:'low'})),
  projects:[{key:'trial',label:'Trial',path:project}]}));
 fs.writeFileSync(process.env.HSO_MOCK_HERDR,
  fs.readFileSync(path.join(__dirname,'mock-herdr.cjs'),'utf8')
   .replace("a.agent_status='done';reply({type:'agent_prompted',agent:a});",dispatchFailure.toString()+"\n if(args.includes('--wait')) return dispatchFailure();\n a.agent_status='done';reply({type:'agent_prompted',agent:a});")
   .replace("if(entity==='agent' && op==='list')reply({agents:s.agents,type:'agent_list'});",
     "if(entity==='agent' && op==='list'){("+settleTurn.toString()+")();reply({agents:s.agents,type:'agent_list'});}"));
 const m=require('../src/manager.cjs'),runner=require('../src/runner.cjs'),history=require('../src/tasks/task-history.cjs');
 const sid='read_only_fixture_owner_123';
 await m.registerSession({session_id:sid,cwd:project});
 const task=await m.requestTask({session_id:sid,project_key:'trial',goal:'Read the fixture README',task_scope:{implementation:false,testing:false}});
 await runner.runSession(sid);
 assert.equal(history.status(sid,task.task_id).state,'reported');
 assert.match(history.report(sid,task.task_id).report_excerpt,new RegExp(marker));
 const calls=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8')).calls;
 assert.equal(calls.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[3].includes('OWNER GOAL:')).length,1);
 const terminalErrorState=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));
 terminalErrorState.failNativeTurn=true;
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(terminalErrorState));
 const failed=await m.requestTask({session_id:sid,project_key:'trial',goal:'Run a turn that ends in a native error',task_scope:{implementation:false,testing:false}});
 await runner.runSession(sid);
 assert.equal(history.status(sid,failed.task_id).state,'failed');
 assert.doesNotMatch(history.report(sid,failed.task_id).report_excerpt,new RegExp(marker));
 // Same name and pane, but a different occupant: do not expose its output.
 const state=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));
 state.failNativeTurn=false;state.replaceOnPromptWait=true;
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(state));
 const second=await m.requestTask({session_id:sid,project_key:'trial',goal:'Inspect another fixture item',task_scope:{implementation:false,testing:false}});
 await runner.runSession(sid);
 assert.equal(history.status(sid,second.task_id).state,'needs_attention');
 const report=history.report(sid,second.task_id).report_excerpt;
 assert.match(report,/delivery of this task could not be verified/);
 assert.doesNotMatch(report,/UNRELATED_REPLACEMENT_OUTPUT|FIXTURE_LATE_README_98371/);
 const all=JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8')).calls;
 assert.equal(all.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[3].includes('OWNER GOAL:')).length,3);
});
function dispatchFailure(){
 const id='1234abcd-5678-4abc-9123-000000000002';
 const t=fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8');
 const saved=JSON.parse(t);
 const greeting=saved.calls.findLast(x=>x[0]==='agent'&&x[1]==='prompt'&&x[3].includes('ROLE_READY_'));
 const token=greeting[3].match(/ROLE_READY_[a-f0-9]{12}/)[0];
 const timestamp=new Date().toISOString();
 const dir=path.join(process.env.CODEX_HOME,'sessions',...timestamp.slice(0,10).split('-'));
 fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'rollout-'+id+'.jsonl');
 const msg=(role,type,text,phase)=>({timestamp,type:'response_item',payload:{type:'message',role,phase,content:[{type,text}]}});
 const rows=[{type:'session_meta',payload:{id,cwd:a.cwd,base_instructions:'x'.repeat(28934)}},msg('assistant','output_text',token,'final_answer'),
  {type:'event_msg',payload:{type:'task_started',turn_id:'current'}},msg('user','input_text',args[3])];
 fs.writeFileSync(file,rows.map(JSON.stringify).join('\n')+'\n');
 s.delay={file,name,lookups:0};
 a.agent_status='working';
 // No reply is visible in the pane at the time the command fails.
 s[name+'_output']='Codex is still working.';
 if(s.replaceOnPromptWait){a.terminal_id='different-terminal';s[name+'_output']='UNRELATED_REPLACEMENT_OUTPUT';}
 s.calls.push(args);save(s);
 console.error(JSON.stringify({error:{code:'agent_prompt_stalled',message:'no working state seen during prompt wait'}}));process.exit(1);
}
function settleTurn(){
 if(!s.delay||++s.delay.lookups<2)return;
 const {file,name}=s.delay;
 const agent=s.agents.find(x=>x.name===name),text=fs.readFileSync(path.join(agent.cwd,'README.md'),'utf8').trim();
 const rows=[{type:'response_item',payload:{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text}]}},
  {type:'event_msg',payload:{type:'task_complete',turn_id:'current',error:s.failNativeTurn?{message:'private fixture error'}:null}}];
 fs.appendFileSync(file,rows.map(JSON.stringify).join('\n')+'\n');
 agent.agent_status='done';delete s.delay;
}

for(const scenario of ['late','absent','cancel','deadline','replacement']){
 test('prompt discovery: '+scenario,async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mv-discovery-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const previous=process.env.CODEX_HOME;
  process.env.CODEX_HOME=home;
  t.after(()=>{if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;});
  const c=require('../src/common.cjs'),owned=require('../src/sessions/owned-agent.cjs');
  const id='1234abcd-5678-4abc-9123-000000000002',tag='HERDR CEO TURN ID: fixture';
  const dir=path.join(home,'sessions'),file=path.join(dir,'rollout-'+id+'.jsonl');
  fs.mkdirSync(dir);
  const message=(role,text)=>({type:'response_item',payload:{type:'message',role,phase:'final_answer',
   content:[{type:role==='user'?'input_text':'output_text',text}]}});
  const event=type=>({type:'event_msg',payload:{type,turn_id:'new'}});
  const write=rows=>fs.appendFileSync(file,rows.map(JSON.stringify).join('\n')+'\n');
  write([{type:'session_meta',payload:{id,cwd:home}},message('assistant','ready'),
   event('task_started'),message('user','HERDR CEO TURN ID: unrelated'),message('assistant','unrelated'),event('task_complete')]);
  const before={terminal_id:'owned',agent_status:'idle',interactive_ready:true};
  const record={codexSessionId:id,initializationToken:'ready',cwd:home};
  let now=0,submitted=false,finished=false;
  const updates=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(c,'sleep',async ms=>{now+=ms;});
  t.mock.method(c,'herdr',async()=>assert.fail('must never resend'));
  t.mock.method(owned,'observe',async()=>{
   if(scenario==='replacement'&&now>=18000)return {...before,terminal_id:'other'};
   if(scenario==='late'&&now>=43000&&!submitted){write([event('task_started'),message('user',tag)]);submitted=true;}
   if(submitted&&now>=49000&&!finished){write([message('assistant','verified'),event('task_complete')]);finished=true;}
   return submitted&&!finished?{...before,agent_status:'working'}:before;
  });
  const result=require('../src/recovery/ceo-prompt-recovery.cjs').recover(record,before,tag,{
   deadline:scenario==='deadline'?2500:120000,active:async()=>{if(scenario==='cancel'&&now>=17500)throw Error('cancelled');},
   update:async status=>updates.push(status)});
  if(scenario==='late'){
   assert.equal((await result).final,'verified');
   assert.deepEqual(updates,['waiting_for_response','working']);
  }else{
   await assert.rejects(result,scenario==='cancel'?/cancelled/:scenario==='replacement'?/identity changed/:/delivery could not be verified/);
   if(scenario==='absent')assert.ok(now>=60000&&now<=120000);
   if(scenario==='deadline')assert.equal(now,2500);
  }
 });
}
