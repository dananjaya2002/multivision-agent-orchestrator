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
