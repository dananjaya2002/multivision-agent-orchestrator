'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
test('capability reservation lock preserves exact owner, expiry and conservative blocked workspace checks without granting tasks',()=>{
 const script=`
 const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const L=require('./src/tasks/capability-reservation-lock.cjs');
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-lock-boundary-')),dir=path.join(root,'capability-test-workspace','workspace');
 try{
  const saved={schema:1,runId:'123456789a',ownerId:'owner',nonce:'a'.repeat(48),plan:{ownerId:'owner',workspace:{path:dir}},expires:500};
  const file=path.join(root,'capability-edit-lock','capability-edit-run.lock');
  assert.equal(L.blocked(root,dir),false);
  assert.equal(L.activeReservation(root,'owner',100),null);
  assert.equal(L.held(root,saved,100),false);
  L.ensurePrivate(root,true);
  assert.equal(L.lockFile(root),file);
  fs.writeFileSync(file,JSON.stringify(saved),{flag:'wx',mode:0o600});
  assert.equal(L.blocked(root,dir),true);
  assert.equal(L.blocked(root,path.join(root,'other')),false);
  assert.deepEqual(L.activeReservation(root,'owner',100),saved);
  assert.equal(L.activeReservation(root,'foreign',100),null);
  assert.equal(L.activeReservation(root,'owner',500),null);
  assert.equal(L.held(root,saved,500),false);
  assert.equal(L.held(root,saved,100),true);
  assert.equal(L.release(root,{...saved,nonce:'b'.repeat(48)}),false);
  assert.equal(L.blocked(root,dir),true);
  assert.equal(L.release(root,saved),true);
  assert.equal(L.blocked(root,dir),false);
  fs.writeFileSync(file,'invalid JSON',{flag:'wx',mode:0o600});
  assert.equal(L.blocked(root,dir),true);
  assert.equal(L.activeReservation(root,'owner',100),null);
  assert.equal(L.release(root,saved),false);
  for(const name of ['./src/tasks/capability-edit-grant.cjs','./src/tasks/capability-qa-grant.cjs','./src/setup/capability-test-workspace.cjs','./src/common.cjs','./src/manager.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'lock loaded '+name);
  const legacy=require('./src/tasks/capability-edit-grant.cjs');
  for(const k of ['held','activeReservation','release','blocked'])assert.equal(legacy[k],L[k]);
  for(const k of ['consume','prepare','reserve','ready'])assert.equal(L[k],undefined);
 }finally{
  const actual=fs.realpathSync.native(root);
  if(path.dirname(actual)===fs.realpathSync.native(os.tmpdir())&&/^mv-lock-boundary-[A-Za-z0-9]{6}$/.test(path.basename(actual)))fs.rmSync(actual,{recursive:true,force:true});
 }
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
