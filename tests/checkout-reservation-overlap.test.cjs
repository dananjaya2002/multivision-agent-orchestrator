'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {assertCheckoutAvailable}=require('../src/manager.cjs');
const root=path.resolve('synthetic-overlap-project'),child=path.join(root,'src'),sibling=root+'-separate';
const identity=(p,inode='11',device='7')=>({schema:1,path:p,inode,device});
const parent=identity(root),nested=identity(child,'12'),other=identity(sibling,'13');
const state=({checkout=parent,edit=true,phase='running',worker=null,owner='owner'}={})=>({sessions:{
 own:{id:'own',ownerId:'owner',tasks:[],workers:{}},foreign:{id:'foreign',tag:'1234567890',ownerId:owner,tasks:phase?[{state:phase,checkoutIdentity:checkout,allowFileEdits:edit}]:[],workers:worker?{engineer:worker}:{}}
}});
test('active parent and child workspace tasks conflict in either direction when a writer is involved',()=>{
 assert.throws(()=>assertCheckoutAvailable(state(),'own',false,nested),/checkout is already in use/);
 assert.throws(()=>assertCheckoutAvailable(state({checkout:nested,edit:false}),'own',true,parent),/checkout is already in use/);
 assert.doesNotThrow(()=>assertCheckoutAvailable(state({edit:false}),'own',false,nested));
 assert.doesNotThrow(()=>assertCheckoutAvailable(state(),'own',true,other));
});
test('same path with a changed physical identity and relocated known same directory remain conflicting, not authorized',()=>{
 assert.throws(()=>assertCheckoutAvailable(state(),'own',true,identity(root,'99')),/checkout is already in use/);
 assert.throws(()=>assertCheckoutAvailable(state(),'own',true,identity(sibling)),/checkout is already in use/);
 assert.doesNotThrow(()=>assertCheckoutAvailable(state({checkout:identity(root,'11','0')}),'own',true,identity(sibling,'11','0')));
});
test('retained foreign overlapping workers block implementation and preserve owner privacy',()=>{
 const worker={phase:'ready',checkoutIdentity:nested};
 assert.throws(()=>assertCheckoutAvailable(state({phase:null,worker}),'own',true,parent),/Team 1234567890.*original owner session/);
 assert.throws(()=>assertCheckoutAvailable(state({phase:null,worker,owner:'another-owner'}),'own',true,parent),e=>/Retire the other checkout occupants/.test(e.message)&&!e.message.includes('1234567890'));
 assert.doesNotThrow(()=>assertCheckoutAvailable(state({phase:null,worker:{...worker,phase:'exited'}}),'own',true,parent));
});
test('legacy implementation mode still counts as a writer when the boolean was not recorded',()=>{
 const s=state({edit:false});const task=s.sessions.foreign.tasks[0];delete task.allowFileEdits;task.mode='implementation';
 assert.throws(()=>assertCheckoutAvailable(s,'own',false,nested),/checkout is already in use/);
});
test('pending owner review reserves overlapping workspaces while preserving read sharing and sibling access',()=>{
 const pending='awaiting_owner_approval';
 assert.throws(()=>assertCheckoutAvailable(state({phase:pending}),'own',false,nested),/checkout is already in use/);
 assert.throws(()=>assertCheckoutAvailable(state({phase:pending,checkout:nested,edit:false}),'own',true,parent),/checkout is already in use/);
 assert.doesNotThrow(()=>assertCheckoutAvailable(state({phase:pending,edit:false}),'own',false,nested));
 assert.doesNotThrow(()=>assertCheckoutAvailable(state({phase:pending}),'own',true,other));
 assert.doesNotThrow(()=>assertCheckoutAvailable(state({phase:'cancelled'}),'own',true,nested));
});
