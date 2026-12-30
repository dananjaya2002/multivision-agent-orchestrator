'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createScheduler} = require('../windows/setup-task.cjs');

const snapshot = (changes={}) => ({
  state:'present', revision:'a'.repeat(64), definition:'b'.repeat(64), matchesRegistration:true,
  running:false, disabled:false, xml:'<Task/>', ...changes
});
const absent = {state:'absent',revision:'absent',sid:'S-1-5-21-123'};
const root = path.resolve(__dirname,'..');
const systemRoot = process.env.SystemRoot || 'C:\\Windows';

function fixture(records, onChange=()=>{}, fixtureRoot=root) {
  const mutations = [];
  const execute = createScheduler({root:fixtureRoot,node:process.execPath,systemRoot,run:async (file,args)=>{
    if (path.win32.basename(file)==='powershell.exe') {
      assert.ok(args.includes('-Command'));
      assert.ok(!args.includes('-File') && !args.includes('-ExecutionPolicy'));
      assert.ok(records.length,'unexpected additional lookup');
      return JSON.stringify(records.shift());
    }
    assert.equal(path.win32.basename(file),'schtasks.exe');
    mutations.push(args);
    onChange(args);
    return '';
  }});
  return {execute,mutations};
}

test('scheduler never mutates unknown, edited, stale, or running tasks', async () => {
  for (const record of [snapshot(),snapshot({definition:'f'.repeat(64)}),snapshot({matchesRegistration:false})]){
    const {execute,mutations} = fixture([record,{...record}]);
    const owned = record.definition==='b'.repeat(64) && record.matchesRegistration ? undefined : 'b'.repeat(64);
    assert.equal((await execute('inspect',undefined,owned)).state,'foreign');
    await assert.rejects(execute('remove',record.revision,owned),/foreign/);
    assert.deepEqual(mutations,[]);
  }
  const {execute,mutations} = fixture([snapshot({running:true}),snapshot(),{state:'unknown'}]);
  const owned = 'b'.repeat(64);
  await assert.rejects(execute('remove','a'.repeat(64),owned),/running/);
  await assert.rejects(execute('enable','e'.repeat(64),owned),/changed after plan review/);
  await assert.rejects(execute('inspect',undefined,owned),/Invalid cleanup-task status/);
  assert.deepEqual(mutations,[]);
});

test('scheduler repairs only a matching disabled task and confirms removal', async () => {
  const {execute,mutations} = fixture([snapshot({disabled:true}),snapshot(),snapshot(),absent]);
  const owned = 'b'.repeat(64), revision = 'a'.repeat(64);
  assert.deepEqual(await execute('enable',revision,owned),{});
  assert.deepEqual(await execute('remove',revision,owned),{});
  const name = '\\Herdr Session Orchestrator - Idle Cleanup';
  assert.deepEqual(mutations,[['/Change','/TN',name,'/Enable'],['/Delete','/TN',name,'/F']]);
});

test('scheduler creates a limited interactive task without forcing replacement and receipts the installed definition',
  {skip:process.platform!=='win32'}, async t => {
    // The public-derived build intentionally omits the legacy WSH launcher.
    // Verify the scheduler XML using inert disposable file placeholders only.
    const fixtureRoot=fs.mkdtempSync(path.join(os.tmpdir(),'mv-scheduler-root-'));
    t.after(()=>fs.rmSync(fixtureRoot,{recursive:true,force:true}));
    fs.mkdirSync(path.join(fixtureRoot,'windows'));fs.mkdirSync(path.join(fixtureRoot,'src'));
    fs.writeFileSync(path.join(fixtureRoot,'src','cli.cjs'),'// Test placeholder, never executed.');
    const missing=fixture([absent],()=>{},fixtureRoot);
    await assert.rejects(missing.execute('install','absent'),/ENOENT|Invalid MultiVision cleanup executable or script path/);
    assert.deepEqual(missing.mutations,[]);
    fs.writeFileSync(path.join(fixtureRoot,'windows','Cleanup.js'),'// Test placeholder, never executed.');
    const {execute,mutations} = fixture([absent,snapshot()],args=>{
      assert.deepEqual(args.slice(0,4),['/Create','/TN','\\Herdr Session Orchestrator - Idle Cleanup','/XML']);
      assert.equal(args.length,5);
      const xml = fs.readFileSync(args[4],'utf16le');
      assert.match(xml,/<UserId>S-1-5-21-123<\/UserId><LogonType>InteractiveToken<\/LogonType><RunLevel>LeastPrivilege<\/RunLevel>/);
      assert.match(xml,/<Interval>PT5M<\/Interval>/);
      assert.match(xml,/<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
      assert.match(xml,/<Arguments>\/\/B \/\/Nologo &quot;[^<]*Cleanup\.js&quot; &quot;[^<]*node\.exe&quot; &quot;[^<]*cli\.cjs&quot;<\/Arguments>/i);
      assert.doesNotMatch(xml,/powershell|\.ps1/i);
      assert.ok(xml.includes(fixtureRoot.replace(/&/g,'&amp;')));
    },fixtureRoot);
    assert.deepEqual(await execute('install','absent'),{definition:'b'.repeat(64)});
    assert.equal(mutations.length,1);
    assert.equal(fs.existsSync(mutations[0][4]),false);
  });
