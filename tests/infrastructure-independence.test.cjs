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

test('state persistence and process-only checkout/endpoint helpers load without the orchestration facade',t=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'mv-persistence-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const script=`
  const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
  const {taskEnvironment}=require('./src/setup/herdr-task-environment.cjs');
  const checkpoint=require('./src/tasks/git-checkpoint.cjs');
  assert.equal(typeof taskEnvironment,'function');
  assert.equal(typeof checkpoint.inspect,'function');
  assert.equal(Boolean(require.cache[require.resolve('./src/common.cjs')]),false,
   'Process-only helpers must not load orchestration');
  const {createStateRepository,readState,withStateLock}=require('./src/state-repository.cjs');
  assert.throws(()=>createStateRepository({}),/State repository requires/);
  const events=[];
  const repo=createStateRepository({
   applyPendingEnds:s=>{events.push('intent');s.intent=(s.intent||0)+1;},
   beforeWrite:s=>{events.push('project');s.projected=s.intent;}
  });
  (async()=>{
   assert.deepEqual(readState(),{version:4,sessions:{}});
   await repo.withState(s=>{events.push('mutate');assert.equal(s.intent,1);});
   assert.deepEqual(events,['intent','mutate','intent','project']);
   assert.deepEqual(readState(),{version:4,sessions:{},intent:2,projected:2});
   await withStateLock(()=>assert.ok(fs.existsSync(path.join(process.env.HSO_DATA_DIR,'.state-lock','owner.txt'))));
   assert.equal(Boolean(require.cache[require.resolve('./src/common.cjs')]),false,
    'State mechanics must not load orchestration policy');
  })().catch(e=>{console.error(e);process.exitCode=1});
 `;
 const result=spawnSync(process.execPath,['-e',script],{
  cwd:root,env:{...process.env,HSO_DATA_DIR:data,HSO_TEST_MODE:'1'},encoding:'utf8',windowsHide:true,timeout:10000
 });
 assert.ifError(result.error);
 assert.equal(result.status,0,result.stderr);
});

test('report file operations, session tags and path comparison do not load application policy',t=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'mv-report-files-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const script=`
  const assert=require('node:assert/strict'),path=require('node:path');
  const {sessionTag,assertSessionId}=require('./src/session-identity.cjs');
  const {samePath}=require('./src/path-comparison.cjs');
  const reports=require('./src/tasks/report-files.cjs');
  const task={projectKey:'fixture',id:'0123456789',createdAt:'2026-12-29T00:00:00Z'};
  assert.equal(sessionTag('fixture-session-0123'),'23e84b0654');
  assert.doesNotThrow(()=>assertSessionId('fixture-session-0123'));
  assert.ok(samePath(reports.ROOT,path.join(process.env.HSO_DATA_DIR,'reports')));
  const final=reports.writeOwned(task,'REPORT.md','fixture result');
  assert.equal(reports.readFinal({...task,reportPath:final}),'fixture result');
  const capture=reports.workerCapture(task,'engineer','fixture capture');
  assert.equal(reports.readWorker(task,'engineer',capture),'fixture capture');
  for(const module of ['./src/common.cjs','./src/project-identity.cjs','./src/tasks/report-store.cjs',
   './src/tasks/task-milestones.cjs','./src/lifecycle/resource-lifecycle.cjs','./src/monitoring/monitoring.cjs'])
   assert.equal(Boolean(require.cache[require.resolve(module)]),false,'Report artifact I/O loaded '+module);
 `;
 const result=spawnSync(process.execPath,['-e',script],{
  cwd:root,env:{...process.env,HSO_DATA_DIR:data,HSO_TEST_MODE:'1'},encoding:'utf8',windowsHide:true,timeout:10000
 });
 assert.ifError(result.error);
 assert.equal(result.status,0,result.stderr);
});

test('native executable resolution loads neither preflight diagnostics nor orchestration',t=>{
 const rootDir=fs.mkdtempSync(path.join(os.tmpdir(),'mv executable independence '));
 t.after(()=>fs.rmSync(rootDir,{recursive:true,force:true}));
 const script=`
  const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
  const dir=process.argv[1],suffix=process.platform==='win32'?'.exe':'';
  const codexFile=path.join(dir,'codex'+suffix),openFile=path.join(dir,'opencode'+suffix);
  fs.writeFileSync(codexFile,'fixture',{mode:0o755});fs.writeFileSync(openFile,'fixture',{mode:0o755});
  if(process.platform!=='win32'){fs.chmodSync(codexFile,0o755);fs.chmodSync(openFile,0o755);}
  const codex=require('./src/runtimes/codex-cli.cjs'),open=require('./src/runtimes/opencode-executable.cjs');
  assert.equal(codex.codexExecutable(),codexFile);
  assert.deepEqual(open.findOpenCode(),{path:openFile,source:'PATH'});
  for(const module of ['./src/setup/preflight.cjs','./src/common.cjs',
    './src/agent-adapters.cjs','./src/project-identity.cjs'])
   assert.equal(Boolean(require.cache[require.resolve(module)]),false,'Executable resolution loaded '+module);
 `;
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));
 Object.assign(env,{PATH:rootDir,LOCALAPPDATA:rootDir,HSO_DATA_DIR:path.join(rootDir,'state'),HSO_TEST_MODE:'1'});
 const result=spawnSync(process.execPath,['-e',script,rootDir],{
  cwd:root,env,encoding:'utf8',windowsHide:true,timeout:10000
 });
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});
