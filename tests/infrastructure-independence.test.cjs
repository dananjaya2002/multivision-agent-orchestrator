'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');

test('native window attachment and cleanup diagnostics do not load the orchestration engine',t=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'mv-infrastructure-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const script=`
  const assert=require('node:assert/strict'),path=require('node:path');
  const terminal=require('./dashboard/open-herdr.cjs');
  const log=require('./src/diagnostics/cleanup-log.cjs');
  assert.equal(typeof terminal.prepare,'function');
  assert.deepEqual(log.latest(),{outcome:'never_run'});
  const result={outcome:'completed',exit_code:0};
  log.record(result);
  assert.deepEqual(log.latest(),result);
  assert.equal(Boolean(require.cache[require.resolve('./src/common.cjs')]),false,
   'Infrastructure must not initialize state/configuration/orchestration');
  const c=require('./src/common.cjs');
  assert.equal(c.DATA_DIR,path.resolve(process.env.HSO_DATA_DIR));
  assert.equal(c.STATE_PATH,path.join(c.DATA_DIR,'state.json'));
  assert.equal(c.ROOT,process.cwd());
 `;
 const result=spawnSync(process.execPath,['-e',script],{
  cwd:root,env:{...process.env,HSO_DATA_DIR:data,HSO_TEST_MODE:'1'},encoding:'utf8',windowsHide:true,timeout:10000
 });
 assert.ifError(result.error);
 assert.equal(result.status,0,result.stderr);
});
