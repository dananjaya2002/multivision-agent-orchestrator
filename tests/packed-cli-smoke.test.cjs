'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const path = require('node:path');
const {execFile,execFileSync,spawn} = require('node:child_process');
const runFile = require('node:util').promisify(execFile);
const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');

test('offline npm archive installs into an isolated prefix and reports its package version', {timeout: 90_000}, async t => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-pack-cli-'));
  t.after(() => fs.rmSync(work, {recursive: true, force: true}));
  const home = path.join(work, 'home');
  const prefix = path.join(work, 'prefix');
  const config = path.join(work, 'user.npmrc');
  const globalConfig = path.join(work, 'global.npmrc');
  fs.mkdirSync(home);
  fs.writeFileSync(config, '');
  fs.writeFileSync(globalConfig, '');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(npm_config_|herdr_|hso_|codex_|node_options$|node_test_context$)/i.test(key)));
  Object.assign(env, {
    HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
    npm_config_update_notifier: 'false'
  });
  const bundled = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const npmCli = [process.env.npm_execpath, bundled].find(file => file && fs.existsSync(file));
  assert.ok(npmCli || process.platform !== 'win32', 'npm CLI must be available on Windows');
  const options = {cwd: work, encoding: 'utf8', env, timeout: 15_000};
  // The bundled npm 10 on Windows Node 22.14 can stall under synchronous piped
  // spawn in node:test. Use the asynchronous child API with the same timeout.
  const npm = async (...args) => (await runFile(npmCli ? process.execPath : 'npm', [
    ...(npmCli ? [npmCli] : []), ...args,
    '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    '--cache', path.join(work, 'cache'), '--userconfig', config, '--globalconfig', globalConfig
  ], options)).stdout;

  const releaseArchive = process.env.MV_TEST_NPM_ARCHIVE;
  let archive;
  if (releaseArchive) {
    const hash = process.env.MV_TEST_NPM_SHA256;
    assert.ok(path.isAbsolute(releaseArchive) && /^[a-f0-9]{64}$/i.test(hash || ''));
    archive = fs.realpathSync.native(releaseArchive);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), hash.toLowerCase());
  } else {
    const [packed] = JSON.parse(await npm('pack', root, '--pack-destination', work, '--json'));
    assert.equal(packed.version, manifest.version);
    assert.equal(path.basename(packed.filename), packed.filename);
    archive = path.join(work, packed.filename);
  }
  await npm('install', '--global', '--prefix', prefix, archive);
  const globalRoot = (await npm('root', '--global', '--prefix', prefix)).trim();
  const rel = path.relative(prefix, globalRoot);
  assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
  const launcher = process.platform === 'win32' ? path.join(prefix, 'multivision.cmd') :
    path.join(prefix, 'bin', 'multivision');
  const installed = path.join(globalRoot, manifest.name, manifest.bin.multivision);
  assert.ok(fs.existsSync(launcher));
  const launch = (...args) => process.platform === 'win32' ?
    execFileSync('cmd.exe', ['/d', '/c', 'multivision.cmd', ...args], {...options,cwd:prefix}) :
    execFileSync(launcher, args, options);
  assert.equal(launch('--version').trim(), 'MultiVision ' + manifest.version);
  assert.equal(JSON.parse(launch('--version', '--json')).version, manifest.version);
  assert.deepEqual(fs.readdirSync(home), [], 'version checks must not create profile data');
  assert.throws(()=>launch(), /First-time setup requires a regular interactive Windows terminal/);
  assert.deepEqual(fs.readdirSync(home), [], 'noninteractive first launch must not create profile data or start services');
  if (releaseArchive) {
    const packageRoot = path.join(globalRoot, manifest.name);
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
    assert.equal(pkg.private === true, process.env.MV_TEST_NPM_PRIVATE_CANDIDATE==='1', 'archive privacy must match the explicit candidate mode');
    assert.deepEqual(pkg.dependencies || {}, {});
    // npm and the CLI use the disposable home above. Chrome launches its own
    // temporary browser profile, and needs the Windows environment to remain
    // coherent; the fixture page intercepts every request.
    const browserEnv = {...options.env};
    for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) {
      if (process.env[key] === undefined) delete browserEnv[key]; else browserEnv[key] = process.env[key];
    }
    const result = execFileSync(process.execPath, ['--test', path.join(__dirname, 'dashboard-connections-ui.test.cjs'),path.join(__dirname, 'dashboard-owner-management-ui.test.cjs'),path.join(__dirname, 'dashboard-team-templates-ui.test.cjs')],
      {...options, timeout: 60_000, env: {...browserEnv, MV_REQUIRE_PLAYWRIGHT:'1', MV_TEST_DASHBOARD_DIR:path.join(packageRoot, 'dashboard')}});
    assert.match(result, /Connections separates availability/);
    assert.match(result, /Owner dashboard reviews bulk recovery/);
    assert.match(result, /Preferences creates a named starter team/);
    // Native project setup is currently Windows-only. On other platforms,
    // verify the real installed CLI fails closed without writing owner state.
    // Browser asset tests above and npm uninstall below still run everywhere.
    if(process.platform!=='win32'){
      const project=path.join(work,'fixture-project');
      fs.mkdirSync(project);
      assert.throws(()=>execFileSync(process.execPath,[installed,'project','init','demo',project],options),
        error=>error.status===1 && /MultiVision setup requires Windows\./.test(String(error.stderr)));
      assert.deepEqual(fs.readdirSync(home), [], 'Unsupported-platform setup must leave owner data unchanged');
      assert.deepEqual(fs.readdirSync(project), [], 'Unsupported-platform setup must leave project data unchanged');
    }else{
      // Exercise the exact installed entry point in a disposable owner home.
      // Mock only native Herdr startup; no real runtime or project data.
      const project=path.join(work,'fixture-project');
      fs.mkdirSync(project);
      execFileSync(process.execPath,[installed,'project','init','demo',project],options);
      const preload=path.join(work,'owner-terminal.cjs');
      fs.writeFileSync(preload,'Object.defineProperty(process.stdin,"isTTY",{value:true});Object.defineProperty(process.stdout,"isTTY",{value:true});'+
        'require('+JSON.stringify(path.join(packageRoot,'src/setup/herdr-lifecycle.cjs'))+').createHerdrLifecycle=()=>({available:false,close:()=>{}});');
      const dashboard=spawn(process.execPath,['--require',preload,installed],{...options,stdio:['ignore','pipe','pipe'],windowsHide:true});
      const exited=new Promise(resolve=>dashboard.once('close',resolve));
      try{
        const {origin,key}=await new Promise((resolve,reject)=>{
          let out='';const timer=setTimeout(()=>reject(Error('Installed owner dashboard failed to start')),10000);
          dashboard.once('error',e=>{clearTimeout(timer);reject(e);});
          dashboard.once('exit',code=>{clearTimeout(timer);reject(Error('Installed dashboard exited '+code));});
          dashboard.stdout.on('data',data=>{
            out+=data;const match=/Open privately: (http:\/\/127\.0\.0\.1:\d+)\/#k=([A-Za-z0-9_-]{22})/.exec(out);
            if(match){clearTimeout(timer);resolve({origin:match[1],key:match[2]});}
          });
        });
        const headers={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':key};
        const unauthorized=await fetch(origin+'/api/config',{headers:{'X-Herdr-Dashboard':'1'}});
        assert.equal(unauthorized.status,403);
        const info=await (await fetch(origin+'/api/config',{headers})).json();
        assert.equal((await fetch(origin+'/api/idle-cleanup',{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
        const idleResponse=await fetch(origin+'/api/idle-cleanup',{headers});assert.equal(idleResponse.status,200);const idle=await idleResponse.json();assert.equal(idle.enabled,false);assert.equal(idle.last,null);
        assert.equal(info.historyOnly,true);assert.equal(info.canSubmit,false);assert.equal(info.canArchiveTasks,true);
        const response=await fetch(origin+'/api/tasks',{headers:{...headers,Origin:origin,'Content-Type':'application/json'},method:'POST',body:JSON.stringify({goal:'Must not run from implicit overview'})});
        assert.equal(response.status,403);
        const html=await(await fetch(origin)).text();
        assert.match(html,/id="close-all-workspaces"/);assert.match(html,/id="resource-tree"/);
        assert.match(html,/<button[^>]*id="refresh-team-recovery"[^>]*>/);
        assert.match(html,/<button[^>]*id="bulk-review"[^>]*>/);assert.match(html,/id="remove-all-tasks"/);
      }finally{if(dashboard.exitCode===null&&dashboard.signalCode===null)dashboard.kill();await exited;}
    }
    assert.doesNotMatch(result, /# SKIP|[▲✖] skip/i);
  }
  await npm('uninstall', '--global', '--prefix', prefix, manifest.name);
  assert.equal(fs.existsSync(launcher), false);
  assert.equal(fs.existsSync(installed), false);
});
