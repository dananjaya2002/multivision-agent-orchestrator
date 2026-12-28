'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {verifyCeoDelegationTurn}=require('../src/runtimes/opencode-v2-ceo-evidence.cjs');
const hash=text=>createHash('sha256').update(text).digest('hex');

function fixture(t){
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'mv-ceo-evidence-'));
 t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
 const role='notetaker',id='ses_ceo_fixture',prompt='One reviewed coordination task',taskId='abcde12345',assignmentId='a'.repeat(24);
 const report='This is the owned worker report.',agent='build',ref={providerID:'localtrial',id:'qwen3-instruct-4b'};
 const options={id,cwd,agent,model:'localtrial/qwen3-instruct-4b',hash:hash(prompt),taskId,role,assignmentId,workerReportHash:hash(report),notBefore:100};
 const makeCall=(name,input,output,i)=>{
  const time=101+5*i;
  return {id:'msg_call_'+name,type:'assistant',agent,model:ref,finish:'tool-calls',time:{created:time,completed:time+4},content:[
   {type:'tool',id:'call_'+name,name:'multivision_ceo_'+name,time:{created:time+1,ran:time+2,completed:time+3},
    state:{status:'completed',input,content:[{type:'text',text:output}]}}
  ]};
 };
 const events=[{id:'msg_ceo_user',type:'user',text:prompt,files:[],time:{created:100}},
  makeCall('list_workers',{},JSON.stringify({task_id:taskId}),0),
  makeCall('request_worker',{role,detail:'Allocate one reviewed role.'},JSON.stringify({role}),1),
  makeCall('delegate_worker',{role,detail:'Read the exact approved file.'},JSON.stringify({role,assignment_id:assignmentId}),2),
  makeCall('worker_status',{role},JSON.stringify({role,status:'done'}),3),
  makeCall('read_worker_report',{role},report,4),
  {id:'msg_ceo_final',type:'assistant',agent,model:ref,finish:'stop',time:{created:127,completed:128},content:[{type:'text',text:'I collected the owned specialist report.'}]},
  {id:'msg_ceo_idle',type:'idle',outcome:'succeeded',time:{created:129}}];
 return {options,raw:{info:{id,agent,model:ref,location:{directory:cwd},outcome:'succeeded',time:{idle:129}},messages:events}};
}

test('the exact task, managed worker receipt and native OpenCode broker sequence verify together',t=>{
 const {options,raw}=fixture(t);
 const result=verifyCeoDelegationTurn(JSON.stringify(raw),options);
 assert.equal(result.evidence.assignmentId,options.assignmentId);
 assert.equal(result.evidence.workerReportHash,options.workerReportHash);
 assert.match(result.evidence.receiptHash,/^[a-f0-9]{64}$/);
});

test('another model, tool, task, specialist or report does not pass',t=>{
 const {options,raw}=fixture(t);
 for(const change of [
  r=>{r.messages[3].content[0].name='shell';},
  r=>{r.messages[2].content[0].state.input.role='engineer';},
  r=>{r.messages[3].content[0].state.content[0].text='{"role":"notetaker","assignment_id":"bbbbbbbbbbbbbbbbbbbbbbbb"}';},
  r=>{r.messages[1].content[0].state.content[0].text='{"task_id":"1234567890"}';},
  r=>{r.messages[5].content[0].state.content[0].text='Different worker report';},
  r=>{r.messages[6].model.id='other';},
  r=>{r.messages[1].content.push({type:'tool',name:'shell'});},
  r=>{r.messages.pop();},
  r=>{r.info.id='ses_other_fixture';}
 ]){
  const copy=structuredClone(raw);change(copy);
  assert.equal(verifyCeoDelegationTurn(JSON.stringify(copy),options),null);
 }
});

test('synthetic proof requires the same literal marker in the delegation and both native reports',t=>{
 const {options,raw}=fixture(t),proof='MV-A1B2C3D4',line='MARKER: '+proof;
 options.probeMarker=proof;
 raw.messages[3].content[0].state.input.detail='Return the literal marker '+proof+'.';
 raw.messages[5].content[0].state.content[0].text=line+'\nAssignment complete.';
 raw.messages[6].content[0].text=line;
 options.workerReportHash=hash(raw.messages[5].content[0].state.content[0].text);
 assert.ok(verifyCeoDelegationTurn(JSON.stringify(raw),options));
 const badFinal=structuredClone(raw);badFinal.messages[6].content[0].text='I returned the marker '+proof+'.';
 assert.equal(verifyCeoDelegationTurn(JSON.stringify(badFinal),options),null);
 const badDelegation=structuredClone(raw);badDelegation.messages[3].content[0].state.input.detail='Return the marker already mentioned.';
 assert.equal(verifyCeoDelegationTurn(JSON.stringify(badDelegation),options),null);
 const badReport=structuredClone(raw);badReport.messages[5].content[0].state.content[0].text='The marker was returned.';
 assert.equal(verifyCeoDelegationTurn(JSON.stringify(badReport),{...options,workerReportHash:hash('The marker was returned.')}),null);
 assert.equal(verifyCeoDelegationTurn(JSON.stringify(raw),{...options,probeMarker:'x'}),null);
});
