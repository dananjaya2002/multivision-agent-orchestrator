'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('apps override is per role and independent of model overrides',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hso-launch-')),file=path.join(dir,'config.json');
 const prior=process.env.HSO_CONFIG;process.env.HSO_CONFIG=file;
 const c=require('../src/common.cjs');
 const cfg={maxActiveSpecialists:2,idleWorkerMinutes:30,useModelOverrides:true,projects:[],agents:[
  {role:'engineer',model:'gpt-6.1-sol',effort:'low'},
  {role:'qa',model:'gpt-6-luna',effort:'medium',appsEnabled:false}]};
 const save=()=>fs.writeFileSync(file,JSON.stringify(cfg));
 try{
  save();assert.ok(c.modelArgs('qa').includes('--disable'));assert.ok(!c.modelArgs('engineer').includes('--disable'));
  cfg.useModelOverrides=false;save();assert.deepEqual(c.modelArgs('qa'),['--','--disable','apps']);assert.deepEqual(c.modelArgs('engineer'),[]);
  cfg.agents[1].appsEnabled='false';save();assert.throws(()=>c.modelArgs('qa'),/appsEnabled must be boolean/);
  delete cfg.agents[1].appsEnabled;
  for(const value of [3000,300001,'180000']){cfg.agentStartupTimeoutMs=value;save();assert.throws(()=>c.config(),/agentStartupTimeoutMs/);}
  cfg.agentStartupTimeoutMs=180000;save();assert.equal(c.config().agentStartupTimeoutMs,180000);
 }finally{if(prior===undefined)delete process.env.HSO_CONFIG;else process.env.HSO_CONFIG=prior;fs.rmSync(dir,{recursive:true,force:true});}
});
