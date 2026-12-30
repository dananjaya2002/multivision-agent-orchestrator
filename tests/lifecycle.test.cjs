'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const os=require('node:os');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-v4-'));
const proj=path.join(tmp,'project');fs.mkdirSync(proj);
const config={maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,
 agents:[{role:'ceo',model:'gpt-6.1-sol',effort:'low'},{role:'cto',model:'gpt-6-luna',effort:'medium'},
 {role:'engineer',model:'gpt-6.1-sol',effort:'low'},{role:'qa',model:'gpt-6-luna',effort:'medium'},
 {role:'security',model:'gpt-6.1-terra',effort:'low'},{role:'devops',model:'gpt-6-luna',effort:'medium'}],
 projects:[{key:'test',label:'Test',path:proj},{key:'other',label:'Other',path:proj}]};
const confPath=path.join(tmp,'config.json');fs.writeFileSync(confPath,JSON.stringify(config));
process.env.HSO_TEST_MODE='1';process.env.HSO_CONFIG=confPath;process.env.HSO_DATA_DIR=path.join(tmp,'data');
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
const common=require('../src/common.cjs'),mgr=require('../src/manager.cjs'),runner=require('../src/runner.cjs');
const sid='thr_parent_conversation_A_1234',sid2='thr_parent_conversation_B_5678';
async function runQueued(id){await runner.runSession(id);}
function state(){return common.readState();}
function mock(){return JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE,'utf8'));}

test('SessionStart is lazy: no workspaces or agents are launched',async()=>{
 await mgr.registerSession({session_id:sid,cwd:proj,source:'startup'});
 assert.equal(state().sessions[sid].status,'dormant');
 assert.equal(fs.existsSync(process.env.HSO_MOCK_HERDR_STATE),false);
});
test('read-only task reserves two specialist slots; second parent cannot reserve third',async()=>{
 const task=await mgr.requestTask({session_id:sid,project_key:'test',goal:'Perform a bounded architecture and security review, no edits.',specialists:['engineer','qa']});
 assert.equal(task.state,'queued');
 await mgr.registerSession({session_id:sid2,cwd:proj});
 await assert.rejects(mgr.requestTask({session_id:sid2,project_key:'other',goal:'Analyze this repository with a security specialist',specialists:['security']}),/capacity full/i);
 assert.equal(state().sessions[sid2].projectKey,null);
});
test('task completes via mocked Herdr; roles and model args; reports are saved',async()=>{
 await runQueued(sid);
 const st=state().sessions[sid];const task=st.tasks[0];
 assert.equal(task.state,'reported');assert.equal(st.projectKey,'test');
 assert.equal(mock().agents.length,3); // CEO + two workers
 assert.ok(fs.existsSync(task.reportPath));
 assert.match(fs.readFileSync(task.reportPath,'utf8'),/Completed read-only review in mock/);
 assert.match(fs.readFileSync(task.reportPath,'utf8'),/startup diagnostics:/);
 const diagnostics=fs.readdirSync(st.ceo.startupDiagnosticsDir);
 assert.ok(diagnostics.some(name=>name.startsWith('ceo-startup-')));
 const starts=mock().calls.filter(x=>x[0]==='agent'&&x[1]==='start');
 assert.equal(starts.length,3);
 const projectIdentity=require('../src/project-identity.cjs');
 for(const worker of [st.ceo,...Object.values(st.workers)])assert(projectIdentity.equal(worker.checkoutIdentity,task.checkoutIdentity));
 for(const start of starts.slice(1))assert(start.includes('read-only'));
 assert.equal(mock().workspaces.length,1);
 assert.equal(new Set(mock().agents.map(a=>a.workspace_id)).size,1);
 assert.equal(new Set(mock().agents.map(a=>a.pane_id)).size,3);
 assert.equal(starts[0][2],st.ceo.name);
 const splits=mock().calls.filter(x=>x[0]==='pane'&&x[1]==='split');
 assert.equal(splits.length,1);
 assert.equal(splits[0][splits[0].indexOf('--pane')+1],st.workers.engineer.paneId);
 assert.notEqual(st.ceo.tabId,st.workers.engineer.tabId);
 assert.equal(st.workers.engineer.tabId,st.workers.qa.tabId);
 assert.equal(mock().tabs.length,2);
 assert.equal(mock().agents.find(a=>a.name===st.ceo.name).display_agent,'CEO');
 assert.equal(mock().agents.find(a=>a.name===st.workers.engineer.name).display_agent,'Engineer');
 assert.equal(mock().agents.find(a=>a.name===st.workers.qa.name).display_agent,'QA');
 assert.ok(splits.every(x=>x.includes('--no-focus')));
 assert.ok(starts.some(x=>x.includes('gpt-6-luna') && x.some(z=>String(z).includes('medium'))));
});
test('second task in same Codex conversation reuses sessions; different project denied',async()=>{
 const prev=mock().calls.filter(x=>x[0]==='agent'&&x[1]==='start').length;
 await assert.rejects(mgr.requestTask({session_id:sid,project_key:'other',goal:'Wrong project context must be rejected.'}),/already bound/);
 const task=await mgr.requestTask({session_id:sid,project_key:'test',goal:'Read only second look using existing engineer.',specialists:['engineer']});
 await runQueued(sid);
 assert.equal(mock().calls.filter(x=>x[0]==='agent'&&x[1]==='start').length,prev);
 assert.equal(mgr.getReport(sid,task.task_id).state,'reported');
});

test('recovered owned worker acknowledges role once; uncertain initialization is never resent',async()=>{
 const rec=state().sessions[sid].workers.qa;
 await common.withState(async st=>{const r=st.sessions[sid].workers.qa;r.initialized=false;r.initializationAttemptedAt=null;});
 const before=mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[2]===rec.name).length;
 await runner.ensureAgent(sid,'qa',proj);
 await runner.ensureAgent(sid,'qa',proj);
 assert.equal(mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[2]===rec.name).length,before+1);
 await common.withState(async st=>{st.sessions[sid].workers.qa.initialized=false;});
 await runner.ensureAgent(sid,'qa',proj); // verifies the preserved unique acknowledgment, no new prompt
 assert.equal(mock().calls.filter(x=>x[0]==='agent'&&x[1]==='prompt'&&x[2]===rec.name).length,before+1);
 await common.withState(async st=>{st.sessions[sid].workers.qa.initialized=true;});
});

test('bounded wait follows delayed report and rejects cross-session task access',async()=>{
 const task=await mgr.requestTask({session_id:sid,project_key:'test',goal:'Wait for a delayed report without launching additional roles.',specialists:[]});
 assert.equal((await mgr.waitForTask(sid,task.task_id,0)).wait_again,true);
 const update=(async()=>{await common.sleep(40);await common.withState(async st=>{
  const t=st.sessions[sid].tasks.find(t=>t.id===task.task_id);t.state='needs_review';const store=require('../src/tasks/report-store.cjs');t.reportPath=store.writeOwned(t,'REPORT.md',fs.readFileSync(st.sessions[sid].tasks[0].reportPath,'utf8'));
 });})();
 const report=await mgr.waitForTask(sid,task.task_id,1000);await update;
 assert.equal(report.wait_again,false);assert.match(report.report_excerpt,/Completed read-only review/);
 await assert.rejects(mgr.waitForTask(sid2,task.task_id,0),/not found in this session/);
 await assert.rejects(mgr.waitForTask(sid,task.task_id,26000),/timeout_ms/);
 for(const value of ['failed','needs_attention','cancelled','incomplete','awaiting_owner_approval']){
  await common.withState(async st=>{st.sessions[sid].tasks.find(t=>t.id===task.task_id).state=value;});
  assert.equal((await mgr.waitForTask(sid,task.task_id,1000)).wait_again,false);
 }
 await common.withState(async st=>{st.sessions[sid].tasks.find(t=>t.id===task.task_id).state='cancelled';});
});
test('explicit edit authorization refuses an uninitialized non-Git checkout',async()=>{
 const sid3='thr_parent_conversation_C_9012';await mgr.registerSession({session_id:sid3,cwd:proj});
 await assert.rejects(mgr.requestTask({session_id:sid3,project_key:'test',goal:'Implement a bounded unit test feature safely and verify.',allow_file_edits:true,task_workspace:{path:proj,baseline:'a'.repeat(40)},task_scope:{implementation:true,testing:false}}),/Git repository|linked worktree/i);
 assert.equal(state().sessions[sid3].tasks.length,0);
});
test('SessionEnd affects only owned session; after sweep exit prompts do not affect unrelated sessions',async()=>{
 const before=sid2;
 assert.equal((await mgr.markSessionEnd(sid)).closing,true);
 assert.equal(state().sessions[sid2].endRequestedAt,null);
 await runner.sweep();
 let st=state().sessions[sid];assert.equal(st.status,'ending');
 // sweep sends exit prompt, follow up sweep sees agent no longer registered
 await runner.sweep();await runner.sweep();await runner.sweep();
 st=state().sessions[sid];assert.equal(st.status,'closed');
 assert.equal(mock().agents.length,0);
 const status=await mgr.getStatus(sid);
 assert.equal(status.cleanup.processes_exited,true);
 assert.ok(status.live_agents.every(a=>a.lifecycle==='exit_verified_layout_retained'));
 assert.equal(mock().workspaces.length,1);
 assert.equal(state().sessions[sid2].status,'dormant');
 assert.equal((await mgr.markSessionEnd(sid)).closing,false);
});
test('workers with working or blocked states are not stopped by idle cleanup',async()=>{
 const sid4='thr_parent_conversation_D_3456';
 await mgr.registerSession({session_id:sid4,cwd:proj});
 await mgr.requestTask({session_id:sid4,project_key:'test',goal:'Review code without making changes.',specialists:['engineer']});
 await runQueued(sid4);
 assert.notEqual(state().sessions[sid4].ceo.workspaceId,state().sessions[sid].ceo.workspaceId);
 const current=mock();
 const workerName=state().sessions[sid4].workers.engineer.name;
 current.agents.find(a=>a.name===workerName).agent_status='blocked';
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(current));
 await common.withState(async st=>{
  const session=st.sessions[sid4],old=new Date(Date.now()-35*60000).toISOString();
  session.workers.engineer.lastUsedAt=old;
  for(const task of session.tasks)task.settledAt=old;
 });
 await runner.sweep();
 assert.ok(mock().agents.some(a=>a.name===workerName));
});
test('30-minute idle cleanup releases only settled workers, not the parent CEO',async()=>{
 const sid4='thr_parent_conversation_D_3456';
 const name=state().sessions[sid4].workers.engineer.name;
 const ms=mock();const worker=ms.agents.find(a=>a.name===name);worker.agent_status='done';
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify(ms));
 // Recently settled tasks prevent premature release despite old worker last use.
 await common.withState(async st=>{for(const task of st.sessions[sid4].tasks)task.settledAt=new Date().toISOString();});
 await runner.sweep();
 assert.equal(mock().agents.some(a=>a.name===name),true);
 assert.equal(state().sessions[sid4].workers.engineer.phase,'ready');
 await common.withState(async st=>{for(const task of st.sessions[sid4].tasks)task.settledAt=new Date(Date.now()-35*60000).toISOString();});
 await runner.sweep(); // first pass requests safe /exit
 assert.equal(mock().agents.some(a=>a.name===name),false);
 await runner.sweep(); // next sweep marks role released
 assert.equal(state().sessions[sid4].workers.engineer.phase,'exited');
 assert.equal(state().sessions[sid4].status,'active');
 assert.equal(mock().agents.some(a=>a.name===state().sessions[sid4].ceo.name),true);
});
