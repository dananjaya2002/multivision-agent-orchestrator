'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const ui=require('../dashboard/configuration.cjs');
const owner='a'.repeat(64),other='b'.repeat(64),cfg={agents:[]};
test('owner appearance persists across requests and preserves notifications and presets',()=>{
 const state={dashboardPreferences:{[other]:{palette:'green'},[owner]:{theme:'contrast',notifications:{attention:false,failed:true,completed:true},colorScheme:'dark',presets:[]}}};
 const first=ui.appearance(state,owner);assert.equal(first.palette,'indigo');assert.equal(first.colorScheme,'dark');
 const saved=ui.saveAppearance(state,owner,{revision:first.revision,palette:'green'});assert.equal(saved.palette,'green');
 assert.deepEqual(ui.appearance(state,owner),saved);assert.equal(ui.view(state,owner,cfg).theme,'contrast');
 assert.equal(ui.view(state,owner,cfg).notifications.attention,false);
 assert.equal(ui.appearance(state,other).palette,'green');
 assert.throws(()=>ui.saveAppearance(state,owner,{revision:first.revision,palette:'indigo'}),/changed/);
 assert.throws(()=>ui.saveAppearance(state,owner,{revision:saved.revision,palette:'evil'}),/valid/);
 assert.throws(()=>ui.saveAppearance(state,owner,{revision:saved.revision,palette:'green',notifications:{}}),/valid/);
});
test('existing full preference forms and scheme-only updates preserve the selected palette',()=>{
 const state={};let p=ui.view(state,owner,cfg);
 p=ui.save(state,owner,'preferences',{revision:p.revision,palette:'green'},cfg);
 p=ui.save(state,owner,'preferences',{revision:p.revision,colorScheme:'dark'},cfg);
 p=ui.save(state,owner,'preferences',{revision:p.revision,theme:'default',notifications:{attention:true,failed:true,completed:false}},cfg);
 assert.equal(p.palette,'green');assert.equal(p.colorScheme,'dark');
});
test('local preferences only expose and update personal notice and contrast settings',()=>{
 const preset={id:'1'.repeat(16),label:'Reader',model:'fixture',harness:'codex'};
 const state={dashboardPreferences:{[owner]:{palette:'green',presets:[preset]},[other]:{theme:'contrast'}}};
 const otherBefore=structuredClone(state.dashboardPreferences[other]);
 const first=ui.localPreferences(state,owner);
 assert.deepEqual(Object.keys(first).sort(),['colorScheme','notifications','revision','theme']);
 assert.equal(first.theme,'default');
 const notifications={attention:false,failed:false,completed:true};
 const saved=ui.saveLocalPreferences(state,owner,{revision:first.revision,theme:'contrast',notifications,colorScheme:'dark'});
 assert.deepEqual(saved,{theme:'contrast',notifications,colorScheme:'dark',revision:saved.revision});
 assert.notEqual(saved.revision,first.revision);
 assert.deepEqual(ui.localPreferences(state,owner),saved);
 assert.equal(ui.appearance(state,owner).palette,'green');
 assert.deepEqual(ui.view(state,owner,cfg).presets,[preset]);
 assert.deepEqual(state.dashboardPreferences[other],otherBefore);
 assert.throws(()=>ui.saveLocalPreferences(state,owner,{revision:first.revision,theme:'default',notifications}),error=>error.status===409);
 for(const invalid of [
  {theme:'bad',notifications}, {theme:'default',notifications:{...notifications,other:true}},
  {theme:'default',notifications:{attention:true,failed:true}}, {theme:'default',notifications:{...notifications,completed:'yes'}},
  {theme:'default',notifications,palette:'indigo'}, {theme:'default',notifications,presets:[]},
  {theme:'default',notifications,project:'x'}, {theme:'default',notifications,colorScheme:'bad'}
 ])assert.throws(()=>ui.saveLocalPreferences(state,owner,{revision:saved.revision,...invalid}),error=>error.status===400);
 assert.deepEqual(ui.localPreferences(state,owner),saved);
 const appearance=ui.appearance(state,owner);
 ui.saveAppearance(state,owner,{revision:appearance.revision,palette:'indigo'});
 assert.equal(ui.localPreferences(state,owner).revision,saved.revision);
 const newer=ui.saveLocalPreferences(state,owner,{revision:saved.revision,theme:'default',notifications});
 assert.equal(newer.colorScheme,'dark');
 const changedAppearance=ui.appearance(state,owner);
 ui.saveAppearance(state,owner,{revision:changedAppearance.revision,colorScheme:'light'});
 assert.throws(()=>ui.saveLocalPreferences(state,owner,{revision:newer.revision,theme:'contrast',notifications}),error=>error.status===409);
});
