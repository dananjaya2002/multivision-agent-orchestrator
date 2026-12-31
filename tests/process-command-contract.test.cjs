'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runCommand}=require('../src/process-command.cjs');
const common=require('../src/common.cjs');
test('the common facade preserves process-runner behavior and identity',async()=>{
 assert.equal(common.runCommand,runCommand);
 assert.equal(await runCommand(process.execPath,['-e','process.stdout.write(" ok ")']),'ok');
 await assert.rejects(runCommand(process.execPath,['-e','process.stderr.write("private-process-text");process.exit(9)']),error=>{
  assert.equal(error.code,9);
  assert(!error.message.includes('private-process-text'));
  return true;
 });
});

test('only exact native pane-not-found JSON is exposed from one process-info stream',()=>{
 const {structuralHerdrError}=require('../src/process-command.cjs');
 const args=['pane','process-info','--pane','w1:p1'],error=JSON.stringify({id:'cli:pane:process_info',error:{code:'pane_not_found',message:'pane not found'}});
 assert.equal(structuralHerdrError(args,1,false,'',error),'pane_not_found');
 assert.equal(structuralHerdrError(args,1,false,error,''),'pane_not_found');
 assert.equal(structuralHerdrError(['--session','named',...args],1,false,'',error),'pane_not_found');
 assert.equal(structuralHerdrError(['--session','../named',...args],1,false,'',error),null);
 assert.equal(structuralHerdrError(args,1,false,error,'other output'),null);
 assert.equal(structuralHerdrError(args,2,false,'',error),null);
 assert.equal(structuralHerdrError(args,1,true,'',error),null);
 assert.equal(structuralHerdrError(['pane','get'],1,false,'',error),null);
 assert.equal(structuralHerdrError(args,1,false,'','pane not found'),null);
 assert.equal(structuralHerdrError(args,1,false,'',JSON.stringify({id:'different',error:{code:'pane_not_found'}})),null);
 assert.equal(structuralHerdrError(args,1,false,'',JSON.stringify({id:'cli:pane:process_info',error:{code:'access_denied'}})),null);
});

test('larger native exports are opt-in, with explicit fail-closed output bounds',async()=>{
 const args=['-e','process.stdout.write("x".repeat(300000))'];
 await assert.rejects(runCommand(process.execPath,args),/output limit exceeded/);
 const output=await runCommand(process.execPath,args,{maxStdoutChars:400000});
 assert.equal(output.length,300000);
 await assert.rejects(runCommand(process.execPath,args,{maxStdoutChars:1000}),/output limit exceeded/);
 assert.throws(()=>runCommand(process.execPath,args,{maxStdoutChars:2**30}),/Invalid process output limit/);
});

test('Windows PATH values have deterministic precedence and child normalization does not mutate other environment data',()=>{
 const p=require('../src/windows-path-environment.cjs'),env={PATH:'',Path:'C:\\Preferred Path',pAtH:'C:\\Stale Path',SystemRoot:'C:\\Windows',KEEP:'synthetic'};
 assert.equal(p.pathValue(env,'win32'),'C:\\Preferred Path');
 const normalized=p.normalizePathEnv(env,'win32');
 assert.deepEqual(normalized,{SystemRoot:'C:\\Windows',KEEP:'synthetic',PATH:'C:\\Preferred Path'});
 assert.equal(env.Path,'C:\\Preferred Path');assert.equal(env.PATH,'');
 assert.equal(p.normalizePathEnv(env,'linux'),env);
 const mutable={...env};p.writePath(mutable,'C:\\New Path','win32');
 assert.deepEqual(mutable,{SystemRoot:'C:\\Windows',KEEP:'synthetic',PATH:'C:\\New Path'});
});
test('actual Windows child process receives only the effective PATH when supplied duplicate spellings',{skip:process.platform!=='win32'},async()=>{
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));
 Object.assign(env,{PATH:'',Path:'C:\\Synthetic Local Path'});
 const result=JSON.parse(await runCommand(process.execPath,['-e',"console.log(JSON.stringify({value:process.env.PATH,keys:Object.keys(process.env).filter(k=>k.toLowerCase()==='path')}))"],{env}));
 assert.equal(result.value,'C:\\Synthetic Local Path');assert.equal(result.keys.length,1);
 assert.equal(env.PATH,'');assert.equal(env.Path,'C:\\Synthetic Local Path');
});