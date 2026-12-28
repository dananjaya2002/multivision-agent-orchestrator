'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {save,load}=require('../dashboard/connections/connection-cache.cjs');

test('saved connections are project-scoped display snapshots with no authorization or secrets',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connection cache '));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const first='private/config A, project A',other='private/config A, project B';
 const checkedAt='2026-12-09T16:18:00.000Z';
 assert.deepEqual(load(dir,first),[]);
 save(dir,first,[{id:'opencode',detected:true,version:'2.5.0',integration:'current',readiness:'ready',
  models:[{id:'local/coder',name:'Local model',baseURL:'http://private',headers:{token:'do-not-save'}}],
  assignment:{roles:['engineer'],canCreateAgent:true},ownerToken:'do-not-save'}],checkedAt);
 const file=path.join(dir,'connection-cache',fs.readdirSync(path.join(dir,'connection-cache'))[0]);
 assert.doesNotMatch(fs.readFileSync(file,'utf8'),/private|do-not-save|engineer|readiness|baseURL/i);
 assert.deepEqual(load(dir,first),[{id:'opencode',detected:true,version:'2.5.0',integration:'current',
  models:[{id:'local/coder',name:'Local model'}],cached:true,checkedAt,readiness:'cached',lastAvailable:true,
  assignment:{roles:[],models:[],canCreateAgent:false}}]);
 assert.deepEqual(load(dir,other),[]);
 save(dir,first,[{id:'codex',detected:true,models:[{id:'model-new',name:'New model'}]}],checkedAt);
 assert.equal(load(dir,first).length,2);
 assert.deepEqual(load(dir,first,'opencode')[0].models,[{id:'local/coder',name:'Local model'}]);
 fs.writeFileSync(file,'{malformed');
 assert.deepEqual(load(dir,first,'opencode'),[]);
 assert.equal(load(dir,first,'codex').length,1);
});

test('last available is display-only, negative checks replace positives and legacy caches remain unknown',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connection availability '));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const key='project',candidate={id:'opencode',detected:true,readiness:'managed_v2_unverified',connectionReady:true,models:[{id:'local/model',name:'Local'}]};
 save(dir,key,[candidate]);
 let [record]=load(dir,key);
 assert.equal(record.lastAvailable,true);assert.equal(record.cached,true);assert.equal(record.readiness,'cached');
 assert.deepEqual(record.assignment,{roles:[],models:[],canCreateAgent:false});assert.equal(record.connectionReady,undefined);
 save(dir,key,[{...candidate,connectionReady:false,readiness:'managed_v2_model_offline'}]);
 [record]=load(dir,key);assert.equal(record.lastAvailable,false);
 save(dir,key,[{...record,lastAvailable:true}]);assert.equal(load(dir,key)[0].lastAvailable,false);
 const f=path.join(dir,'connection-cache',fs.readdirSync(path.join(dir,'connection-cache'))[0]);
 const legacy=JSON.parse(fs.readFileSync(f,'utf8'));delete legacy.provider.lastAvailable;fs.writeFileSync(f,JSON.stringify(legacy));
 assert.equal(load(dir,key)[0].lastAvailable,undefined);
});
