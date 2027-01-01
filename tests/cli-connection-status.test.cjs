'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {run}=require('../src/diagnostics/cli-connection-status.cjs');
const owner='a'.repeat(64);
const capture=()=>{let output='';return {write:s=>output+=s,get:()=>output};};
test('connection terminal status reports only basic discovery, not native capability',async()=>{
 const out=capture();
 const args={stdout:out,env:{},inspect:async()=>({herdr:'C:\\private\\herdr.exe',agents:null,providers:[{id:'codex',detected:true,version:'0.180.0',integration:'current',supported:true}]})};
 assert.equal(await run('connections',['--status'],args),0);
 assert.match(out.get(),/Herdr: found.*unreachable/s);
 assert.match(out.get(),/Codex.*0\.180\.0/s);
 assert.match(out.get(),/Capability verification not run/);
 assert.doesNotMatch(out.get(),/private\\herdr/);
});
test('role terminal status filters foreign records and reports saved results without new native work',async()=>{
 const out=capture(),state={dashboardCompatibilityBatches:[
  {ownerId:owner,contract:'model-compatibility-batch-v1',batchId:'1234567890',selection:{runtime:'codex',model:'fixture'},status:'finished',cleanup:'verified',stages:{read:{status:'passed'},edit:{status:'failed'}}},
  {ownerId:'b'.repeat(64),contract:'model-compatibility-batch-v1',batchId:'abcdef1234',selection:{runtime:'codex',model:'foreign-secret'},status:'completed'}
 ],dashboardDirectRoleTests:[{ownerId:owner,role:'reader',runtime:'codex',model:'fixture',result:'passed',finishedAt:'2027-01-01T00:00:00Z'}]};
 assert.equal(await run('role-tests',['--status','--json'],{stdout:out,env:{},read:()=>state,owner:()=>owner,inspect:()=>assert.fail('No native checks')}),0);
 const result=JSON.parse(out.get());
 assert.equal(result.scope,'recorded_not_reverified');assert.equal(result.batches.length,1);assert.equal(result.batches[0].status,'finished');assert.deepEqual(result.batches[0].stages,{read:'passed',edit:'failed'});
 assert.equal(result.direct[0].result,'passed');assert.doesNotMatch(out.get(),/foreign-secret/);
});
test('status help and usage validation do not inspect native runtime or state',async()=>{
 const fail=()=>assert.fail('should not inspect'),out=capture();
 assert.equal(await run('role-tests',['--status','--help'],{stdout:out,env:{},inspect:fail,read:fail}),0);
 assert.match(out.get(),/--status \[--json\]/);
 await assert.rejects(run('connections',['--status','--bad'],{stdout:out,env:{},inspect:fail,read:fail}),/Usage:/);
 await assert.rejects(run('role-tests',['--status'],{stdout:out,env:{HERDR_ENV:'1'},read:fail}),/owner terminal/);
});
test('actual CLI --status stays read-only and never starts a dashboard',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-connection-status-cli-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cli=require.resolve('../src/cli.cjs'),data=path.join(dir,'data');
 const env={...process.env,HSO_DATA_DIR:data,HERDR_ENV:'',HERDR_PANE_ID:'',HERDR_TAB_ID:'',HERDR_WORKSPACE_ID:''};
 for(const [args,expected] of [[['role-tests','--status'],/No recorded compatibility tests/],[['connections','--status','--help'],/Usage:/]]){
  const result=spawnSync(process.execPath,[cli,...args],{cwd:dir,env,encoding:'utf8',timeout:10000});
  assert.ifError(result.error);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,expected);assert.doesNotMatch(result.stdout,/Open privately:/);
  assert.equal(fs.existsSync(data),false);
 }
});
