'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {approvedDirectRead,runPreparedDirectRead}=require('../src/runtimes/opencode-v2-direct-read.cjs');

function setup(t){
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-direct-read-test-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const file='probe.txt',marker='PRIVATE-FIXTURE-MARKER-9302',model='localtrial/qwen3-instruct-4b';
 fs.writeFileSync(path.join(cwd,file),marker);
 const fileHash=approvedDirectRead({cwd,file,model,marker}).hash;
 return {cwd,file,marker,model,fileHash,id:'ses_direct_fixture',agent:'build'};
}
function fakeRun(input,change=()=>{}){
 const calls=[];
 return {calls,run:async(args)=>{
  calls.push(args);
  if(args[1]==='run')return;
  const {cwd,file,model,marker,id,agent}=input,now=Date.now();
  const [providerID,modelID]=model.split('/');
  const ref={providerID,id:modelID};
  const raw={info:{id,location:{directory:cwd},agent,model:ref,outcome:'succeeded',time:{idle:now+10}},messages:[
   {id:'msg_direct_user',type:'user',text:calls[0].at(-1),files:[],time:{created:now}},
   {id:'msg_direct_tool',type:'assistant',agent,model:ref,finish:'tool-calls',time:{created:now+1,completed:now+5},content:[
    {id:'direct_read',type:'tool',name:'read',time:{created:now+2,ran:now+3,completed:now+4},
     state:{status:'completed',input:{path:file},content:[{type:'text',text:marker}]}}
   ]},
   {id:'msg_direct_final',type:'assistant',agent,model:ref,finish:'stop',time:{created:now+6,completed:now+8},content:[{type:'text',text:marker}]},
   {id:'msg_direct_idle',type:'idle',outcome:'succeeded',time:{created:now+10}}
  ]};
  change(raw);
  return JSON.stringify(raw);
 }};
}

test('the prepared direct run verifies a native read, exits and never exposes the marker in its prompt or public result',async t=>{
 const input=setup(t),fake=fakeRun(input);
 const result=await runPreparedDirectRead({...input,run:fake.run});
 assert.equal(result.result,'passed');
 assert.match(result.receiptHash,/^[a-f0-9]{64}$/);
 assert.equal(JSON.stringify(result).includes(input.marker),false);
 assert.deepEqual(fake.calls[0].slice(0,-1),['--standalone','run','--session',input.id,'--model',input.model,'--agent','build','--']);
 assert.equal(fake.calls[0].at(-1).includes(input.marker),false);
 assert.deepEqual(fake.calls[1],['session','export',input.id,'--standalone']);
});

test('wrong scope, model, marker, or session never passes and raw transcript is not returned',async t=>{
 const input=setup(t);
 for(const change of [
  raw=>{raw.info.id='ses_other_fixture';},
  raw=>{raw.info.model.id='different';},
  raw=>{raw.messages[1].content[0].state.input.path='other.txt';},
  raw=>{raw.messages[1].content.push({type:'tool',name:'shell'});},
  raw=>{raw.messages[2].content[0].text='Wrong marker';},
  ()=>{fs.writeFileSync(path.join(input.cwd,input.file),'changed');}
 ]){
  assert.equal((await runPreparedDirectRead({...input,run:fakeRun(input,change).run})).result,'failed');
 }
 assert.equal(approvedDirectRead(input),null);
});

test('the verified native read and final reply must corroborate the marker; ordinary prose is allowed',async t=>{
 const input=setup(t);
 const result=change=>runPreparedDirectRead({...input,run:fakeRun(input,change).run});
 assert.equal((await result(raw=>{raw.messages[2].content[0].text='The marker is '+input.marker+'.';})).result,'passed');
 assert.equal((await result(raw=>{raw.messages[2].content[0].text='The marker is '+input.marker+'-EXTRA.';})).result,'failed');
 assert.equal((await result(raw=>{raw.messages[1].content[0].state.content[0].text='The file did not contain a marker.';})).result,'failed');
 assert.equal((await result(raw=>{raw.messages[2].content[0].text=input.marker+' '+input.marker;})).result,'failed');
});

test('unsafe preflight, and a timed-out subprocess, are inconclusive',async t=>{
 const input=setup(t);
 assert.equal(approvedDirectRead({...input,file:'../probe.txt'}),null);
 assert.equal(approvedDirectRead({...input,marker:'bad\nmarker'}),null);
 let calls=0;
 const result=await runPreparedDirectRead({...input,run:async()=>{calls++;throw Object.assign(new Error(input.marker),{category:'operation timed out'});}});
 assert.equal(calls,1);
 assert.equal(result.result,null);
 assert.equal(JSON.stringify(result).includes(input.marker),false);
});
