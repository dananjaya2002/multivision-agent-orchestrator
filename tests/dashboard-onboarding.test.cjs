'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const setup=require('../src/setup/setup-lifecycle.cjs');
const actions=require('../dashboard/connections/setup-actions.cjs');

test('dashboard folder input rejects outside paths, home, missing folders and junctions',t=>{
 const home=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv setup home ')));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const folder=path.join(home,'projects','new folder');
 fs.mkdirSync(folder,{recursive:true});
 assert.equal(actions.localFolder(folder,home),folder);
 for(const invalid of [home,path.dirname(home),path.join(home,'missing'),'relative','\\\\server\\share\\folder']){
  assert.throws(()=>actions.localFolder(invalid,home),/existing local folder/);
 }
 const link=path.join(home,'link');
 fs.symlinkSync(folder,link,process.platform==='win32'?'junction':'dir');
 assert.throws(()=>actions.localFolder(link,home),/without links/);
});

test('shared registration review binds one key, folder identity and private config',async t=>{
 const home=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv setup review ')));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const folder=path.join(home,'folder'),second=path.join(home,'second'),config=path.join(home,'settings.json');
 fs.mkdirSync(folder);fs.mkdirSync(second);
 const seed={projects:[],agents:[{role:'ceo'}],other:'preserved'};
 const original=JSON.stringify(seed);
 fs.writeFileSync(config,original);
 const fixture=(cwd=folder)=>({cwd,source:config,target:config,assertOwner(){},lock:fn=>fn()});
 const {view,revision}=setup.previewFolderRegistration('example',folder,fixture());
 assert.equal(view.needed,true);
 assert.equal(fs.readFileSync(config,'utf8'),original);
 await assert.rejects(setup.applyFolderRegistration('other',folder,revision,()=>{},fixture()),/changed after review/);
 await assert.rejects(setup.applyFolderRegistration('example',second,revision,()=>{},fixture(second)),/changed after review/);
 await assert.rejects(setup.applyFolderRegistration('example',folder,revision,()=>{throw Error('owner changed');},fixture()),/owner changed/);
 fs.writeFileSync(config,JSON.stringify({...seed,other:'changed'}));
 await assert.rejects(setup.applyFolderRegistration('example',folder,revision,()=>{},fixture()),/changed after review/);
 fs.writeFileSync(config,original);
 const {revision:fresh}=setup.previewFolderRegistration('example',folder,fixture());
 fs.renameSync(folder,path.join(home,'former'));
 fs.mkdirSync(folder);
 await assert.rejects(setup.applyFolderRegistration('example',folder,fresh,()=>{},fixture()),/changed after review/);
 const {revision:latest}=setup.previewFolderRegistration('example',folder,fixture());
 const result=await setup.applyFolderRegistration('example',folder,latest,()=>{},fixture());
 assert.equal(result.registered,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(config,'utf8')),{...seed,projects:[{key:'example',label:'example',path:folder}]});
 assert.deepEqual(fs.readdirSync(folder),[]);
 assert.equal(setup.previewFolderRegistration('example',folder,fixture()).view.needed,false);
});

test('disconnect dispatch uses the owned removal plan and does not expose its file paths',async t=>{
 const oldPreview=setup.previewCodexDisconnection,oldApply=setup.applyCodexDisconnection;
 t.after(()=>Object.assign(setup,{previewCodexDisconnection:oldPreview,applyCodexDisconnection:oldApply}));
 setup.previewCodexDisconnection=async()=>({revision:'fixture-disconnect',
  summary:{files:[{file:path.join(os.tmpdir(),'hooks.json'),action:'update'},{file:'unchanged.txt',action:'none'}]}});
 let verified=false;
 setup.applyCodexDisconnection=async(revision,verify)=>{
  assert.equal(revision,'fixture-disconnect');verify();return {changed:true};
 };
 const plan=await actions.preview('disconnect-multivision-codex');
 assert.deepEqual(plan.steps,[{name:'hooks.json',action:'update'}]);
 assert.deepEqual(await actions.apply(plan.proof,()=>{verified=true;}),{changed:true});
 assert.equal(verified,true);
});