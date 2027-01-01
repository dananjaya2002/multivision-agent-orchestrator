'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const cli=require.resolve('../src/cli.cjs');

test('setup status is readable in the owner terminal and preserves piped JSON',{skip:process.platform!=='win32'&&'Windows integration status fixture'},t=>{
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-cli-setup-status-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const config=path.join(root,'organization.json'),data=path.join(root,'data'),home=path.join(root,'codex');
 const project=path.join(root,'project');
 fs.mkdirSync(project);
 const organization=JSON.parse(fs.readFileSync(path.join(__dirname,'../examples/organization.example.json'),'utf8'));
 organization.projects=[{key:'demo',path:project}];
 fs.writeFileSync(config,JSON.stringify(organization));
 const before=fs.readFileSync(config);
 const preload=path.join(root,'native-read-only-fixture.cjs');
 fs.writeFileSync(preload,[
  'process.stdout.isTTY=process.env.MV_TEST_INTERACTIVE==="yes";',
  'require('+JSON.stringify(require.resolve('../src/runtimes/codex-cli.cjs'))+').codexExecutable=()=>process.execPath;',
  'require('+JSON.stringify(require.resolve('../src/common.cjs'))+').runCommand=async(_,args)=>args[0]==="mcp"?"[]":JSON.stringify({state:"absent",revision:"absent",sid:"S-1-5-21-123"});'
 ].join('\n'));
 const env={...process.env,HSO_CONFIG:config,HSO_DATA_DIR:data,CODEX_HOME:home,LOCALAPPDATA:path.join(root,'local'),HERDR_ENV:'',HERDR_PANE_ID:''};
 const run=(interactive,...args)=>{
  const r=spawnSync(process.execPath,['-r',preload,cli,'setup','status',...args],{cwd:root,env:{...env,MV_TEST_INTERACTIVE:interactive?'yes':'no'},encoding:'utf8',timeout:20000});
  assert.ifError(r.error);
  assert.deepEqual(fs.readFileSync(config),before);
  assert.equal(fs.existsSync(home),false,'status must not initialize the Codex profile');
  assert.equal(fs.existsSync(data),false,'status must not initialize MultiVision data');
  return r;
 };
 const piped=run(false);assert.equal(piped.status,0,piped.stderr);
 const legacy=JSON.parse(piped.stdout);
 assert.equal(legacy.config,config);assert.deepEqual(legacy.projects,[{key:'demo',path:project}]);
 const explicit=run(true,'--json');assert.equal(explicit.status,0,explicit.stderr);
 assert.deepEqual(JSON.parse(explicit.stdout),legacy);
 const interactive=run(true);assert.equal(interactive.status,0,interactive.stderr);
 assert.match(interactive.stdout,/MultiVision setup status/);
 assert.match(interactive.stdout,/Registered projects: 1/);
 assert.ok(interactive.stdout.includes(project));
 assert.match(interactive.stdout,/Codex session hooks: Not configured/);
 assert.match(interactive.stdout,/Codex MCP registration: Not configured/);
 assert.match(interactive.stdout,/Scheduled cleanup: (Not installed|Unavailable)/);
 const text=run(false,'--text');assert.equal(text.status,0,text.stderr);assert.equal(text.stdout,interactive.stdout);
 const help=run(false,'--help');assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/--json.*--text/);
 const malformed=run(true,'--text','--json');assert.equal(malformed.status,1);assert.match(malformed.stderr,/Usage:/);
});

test('setup blockers defaults to text only for an interactive terminal',t=>{
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-cli-blockers-tty-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const data=path.join(root,'data'),home=path.join(root,'codex');
 const preload=path.join(root,'tty-fixture.cjs');
 fs.writeFileSync(preload,'process.stdout.isTTY=process.env.MV_TEST_INTERACTIVE==="yes";');
 const env={...process.env,HSO_DATA_DIR:data,CODEX_HOME:home,LOCALAPPDATA:path.join(root,'local'),PATH:'',Path:''};
 const run=(interactive,...args)=>{
  const r=spawnSync(process.execPath,['-r',preload,cli,'setup','blockers',...args],{cwd:root,env:{...env,MV_TEST_INTERACTIVE:interactive?'yes':'no'},encoding:'utf8',timeout:20000});
  assert.ifError(r.error);assert.equal(r.status,0,r.stderr);
  assert.equal(fs.existsSync(data),false);assert.equal(fs.existsSync(home),false);
  return r.stdout;
 };
 assert.match(run(true),/MultiVision setup blockers/);
 assert.equal(JSON.parse(run(false)).integration,'no_recorded_blockers');
 assert.equal(JSON.parse(run(true,'--json')).integration,'no_recorded_blockers');
 assert.match(run(false,'--text'),/MultiVision setup blockers/);
});


test('setup status renders a projectless installed profile and an unavailable scheduler without a false failure',()=>{
 const {formatStatus}=require('../src/setup/connect-output.cjs');
 const result=formatStatus({
  config:'C:\\Users\\fixture\\organization.json',projects:[],
  files:[
   {file:'C:\\Users\\fixture\\.codex\\hooks.json',state:'owned'},
   {file:'C:\\Users\\fixture\\.codex\\config.toml',state:'owned'}
  ],
  cleanupTask:'unavailable',cleanupTaskReason:'Scheduled cleanup integration is not included in this build.'
 });
 assert.match(result,/Registered projects: 0/);
 assert.match(result,/No registered projects/);
 assert.match(result,/Codex session hooks: Owned by MultiVision/);
 assert.match(result,/Codex MCP registration: Owned by MultiVision/);
 assert.match(result,/Scheduled cleanup: Unavailable/);
 assert.match(result,/Scheduled cleanup integration is not included in this build/);
 assert.doesNotMatch(result,/Not configured|Failed/);
});
