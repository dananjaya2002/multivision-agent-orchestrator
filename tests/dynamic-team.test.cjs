'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hso-dynamic-'));
const project=path.join(tmp,'project');fs.mkdirSync(project);
const config={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,
 agents:['ceo','engineer','qa','notetaker','security'].map(role=>({role,model:'gpt-6.1-sol',effort:'low',instructions:role==='notetaker'?'qa.md':role+'.md',appsEnabled:false,mcpServers:{playwright:role==='qa','chrome-devtools':false}})),
 projects:[{key:'test',label:'Test',path:project}]};
process.env.HSO_CONFIG=path.join(tmp,'config.json');fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.HSO_TEST_MODE='1';
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
const c=require('../src/common.cjs'),m=require('../src/manager.cjs'),r=require('../src/runner.cjs'),b=require('../src/worker-bridge.cjs');
const sid='dynamic_owner_123456';let owner;
const session=()=>c.readState().sessions[sid];
test('CEO-first launch treats provided specialists as preferences and starts no workers',async()=>{
 await m.registerSession({session_id:sid});
 await m.requestTask({session_id:sid,project_key:'test',goal:'Perform harmless readiness assessment',specialists:['engineer','qa']});
 await r.runSession(sid);
 assert.equal(Object.keys(session().workers).length,0);
 assert.deepEqual(session().tasks[0].preferredRoles,['engineer','qa']);
 assert.equal(JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE)).agents.length,1);
 await c.withState(async st=>{st.sessions[sid].tasks[0].state='running';});
 owner={HERDR_ENV:'1',HERDR_PANE_ID:session().ceo.paneId,HERDR_WORKSPACE_ID:session().ceo.workspaceId};
});
test('registry discovery, guarded request and repeated reuse preserve process identity',async()=>{
 assert.ok(JSON.parse(await b.command(['catalog'],owner)).some(a=>a.role==='notetaker'));
 await assert.rejects(b.command(['request','engineer','Readiness check'],{}),/CEO pane/);
 assert.equal(JSON.parse(await b.command(['request','engineer','Readiness check only'],owner)).reused,false);
 const pane=session().workers.engineer.paneId;
 assert.equal(JSON.parse(await b.command(['request','engineer','Readiness check only'],owner)).reused,true);
 assert.equal(session().workers.engineer.paneId,pane);
 await assert.rejects(b.command(['request','notetaker','Documentation check','engineer'],owner),/only at capacity/);
 await b.command(['request','qa','Independent review only'],owner);
 await assert.rejects(b.command(['request','notetaker','Documentation check'],owner),/capacity full/i);
 await assert.rejects(b.command(['request','notetaker','Documentation check','engineer'],owner),/completed assigned worker report/);
});
test('replacement protects blocked worker, then replaces completed read worker only',async()=>{
 await b.command(['delegate','engineer','Return a harmless readiness report'],owner);
 // Initial delegation can return blocked, then finish after human approval.
 await c.withState(st=>{st.sessions[sid].tasks[0].delegations.engineer='blocked';});
 await b.command(['read','engineer'],owner);
 assert.equal(session().tasks[0].delegations.engineer,'done');
 const mockPath=process.env.HSO_MOCK_HERDR_STATE;
 let mock=JSON.parse(fs.readFileSync(mockPath));mock.agents.find(a=>a.name===session().workers.engineer.name).agent_status='blocked';fs.writeFileSync(mockPath,JSON.stringify(mock));
 await assert.rejects(b.command(['request','notetaker','Documentation check','engineer'],owner),/exit not verified/);
 assert.equal(session().workers.engineer.phase,'ready');
 assert.equal(session().workers.notetaker,undefined);
 mock=JSON.parse(fs.readFileSync(mockPath));mock.agents.find(a=>a.name===session().workers.engineer.name).agent_status='done';fs.writeFileSync(mockPath,JSON.stringify(mock));
 const qaPane=session().workers.qa.paneId;
 const replacement=JSON.parse(await b.command(['request','notetaker','Documentation check','engineer'],owner));
 assert.equal(replacement.replacement.role,'engineer');
 assert.ok(replacement.replacement.exit_verified_at);
 assert.equal(replacement.identity.pane_id,session().workers.notetaker.paneId);
 assert.equal(session().workers.engineer.phase,'exited');
 assert.equal(session().workers.notetaker.phase,'ready');
 assert.equal(session().workers.qa.paneId,qaPane);
 assert.equal(m.occupiedKeys(c.readState()).size,2);
 assert.deepEqual(session().tasks[0].retiredRoles,['engineer']);
});
test('live capacity changes permit new reservations only when there is room; lowering preserves running and reused workers',async()=>{
 const ui=require('../dashboard/role-settings.cjs'),file=process.env.HSO_CONFIG;
 const set=limit=>ui.applySpecialistCapacity(file,{revision:ui.specialistCapacityStatus(file,c.readState(),true).revision,limit},c.readState());
 const increase=set(3);assert.equal(increase.reserved,2);assert.equal(increase.limit,3);
 assert.equal(JSON.parse(await b.command(['request','security','Inspect test inputs only'],owner)).reused,false);
 assert.equal(m.occupiedKeys(c.readState()).size,3);
 const panes=Object.fromEntries(Object.entries(session().workers).filter(([,w])=>w.phase!=='exited').map(([role,w])=>[role,w.paneId]));
 const lowered=set(1);assert.equal(lowered.reserved,3);assert.equal(lowered.limit,1);
 assert.equal(JSON.parse(await b.command(['list'],owner)).specialist_capacity.limit,1);
 assert.equal(JSON.parse(await b.command(['request','qa','Independent review again'],owner)).reused,true);
 await assert.rejects(b.command(['request','engineer','Perform another readiness assessment'],owner),/capacity full/i);
 await b.command(['delegate','security','Return harmless review findings'],owner);
 await b.command(['read','security'],owner);
 await assert.rejects(b.command(['request','engineer','Perform another readiness assessment','security'],owner),/Capacity remains full/i);
 assert.deepEqual(Object.fromEntries(Object.entries(session().workers).filter(([,w])=>w.phase!=='exited').map(([role,w])=>[role,w.paneId])),panes);
 assert.equal(m.occupiedKeys(c.readState()).size,3);
 set(2);
});
test('worker directory uses the persisted checkout and refuses an absent binding',()=>{
 const {workerDirectory}=require('../src/lifecycle/specialist-lifecycle.cjs');
 const s={workers:{engineer:{cwd:path.join(tmp,'old-worktree'),phase:'ready'}},tasks:[]};
 const projectIdentity=require('../src/project-identity.cjs').directory(project);
 assert.equal(workerDirectory(s,session().tasks[0],'engineer'),projectIdentity.path);
 assert.throws(()=>workerDirectory(s,{id:'task',mode:'implementation',projectKey:'test',projectIdentity},'engineer'),/binding missing/);
});
test('role launch settings isolate tools and reject unsafe registry entries',()=>{
 const ceo=c.modelArgs('ceo'),qa=c.modelArgs('qa');
 assert.ok(ceo.includes('mcp_servers.playwright.enabled=false'));
 assert.ok(qa.includes('mcp_servers.playwright.enabled=true'));
 assert.ok(ceo.includes('--disable'));assert.ok(ceo.includes('apps'));
 assert.ok(r.agentName(session(),'notetaker').length<=32);
 config.agents.push({...config.agents[0]});fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));
 assert.throws(()=>c.config(),/Duplicate/);config.agents.pop();
 config.agents[0].instructions='../secret';fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify(config));assert.throws(()=>c.config(),/within roles/);
});
