'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {reconcile}=require('../src/runtimes/opencode-v2-startup-recovery.cjs');
const record={name:'reviewed-editor',paneId:'w1:p2',workspaceId:'w1',tabId:'w1:t2',cwd:'C:\\fixture',opencodeSessionId:'ses_reviewed_fixture',opencodeV2:{terminalId:'terminal',shellPid:123}};
const pane={pane_id:record.paneId,workspace_id:record.workspaceId,tab_id:record.tabId,terminal_id:record.opencodeV2.terminalId,cwd:record.cwd};
const live={name:record.name,pane_id:record.paneId,workspace_id:record.workspaceId,terminal_id:record.opencodeV2.terminalId,agent:'opencode',agent_session:{kind:'id',source:'herdr:opencode',value:record.opencodeSessionId},agent_status:'idle',interactive_ready:true,cwd:record.cwd};
const processInfo={pane_id:record.paneId,shell_pid:123,foreground_process_group_id:456,foreground_processes:[{pid:456,name:'opencode.exe'}]};
const visible=(overrides={})=>({roster:[{...live}],pane:{...pane},processInfo:structuredClone(processInfo),...overrides});
function harness(samples,{active=()=>true}={}){let time=0,reads=0;return {run:()=>reconcile(record,{observe:async()=>samples[Math.min(reads++,samples.length-1)],active,sleep:async ms=>{time+=ms;},now:()=>time,timeoutMs:1000,intervalMs:100,assertDirectory:(_record,actual)=>assert.equal(actual,record.cwd)}),reads:()=>reads,time:()=>time};}
test('one ambiguous start is reconciled only after the original owned native session is ready twice',async()=>{
 const noAgent=visible({roster:[],processInfo:{...processInfo,foreground_process_group_id:123,foreground_processes:[{pid:123,name:'powershell.exe'}]}});
 const transitioning=visible({roster:[{...live,name:undefined,agent_session:null,agent_status:'unknown',interactive_ready:false}]});
 const h=harness([null,noAgent,transitioning,visible(),visible()]),result=await h.run();
 assert.equal(result.result.type,'agent_start_reconciled');
 assert.equal(result.result.agent.agent_session.value,record.opencodeSessionId);assert.equal(h.reads(),5);
});
test('foreign name, pane, terminal, session or replaced shell is not retried or adopted',async()=>{
 for(const sample of [
  visible({roster:[{...live,name:'foreign'}]}),
  visible({roster:[{...live,pane_id:'w1:p3'}]}),
  visible({roster:[{...live,terminal_id:'foreign'}]}),
  visible({roster:[{...live,agent_session:{...live.agent_session,value:'ses_foreign_fixture'}}]}),
  visible({pane:{...pane,terminal_id:'foreign'}}),
  visible({processInfo:{...processInfo,shell_pid:999}}),
  visible({roster:[{...live},{...live}]}),
  visible({roster:[{...live,agent_status:'blocked'}]})
 ]){const h=harness([sample,visible(),visible()]);await assert.rejects(h.run(),/identity|foreign|changed|blocked|ambiguous|shell/i);assert.equal(h.reads(),1);}
});
test('missing readiness is bounded and an ended owner prevents reconciliation',async()=>{
 const wait=harness([visible({roster:[]})]);await assert.rejects(wait.run(),/not verified|inspect/i);assert.equal(wait.time(),1000);assert.equal(wait.reads(),10);
 const ended=harness([visible()],{active:()=>false});await assert.rejects(ended.run(),/owner.*ended/i);assert.equal(ended.reads(),0);
 let calls=0;const endedAfterProbe=harness([visible()],{active:()=>++calls===1});await assert.rejects(endedAfterProbe.run(),/owner.*ended/i);
});
test('ready observation with changed foreground process never completes ambiguous launch reconciliation',async()=>{
 const h=harness([visible(),visible({processInfo:{...processInfo,foreground_process_group_id:789,foreground_processes:[{pid:789,name:'opencode.exe'}]}})]);
 await assert.rejects(h.run(),/identity|changed/i);assert.equal(h.reads(),2);
});

test('ambiguous CLI failure runs exactly one launch then observes, while an ordinary success does not reconcile',async()=>{
 const {launchOrReconcile}=require('../src/runtimes/opencode-v2-startup-recovery.cjs');
 let launches=0,observations=0,time=0;
 const options={launch:async()=>{launches++;throw Error('herdr.exe agent start failed (exit 1)');},observe:async()=>{observations++;return observations===1?null:visible();},active:()=>true,sleep:async ms=>{time+=ms;},now:()=>time,timeoutMs:1000,intervalMs:100,assertDirectory:(_record,actual)=>assert.equal(actual,record.cwd)};
 const healed=await launchOrReconcile(record,options);assert.equal(healed.recovered,true);assert.equal(launches,1);assert.equal(observations,3);
 const ordinary=await launchOrReconcile(record,{...options,launch:async()=>({result:{type:'agent_started'}}),observe:async()=>assert.fail('successful CLI launch should not use error reconciliation')});
 assert.equal(ordinary.recovered,false);assert.equal(ordinary.response.result.type,'agent_started');
 const wrong=await assert.rejects(launchOrReconcile(record,{...options,observe:async()=>visible({pane:{...pane,terminal_id:'foreign'}})}),/identity changed/i);
 assert.equal(launches,2,'never issue a second start on either call');
});
test('a previously ready original observation becoming unavailable cannot be adopted later',async()=>{
 const h=harness([visible(),null,visible(),visible()]);
 await assert.rejects(h.run(),/identity became unavailable/i);assert.equal(h.reads(),2);
});

test('a lost name can be restored exactly once only on two stable ready observations of the original unnamed native session',async()=>{
 const {reconcile}=require('../src/runtimes/opencode-v2-startup-recovery.cjs');
 const unnamed=()=>visible({roster:[{...live,name:null}]});
 let ticks=0,reads=0,renames=0,renamed=false;
 const result=await reconcile(record,{observe:async()=>{reads++;return renamed?visible():unnamed();},active:()=>true,sleep:async ms=>{ticks+=ms;},now:()=>ticks,timeoutMs:1000,intervalMs:100,assertDirectory:(_record,actual)=>assert.equal(actual,record.cwd),rename:async (paneId,expected)=>{assert.equal(reads,2);assert.equal(paneId,record.paneId);assert.equal(expected,record.name);renames++;renamed=true;}});
 assert.equal(result.result.type,'agent_start_reconciled');assert.equal(result.result.agent.name,record.name);
 assert.equal(renames,1);assert.equal(reads,4,'two fresh named observations after metadata rename');
});
test('lost rename response is observed only, never repeated; collision and wrong session cannot authorize a rename',async()=>{
 const {reconcile}=require('../src/runtimes/opencode-v2-startup-recovery.cjs');
 for(const mismatch of [
  visible({roster:[{...live,name:null,agent_session:{...live.agent_session,value:'ses_foreign_fixture'}}]}),
  visible({roster:[{...live,name:null},{...live,pane_id:'w1:p9',terminal_id:'foreign'}]}),
  visible({roster:[{...live,name:'different-owner'}]})
 ]){
  let renamed=0;
  await assert.rejects(reconcile(record,{observe:async()=>mismatch,active:()=>true,sleep:async()=>{},now:()=>0,timeoutMs:1000,intervalMs:100,assertDirectory:()=>{},rename:async()=>{renamed++;}}),/identity|ambiguous|foreign/i);
  assert.equal(renamed,0);
 }
 let ticks=0,renames=0,reads=0;
 const opts={observe:async()=>{reads++;return visible({roster:[{...live,name:null}]});},active:()=>true,sleep:async ms=>{ticks+=ms;},now:()=>ticks,timeoutMs:500,intervalMs:100,assertDirectory:()=>{},rename:async()=>{renames++;throw Error('rename response lost');}};
 await assert.rejects(reconcile(record,opts),/not verified|inspect/i);assert.equal(renames,1);assert.equal(ticks,500);
});

test('an ambiguous rename response is accepted only after independent named readiness and never resent',async()=>{
 let time=0,reads=0,renames=0;const result=await reconcile(record,{
  observe:async()=>{reads++;return visible({roster:[{...live,name:renames?record.name:null}]});},active:()=>true,sleep:async ms=>{time+=ms;},now:()=>time,timeoutMs:1000,intervalMs:100,assertDirectory:()=>{},
  rename:async()=>{renames++;throw Error('response lost after metadata change');}
 });
 assert.equal(renames,1);assert.equal(reads,4);assert.equal(result.result.agent.name,record.name);
});
