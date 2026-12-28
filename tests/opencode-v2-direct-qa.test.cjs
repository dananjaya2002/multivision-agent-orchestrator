'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {approvedDirectQa,qaProfile,runPreparedDirectQa}=require('../src/runtimes/opencode-v2-direct-qa.cjs');
const {NATIVE_TOOL,createQaTool,qaToolOutput}=require('../src/runtimes/opencode-v2-qa-tool.cjs');

function setup(t){
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-direct-qa-test-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const file='probe.txt';
 fs.writeFileSync(path.join(cwd,file),'synthetic check fixture');
 const model='localtrial/qwen3-instruct-4b',fileHash=approvedDirectQa({cwd,file,model,expectedHash:'0'.repeat(64)}).hash;
 return {cwd,file,model,fileHash,expectedHash:fileHash,nonce:'a'.repeat(32),id:'ses_direct_qa_fixture',agent:'build'};
}
function fake(input,change=()=>{},observed='PASS'){
 let prompt;
 return async args=>{
  if(args[1]==='run'){
   assert.deepEqual(args.slice(0,-1),['--standalone','run','--session',input.id,'--model',input.model,'--agent','build','--']);
   prompt=args.at(-1);
   assert.equal(prompt.includes(input.nonce),false);
   return;
  }
  assert.deepEqual(args,['session','export',input.id,'--standalone']);
  const {cwd,id,agent,model,nonce}=input,now=Date.now();
  const [providerID,modelID]=model.split('/'),ref={providerID,id:modelID};
  const raw={info:{id,location:{directory:cwd},agent,model:ref,outcome:'succeeded',time:{idle:now+10}},messages:[
   {id:'msg_direct_user',type:'user',text:prompt,files:[],time:{created:now}},
   {id:'msg_direct_tool',type:'assistant',agent,model:ref,finish:'tool-calls',time:{created:now+1,completed:now+5},content:[
    {id:'direct_qa',type:'tool',name:NATIVE_TOOL,time:{created:now+2,ran:now+3,completed:now+4},
     state:{status:'completed',input:{},content:[{type:'text',text:qaToolOutput(nonce,observed)}]}}
   ]},
   {id:'msg_direct_final',type:'assistant',agent,model:ref,finish:'stop',time:{created:now+6,completed:now+8},content:[{type:'text',text:observed}]},
   {id:'msg_direct_idle',type:'idle',outcome:'succeeded',time:{created:now+10}}
  ]};
  change(raw);
  return JSON.stringify(raw);
 };
}
test('QA exposes one zero-argument local tool and denies shell, read, edit and all other actions',t=>{
 const input=setup(t),profile=qaProfile(input),handle=createQaTool(input);
 assert.deepEqual(profile.permissions,[{action:'*',resource:'*',effect:'deny'},
  {action:NATIVE_TOOL,resource:'*',effect:'allow'}]);
 const server=profile.mcp.servers.mvqa;
 assert.equal(server.type,'local');
 assert.equal(server.codemode,false);
 assert.equal(server.command[0],process.execPath);
 assert.deepEqual(handle({jsonrpc:'2.0',id:1,method:'tools/list'}).result.tools[0].inputSchema,{
  type:'object',properties:{},additionalProperties:false
 });
 const call=args=>handle({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'check',arguments:args}});
 assert.equal(call({}).result.content[0].text,qaToolOutput(input.nonce,'PASS'));
 assert.equal(call({path:'../unrelated.txt'}).error.code,-32602);
 fs.appendFileSync(path.join(input.cwd,input.file),'unexpected');
 assert.equal(call({}).result.content[0].text,qaToolOutput(input.nonce,'STALE'));
});
test('QA passes only with exact native zero-argument tool evidence, correct status and CLI return',async t=>{
 const input=setup(t);
 const result=await runPreparedDirectQa({...input,run:fake(input)});
 assert.equal(result.result,'passed');
 assert.match(result.receiptHash,/^[a-f0-9]{64}$/);
 assert.equal(JSON.stringify(result).includes(input.nonce),false);
 for(const change of [
  r=>{r.messages[1].content[0].name='shell';},
  r=>{r.messages[1].content[0].state.input.path='unrelated.txt';},
  r=>{r.messages[1].content[0].state.content[0].text=qaToolOutput('b'.repeat(32),'PASS');},
  r=>{r.messages[2].content[0].text='FAIL';},
  r=>{r.messages[1].content[0].state.content[0].text=42;},
  r=>{r.messages[3].outcome='failed';}
 ]){
  assert.equal((await runPreparedDirectQa({...input,run:fake(input,change)})).result,'failed');
 }
});
test('a genuine not-matching fixture gives a verified failed check rather than a pass',async t=>{
 const input={...setup(t),expectedHash:'0'.repeat(64)};
 const handle=createQaTool(input),result=handle({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'check'}});
 assert.equal(result.result.content[0].text,qaToolOutput(input.nonce,'FAIL'));
 const probe=await runPreparedDirectQa({...input,run:fake(input,undefined,'FAIL')});
 assert.equal(probe.result,'failed');
 assert.match(probe.receiptHash,/^[a-f0-9]{64}$/);
});
