'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-specialist-capacity-'));
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const file=path.join(root,'organization.json');
process.env.HSO_CONFIG=file;process.env.HSO_DATA_DIR=path.join(root,'data');process.env.HSO_TEST_MODE='1';
const cfg={ceoFirst:true,maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,projects:[],
 agents:['ceo','engineer','qa','notetaker','security'].map(role=>({role,model:'gpt-fixture',effort:'low'})),
 capabilityApprovals:{schema:1,profiles:{read:false,edit:false,test:false,delegate:true},enabledChecks:[]}};
const c=require('../src/common.cjs'),m=require('../src/manager.cjs'),ui=require('../dashboard/role-settings.cjs'),policy=require('../src/config/specialist-capacity.cjs');
fs.writeFileSync(file,JSON.stringify(cfg));
test('capacity config defaults to two and validates owner integer bounds',()=>{
 assert.equal(policy.configuredLimit({}),2);
 for(const limit of [1,2,8])assert.equal(policy.configuredLimit({maxActiveSpecialists:limit}),limit);
 for(const limit of [undefined,null,0,9,-1,1.5,'2',true,{},[]])assert.throws(()=>policy.configuredLimit({maxActiveSpecialists:limit}),/whole number/);
 const {maxActiveSpecialists,...missing}=cfg;fs.writeFileSync(file,JSON.stringify(missing));assert.equal(c.config().maxActiveSpecialists,2);
 fs.writeFileSync(file,JSON.stringify({...cfg,maxActiveSpecialists:9}));assert.throws(()=>c.config(),/whole number/);
 fs.writeFileSync(file,JSON.stringify(cfg));
});
test('owner change saves only the live limit, supports decrease above active reservations, and rejects stale or invalid input',()=>{
 const state={sessions:{
  alpha:{ceo:{phase:'ready'},workers:{engineer:{phase:'ready'},qa:{phase:'exiting'},security:{phase:'exited'}},tasks:[{state:'running',specialists:['engineer','qa'],routineApprovalPlan:cfg.capabilityApprovals}]},
  beta:{ceo:{phase:'ready'},workers:{},tasks:[{state:'queued',specialists:['notetaker']}]}
 }};
 const original=structuredClone(state),before=fs.readFileSync(file);
 const initial=ui.specialistCapacityStatus(file,state,true);
 assert.deepEqual({...initial,revision:undefined},{limit:2,min:1,max:8,reserved:3,canChange:true,revision:undefined});
 assert.equal(ui.specialistCapacityStatus(file,state,false).canChange,false);
 assert.throws(()=>ui.applySpecialistCapacity(file,{revision:initial.revision,limit:4},null),/owner state/);
 for(const limit of [null,0,9,'3',2.5,true])assert.throws(()=>ui.applySpecialistCapacity(file,{revision:initial.revision,limit},state),{status:422});
 assert.throws(()=>ui.applySpecialistCapacity(file,{revision:initial.revision,limit:4,permission:'always'},state),{status:400});
 assert.deepEqual(fs.readFileSync(file),before);
 assert.doesNotThrow(()=>m.assertCapacity(state,'alpha',['engineer']),'existing reservation remains authorized');
 assert.doesNotThrow(()=>m.assertCapacity(state,'gamma',[]),'coordinator not counted');
 assert.throws(()=>m.assertCapacity(state,'alpha',['security']),/capacity full/i);
 const increase=ui.applySpecialistCapacity(file,{revision:initial.revision,limit:4},state);
 assert.equal(increase.limit,4);assert.equal(increase.reserved,3);assert.equal(m.specialistLimit(),4);
 assert.doesNotThrow(()=>m.assertCapacity(state,'alpha',['security']));
 assert.deepEqual(state,original,'capacity setting must never change workers or task evidence');
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),{...cfg,maxActiveSpecialists:4});
 assert.throws(()=>ui.applySpecialistCapacity(file,{revision:initial.revision,limit:1},state),{status:409});
 const lower=ui.applySpecialistCapacity(file,{revision:increase.revision,limit:1},state);
 assert.equal(lower.limit,1);assert.equal(lower.reserved,3);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),{...cfg,maxActiveSpecialists:1});
 assert.equal(m.specialistLimit(),1);
 assert.deepEqual(state,original,'lowering does not stop or terminate existing workers');
 assert.doesNotThrow(()=>m.assertCapacity(state,'alpha',['qa']));
 assert.throws(()=>m.assertCapacity(state,'alpha',['security']),new RegExp('4/1 reserved'));
 assert.equal(ui.applySpecialistCapacity(file,{revision:lower.revision,limit:1},state).changed,false);
 assert.deepEqual(m.rolesFrom(['engineer','qa','security']),['engineer','qa','security'],'preferences are not concurrent reservations');
 assert.doesNotThrow(()=>m.assertCapacity({sessions:{}},'new',['security']));
});
