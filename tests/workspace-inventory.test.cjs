'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const c=require('../src/common.cjs');
const {managedWorkspaceInventory}=require('../dashboard/workspace-inventory.cjs');
const {createSessionFinder}=require('../dashboard/herdr-sessions.cjs');
const owner='fixture-owner',root='C:\\Users\\Fixture\\AppData\\Roaming\\herdr';

function managedState(count=3){
 const sessions={};
 for(let i=0;i<count;i++){
  const id='synthetic-session-'+i,wid='w'+i;
  sessions[id]={id,tag:c.sessionTag(id),ownerId:owner,projectKey:'project-'+i,status:'closed',endRequestedAt:'ended',tasks:[{id:'task-'+i,state:'completed',reportPath:'saved/report.md'}],workers:{},
   ownedLayouts:{[wid]:{ownerId:id,workspaceId:wid,cwd:'C:\\Fixture',retiredAt:'prior',panes:[{paneId:wid+':p1'}]}}};
 }
 return {sessions};
}
function fixture(overrides={}){
 const env={APPDATA:'C:\\Users\\Fixture\\AppData\\Roaming',HSO_HERDR_BIN:'C:\\Tools\\herdr.exe',...overrides};
 const rows=['default','named'].map(name=>{const dir=name==='default'?root:root+'\\sessions\\'+name;return {name,default:name==='default',running:true,session_dir:dir,socket_path:dir+'\\herdr.sock'};});
 const f={rows,calls:[],workspaceRows:[{workspace_id:'w0',label:'Existing',pane_count:1}],agentRows:[],race:null,readWorkspaces:0};
 const run=async(_bin,args)=>{
  f.calls.push(args);
  if(args.join(' ')==='session list --json')return JSON.stringify({sessions:f.rows});
  const named=args[0]==='--session',name=named?args[1]:'default',cmd=args.slice(named?2:0).join(' '),row=f.rows.find(x=>x.name===name);
  if(cmd==='status server --json'){
   if(f.race==='unknown'&&f.readWorkspaces&&name==='default')throw Error('Native endpoint timed out');
   return JSON.stringify({running:row.running,compatible:true,endpoint_compatible:true,socket:row.socket_path});
  }
  if(cmd==='workspace list'){
   f.readWorkspaces++;
   if(f.race==='stopped'&&name==='default')row.running=false;
   return JSON.stringify({result:{workspaces:f.workspaceRows}});
  }
  if(cmd==='agent list')return JSON.stringify({result:{agents:f.agentRows}});
  throw Error('Unexpected native command '+cmd);
 };
 return {f,api:createSessionFinder({env,platform:'win32',run,exists:()=>true})};
}

test('fresh default roster excludes absent history without changing task or layout records, before list cap',async()=>{
 const state=managedState(35),before=structuredClone(state),{f,api}=fixture();
 const view=await managedWorkspaceInventory(state,owner,{roster:()=>api.defaultWorkspaceRoster()});
 assert.equal(view.inspection,'verified');assert.equal(view.hiddenAbsent,34);
 assert.deepEqual(view.workspaces.map(w=>[w.id,w.presence]),[['w0','open']]);
 assert.deepEqual(state,before);
 assert.equal(f.calls.some(args=>args.includes('--session')||args.includes('close')||args.includes('stop')),false);
});
test('verified empty default roster is not the same as an unavailable roster',async()=>{
 const state=managedState(),{f,api}=fixture();f.workspaceRows=[];
 assert.deepEqual(await managedWorkspaceInventory(state,owner,{roster:()=>api.defaultWorkspaceRoster()}),{workspaces:[],inspection:'verified',hiddenAbsent:3});
 for(const roster of [async()=>{throw Error('timeout');},async()=>null,async()=>[{}],async()=>[{id:'w0'},{id:'w0'}]]){
  const view=await managedWorkspaceInventory(state,owner,{roster});
  assert.equal(view.inspection,'unavailable');assert.equal(view.hiddenAbsent,0);
  assert.equal(view.workspaces.length,3);assert.ok(view.workspaces.every(w=>w.presence==='unverified'&&!w.previewAvailable&&w.reason.includes('unavailable')));
 }
});
test('workspace inventory stays owner-scoped, and avoids native discovery when no saved layouts exist',async()=>{
 const state=managedState();
 assert.deepEqual(await managedWorkspaceInventory(state,'another-owner',{roster:()=>assert.fail('No native lookup needed')}),{workspaces:[]});
});
for(const workspacesOnly of [false,true])test('running verified sessions retain separate workspace namespaces for '+(workspacesOnly?'workspace view':'session finder'),async()=>{
 const {f,api}=fixture();
 const result=await api.list({workspacesOnly});
 assert.deepEqual(result.sessions.map(s=>[s.name,s.inspection,s.workspaces.map(w=>w.id)]),[['default','verified',['w0']],['named','verified',['w0']]]);
 if(workspacesOnly){assert.equal(f.calls.some(args=>args.includes('agent')),false);assert.ok(result.sessions.every(s=>!Object.hasOwn(s,'agents')));}else assert.ok(result.sessions.every(s=>Array.isArray(s.agents)&&!s.agents.length));
 assert.equal(f.calls.some(args=>args.includes('close')||args.includes('stop')),false);
});
for(const race of ['stopped','unknown'])for(const workspacesOnly of [false,true])test('endpoint '+race+' mid-inspection cannot leak stale workspace rows in '+(workspacesOnly?'workspace view':'session finder'),async()=>{
 const {f,api}=fixture();f.race=race;
 const result=await api.list({workspacesOnly}),actual=result.sessions.find(s=>s.name==='default');
 assert.equal(actual.running,race!=='stopped');assert.equal(actual.inspection,race==='unknown'?'unavailable':undefined);
 assert.equal(Object.hasOwn(actual,'workspaces'),false);assert.equal(Object.hasOwn(actual,'agents'),false);
 assert.equal(result.sessions.find(s=>s.name==='named').inspection,'verified');
});
for(const race of ['stopped','unknown'])test('managed projection preserves saved rows when default endpoint '+race+' during discovery',async()=>{
 const {f,api}=fixture();f.race=race;
 const view=await managedWorkspaceInventory(managedState(),owner,{roster:()=>api.defaultWorkspaceRoster()});
 assert.equal(view.hiddenAbsent,0);assert.equal(view.inspection,'unavailable');assert.ok(view.workspaces.every(r=>r.presence==='unverified'));
});
test('ambiguous session identity appears once as unavailable, not as an inspectable endpoint',async()=>{
 const {f,api}=fixture();f.rows.push({...f.rows[0]});
 const result=await api.list();
 assert.equal(result.sessions.filter(s=>s.name==='default').length,1);
 assert.equal(result.sessions[0].inspection,'unavailable');assert.equal(result.sessions[0].workspaces,undefined);
 await assert.rejects(api.defaultWorkspaceRoster(),/unique running/);
});
test('named caller cannot use default roster as proof managed workspace is absent',async()=>{
 for(const override of [{HERDR_SESSION:'named'},{HERDR_SOCKET_PATH:'C:\\Other\\herdr.sock'},{HERDR_PANE_ID:'w0:p1'}]){
  const {api}=fixture(override);
  const view=await managedWorkspaceInventory(managedState(),owner,{roster:()=>api.defaultWorkspaceRoster()});
  assert.equal(view.inspection,'unavailable');assert.equal(view.hiddenAbsent,0);
 }
});
test('missing or malformed native roster is unavailable, never verified empty',async()=>{
 for(const rows of [null,[{workspace_id:'w0'},{workspace_id:'w0'}],[{workspace_id:'invalid ID'}]]){
  const {f,api}=fixture();f.workspaceRows=rows;
  const view=await managedWorkspaceInventory(managedState(),owner,{roster:()=>api.defaultWorkspaceRoster()});
  assert.equal(view.hiddenAbsent,0);assert.equal(view.inspection,'unavailable');
 }
});

test('unavailable agent roster cannot imply that there are zero agents; workspace-only view skips inspection',async()=>{
 const {f,api}=fixture();f.agentRows=null;
 const full=await api.list();
 assert.ok(full.sessions.every(s=>s.inspection==='unavailable'&&!Object.hasOwn(s,'agents')));
 const only=await api.list({workspacesOnly:true});
 assert.ok(only.sessions.every(s=>s.inspection==='verified'&&!Object.hasOwn(s,'agents')));
});