'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawn,spawnSync} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
function unavailablePwsh(executable,result,alias,lstat=fs.lstatSync){
 if(result.error?.code==='ENOENT')return true;
 if(result.error?.code!=='EACCES'||!alias||executable.toLowerCase()!==alias.toLowerCase())return false;
 try{return lstat(alias).isSymbolicLink();}catch{return false;}
}

test('PowerShell 7 permission failures are skipped only for the verified WindowsApps alias',()=>{
 const alias='C:\\Users\\fixture\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
 const denied={error:{code:'EACCES'}};
 assert.equal(unavailablePwsh(alias,denied,alias,()=>({isSymbolicLink:()=>true})),true);
 assert.equal(unavailablePwsh('C:\\Program Files\\PowerShell\\7\\pwsh.exe',denied,alias,()=>({isSymbolicLink:()=>true})),false);
 assert.equal(unavailablePwsh(alias,denied,alias,()=>({isSymbolicLink:()=>false})),false);
 assert.equal(unavailablePwsh('pwsh.exe',{error:{code:'ENOENT'}},alias),true);
});

test('the Windows launcher exposes setup help and propagates the CLI exit code', {skip:process.platform!=='win32'}, t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'MultiVision launcher ')));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const root = path.resolve(__dirname,'..');
  fs.cpSync(path.join(root,'src'),path.join(dir,'src'),{recursive:true});
  fs.copyFileSync(path.join(root,'multivision.cmd'),path.join(dir,'multivision.cmd'));
  const run = args => spawnSync('cmd.exe',['/d','/c','multivision.cmd',...args],{cwd:dir,encoding:'utf8'});
  const help = run(['help']);
  assert.equal(help.status,0,help.stderr);
  assert.match(help.stdout,/setup status/);
  assert.match(help.stdout,/setup connect/);
  assert.match(help.stdout,/status <session-id>/);
  assert.equal(run(['missing-command']).status,2);
  assert.equal(run(['setup','status','unexpected']).status,1);
});

test('first-time connection tolerates only idle ending records; other setup remains strict', async () => {
  const {ensureIdle} = require('../src/setup/setup-lifecycle.cjs');
  const ending = {status:'ending',endRequestedAt:'2026-11-28T00:00:00.000Z',
    tasks:[{state:'failed'}],ceo:{name:'old-ceo',paneId:'w9:p1',phase:'ready'},workers:{},runnerPid:null};
  let sessions = {old:ending};
  let roster = [];
  let unavailable = false;
  const deps = {
    readState:()=>({sessions}),runnerActive:pid=>pid===42,
    herdr:async args=>{
      assert.deepEqual(args,['agent','list']);
      if(unavailable)throw new Error('Herdr unavailable');
      return {result:{agents:roster}};
    }
  };
  await ensureIdle(true,deps);
  await assert.rejects(ensureIdle(false,deps),/finish active/i);
  for (const unsafe of [
    {...ending,tasks:[{state:'running'}]},
    {...ending,tasks:[{state:'awaiting_owner_approval'}]},
    {...ending,tasks:[{state:'failed',lifecycleRequest:{action:'release'}}]},
    {...ending,runnerPid:-1},
    {...ending,runnerPid:42},
    {...ending,endRequestedAt:null},
    {...ending,ceo:{phase:'ready'}}
  ]) {
    sessions={old:unsafe};
    await assert.rejects(ensureIdle(true,deps),/finish active|verify/i);
  }
  sessions={old:ending};
  for(const agent of [{name:'old-ceo',pane_id:'other'},{name:'different',pane_id:'w9:p1'}]){
    roster=[agent];
    await assert.rejects(ensureIdle(true,deps),/finish active/i);
  }
  roster=null;
  await assert.rejects(ensureIdle(true,deps),/verify/i);
  unavailable=true;
  await assert.rejects(ensureIdle(true,deps),/verify/i);
  sessions={};
  await ensureIdle(true,deps);
});

test('setup previews, confirms, revalidates and removes only owned integrations', async t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'MultiVision profile ')));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const home = path.join(dir,'Codex profile');
  fs.mkdirSync(home);
  const hooks = path.join(home,'hooks.json');
  const config = path.join(home,'config.toml');
  const unrelated = {hooks:{SessionStart:[{hooks:[{type:'command',command:'echo unrelated'}]}]}};
  fs.writeFileSync(hooks,JSON.stringify(unrelated));
  fs.writeFileSync(config,'# user config\n');
  const report = path.join(dir,'report.md');
  fs.writeFileSync(report,'retain report');
  let task = {state:'absent'}, failTask = false, foreignMcp = false;
  const fakeCodex = path.join(dir,'fake codex.cjs');
  fs.writeFileSync(fakeCodex,[
    'const fs = require("node:fs");',
    'const [config, bridge, skew, ...args] = process.argv.slice(2);',
    'if (args.join(" ") !== "mcp list --json") process.exit(2);',
    'const entries = [];',
    'for(const name of ["multivision","herdr-session"]){',
    '  if(skew==="true"&&name==="herdr-session"||fs.readFileSync(config,"utf8").includes("[mcp_servers."+name+"]"))',
    '    entries.push({name,enabled:true,transport:{type:"stdio",command:skew==="true"?"foreign.exe":process.execPath,args:[bridge]}});',
    '}',
    'console.log(JSON.stringify(entries));'
  ].join('\n'));
  const setup = require('../src/setup/setup-lifecycle.cjs');
  const context = {
    home, backupRoot:path.join(dir,'backups'), write:()=>{}, assertOwner:()=>{}, ensureIdle:()=>{},
    confirm:async expected=>expected, confirmConnect:async()=>true,
    inventory:async () => {
      const args = [fakeCodex,config,path.resolve(__dirname,'../src/mcp-server.cjs'),String(foreignMcp),'mcp','list','--json'];
      return JSON.parse(await require('../src/common.cjs').runCommand(process.execPath,args));
    },
    task:async (action, expected) => {
      assert.equal(expected ?? task.revision,task.revision);
      if (action==='inspect') return task;
      if (failTask) throw new Error('scheduler rejected change');
      task = action==='remove' ? {state:'absent'} : {state:'owned',revision:'installed'};
      return task;
    }
  };
  const run = (op,args=[],changes={}) => setup.run(op,args,{...context,...changes});
  const strictRules=path.join(home,'rules','herdr-broker.rules');
  fs.mkdirSync(path.dirname(strictRules));
  fs.writeFileSync(strictRules,'# custom broker rules');
  const noScheduler={task:async()=>assert.fail('Connection-only setup must not inspect or modify the scheduler')};
  // Codex-only operations are independent of project configuration: a
  // missing project path must not gate either the CLI or dashboard flow.
  Object.assign(noScheduler,{
    projectRevision:()=>assert.fail('Codex-only setup must not read project configuration'),
    validateProjects:()=>{throw Error('Project directory does not exist: stale-test-folder');}
  });
  await assert.rejects(run('install',['--apply'],{validateProjects:noScheduler.validateProjects,
    task:async()=>({state:'absent'})}),/stale-test-folder|existing broker rule/);
  const connectPreview=await run('setup',['connect'],noScheduler);
  assert.equal(connectPreview.registration,'multivision');
  assert.deepEqual(connectPreview.files.map(row=>row.file),[hooks,config]);
  assert.equal(fs.readFileSync(config,'utf8'),'# user config\n');
  assert.deepEqual(await run('setup',['connect','--apply'],{...noScheduler,confirmConnect:async()=>false}),
    {changed:false,cancelled:true});
  assert.equal(fs.readFileSync(config,'utf8'),'# user config\n');
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),unrelated);
  await assert.rejects(run('setup',['connect','--apply'],{...noScheduler,confirmConnect:async()=>{
    fs.appendFileSync(config,'# changed during review\n');return true;
  }}),/changed/i);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),unrelated);
  fs.writeFileSync(config,'# user config\n');
  await run('setup',['connect','--apply'],{...noScheduler,confirm:()=>assert.fail('Connect must not require typing a token')});
    const dashboardContext={...context,...noScheduler};
  const modernRegistration=fs.readFileSync(config,'utf8');
  assert.match(modernRegistration,/tool_timeout_sec = 180/);
  fs.writeFileSync(config,modernRegistration.replace('tool_timeout_sec = 180\n',''));
  const upgrade=await setup.previewCodexConnection(dashboardContext);
  assert.equal(upgrade.summary.files.find(row=>row.file===config).action,'update');
  assert.equal((await setup.applyCodexConnection(upgrade.revision,()=>{},dashboardContext)).changed,true);
  assert.equal(fs.readFileSync(config,'utf8'),modernRegistration);
  fs.writeFileSync(config,'# user config\n');
  fs.writeFileSync(hooks,JSON.stringify(unrelated));
  const reviewed=await setup.previewCodexConnection(dashboardContext);
  fs.appendFileSync(config,'# after dashboard review\n');
  await assert.rejects(setup.applyCodexConnection(reviewed.revision,()=>{},dashboardContext),/changed after review/);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),unrelated);
  const current=await setup.previewCodexConnection(dashboardContext);
  await assert.rejects(setup.applyCodexConnection(current.revision,()=>{throw Error('Access changed');},dashboardContext),/Access changed/);
  assert.equal((await setup.applyCodexConnection(current.revision,()=>{},dashboardContext)).changed,true);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')).hooks.SessionStart[0],unrelated.hooks.SessionStart[0]);
  // A separate checkout can own the scheduler and rules. Disconnect only the
  // verified Codex integration without reading or changing either resource.
  assert.equal(await setup.verifyCodexReadyForPackageRemoval(dashboardContext),false);
  const disconnect = await run('setup',['disconnect'],noScheduler);
  assert.equal(disconnect.operation,'disconnect');
  assert.equal(disconnect.cleanupTask.state,'not_checked');
  assert.deepEqual(disconnect.files.map(({file})=>file),[hooks,config]);
  await assert.rejects(run('setup',['disconnect','--apply'],{...noScheduler,
    ensureIdle:async allowInactiveEnding=>{
      assert.equal(allowInactiveEnding,false);throw Error('active work');
    }}),/active work/);
  await assert.rejects(run('setup',['disconnect','--apply'],{...noScheduler,confirm:async()=>null}),/cancelled/);
  assert.match(fs.readFileSync(config,'utf8'),/\[mcp_servers\.multivision\]/);
  await assert.rejects(run('setup',['disconnect','--apply'],{...noScheduler,confirm:async expected=>{
    fs.appendFileSync(config,'# edited after disconnect review\n');return expected;
  }}),/changed after review/);
  assert.match(fs.readFileSync(config,'utf8'),/\[mcp_servers\.multivision\]/);
  const unchangedRules=fs.readFileSync(strictRules);
  await run('setup',['disconnect','--apply'],{...noScheduler,validateProjects:()=>assert.fail('Disconnect must not need a registered project')});
  assert.equal(await setup.verifyCodexReadyForPackageRemoval(dashboardContext),true);
  assert.doesNotMatch(fs.readFileSync(config,'utf8'),/\[mcp_servers\.multivision\]/);
  assert.match(fs.readFileSync(config,'utf8'),/# edited after disconnect review/);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),unrelated);
  assert.deepEqual(fs.readFileSync(strictRules),unchangedRules);
  assert.deepEqual(await run('setup',['disconnect','--apply'],{...noScheduler,confirm:()=>assert.fail('No-op must not prompt')}),{changed:false});
  await run('setup',['connect','--apply'],noScheduler);
  const savedHooks=fs.readFileSync(hooks),savedConfig=fs.readFileSync(config);
  const alternate={root:path.join(dir,'installed','app'),node:path.join(dir,'installed','node.exe')};
  alternate.bridge=path.join(alternate.root,'src','mcp-server.cjs');
  const repo=path.resolve(__dirname,'..');
  const alternateHooks=JSON.parse(savedHooks);
  for(const groups of Object.values(alternateHooks.hooks))for(const group of groups)for(const entry of group.hooks)
    entry.command=entry.command.replaceAll(process.execPath,alternate.node).replaceAll(repo,alternate.root);
  fs.writeFileSync(hooks,JSON.stringify(alternateHooks));
  fs.writeFileSync(config,savedConfig.toString().replaceAll(JSON.stringify(process.execPath),JSON.stringify(alternate.node))
    .replaceAll(JSON.stringify(path.join(repo,'src','mcp-server.cjs')),JSON.stringify(alternate.bridge)));
  const otherContext={...dashboardContext,installedTarget:alternate,inventory:async()=>[{name:'multivision',enabled:true,
    transport:{type:'stdio',command:alternate.node,args:[alternate.bridge]}}]};
  assert.deepEqual(await setup.inspectCodexConnection(otherContext),{hooks:'installed_copy',mcp:'installed_copy',source:'other'});
  await assert.rejects(setup.previewCodexConnection(otherContext),/conflict/i);
  await assert.rejects(setup.verifyCodexReadyForPackageRemoval(otherContext),/conflict/i);
  alternateHooks.hooks.SessionEnd.at(-1).hooks[0].timeout+=1;
  fs.writeFileSync(hooks,JSON.stringify(alternateHooks));
  assert.equal((await setup.inspectCodexConnection(otherContext)).hooks,'review');
  fs.writeFileSync(config,savedConfig);
  fs.writeFileSync(hooks,savedHooks);
  assert.match(fs.readFileSync(config,'utf8'),/\[mcp_servers\.multivision\]/);
  assert.equal(fs.readFileSync(strictRules,'utf8'),'# custom broker rules');
  assert.equal(task.state,'absent');
  await run('setup',['connect','--apply'],{...noScheduler,confirmConnect:()=>assert.fail('No-op must not prompt')});
  fs.writeFileSync(config,'# user config\n');
  fs.writeFileSync(hooks,JSON.stringify(unrelated));
  fs.unlinkSync(strictRules);
  const blocked = {task:async()=>({state:'unavailable',reason:'PowerShell execution policy blocked the script'}),
    assertOwner:()=>assert.fail('Unavailable check must stop before owner confirmation')};
  const preview = await run('repair',[],blocked);
  assert.deepEqual(preview.cleanupTask,{state:'unavailable',action:'none',reason:'PowerShell execution policy blocked the script'});
  await assert.rejects(run('uninstall',['--apply'],blocked),/cleanup task check unavailable.*PowerShell execution policy/i);
  await run('install');
  assert.equal(task.state,'absent');
  await assert.rejects(run('install',['--apply'],{confirm:async()=>null}),/cancelled/i);
  await assert.rejects(run('install',['--apply'],{confirm:async expected=>{
    fs.appendFileSync(config,'# concurrent edit\n');
    return expected;
  }}),/changed/i);
  const before = fs.readFileSync(config,'utf8');
  foreignMcp = true;
  await assert.rejects(run('install',['--apply']),/conflict/i);
  foreignMcp = false;
  const foreignHook = structuredClone(unrelated);
  foreignHook.hooks.SessionStart[0].hooks.push({type:'command',command:'powershell -File "C:\\Other\\HerdrHook-SessionStart.ps1"'});
  fs.writeFileSync(hooks,JSON.stringify(foreignHook));
  await assert.rejects(run('install',['--apply']),/conflict.*hook/i);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),foreignHook);
  fs.writeFileSync(hooks,JSON.stringify(unrelated));
  failTask = true;
  await assert.rejects(run('install',['--apply']),/scheduler rejected change/i);
  assert.equal(fs.readFileSync(config,'utf8'),before);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),unrelated);
  failTask = false;
  await assert.rejects(run('install',['--apply'],{validateProjects:noScheduler.validateProjects}),/stale-test-folder/);
  await run('install',['--apply']);
  assert.equal(task.state,'owned');
  const start = JSON.parse(fs.readFileSync(hooks,'utf8')).hooks.SessionStart.at(-1).hooks[0];
  const oldCommand=action=>`"${process.execPath}" "${path.resolve(__dirname,'../src/hook.cjs')}" ${action}`;
  if(process.platform==='win32')assert.ok(start.command.includes(path.resolve(__dirname,'../src/hook.cjs')+"' start"));
  else assert.equal(start.command,oldCommand('start'));
  if (process.platform==='win32') {
    const configFixture=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../examples/organization.example.json'),'utf8'));
    configFixture.projects=[{key:'demo',label:'Test project',path:dir}];
    const hookConfig=path.join(dir,'hook organization.json');
    fs.writeFileSync(hookConfig,JSON.stringify(configFixture));
    const env = {...process.env,HSO_CONFIG:hookConfig,HSO_DATA_DIR:path.join(dir,'hook data')};
    delete env.HERDR_ENV;
    const result = spawnSync('cmd.exe',['/d','/s','/c','"'+start.command+'"'],{
      input:'{}',env,encoding:'utf8',windowsVerbatimArguments:true
    });
    assert.equal(result.status,1,result.stderr);
    assert.match(result.stderr,/Missing session_id in Codex hook input/);
    const session_id=require('node:crypto').randomUUID();
    const alias=path.join(process.env.LOCALAPPDATA||'','Microsoft','WindowsApps','pwsh.exe');
    const installed=path.join(process.env.ProgramFiles||'C:\\Program Files','PowerShell','7','pwsh.exe');
    const pwsh=fs.existsSync(installed)?installed:fs.lstatSync(alias,{throwIfNoEntry:false})?alias:'pwsh.exe';
    for(const which of ['powershell.exe',pwsh]){
      const runHook=spawnSync(which,['-NoProfile','-NonInteractive','-Command',start.command],{
        input:JSON.stringify({session_id,cwd:dir,source:'startup'}),env,encoding:'utf8'
      });
      if(which===pwsh&&unavailablePwsh(which,runHook,alias))continue;
      assert.ifError(runHook.error);
      assert.equal(runHook.status,0,runHook.stderr);
      assert.ok(JSON.parse(runHook.stdout).hookSpecificOutput.additionalContext.includes(session_id));
    }
  }
  const end = JSON.parse(fs.readFileSync(hooks,'utf8')).hooks.SessionEnd[0].hooks[0];
  if(process.platform==='win32') {
    assert.ok(end.command.includes(path.resolve(__dirname,'../src/hook.cjs')+"' end"));
    const current=JSON.parse(fs.readFileSync(hooks,'utf8'));
    const previous=structuredClone(current);
    previous.hooks.SessionStart.at(-1).hooks[0].command=oldCommand('start');
    previous.hooks.SessionEnd[0].hooks[0].command=oldCommand('end');
    fs.writeFileSync(hooks, JSON.stringify(previous));
    assert.equal((await run('setup',['connect'],noScheduler)).files[0].action,'update');
    assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),previous);
    const changedHooks=structuredClone(previous);
    changedHooks.hooks.SessionStart.at(-1).hooks[0].timeout=14;
    fs.writeFileSync(hooks,JSON.stringify(changedHooks));
    await assert.rejects(run('setup',['connect','--apply'],noScheduler),/different definition/);
    fs.writeFileSync(hooks,JSON.stringify(previous));
    await run('setup',['connect','--apply'],{...noScheduler,ensureIdle:allowed=>assert.equal(allowed,true)});
    assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')),current);
  } else assert.equal(end.command,oldCommand('end'));
  const installed = fs.readFileSync(config,'utf8');
  assert.match(installed,/\[mcp_servers\.multivision\]/);
  const legacy=installed.replace('[mcp_servers.multivision]','[mcp_servers.herdr-session]');
  fs.writeFileSync(config,legacy);
  const migration=await run('repair');
  assert.equal(migration.files.find(row=>row.file===config).action,'update');
  assert.equal(fs.readFileSync(config,'utf8'),legacy,'preview must not migrate');
  fs.appendFileSync(config,'\n[mcp_servers.multivision]\ncommand = "foreign.exe"\n');
  await assert.rejects(run('repair'),/conflict/i);
  fs.writeFileSync(config,legacy);
  await run('repair',['--apply']);
  assert.equal(fs.readFileSync(config,'utf8'),installed);
  await run('install',['--apply'],{confirm:async()=>assert.fail('no-op must not prompt')});
  assert.equal(fs.readFileSync(config,'utf8'),installed);
  const rules = path.join(home,'rules','herdr-broker.rules');
  const ownedRules = fs.readFileSync(rules);
  fs.writeFileSync(rules,'# foreign policy');
  await assert.rejects(run('uninstall',['--apply']),/conflict.*rule/i);
  assert.equal(fs.readFileSync(rules,'utf8'),'# foreign policy');
  fs.writeFileSync(rules,ownedRules);
  fs.unlinkSync(rules);
  task = {state:'owned',revision:'disabled',disabled:true};
  assert.equal((await run('setup',['status'])).cleanupTask,'disabled');
  await run('repair',['--apply']);
  assert.ok(fs.existsSync(rules));
  assert.equal((await run('setup',['status'])).cleanupTask,'owned');
  task = {state:'foreign',revision:'someone-else'};
  await assert.rejects(run('uninstall',['--apply']),/conflict/i);
  assert.equal(fs.readFileSync(config,'utf8'),installed);
  task = {state:'owned',revision:'installed'};
  await run('uninstall',['--apply']);
  assert.equal(task.state,'absent');
  assert.equal(fs.readFileSync(config,'utf8'),before);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks,'utf8')).hooks.SessionStart,unrelated.hooks.SessionStart);
  assert.equal(fs.existsSync(rules),false);
  assert.equal(fs.readFileSync(report,'utf8'),'retain report');
});

test('init, preflight, status and dashboard share a private config from an unrelated directory', {skip:process.platform!=='win32',timeout:20000}, async t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'MultiVision init ')));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const project = path.join(dir,'Git Project');
  fs.mkdirSync(project);
  const fake = path.join(dir,'fake herdr.cjs');
  fs.writeFileSync(fake,'if (process.argv.slice(2).join(" ")!=="agent list") process.exit(2); console.log(JSON.stringify({result:{agents:[]}}));');
  const env = {...process.env,CODEX_HOME:path.join(dir,'Codex'),HSO_DATA_DIR:path.join(dir,'Data'),HSO_HERDR_BIN:fake,HSO_MOCK_HERDR:fake};
  for (const key of ['HSO_CONFIG','HERDR_ENV','HERDR_PANE_ID']) delete env[key];
  const cli = path.resolve(__dirname,'../src/cli.cjs');
  const tracked = path.resolve(__dirname,'../organization.json');
  const original = fs.existsSync(tracked)?fs.readFileSync(tracked):null;
  const run = (...args) => spawnSync(process.execPath,[cli,...args],{cwd:dir,env,encoding:'utf8'});
  const first = spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    '& $env:MULTIVISION_TEST_LAUNCHER init demo $env:MULTIVISION_TEST_PROJECT; exit $LASTEXITCODE'],{
    env:{...env,MULTIVISION_TEST_LAUNCHER:path.resolve(__dirname,'../multivision.cmd'),MULTIVISION_TEST_PROJECT:project},
    cwd:dir,encoding:'utf8'
  });
  assert.equal(first.status,0,first.stderr);
  const {config} = JSON.parse(first.stdout);
  assert.ok(config.startsWith(env.HSO_DATA_DIR+path.sep));
  const before = fs.readFileSync(config,'utf8');
  assert.equal(JSON.parse(before).projects[0].path,project);
  const freshConfig=JSON.parse(before);
  assert.deepEqual(require('../src/config/permission-profiles.cjs').capabilitiesFor(freshConfig.agents.find(a=>a.role==='notetaker')),['read','edit']);
  const starter=require('../dashboard/agent-teams.cjs').view({},'fixture',freshConfig).templates.find(t=>t.id==='demo-studio');
  assert.equal(starter.available,true);assert.equal(starter.members.length,4);
  assert.equal(JSON.parse(run('init','demo',project).stdout).changed,false);
  assert.equal(JSON.parse(run('project','init','demo',project).stdout).changed,false);
  assert.equal(run('init','other',project).status,1);
  assert.equal(fs.readFileSync(config,'utf8'),before);
  const preflight = run('preflight');
  assert.equal(preflight.status,0,preflight.stderr);
  const result = JSON.parse(preflight.stdout);
  assert.equal(result.config,config);
  assert.deepEqual(result.projects,[{key:'demo',exists:true}]);
  assert.equal(result.herdr_server,'reachable');
  const mock = path.join(dir,'integration fixture.cjs');
  fs.writeFileSync(mock,[
    'require(process.argv[1]).codexExecutable = () => process.execPath;',
    'require(process.argv[2]).runCommand = async (_,args) => args[0]==="mcp" ? "[]" : JSON.stringify({state:"absent",revision:"absent",sid:"S-1-5-21-123"});',
    'process.argv.splice(1,2); require("node:module").runMain();'
  ].join('\n'));
  const status = spawnSync(process.execPath,['-r',mock,path.resolve(__dirname,'../src/runtimes/codex-cli.cjs'),
    path.resolve(__dirname,'../src/common.cjs'),cli,'setup','status'],{cwd:dir,env,encoding:'utf8'});
  assert.equal(status.status,0,status.stderr);
  assert.equal(JSON.parse(status.stdout).config,config);
  assert.deepEqual(JSON.parse(status.stdout).projects,[{key:'demo',path:project}]);
  require('./helpers/private-data-dir.cjs').securePrivateDataDir(env.HSO_DATA_DIR);
  const enrollment = spawnSync(process.execPath,['-e',
    'require(process.argv[1]).enroll("demo","edit").then(r=>console.log(r.credential_file))',
    path.resolve(__dirname,'../src/client-auth.cjs')],{cwd:dir,env,encoding:'utf8'});
  assert.equal(enrollment.status,0,enrollment.stderr);
  const terminalFixture = path.join(dir,'owner terminal.cjs');
  fs.writeFileSync(terminalFixture,'process.stdin.isTTY = true;\nrequire('+JSON.stringify(
    path.resolve(__dirname,'../dashboard/connections/model-catalog.cjs'))+').listCodexModels = async () => [{id:"fixture-model",efforts:["low"]}];');
  const dashboard = spawn(process.execPath,['-r',terminalFixture,cli,'dashboard','--allow-role-settings'],{cwd:dir,
    env:{...env,HSO_CLIENT_CREDENTIAL_FILE:enrollment.stdout.trim()},stdio:['ignore','pipe','pipe']});
  try {
    const base = await new Promise((resolve,reject)=>{
      let stdout='';
      dashboard.once('error',reject);
      dashboard.once('exit',code=>reject(new Error('Dashboard exited: '+code)));
      dashboard.stdout.on('data',data=>{
        stdout+=data;
        const url=/http:\/\/127\.0\.0\.1:\d+(?=\r?\n)/.exec(stdout);
        if(url)resolve(url[0]);
      });
    });
    const get = async route => {
      const response = await fetch(base+route,{headers:{'X-Herdr-Dashboard':'1'},signal:AbortSignal.timeout(5000)});
      assert.equal(response.status,200);
      return response.json();
    };
    const selected = await get('/api/config');
    assert.equal(selected.config,config);
    assert.equal(selected.project,'demo');
    assert.equal(selected.directory,project);
    const roles = await get('/api/roles');
    assert.equal(roles.canApply,true);
    const apply = revision => fetch(base+'/api/role-settings',{
      method:'POST',headers:{'X-Herdr-Dashboard':'1',Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({role:'ceo',model:'fixture-model',effort:'low',revision}),signal:AbortSignal.timeout(5000)
    });
    assert.equal((await apply('0'.repeat(64))).status,409);
    assert.equal(fs.readFileSync(config,'utf8'),before);
    const changed = await apply(roles.revision);
    assert.equal(changed.status,200,await changed.clone().text());
    assert.equal((await changed.json()).changed,true);
    assert.equal(JSON.parse(fs.readFileSync(config,'utf8')).agents.find(agent=>agent.role==='ceo').model,'fixture-model');
  } finally {
    if (dashboard.exitCode===null && dashboard.signalCode===null) {
      const stopped=once(dashboard,'exit');
      dashboard.kill();
      await stopped;
    }
  }
  assert.deepEqual(fs.existsSync(tracked)?fs.readFileSync(tracked):null,original);
});

test('register-folder preserves other settings and never initializes Git',async t=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv register folder ')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cwd=path.join(dir,'sample'),source=path.join(dir,'source.json'),target=path.join(dir,'private.json');
 fs.mkdirSync(cwd);
 const before={projects:[{key:'existing',path:dir}],agents:[{role:'ceo',model:'test'}],other:'preserved'};
 fs.writeFileSync(source,JSON.stringify(before));
 const base={cwd,source,target,assertOwner:()=>{},lock:f=>f(),write:()=>{}};
 const setup=require('../src/setup/setup-lifecycle.cjs');
 const run=(flags=[],mod={})=>setup.run('setup',['register-folder','sample-site',...flags],{...base,...mod});
 const preview=await run();
 assert.equal(preview.needed,true);
 assert.match(setup.formatFolderRegistration(preview),/No Git or file changes/);
 assert.equal(fs.existsSync(target),false);
 assert.equal((await run(['--apply'],{confirmConnect:()=>false})).cancelled,true);
 assert.equal(fs.existsSync(target),false);
 assert.equal((await run(['--apply'],{confirmConnect:()=>true})).registered,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(target,'utf8')),{...before,projects:[...before.projects,{key:'sample-site',label:'sample-site',path:cwd}]});
 assert.deepEqual(fs.readdirSync(cwd),[]);
 assert.equal((await run(['--apply'],{confirmConnect:()=>assert.fail('Should not prompt again')})).needed,false);
 fs.writeFileSync(path.join(cwd,'new.txt'),'keep');
 await assert.rejects(run(),/empty folder/);
});

test('interactive init prompts for the project path and cancellation writes no state',
  {skip:process.platform!=='win32',timeout:20000}, t => {
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'MultiVision init prompt ')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,'My Project');
  fs.mkdirSync(project);
  const cli=path.resolve(__dirname,'../src/cli.cjs');
  const lifecycle=path.resolve(__dirname,'../src/setup/setup-lifecycle.cjs');
  const env={...process.env,CODEX_HOME:path.join(dir,'Codex'),HSO_DATA_DIR:path.join(dir,'State'),
    MV_TEST_LIFECYCLE:lifecycle};
  for(const key of ['HSO_CONFIG','HERDR_ENV','HERDR_PANE_ID']) delete env[key];

  const noTTY=spawnSync(process.execPath,[cli,'init','demo'],{cwd:dir,env,input:project+'\n',encoding:'utf8'});
  assert.equal(noTTY.status,1,noTTY.stderr);
  assert.match(noTTY.stderr,/Pass the absolute project directory/);
  assert.equal(fs.existsSync(env.HSO_DATA_DIR),false);

  const interactive=answer=>spawnSync(process.execPath,['-e',[
    "const {PassThrough}=require('node:stream');",
    "const stdin=new PassThrough(), stderr=new PassThrough();",
    "stdin.isTTY=stderr.isTTY=true;",
    "stderr.columns=120;",
    "stderr.on('data',chunk=>process.stderr.write(chunk));",
    "const pending=require(process.env.MV_TEST_LIFECYCLE).run('init',['demo'],{stdin,stderr});",
    "stdin.end(process.env.MV_TEST_ANSWER);",
    "pending.then(value=>console.log(JSON.stringify(value)),error=>{console.error(error.message);process.exitCode=1;});"
  ].join('\n')],{cwd:dir,env:{...env,MV_TEST_ANSWER:answer},encoding:'utf8',timeout:5000});

  for(const input of ['', '\r\n', '\x03']) {
    const cancelled=interactive(input);
    assert.equal(cancelled.status,0,cancelled.stderr);
    assert.match(cancelled.stderr,/Project folder for demo/);
    assert.deepEqual(JSON.parse(cancelled.stdout),{changed:false,cancelled:true});
    assert.equal(fs.existsSync(env.HSO_DATA_DIR),false);
  }
  const missing=interactive(path.join(dir,'Missing project')+'\n');
  assert.equal(missing.status,1,missing.stderr);
  assert.match(missing.stderr,/Choose an existing project directory/);
  assert.equal(fs.existsSync(env.HSO_DATA_DIR),false);

  const selected=interactive('"'+project+'"\r\n');
  assert.equal(selected.status,0,selected.stderr);
  assert.match(selected.stderr,/Project folder for demo/);
  const result=JSON.parse(selected.stdout);
  assert.equal(result.changed,true);
  assert.equal(JSON.parse(fs.readFileSync(result.config,'utf8')).projects[0].path,project);
});
