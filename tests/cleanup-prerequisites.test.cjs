'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'mv-cleanup-prerequisites-'));
const c=require('../src/common.cjs'),work=require('../src/lifecycle/workspace-lifecycle.cjs');
const recovery=require('../src/team-recovery.cjs'),native=require('../dashboard/native-cleanup.cjs'),sessions=require('../dashboard/herdr-sessions.cjs');
const {managedPrerequisites,managedSessionPrerequisites,partitionNativeClose}=require('../dashboard/cleanup-prerequisites.cjs');
const {previewOwnerAction}=require('../dashboard/owner-review.cjs');
const owner='fixture';
const blocked=id=>({id,reason:'Managed agent exit has not been verified'});
function managedFixture(){
 const sid='cleanup-owner',session={id:sid,tag:c.sessionTag(sid),ownerId:owner,ceo:{workspaceId:'w1',phase:'ready'},workers:{engineer:{workspaceId:'w1',phase:'ready'}},ownedLayouts:{w1:{ownerId:sid,workspaceId:'w1'},w2:{ownerId:sid,workspaceId:'w2'}}};
 const state={sessions:{[sid]:session}},plan={eligible:[],blocked:[blocked('w1')]};
 let reviewed=0;
 const deps={readState:()=>state,reviewTeam:async(o,tag)=>{assert.equal(o,owner);assert.equal(tag,session.tag);reviewed++;return {team:tag,action:'stop'};}};
 return {state,session,plan,deps,count:()=>reviewed};
}
test('managed prerequisites propose a separate verified owner-team review without carrying authorization or changing state',async()=>{
 const f=managedFixture(),before=structuredClone(f.state);
 const rows=await managedPrerequisites(f.plan,owner,['w1'],()=>{},f.deps);
 assert.equal(rows.length,1);assert.deepEqual(rows[0].review,{kind:'teams',ids:[f.session.tag],workspaceIds:['w1']});
 assert.match(rows[0].reason,/Workspaces and reports are retained/);assert.equal(f.count(),1);
 assert.deepEqual(f.state,before);assert.equal(f.plan.eligible.length,0);
 assert.deepEqual(Object.keys(rows[0]).sort(),['id','reason','review','targets']);
});
test('managed prerequisites never suggest an active unrelated workspace, conflicting ownership, another owner or unverified stop',async()=>{
 const f=managedFixture();f.session.workers.engineer.workspaceId='w2';
 assert.deepEqual(await managedPrerequisites(f.plan,owner,['w1'],()=>{},f.deps),[]);assert.equal(f.count(),0);
 f.plan.blocked.push(blocked('w2'));const combined=await managedPrerequisites(f.plan,owner,['w1','w2'],()=>{},f.deps);
 assert.equal(combined.length,1);assert.deepEqual(combined[0].targets,['w1','w2']);assert.equal(f.count(),1);
 f.state.sessions.foreign={id:'foreign',ownedLayouts:{w2:{ownerId:'foreign',workspaceId:'w2'}}};
 assert.deepEqual(await managedPrerequisites(f.plan,owner,['w1','w2'],()=>{},f.deps),[]);
 delete f.state.sessions.foreign;
 assert.deepEqual(await managedPrerequisites(f.plan,'other',['w1','w2'],()=>{},f.deps),[]);
 const deps={...f.deps,reviewTeam:async()=>{throw Error('Active task');}};
 assert.deepEqual(await managedPrerequisites(f.plan,owner,['w1','w2'],()=>{},deps),[]);
});
test('native close partition does not pass plans with agent exits to close executor',()=>{
 const active={kind:'native-workspace',name:'named',target:'w1',agents:[{id:'w1:p1'}]};
 const idle={kind:'native-workspace',name:'named',target:'w2',agents:[]};
 const unavailable={id:'other / w3',reason:'Unavailable'};
 const p=partitionNativeClose([active,idle],[unavailable]);
 assert.deepEqual(p.eligible,[idle]);assert.equal(p.blocked.length,2);
 assert.deepEqual(p.prerequisites.map(x=>x.review),[{kind:'native-workspace-agents',name:'named',target:'w1'}]);
 const session={kind:'native-session',name:'named',target:null,agents:active.agents};
 assert.deepEqual(partitionNativeClose([session]).prerequisites[0].review,{kind:'native-agents',name:'named'});
 assert.equal(active.agents.length,1);
});
const args=body=>({body,owner,ownerCanOpenHerdr:true,verify:()=>{}});
test('owner review returns blocked prerequisite, not a close-authorizing plan; agent-only review exposes no close action',async t=>{
 const active={kind:'native-workspace',name:'named',target:'w1',agents:[{id:'w1:p1',runtime:'codex'}],layout:[{}]};
 const calls=[];
 t.mock.method(c,'readState',()=>({sessions:{}}));
 t.mock.method(native,'createNativeCleanup',()=>({review:async(kind,name,target)=>{calls.push([kind,name,target]);return {...active,kind};}}));
 const review=await previewOwnerAction(args({kind:'native-workspace',name:'named',target:'w1'}));
 assert.equal(review.plan,null);assert.deepEqual(review.view.eligible,[]);
 assert.equal(review.view.blocked[0].id,'named / w1');
 assert.deepEqual(review.view.prerequisites[0].review,{kind:'native-workspace-agents',name:'named',target:'w1'});
 const stop=await previewOwnerAction(args(review.view.prerequisites[0].review));
 assert.equal(stop.plan.kind,'native-workspace-agents');assert.equal(stop.view.eligible.length,1);
 assert.match(stop.view.eligible[0].action,/Workspace retained/);
 assert.equal((await previewOwnerAction(args({kind:'native-workspace-agents',name:'named',target:'../w1'}))).status,400);
 assert.equal(calls.length,2);
});
test('owner bulk preview preserves unaffected close targets and offers only separately scoped native exits',async t=>{
 const active={kind:'native-workspace',name:'named',target:'w1',agents:[{id:'w1:p1'}]},idle={kind:'native-workspace',name:'named',target:'w2',agents:[]};
 t.mock.method(c,'readState',()=>({sessions:{}}));
 t.mock.method(native,'createNativeCleanup',()=>({reviewWorkspaces:async()=>({eligible:[active,idle],blocked:[]})}));
 const r=await previewOwnerAction(args({kind:'native-workspaces',targets:[{name:'named',target:'w1'},{name:'named',target:'w2'}]}));
 assert.deepEqual(r.plan.eligible,[idle]);assert.deepEqual(r.view.eligible.map(x=>x.id),['named / w2']);
 assert.equal(r.view.prerequisites[0].review.target,'w1');
});
test('owner review shows active native target as blocked; empty-session review cannot silently include another workspace',async t=>{
 t.mock.method(c,'readState',()=>({sessions:{}}));t.mock.method(native,'createNativeCleanup',()=>({review:async()=>{throw Error('Agent is active');}}));
 const blocked=await previewOwnerAction(args({kind:'native-workspace',name:'named',target:'w1'}));
 assert.equal(blocked.plan,null);assert.deepEqual(blocked.view.eligible,[]);assert.equal(blocked.view.blocked[0].reason,'Agent is active');
 let workspaceCount=1;
 t.mock.method(sessions,'createSessionFinder',()=>({review:async name=>({name,workspaceCount,idlePanes:[]})}));
 const req=args({kind:'empty-session',name:'named'}),r=await previewOwnerAction(req);
 assert.equal(r.plan,null);assert.deepEqual(r.view.eligible,[]);assert.match(r.view.blocked[0].reason,/Other workspaces remain/);
 workspaceCount=0;const ok=await previewOwnerAction(req);
 assert.equal(ok.plan.workspaceCount,0);assert.equal(ok.view.eligible.length,1);assert.match(ok.view.eligible[0].action,/empty idle endpoint/);
});
test('owner workspace review only proposes dependency from verified blocked team state',async t=>{
 const f=managedFixture();
 t.mock.method(c,'readState',()=>f.state);
 t.mock.method(work,'previewBulkClose',async()=>f.plan);
 t.mock.method(recovery,'reviewOwnerTeam',f.deps.reviewTeam);
 const r=await previewOwnerAction(args({kind:'workspaces',ids:['w1']}));
 assert.deepEqual(r.view.eligible,[]);assert.equal(r.plan.eligible.length,0);
 assert.deepEqual(r.view.prerequisites[0].review,{kind:'teams',ids:[f.session.tag],workspaceIds:['w1']});
});
test('explicit default-session review proposes only managed teams in verified default roster; named and uncertain endpoints remain blocked',async()=>{
 const f=managedFixture();
 const deps={...f.deps,listDefault:async()=>[{id:'w1'},{id:'native'}]};
 const rows=await managedSessionPrerequisites('default',owner,()=>{},deps);
 assert.equal(rows.length,1);assert.equal(rows[0].id,'default');assert.deepEqual(rows[0].review,{kind:'teams',ids:[f.session.tag],workspaceIds:['w1']});
 const reviewed=f.count();
 assert.deepEqual(await managedSessionPrerequisites('named',owner,()=>{},deps),[]);assert.equal(f.count(),reviewed);
 assert.deepEqual(await managedSessionPrerequisites('default',owner,()=>{},{...deps,listDefault:async()=>{throw Error('Unverified endpoint');}}),[]);
 assert.deepEqual(await managedSessionPrerequisites('default',owner,()=>{},{...deps,reviewTeam:async()=>{throw Error('Active task');}}),[]);
 f.session.workers.engineer.workspaceId='w2';
 assert.deepEqual(await managedSessionPrerequisites('default',owner,()=>{},deps),[]);
});
test('mixed default-session review exposes managed stop first, then native stop and only a fresh close once agents are gone',async t=>{
 const f=managedFixture();let stages=0;
 t.mock.method(c,'readState',()=>f.state);t.mock.method(recovery,'reviewOwnerTeam',f.deps.reviewTeam);
 t.mock.method(sessions,'createSessionFinder',()=>({defaultWorkspaceRoster:async()=>[{id:'w1'},{id:'native'}]}));
 t.mock.method(native,'createNativeCleanup',()=>({review:async()=>{if(stages===0)throw Error('Agent is active, blocked, unsupported, or belongs to a managed team.');
  return {kind:'native-session',name:'default',agents:stages===1?[{id:'native:p1',runtime:'codex'}]:[],layout:[]};}}));
 const req=args({kind:'native-session',name:'default'}),a=await previewOwnerAction(req);
 assert.equal(a.plan,null);assert.deepEqual(a.view.eligible,[]);assert.deepEqual(a.view.prerequisites[0].review,{kind:'teams',ids:[f.session.tag],workspaceIds:['w1']});
 stages=1;const b=await previewOwnerAction(req);
 assert.equal(b.plan,null);assert.deepEqual(b.view.eligible,[]);assert.deepEqual(b.view.prerequisites[0].review,{kind:'native-agents',name:'default'});
 stages=2;const done=await previewOwnerAction(req);
 assert.equal(done.plan.agents.length,0);assert.equal(done.view.eligible.length,1);
});
test('dependency team review refuses changed workspace scope before issuing stop plan',async t=>{
 const f=managedFixture();
 t.mock.method(c,'readState',()=>f.state);
 let reviews=0;
 t.mock.method(recovery,'reviewAllTeams',async(o,ids,verify)=>{
  reviews++;assert.equal(o,owner);assert.deepEqual(ids,[f.session.tag]);verify(f.state);
  return {eligible:[{team:f.session.tag,action:'stop',proof:'synthetic'}],blocked:[]};
 });
 const body={kind:'teams',ids:[f.session.tag],workspaceIds:['w1']};
 const ok=await previewOwnerAction(args(body));assert.equal(ok.view.eligible.length,1);assert.equal(reviews,1);
 f.session.workers.engineer.workspaceId='w2';
 const rejected=await previewOwnerAction(args(body));assert.equal(rejected.view.eligible.length,0);
 assert.match(rejected.view.blocked[0].reason,/scope changed/);assert.equal(reviews,1);
 assert.equal((await previewOwnerAction(args({...body,workspaceIds:['w1','w1']}))).status,400);
});
test('dependency review revalidates scoped team during both phases of managed review',async t=>{
 const f=managedFixture();t.mock.method(c,'readState',()=>f.state);
 t.mock.method(recovery,'reviewAllTeams',async(o,ids,verify)=>{
  verify(f.state);f.session.workers.engineer.workspaceId='w2';
  assert.throws(()=>verify(f.state),/scope changed/);
  return {eligible:[],blocked:[{team:f.session.tag,reason:'changed'}]};
 });
 const review=await previewOwnerAction(args({kind:'teams',ids:[f.session.tag],workspaceIds:['w1']}));
 assert.equal(review.plan.eligible.length,0);assert.equal(review.view.eligible.length,0);
});
test.after(()=>fs.rmSync(process.env.HSO_DATA_DIR,{recursive:true,force:true}));

test('cleanup prerequisite can review a current team after verified closed workspace ID reuse',async()=>{
 const f=managedFixture(),id='w1',oldId='earlier-owner',terminal='old-terminal';
 f.session.ownedLayouts[id].createdAt='2026-01-02T00:00:00.000Z';
 f.session.ownedLayouts[id].panes=[{paneId:'w1:p1',terminalId:'current-terminal'}];
 f.state.sessions[oldId]={id:oldId,tag:c.sessionTag(oldId),ownerId:owner,status:'closed',endRequestedAt:'2026-01-01T00:01:00.000Z',closedAt:'2026-01-01T00:03:00.000Z',runnerPid:null,tasks:[{state:'completed'}],workers:{},
  ceo:{phase:'exited',exitedAt:'2026-01-01T00:01:00.000Z',workspaceId:id,paneId:'w1:p1',allocationTerminalId:terminal},
  ownedLayouts:{[id]:{ownerId:oldId,workspaceId:id,createdAt:'2026-01-01T00:00:00.000Z',closedAt:'2026-01-01T00:02:00.000Z',panes:[{paneId:'w1:p1',terminalId:terminal}]}}};
 const result=await managedPrerequisites(f.plan,owner,[id],()=>{},f.deps);
 assert.deepEqual(result[0].review,{kind:'teams',ids:[f.session.tag],workspaceIds:[id]});
 f.state.sessions[oldId].ceo.phase='ready';assert.deepEqual(await managedPrerequisites(f.plan,owner,[id],()=>{},f.deps),[]);
});