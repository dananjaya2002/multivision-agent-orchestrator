'use strict';

const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os'),cp=require('node:child_process');

test('Windows owner-only creation has one bounded attempt and never blesses a target left by a timeout',{
 skip:process.platform!=='win32'
},t=>{
 const root=fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'mv-owner-create-timeout-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const uncertain=p.join(root,'uncertain'),denied=p.join(root,'denied');
 let creates=0,inspections=0;
 const real=cp.execFileSync;
 t.mock.method(cp,'execFileSync',(...args)=>{
  const opts=args[2]||{};
  if(opts.env?.HSO_PRIVATE_ACL_PATH){inspections++;return real(...args);}
  const target=opts.env?.HSO_NEW_CREDENTIAL_TARGET;
  if(target===uncertain||target===denied){
   creates++;
   assert.equal(opts.timeout,30000);
   assert.equal(opts.windowsHide,true);
   if(target===uncertain){
    // Model a supervisor timing out after the intended child appeared, but
    // before native success and independent ACL proof could be returned.
    fs.mkdirSync(target);throw Object.assign(Error('private synthetic timeout'),{code:'ETIMEDOUT'});
   }
   throw Object.assign(Error('private synthetic access error'),{code:'EACCES'});
  }
  return real(...args);
 });
 const auth=require('../src/client-auth.cjs');
 assert.throws(()=>auth.createPrivateWindowsDirectory(uncertain),/creation timed out; target was not verified/);
 assert.equal(creates,1);assert.equal(inspections,0);assert.equal(fs.existsSync(uncertain),true);
 assert.throws(()=>auth.createPrivateWindowsDirectory(uncertain),/already exists/);
 assert.equal(creates,1,'uncertain existing target must not be recreated, repurposed or trusted');
 assert.throws(()=>auth.createPrivateWindowsDirectory(denied),e=>e.message==='Could not create owner-only Windows client credential directory.');
 assert.equal(creates,2);assert.equal(inspections,0);assert.equal(fs.existsSync(denied),false);
});
