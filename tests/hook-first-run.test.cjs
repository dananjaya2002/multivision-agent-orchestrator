'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const sessionId = 'fixture_first_run_owner';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'mv-first-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'app');
  fs.cpSync(path.join(root, 'src'), path.join(app, 'src'), { recursive: true });
  fs.copyFileSync(path.join(root, 'package.json'), path.join(app, 'package.json'));
  const data = path.join(dir, 'data');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(HSO_|HERDR_|CODEX_HOME$|NODE_OPTIONS$)/i.test(key)));
  Object.assign(env, { HSO_DATA_DIR: data, HSO_TEST_MODE: '1', CODEX_HOME: path.join(dir, 'codex') });
  const run = (entry, args, input, nodeArgs=[]) => spawnSync(process.execPath, [...nodeArgs,path.join(app, 'src', entry), ...args], {
    cwd: dir, env, input: JSON.stringify(input) + '\n', encoding: 'utf8', timeout: 15000
  });
  return {
    app, env, data, run,
    hook: (action,nodeArgs=[]) => run('hook.cjs', [action], { session_id: sessionId, cwd: dir, source: 'startup' },nodeArgs),
    statePath: path.join(data, 'state.json')
  };
}

test('a first-run profile can establish a Codex session and read empty history without a project', t => {
  const f = fixture(t);
  assert.ok(!fs.existsSync(path.join(f.app, 'organization.json')));
  assert.ok(!fs.existsSync(f.data));
  const start = f.hook('start');
  assert.equal(start.status, 0, start.stderr);
  const hook = JSON.parse(start.stdout).hookSpecificOutput;
  assert.equal(hook.hookEventName, 'SessionStart');
  assert.match(hook.additionalContext, /No MultiVision projects are configured/);
  const token = hook.additionalContext.match(/PRIVATE session_token is ([a-f0-9]{64})/)?.[1];
  assert.ok(token, 'SessionStart did not provide a session capability');
  const response = f.run('mcp-server.cjs', [], {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'herdr_tasks_list', arguments: { session_id: sessionId, session_token: token, limit: 1 } }
  });
  assert.equal(response.status, 0, response.stderr);
  const result = JSON.parse(response.stdout).result;
  assert.equal(result.isError, undefined, result.content[0].text);
  assert.deepEqual(JSON.parse(result.content[0].text).tasks, []);
  const end = f.hook('end');
  assert.equal(end.status, 0, end.stderr);
  const session = JSON.parse(fs.readFileSync(f.statePath, 'utf8')).sessions[sessionId];
  assert.ok(session.parentEndedAt);
  assert.equal(session.ceo, null);
  assert.deepEqual(session.workers, {});
});

test('a missing explicitly selected config is not treated as first run', t => {
  const f = fixture(t);
  f.env.HSO_CONFIG = path.join(f.app, 'organization.json');
  const start = f.hook('start');
  assert.equal(start.status, 1);
  assert.match(start.stderr, /ENOENT/);
  assert.equal(start.stdout, '');
  assert.ok(!fs.existsSync(f.statePath));
});

test('a malformed config fails without registering a partial session', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.app, 'organization.json'), '{invalid');
  const start = f.hook('start');
  assert.equal(start.status, 1);
  assert.match(start.stderr, /Hook failed/);
  assert.equal(start.stdout, '');
  assert.ok(!fs.existsSync(f.statePath));
});

test('SessionStart survives a temporary native Windows sharing violation and emits a valid session capability',{skip:process.platform!=='win32',timeout:60000},async t=>{
 const f=fixture(t);fs.mkdirSync(f.data,{recursive:true});fs.writeFileSync(f.statePath,JSON.stringify({version:4,sessions:{}}));
 const ready=path.join(f.data,'reader-open'),release=path.join(f.data,'reader-release'),preload=path.join(f.data,'observe-sharing.cjs');
 const readerHelper=require.resolve('./helpers/windows-sharing-reader.cjs'); const {startWindowsSharingReader}=require(readerHelper);
 // Observe the actual native failure without simulating it or modifying the
 // product retry policy. Only then let the competing reader release its handle.
 fs.writeFileSync(preload,`const fs=require('node:fs'),original=fs.renameSync;fs.renameSync=(src,dst)=>{try{return original(src,dst)}catch(e){if(dst===${JSON.stringify(f.statePath)}&&['EPERM','EACCES','EBUSY'].includes(e.code))require(${JSON.stringify(readerHelper)}).releaseWindowsSharingReader(${JSON.stringify(release)},e.code);throw e;}};`);
 const reader=startWindowsSharingReader(f.statePath,ready,release);
 try{
  await reader.ready();
  const start=f.hook('start',['--require',preload]);assert.equal(start.status,0,'hook did not survive a temporary sharing violation: '+(start.stderr||start.error?.message||'no error output').slice(0,700));
  assert.match(fs.readFileSync(release,'utf8'),/^(EPERM|EACCES|EBUSY)$/,'expected native sharing violation');
  const state=JSON.parse(fs.readFileSync(f.statePath,'utf8'));assert.equal(state.sessions[sessionId].id,sessionId);
  const hook=JSON.parse(start.stdout).hookSpecificOutput;assert.equal(hook.hookEventName,'SessionStart');
  const token=hook.additionalContext.match(/PRIVATE session_token is ([a-f0-9]{64})/)?.[1];assert.ok(token,'current context did not contain a capability');
  const list=f.run('mcp-server.cjs',[],{jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'herdr_tasks_list',arguments:{session_id:sessionId,session_token:token,limit:1}}});
  assert.equal(list.status,0);const response=JSON.parse(list.stdout);assert.ok(response.result&&!response.result.isError,'current session capability was not accepted');
  assert.equal((await reader.exited).code,0);
 }finally{await reader.dispose();}
});
