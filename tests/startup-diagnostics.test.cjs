'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {startWithDiagnostics,summarizeExplanation}=require('../src/diagnostics/startup-diagnostics.cjs');

test('startup failure retains bounded observations without sensitive process or error text',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hso-diagnostics-'));
 const rec={role:'ceo',name:'owned',paneId:'w1:p1',workspaceId:'w1'};
 let phase='before';const calls=[];
 const probe=async args=>{
  calls.push(args);
  if(args[0]==='pane')return {result:{process_info:{shell_pid:1,foreground_process_group_id:2,
   foreground_processes:[{pid:2,name:'node.exe',cmdline:'SECRET',argv:['SECRET']}]}}};
  if(phase==='after')throw new Error('SECRET');
  return {result:{agent:{pane_id:rec.paneId,agent_status:'idle',launch_pending:true,private:'SECRET'}}};
 };
 try{
  const failure=new Error('original startup timeout');
  await assert.rejects(startWithDiagnostics(rec,dir,async()=>{
   phase='during';await new Promise(r=>setTimeout(r,30));phase='after';throw failure;
  },{probe,readScreen:async()=> '› Ask Codex to do anything SECRET',intervalMs:5}),e=>e===failure);
  const raw=fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0]),'utf8');
  const rows=raw.trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(x=>x.stage==='during'&&x.launch_pending));
  assert.ok(rows.some(x=>x.kind==='screen'&&x.prompt_visible));
  assert.ok(rows.some(x=>x.stage==='after'&&x.probe_failed));
  assert.equal(rows.at(-1).outcome,'failed');
  assert.doesNotMatch(raw,/SECRET|cmdline|argv/);
  assert.ok(calls.every(x=>['get','process-info','explain'].includes(x[1])));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('explanation capture preserves classification without copying terminal evidence',()=>{
 const summary=summarizeExplanation({state:'idle',agent:'codex',matched_rule:{id:'osc_title_idle',evidence:'SECRET'},
  visible:{idle:true,working:false,blocker:false},evaluated_rules:[{region:'SECRET'}]});
 assert.equal(summary.matched_rule_id,'osc_title_idle');assert.equal(summary.visible_idle,true);
 assert.doesNotMatch(JSON.stringify(summary),/SECRET/);
});

test('diagnostic probe failures neither fail successful startup nor leave sampling running',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hso-diagnostics-'));
 let calls=0;
 try{
  const result=await startWithDiagnostics({role:'ceo',name:'owned',paneId:'w1:p1'},dir,
   async()=>({started:true}),{probe:async()=>{calls++;throw new Error('unavailable');},readScreen:async()=>'',intervalMs:5});
  assert.deepEqual(result,{started:true});
  const count=calls;await new Promise(r=>setTimeout(r,20));assert.equal(calls,count);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
