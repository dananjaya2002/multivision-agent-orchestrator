'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const tmp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-periodic-'));
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=path.join(tmp,'data');process.env.HSO_CONFIG=path.join(tmp,'organization.json');fs.writeFileSync(process.env.HSO_CONFIG,JSON.stringify({...require('../examples/organization.example.json'),projects:[]}));
process.env.HSO_MOCK_HERDR=path.join(__dirname,'mock-herdr.cjs');process.env.HSO_MOCK_HERDR_STATE=path.join(tmp,'mock.json');
const c=require('../src/common.cjs'),r=require('../src/runner.cjs');
test.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const sid='cleanup_test_session_123',old=new Date(Date.now()-35*60000).toISOString();
function session(){return {id:sid,tag:c.sessionTag(sid),status:'ending',endRequestedAt:c.ISO(),lastTouchedAt:old,workers:{},tasks:[],ceo:null,runnerPid:null};}
function worker(s){return {name:r.agentName(s,'engineer'),role:'engineer',paneId:'p1',workspaceId:'w1',phase:'ready',lastUsedAt:old};}
function live(w,status='done'){return {name:w.name,pane_id:w.paneId,workspace_id:w.workspaceId,agent_status:status,interactive_ready:true};}
function calls(){return JSON.parse(fs.readFileSync(process.env.HSO_MOCK_HERDR_STATE)).calls;}


test('periodic owner idle sweep releases only overdue settled owned specialists and preserves active tasks, approval, coordinator and newer completion',async()=>{
 const owner=c.localOwnerId(),past=new Date(Date.now()-40*60000).toISOString(),recent=new Date(Date.now()-5*60000).toISOString();
 function row(id,task,ownerId=owner){const s={...session(),id,tag:c.sessionTag(id),ownerId,status:'active',endRequestedAt:null,lastTouchedAt:past,tasks:[task]};s.ceo={...worker(s),role:'ceo',name:r.agentName(s,'ceo'),paneId:id+':ceo',workspaceId:id,lastUsedAt:past};s.workers={engineer:{...worker(s),paneId:id+':worker',workspaceId:id,lastUsedAt:past}};return s;}
 const eligible=row('periodic_eligible_12345',{id:'old',state:'incomplete',settledAt:past,error:'old check failed'}),active=row('periodic_active_12345',{id:'active',state:'running'}),pending=row('periodic_pending_12345',{id:'pending',state:'awaiting_owner_approval'}),recentlyDone=row('periodic_recent_12345',{id:'recent',state:'completed',settledAt:recent}),foreign=row('periodic_foreign_12345',{id:'foreign',state:'completed',settledAt:past},'another-owner');
 const rows=[eligible,active,pending,recentlyDone,foreign],all=rows.flatMap(s=>[live(s.ceo),live(s.workers.engineer)]);
 await c.withState(st=>{st.sessions=Object.fromEntries(rows.map(s=>[s.id,s]));});
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,calls:[],agents:all,workspaces:[],panes:all.map(a=>({pane_id:a.pane_id,workspace_id:a.workspace_id}))}));
 await r.sweepIdle();await r.sweepIdle();
 const st=c.readState();assert.equal(st.sessions[eligible.id].workers.engineer.phase,'exited');assert.equal(st.sessions[eligible.id].ceo.phase,'ready');assert.equal(st.sessions[eligible.id].tasks[0].state,'incomplete');
 for(const other of rows.slice(1))assert.deepEqual(st.sessions[other.id],other);
 const prompts=calls().filter(a=>a[1]==='prompt');assert.equal(prompts.length,1);assert.equal(prompts[0][2],eligible.workers.engineer.name);
 assert.equal(require('../src/diagnostics/cleanup-log.cjs').latest().source,'dashboard_periodic');
 const roleSettings=require('../dashboard/role-settings.cjs'),configFile=process.env.HSO_CONFIG;
 const initial=roleSettings.idleTimeoutStatus(configFile,true),beforeSave=c.readState();
 const updated=await c.withState(state=>roleSettings.applyIdleTimeout(configFile,{idleMinutes:1,revision:initial.revision},state));
 assert.equal(updated.idleMinutes,1);assert.equal(c.config().idleWorkerMinutes,1);
 assert.deepEqual(c.readState().sessions,beforeSave.sessions,'saving settings does not change task or worker state');
 assert.equal(calls().filter(a=>a[1]==='prompt').length,1,'save does not trigger cleanup');
 await r.sweepIdle();await r.sweepIdle();const after=c.readState();
 assert.equal(after.sessions[recentlyDone.id].workers.engineer.phase,'exited');
 assert.equal(after.sessions[recentlyDone.id].ceo.phase,'ready');
 for(const other of [active,pending,foreign])assert.deepEqual(after.sessions[other.id],other);
 assert.equal(calls().filter(a=>a[1]==='prompt').length,2);

});

test('legacy and periodic idle sweeps both count minutes from latest settlement',async()=>{
 const configFile=process.env.HSO_CONFIG,config=JSON.parse(fs.readFileSync(configFile,'utf8'));
 fs.writeFileSync(configFile,JSON.stringify({...config,idleWorkerMinutes:30}));
 const now=Date.now(),originalNow=Date.now;
 const s={...session(),ownerId:c.localOwnerId(),status:'active',endRequestedAt:null,lastTouchedAt:new Date(now).toISOString()};
 const w=worker(s);s.workers.engineer=w;
 s.tasks=[{id:'completed',state:'completed',settledAt:s.lastTouchedAt}];
 await c.withState(st=>{st.sessions={[sid]:s};});
 fs.writeFileSync(process.env.HSO_MOCK_HERDR_STATE,JSON.stringify({count:0,calls:[],agents:[live(w)],workspaces:[],panes:[{pane_id:w.paneId,workspace_id:w.workspaceId}]}));
 try{
  for(const elapsed of [29*60000,30*60000]){
   Date.now=()=>now+elapsed;await r.sweep();await r.sweepIdle();
   assert.ok(!calls().some(args=>args[1]==='prompt'));
   assert.equal(c.readState().sessions[sid].workers.engineer.phase,'ready');
  }
  Date.now=()=>now+30*60000+1;await r.sweep();
  assert.equal(calls().filter(args=>args[1]==='prompt').length,1);
 }finally{Date.now=originalNow;}
});
