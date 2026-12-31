'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');

test('Herdr transport loads without orchestration and retains the common interface',()=>{
 const script="const assert=require('node:assert/strict');const transport=require('./src/runtimes/herdr-transport.cjs');require('./src/diagnostics/startup-diagnostics.cjs');require('./src/runtimes/failed-startup-exit.cjs');const owner=require('./src/local-owner-id.cjs');assert.equal(owner.localOwnerId(),require('node:crypto').createHash('sha256').update(process.platform+'|'+require('node:os').userInfo().username+'|'+require('node:os').homedir()).digest('hex'));for(const name of ['common','runner','manager','state-repository'])assert.equal(!!require.cache[require.resolve('./src/'+name+'.cjs')],false);const common=require('./src/common.cjs');assert.equal(common.localOwnerId,owner.localOwnerId);for(const name of Object.keys(transport))assert.equal(common[name],transport[name]);";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});

test('Herdr transport keeps exact argv, explicit empty acknowledgments and plain screen reads',async()=>{
 const transport=require('../src/runtimes/herdr-transport.cjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mv-herdr-transport-'));
 const fixture=path.join(dir,'fixture.cjs'),previous=process.env.HSO_MOCK_HERDR;
 fs.writeFileSync(fixture, "const a=process.argv.slice(2);if(a[1]==='read')console.log(JSON.stringify(a));else if(a[0]==='fixture')console.log(JSON.stringify({result:{args:a,cwd:process.cwd(),marker:process.env.MV_TRANSPORT_FIXTURE}}));");
 process.env.HSO_MOCK_HERDR=fixture;
 try{
  const expected=['fixture','one','space value'];
  assert.deepEqual(await transport.herdr(expected,{cwd:dir,env:{...process.env,MV_TRANSPORT_FIXTURE:'verified'}}),{result:{args:expected,cwd:dir,marker:'verified'}});
  assert.deepEqual(JSON.parse(await transport.readHerdrAgent('agent-1')),['agent','read','agent-1','--source','recent-unwrapped','--lines','150']);
  assert.deepEqual(JSON.parse(await transport.readHerdrPane('w1:p2','visible',42)),['pane','read','w1:p2','--source','visible','--lines','42']);
  assert.deepEqual(await transport.herdr(['pane','rename','w1:p2'],{allowEmpty:true}),{result:{type:'display_update_accepted'}});
  await assert.rejects(transport.herdr(['pane','get','w1:p2'],{allowEmpty:true,allowV2Action:true}),/did not return JSON/);
  assert.deepEqual(await transport.herdr(['pane','run'],{allowV2Action:true}),{result:{type:'v2_input_acknowledged'}});
  await assert.rejects(transport.herdr(['agent','send-keys','w1:p2','enter'],{allowV2Action:true}),/did not return JSON/);
  assert.deepEqual(await transport.herdr(['agent','send-keys','w1:p2','ctrl+d'],{allowV2Action:true}),{result:{type:'v2_input_acknowledged'}});
  assert.deepEqual(await transport.herdr(['agent','start','--standalone','--session','test'],{allowV2Action:true}),{result:{type:'v2_input_acknowledged'}});
  await assert.rejects(transport.herdr(['agent','start','--standalone'],{allowV2Action:true}),/did not return JSON/);
  assert.equal(transport.interactiveBlocker('Do you trust the contents'), 'approval_or_trust');
  assert.equal(transport.interactiveBlocker('Keep current model'), 'model_choice');
  assert.equal(transport.interactiveBlocker('ready'),null);
 }finally{
  if(previous===undefined)delete process.env.HSO_MOCK_HERDR;else process.env.HSO_MOCK_HERDR=previous;
  fs.rmSync(dir,{recursive:true,force:true});
 }
});
