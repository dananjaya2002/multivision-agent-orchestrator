'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const c=require('../src/common.cjs');const {apply,verifyTeam}=require('../src/apply-team-layout.cjs');
function fixture(){
 const id='test_layout_owner',tag=c.sessionTag(id);
 const rec=(role,suffix,pane)=>({role,name:`hso${tag}${suffix}`,paneId:pane,workspaceId:'w8',phase:'ready',initialized:true});
 const s={id,tag,status:'active',projectKey:'sample-site',tasks:[],ceo:rec('ceo','c','w8:p1'),workers:{engineer:rec('engineer','e','w8:p2'),qa:rec('qa','q','w8:p3')}};
 const all=[s.ceo,...Object.values(s.workers)].map(r=>({name:r.name,pane_id:r.paneId,workspace_id:'w8',tab_id:'w8:t1',terminal_id:`term-${r.role}`,agent:'codex',agent_status:'idle',interactive_ready:true}));
 return {s,all};
}
test('live layout update preserves identities, moves only CEO, labels roles and is idempotent',async()=>{
 const {s,all}=fixture(),calls=[];
 const originalState=c.withState,originalHerdr=c.herdr;
 c.withState=async fn=>fn({sessions:{[s.id]:s}});
 c.herdr=async args=>{
  calls.push(args);
  if(args[0]==='agent')return {result:{agents:JSON.parse(JSON.stringify(all))}};
  if(args[0]==='pane'&&args[1]==='move'){
   assert.equal(args[2],s.ceo.paneId);all[0].tab_id='w8:t2';
   return {result:{move_result:{pane:{pane_id:all[0].pane_id,workspace_id:'w8',tab_id:'w8:t2'}}}};
  }
  return {result:{type:'ok'}};
 };
 try{
  const result=await apply(s.tag);
  assert.equal(result.processes_restarted,false);assert.equal(s.ceo.tabId,'w8:t2');
  assert.equal(s.workers.engineer.tabId,'w8:t1');assert.equal(s.specialistTab.tabId,'w8:t1');
  assert.equal(s.ceo.paneId,'w8:p1');assert.equal(s.ceo.name,all[0].name);
  await apply(s.tag);
  assert.equal(calls.filter(x=>x[1]==='move').length,1);
  assert.ok(calls.some(x=>x.includes('--display-agent')&&x.includes('CEO')));
  assert.ok(calls.some(x=>x.includes('--display-agent')&&x.includes('QA')));
  assert.ok(calls.every(x=>['list','move','rename','report-metadata'].includes(x[1])));
 }finally{c.withState=originalState;c.herdr=originalHerdr;}
});
test('layout update rejects busy, blocked, uninitialized, mismatched or ambiguous owners',()=>{
 for(const patch of [{agent_status:'working'},{agent_status:'blocked'},{interactive_ready:false},{workspace_id:'other'},{name:'other'}]){
  const {s,all}=fixture();Object.assign(all[0],patch);assert.throws(()=>verifyTeam(s,all));
 }
 const {s,all}=fixture();s.tasks=[{state:'running'}];assert.throws(()=>verifyTeam(s,all),/pending work/);
 s.tasks=[];s.ceo.initialized=false;assert.throws(()=>verifyTeam(s,all));
 s.ceo.initialized=true;assert.throws(()=>verifyTeam(s,[...all,all[0]]));
});
test('a previous successful CEO move resumes labels and registry updates without another move',async()=>{
 const {s,all}=fixture();all[0].tab_id='w8:t2';
 const previousState=c.withState,previousHerdr=c.herdr;
 const calls=[];c.withState=async fn=>fn({sessions:{[s.id]:s}});
 c.herdr=async args=>{
  calls.push(args);assert.notEqual(args[1],'move');
  return args[0]==='agent'?{result:{agents:all}}:{result:{type:'ok'}};
 };
 try{
  const result=await apply(s.tag);
  assert.equal(s.ceo.tabId,'w8:t2');assert.equal(s.specialistTab.tabId,'w8:t1');
  assert.equal(result.processes_restarted,false);
  assert.equal(calls.filter(x=>x[1]==='report-metadata').length,3);
 }finally{c.withState=previousState;c.herdr=previousHerdr;}
});
