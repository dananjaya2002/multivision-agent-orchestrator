'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const directory=require('../src/tasks/directory-checkpoint.cjs'),git=require('../src/tasks/git-checkpoint.cjs'),proof=require('../src/tasks/workflow-checkpoint.cjs');
const temp=fs.realpathSync.native(os.tmpdir());
function fixture(t){const root=fs.realpathSync.native(fs.mkdtempSync(path.join(temp,'mv-workflow-proof-')));t.after(()=>{assert.equal(path.dirname(root),temp);assert.ok(path.basename(root).startsWith('mv-workflow-proof-'));fs.rmSync(root,{recursive:true,force:true});});fs.writeFileSync(path.join(root,'sample.txt'),'before');return root;}
const task=(checkoutMode,gitCheckpoint)=>({directoryWork:true,checkoutMode,gitCheckpoint});

test('actual directory snapshots distinguish unchanged inspection from observed edit evidence without claiming correctness',t=>{
 const root=fixture(t),base=directory.inspect(root),approved=task('plain_folder',base),unchanged=directory.inspect(root);
 const read=proof.observe(approved,'read',base,unchanged);assert.equal(read.changedCount,0);assert.equal(read.beforeFingerprint,read.afterFingerprint);assert.match(read.deltaSha256,/^[a-f0-9]{64}$/);
 assert.equal(proof.observe(approved,'edit',base,unchanged).changedCount,0);
 fs.writeFileSync(path.join(root,'sample.txt'),'after');fs.writeFileSync(path.join(root,'new.txt'),'new');const after=directory.inspect(root);
 const edit=proof.observe(approved,'edit',base,after);assert.equal(edit.changedCount,2);assert.notEqual(edit.beforeFingerprint,edit.afterFingerprint);assert.notEqual(edit.deltaSha256,read.deltaSha256);
 assert.deepEqual(proof.observe(approved,'edit',base,after),edit);assert.equal(JSON.stringify(edit).includes('sample.txt'),false);
 for(const cap of ['read','test'])assert.throws(()=>proof.observe(approved,cap,base,after),/inspection or verification changed/i);
 fs.unlinkSync(path.join(root,'sample.txt'));assert.throws(()=>proof.observe(approved,'edit',base,directory.inspect(root)),/disappeared/i);
});

test('checkout proof rejects unrelated roots, missing manifests and inconsistent snapshot fingerprints',t=>{
 const root=fixture(t),other=fixture(t),base=directory.inspect(root),approved=task('plain_folder',base);
 assert.throws(()=>proof.observe(approved,'edit',base,directory.inspect(other)),/identity/i);
 assert.throws(()=>proof.observe(approved,'edit',base,{...base,manifest:null}),/checkpoint/i);
 assert.throws(()=>proof.observe(approved,'read',base,{...base,manifest:{'sample.txt':'a'.repeat(64)}}),/fingerprint|checkpoint/i);
 assert.throws(()=>proof.observe(approved,'edit',base,{...base,fingerprint:'f'.repeat(64)}),/fingerprint/i);
 const ordered={...base,manifest:Object.fromEntries(Object.entries(base.manifest).reverse())};assert.deepEqual(proof.observe(approved,'test',base,ordered),proof.observe(approved,'test',base,base));
 assert.throws(()=>proof.observe(approved,'delegate',base,base),/capability/i);
});

test('actual Git snapshots require unchanged HEAD, branch and index; initial workflow does not accept disappearing files',async t=>{
 const root=fixture(t),run=(...args)=>execFileSync('git',['-C',root,'-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'),...args],{stdio:'pipe'}).toString();
 run('init','-b','workflow-testing');run('add','sample.txt');run('-c','user.name=Synthetic Fixture','-c','user.email=fixture@example.invalid','commit','-m','baseline');
 const base=await git.inspect(root),approved=task('in_place',base);assert.equal(proof.observe(approved,'test',base,await git.inspect(root)).changedCount,0);
 fs.writeFileSync(path.join(root,'sample.txt'),'after');const changed=await git.inspect(root);assert.equal(proof.observe(approved,'edit',base,changed).changedCount,1);
 assert.throws(()=>proof.observe(approved,'test',base,changed),/inspection or verification changed/i);
 run('add','sample.txt');const staged=await git.inspect(root);assert.throws(()=>proof.observe(approved,'edit',base,staged),/identity/i);
 run('reset','HEAD','--','sample.txt');assert.equal(proof.observe(approved,'read',changed,await git.inspect(root)).changedCount,0);
 run('switch','-c','other-branch');const rotated=await git.inspect(root);assert.throws(()=>proof.observe(approved,'edit',base,rotated),/identity/i);
 run('switch','workflow-testing');fs.unlinkSync(path.join(root,'sample.txt'));const removed=await git.inspect(root);assert.throws(()=>proof.observe(approved,'edit',base,removed),/disappeared/i);
 fs.writeFileSync(path.join(root,'sample.txt'),'new head');run('add','sample.txt');run('-c','user.name=Synthetic Fixture','-c','user.email=fixture@example.invalid','commit','-m','second head');const committed=await git.inspect(root);assert.throws(()=>proof.observe(approved,'edit',base,committed),/identity/i);
});
