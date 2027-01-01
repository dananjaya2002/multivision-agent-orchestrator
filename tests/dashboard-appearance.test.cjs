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
