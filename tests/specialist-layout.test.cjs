'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
process.env.HSO_TEST_MODE='1';process.env.HSO_DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'hso-pane-rows-'));
const c=require('../src/common.cjs'),{allocate}=require('../src/layout/specialist-layout.cjs');
const sid='two_rows_layout_owner';let panes,calls,tabs;
async function setup(){
 await c.withState(st=>{st.sessions={[sid]:{id:sid,tag:c.sessionTag(sid),status:'active',tasks:[],workers:{},ceo:{phase:'ready',workspaceId:'w1',tabId:'w1:t1'}}};});
 panes=[{pane_id:'w1:p1',workspace_id:'w1',tab_id:'w1:t1'}];calls=[];tabs=[];
}
const original=c.herdr;
test.before(()=>{c.herdr=async args=>{
 calls.push(args);
 if(args[0]==='pane'&&args[1]==='list')return {result:{panes:[...panes]}};
 const flag=name=>args[args.indexOf(name)+1];
 if(args[0]==='tab'){
  const tab={tab_id:`w1:t${tabs.length+2}`,workspace_id:'w1',label:flag('--label')};tabs.push(tab);
  const pane={pane_id:`w1:p${panes.length+1}`,workspace_id:'w1',tab_id:tab.tab_id,terminal_id:'term_'+(panes.length+1)};panes.push(pane);
  return {result:{tab,root_pane:pane}};
 }
 const target=panes.find(p=>p.pane_id===flag('--pane'));assert.ok(target);
 const pane={...target,pane_id:`w1:p${panes.length+1}`,terminal_id:'term_'+(panes.length+1)};panes.push(pane);return {result:{pane}};
};});
test.after(()=>{c.herdr=original;});
test('allocations use two top-to-bottom panes per numbered specialist tab',async()=>{
 await setup();for(let i=0;i<5;i++)await allocate(sid,'project');
 assert.deepEqual(tabs.map(t=>t.label),['Specialists','Specialists 2','Specialists 3']);
 assert.deepEqual(tabs.map(t=>panes.filter(p=>p.tab_id===t.tab_id).length),[2,2,1]);
 const splits=calls.filter(x=>x[1]==='split');assert.equal(splits.length,2);
 assert.ok(splits.every(x=>x[x.indexOf('--direction')+1]==='down'&&x.includes('--no-focus')));
 assert.equal(panes.filter(p=>p.tab_id==='w1:t1').length,1);
 assert.equal(c.readState().sessions[sid].specialistTabs.length,3);
});
test('retained empty terminals count towards the limit without starting any agent',async()=>{
 await setup();const first=await allocate(sid,'project');await allocate(sid,'project');
 // No live worker records are needed: the two shell panes still fill the tab.
 const replacement=await allocate(sid,'project');assert.notEqual(replacement.tabId,first.tabId);
 assert.ok(!calls.some(x=>x[0]==='agent'));
});
test('legacy tab metadata is retained and full tabs overflow to Specialists 2',async()=>{
 await setup();const first=await allocate(sid,'project');await allocate(sid,'project');
 await c.withState(st=>{delete st.sessions[sid].specialistTabs;});
 const next=await allocate(sid,'project');assert.notEqual(next.tabId,first.tabId);assert.equal(tabs[1].label,'Specialists 2');
});
test('unverified occupancy refuses layout mutation',async()=>{
 await setup();const saved=c.herdr;c.herdr=async()=>({result:{}});
 try{await assert.rejects(allocate(sid,'project'),/occupancy/);}finally{c.herdr=saved;}
 assert.equal(tabs.length,0);
});

test('specialist tab creation and split retain the freshly allocated terminal identity',async()=>{
 await setup();
 const first=await allocate(sid,'project'),second=await allocate(sid,'project');
 assert.equal(first.rootPane.terminal_id,'term_2');
 assert.equal(second.rootPane.terminal_id,'term_3');
 assert.equal(first.rootPane.pane_id,first.paneId);
 assert.equal(second.rootPane.pane_id,second.paneId);
});