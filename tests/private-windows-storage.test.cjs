'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');

test('owner-only scratch storage does not initialize credential or orchestration services',()=>{
 const script=`
 const assert=require('node:assert/strict');
 const storage=require('./src/private-windows-storage.cjs');
 assert.throws(()=>storage.createPrivateWindowsDirectory('relative'),/An absolute Windows path is required/);
 for(const name of ['./src/client-auth.cjs','./src/common.cjs','./src/manager.cjs','./src/state-repository.cjs','./src/project-identity.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'storage loaded '+name);
 const auth=require('./src/client-auth.cjs');
 assert.equal(auth.createPrivateWindowsDirectory,storage.createPrivateWindowsDirectory);
 assert.equal(auth.assertPrivateWindowsAcl,storage.assertPrivateWindowsAcl);
 assert.equal(storage.enroll,undefined);
 assert.equal(storage.authenticate,undefined);
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});

test('Windows private ACL verification accepts a conclusive inspection after a slow PowerShell startup',{skip:process.platform!=='win32'},()=>{
 const script=`
 const fs=require('node:fs'),os=require('node:os'),p=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
 const root=fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'mv-acl-slow-inspection-'));
 let attempts=0;const real=cp.execFileSync;
 cp.execFileSync=(exe,args,opts)=>{
  if(opts.env?.HSO_PRIVATE_ACL_PATH!==root)return real(exe,args,opts);
  attempts++;
  // Measured clean VM PowerShell startup + inspection took 7150 ms.
  // Model only the external process timing, never skip the result check.
  if(opts.timeout<8000)throw Object.assign(Error('slow inspection'),{code:'ETIMEDOUT'});
  assert.ok(opts.timeout<=15000,'inspection must remain bounded');
  return '{"safe":true}';
 };
 try{require('./src/private-windows-storage.cjs').assertPrivateWindowsAcl(root);assert.equal(attempts,1);}
 finally{fs.rmdirSync(root);}
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
