'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {acknowledged,bootstrapFailure,waitForAcknowledgment,ownedPaneOutput,transcriptAcknowledgment}=require('../src/sessions/role-acknowledgment.cjs');
const c=require('../src/common.cjs');
const token='ROLE_READY_123456abcdef',rec={name:'owned',paneId:'w9:p2',workspaceId:'w9'};
const live={name:rec.name,pane_id:rec.paneId,workspace_id:rec.workspaceId,interactive_ready:true,agent_status:'done'};
test('only the unique assistant acknowledgment counts, never the echoed prompt or stale reply',()=>{
 assert.equal(acknowledged('› Reply exactly '+token,token),false);
 assert.equal(acknowledged('• ROLE_READY_000000000000',token),false);
 assert.equal(acknowledged('  • '+token+'\n',token),true);
 assert.equal(acknowledged('• ROLE_READY_1234\n  56abcdef',token),true);
});
test('native transcript proof ignores echoed prompts, other projects and other sessions',()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hso-ack-')),now=new Date().toISOString(),cwd=path.join(home,'project');
 const dir=path.join(home,'sessions',...now.slice(0,10).split('-'));fs.mkdirSync(dir,{recursive:true});
 const record={...rec,cwd,initializationAttemptedAt:now},file=path.join(dir,'test.jsonl');
 const write=(role,project=cwd)=>fs.writeFileSync(file,[{type:'session_meta',payload:{id:'thread-one',cwd:project}},
  {timestamp:now,type:'response_item',payload:{role,content:[{type:'output_text',text:token}]}}].map(JSON.stringify).join('\n'));
 try{
  write('user');assert.equal(transcriptAcknowledgment(record,token,{},home),null);
  write('assistant',path.join(home,'other'));assert.equal(transcriptAcknowledgment(record,token,{},home),null);
  write('assistant');assert.equal(transcriptAcknowledgment(record,token,{agent_session:{kind:'id',value:'other'}},home),null);
  assert.equal(transcriptAcknowledgment(record,token,{},home),'thread-one');
 }finally{fs.rmSync(home,{recursive:true,force:true});}
});
test('queued startup is observed without a second prompt; acknowledgment also requires settled identity',async()=>{
 let reads=0,checks=0;
 const result=await waitForAcknowledgment(rec,token,{read:async()=>++reads<3?'› '+token+'\nWaiting for startup':'• '+token,
  get:async()=>({result:{agent:{...live,agent_status:++checks<4?'working':'done'}}}),pause:async()=>{},timeoutMs:1000});
 assert.equal(result.agent_status,'done');assert.equal(reads,4);
});
test('bootstrap failure, blocked state, wrong identity and missing acknowledgment fail closed',async()=>{
 const fatal='Unsent draft:\nError: account/read failed during TUI bootstrap: account/read failed: workspace routing discovery timed out (code -32603)';
 assert.match(bootstrapFailure(fatal),/workspace routing/);
 const options={read:async()=>fatal,get:async()=>({result:{}}),exitVerified:async()=>true,pause:async()=>{},timeoutMs:0};
 await assert.rejects(waitForAcknowledgment(rec,token,options),/bootstrap failed/);
 await assert.rejects(waitForAcknowledgment(rec,token,{...options,read:async()=> '• '+token,get:async()=>({result:{agent:{...live,agent_status:'blocked'}}})}),/blocked/);
 await assert.rejects(waitForAcknowledgment(rec,token,{...options,read:async()=> '• '+token,get:async()=>({result:{agent:{...live,pane_id:'other'}}})}),/identity mismatch/);
 await assert.rejects(waitForAcknowledgment(rec,token,{...options,read:async()=> '› '+token}),/will not be resent/);
});
test('historical bootstrap text cannot fail a newly acknowledged live agent',async()=>{
 const result=await waitForAcknowledgment(rec,token,{read:async()=> 'Error: account/read failed during TUI bootstrap: workspace routing discovery timed out\n• '+token,
  get:async()=>({result:{agent:live}}),exitVerified:async()=>false,timeoutMs:0});
 assert.equal(result.name,rec.name);
});
test('a slow screen read cannot invalidate native proof; warning viewer is closed without resending',async()=>{
 let reads=0,dismissed=0;
 const result=await waitForAcknowledgment(rec,token,{read:async()=>{reads++;if(reads===1)throw new Error('snapshot timeout');return reads===2?'Warnings · 1\nkeep & next':'› Ask Codex to do anything';},
  get:async()=>({result:{agent:live}}),transcript:async()=> 'verified-thread',dismissViewer:async()=>{dismissed++;},pause:async()=>{},timeoutMs:1000});
 assert.equal(result.acknowledgmentTranscriptId,'verified-thread');
 assert.equal(reads,3);assert.equal(dismissed,1);
});
test('diagnostic fallback reads only the recorded owned pane and rejects reassignment',async()=>{
 const originalHerdr=c.herdr,originalRead=c.readHerdrPane;
 let agents=[],reads=0;
 c.herdr=async args=>({result:args[0]==='agent'?{agents}:{pane:{pane_id:rec.paneId,workspace_id:rec.workspaceId}}});
 c.readHerdrPane=async paneId=>{assert.equal(paneId,rec.paneId);reads++;return 'Unsent draft: bootstrap failed';};
 try{
  assert.match(await ownedPaneOutput(rec),/bootstrap failed/);
  agents=[{pane_id:rec.paneId,name:'someone-else'}];
  await assert.rejects(ownedPaneOutput(rec),/reassigned/);assert.equal(reads,1);
 }finally{c.herdr=originalHerdr;c.readHerdrPane=originalRead;}
});
