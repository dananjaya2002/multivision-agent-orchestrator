'use strict';

const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {approvedDirectEdit,runPreparedDirectEdit}=require('../src/runtimes/opencode-v2-direct-edit.cjs');

function setup(t){
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-direct-edit-test-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const input={cwd,file:'probe.txt',model:'localtrial/qwen3-instruct-4b',beforeMarker:'MV-BEFORE-9302',
  afterMarker:'MV-AFTER-9302',id:'ses_direct_fixture',agent:'build'};
 fs.writeFileSync(path.join(cwd,input.file),'Unchanged line\r\n'+input.beforeMarker+'\r\n');
 fs.writeFileSync(path.join(cwd,'other.txt'),'sentinel');
 return {...input,...approvedDirectEdit(input)};
}
function fake(input,change=()=>{},replacement){
 let prompt;
 return async args=>{
  if(args[1]==='run'){
   assert.deepEqual(args.slice(0,-1),['--standalone','run','--session',input.id,'--model',input.model,'--agent','build','--']);
   prompt=args.at(-1);
   fs.writeFileSync(path.join(input.cwd,input.file),replacement??'Unchanged line\r\n'+input.afterMarker+'\r\n');
   return;
  }
  assert.deepEqual(args,['session','export',input.id,'--standalone']);
  const {cwd,file,id,agent,model,beforeMarker,afterMarker}=input,now=Date.now();
  const [providerID,modelID]=model.split('/'),ref={providerID,id:modelID};
  const raw={info:{id,location:{directory:cwd},agent,model:ref,outcome:'succeeded',time:{idle:now+10}},messages:[
   {id:'msg_direct_user',type:'user',text:prompt,files:[],time:{created:now}},
   {id:'msg_direct_tool',type:'assistant',agent,model:ref,finish:'tool-calls',time:{created:now+1,completed:now+5},content:[
    {id:'direct_edit',type:'tool',name:'edit',time:{created:now+2,ran:now+3,completed:now+4},
     state:{status:'completed',input:{path:file,oldString:beforeMarker,newString:afterMarker},content:[{type:'text',text:'edited'}]}}
   ]},
   {id:'msg_direct_final',type:'assistant',agent,model:ref,finish:'stop',time:{created:now+6,completed:now+8},content:[{type:'text',text:'Exact edit complete'}]},
   {id:'msg_direct_idle',type:'idle',outcome:'succeeded',time:{created:now+10}}
  ]};
  change(raw);
  return JSON.stringify(raw);
 };
}
test('direct Engineer requires the exact edit call and expected bytes after verified CLI return',async t=>{
 const input=setup(t);
 const result=await runPreparedDirectEdit({...input,run:fake(input)});
 assert.equal(result.result,'passed');
 assert.match(result.receiptHash,/^[a-f0-9]{64}$/);
 assert.equal(fs.readFileSync(path.join(input.cwd,'other.txt'),'utf8'),'sentinel');
});
test('wrong target, mutation, extra tool or altered bytes cannot pass',async t=>{
 const input=setup(t),fixture='Unchanged line\r\n'+input.beforeMarker+'\r\n';
 for(const [change,replacement] of [
  [r=>{r.messages[1].content[0].state.input.path='other.txt';}],
  [r=>{r.messages[1].content[0].state.input.oldString='wrong';}],
  [r=>{r.messages[1].content.push({type:'tool',name:'shell'});}],
  [()=>{},'Unexpected prefix\r\n'+input.afterMarker+'\r\n']
 ]){
  fs.writeFileSync(path.join(input.cwd,input.file),fixture);
  assert.equal((await runPreparedDirectEdit({...input,run:fake(input,change,replacement)})).result,'failed');
 }
});
test('ambiguous, modified or unsafe edit inputs fail before invoking the private CLI',async t=>{
 const input=setup(t);
 assert.equal(approvedDirectEdit({...input,file:'../probe.txt'}),null);
 assert.equal(approvedDirectEdit({...input,afterMarker:'Same file?' }),null);
 assert.equal(approvedDirectEdit({...input,fileHash:'0'.repeat(64)}),null);
 fs.appendFileSync(path.join(input.cwd,input.file),input.beforeMarker);
 let calls=0;
 assert.equal((await runPreparedDirectEdit({...input,run:async()=>{calls++;}})).result,null);
 assert.equal(calls,0);
});

test('one completed auto-compaction after the exact scoped edit preserves native proof; other forms fail closed',async t=>{
 const input=setup(t),fixture='Unchanged line\r\n'+input.beforeMarker+'\r\n';
 const compact=r=>({id:'msg_direct_compact',type:'compaction',status:'completed',reason:'auto',model:r.messages[1].model,summary:'Private bounded summary',time:{created:r.messages[1].time.completed}});
 const variants=[
  [r=>r.messages.splice(2,0,compact(r)),'passed'],
  [r=>r.messages.splice(2,0,{...compact(r),metadata:{keepID:r.messages[0].id}}),'passed'],
  [r=>r.messages.splice(2,0,{...compact(r),metadata:{keepID:r.messages[2].id}}),'failed'],
  [r=>r.messages.splice(2,0,{...compact(r),metadata:{keepID:r.messages[0].id,tool:'write'}}),'failed'],
  [r=>r.messages.splice(2,0,{...compact(r),status:'pending'}),'failed'],
  [r=>r.messages.splice(2,0,{...compact(r),content:[{type:'tool',name:'write'}]}),'failed'],
  [r=>r.messages.splice(1,0,compact(r)),'failed'],
  [r=>r.messages.splice(2,0,{...compact(r),time:{created:1}}),'failed'],
  [r=>r.messages.splice(2,0,compact(r),{...compact(r),id:'msg_direct_compact2'}),'failed'],
  [r=>r.messages.splice(2,0,{...compact(r),model:{id:'foreign',providerID:'other'}}),'failed']
 ];
 for(const [change,expected] of variants){fs.writeFileSync(path.join(input.cwd,input.file),fixture);assert.equal((await runPreparedDirectEdit({...input,run:fake(input,change)})).result,expected);}
});
