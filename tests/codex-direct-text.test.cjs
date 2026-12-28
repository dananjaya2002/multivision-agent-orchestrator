'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {runDirectCodexText,readReceipt}=require('../src/runtimes/codex-direct-text.cjs');
const marker='MV-CODEX-E8B7C5D50F11',cwd=process.cwd(),model='gpt-6-luna';
const report=(text=marker,extra=[])=>[
 {type:'thread.started',thread_id:'1234abcd-5678-7abc-8123-000000000003'},
 {type:'turn.started'},...extra,{type:'item.completed',item:{type:'agent_message',text,phase:'final_answer'}},
 {type:'turn.completed',usage:{output_tokens:9}}
].map(x=>JSON.stringify(x)).join('\n');
test('Codex text check requires one successful tool-free answer and child exit',async()=>{
 let seen=false;
 const result=await runDirectCodexText({cwd,model,marker},{executable:'fixture-codex',run:async(exe,args,options)=>{
  seen=true;a.equal(exe,'fixture-codex');a.equal(options.cwd,cwd);a.ok(args.includes('--ignore-user-config'));
  a.ok(args.includes('--ignore-rules'));a.ok(args.includes('--ephemeral'));a.ok(args.includes('read-only'));
  for(const feature of ['hooks','apps','shell_tool','multi_agent_v2'])a.equal(args[args.indexOf(feature)-1],'--disable');
  a.equal(args[args.indexOf('--model')+1],model);
  return report();
 }});
 a.ok(seen);a.equal(result.result,'passed');a.match(result.receiptHash,/^[a-f0-9]{64}$/);
});
test('Codex may not pass with an incorrect marker, extra tool, reroute, or noncompletion',()=>{
 a.equal(readReceipt(report('WRONG'),marker),null);
 a.equal(readReceipt(report(marker,[{type:'item.completed',item:{type:'command_execution'}}]),marker),null);
 a.equal(readReceipt(report(marker,[{type:'model.rerouted'}]),marker),null);
 a.equal(readReceipt(report().split('\n').slice(0,-1).join('\n'),marker),null);
});
test('an undetected model slug cannot inject flags',async()=>{
 let called=false;const result=await runDirectCodexText({cwd,model:'--oss',marker},{executable:'fixture-codex',run:async()=>{called=true;}});
 a.equal(result.result,'failed');a.equal(called,false);
});