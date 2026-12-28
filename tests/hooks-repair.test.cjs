'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
function run(script, env, input='', extraArgs=[]) {return cp.spawnSync(process.execPath,[path.join(env.HSO_TEST_INSTALL_ROOT||ROOT,'src',script),...extraArgs],{env,input,encoding:'utf8',timeout:15000});}
function fixture() {
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hso-hook-repair-')); const install=path.join(home,'install'); fs.mkdirSync(install);
 for(const dir of ['src','windows','roles','examples'])fs.cpSync(path.join(ROOT,dir),path.join(install,dir),{recursive:true});
 fs.copyFileSync(path.join(ROOT,'examples','organization.example.json'),path.join(install,'organization.json'));
 const codexHome=path.join(home,'.codex');fs.mkdirSync(codexHome,{recursive:true});
 const oldHook='"C:\\Program Files\\nodejs\\node.exe" "C:\\Tools\\Herdr-Session-Orchestrator\\src\\hook.cjs" start';
 const currentHook='"'+process.execPath+'" "'+path.join(install,'src','hook.cjs')+'" start';
 const hooks={description:'my other hooks must survive',hooks:{SessionStart:[{hooks:[{type:'command',command:'other-tool --on-start'},{type:'command',command:oldHook},{type:'command',command:currentHook}]}],SessionEnd:[{hooks:[{type:'command',command:'other-tool --on-end'}]}],PreToolUse:[{hooks:[{type:'command',command:'other-tool --before'}]}]}};
 fs.writeFileSync(path.join(codexHome,'hooks.json'),JSON.stringify(hooks,null,2));
 return {home,codexHome,env:{...process.env,HERDR_ENV:'',CODEX_HOME:codexHome,HSO_TEST_MODE:'1',HSO_TEST_INSTALL_ROOT:install,HSO_CONFIG:path.join(install,'organization.json')}};
}
test('safe hook repair is idempotent, preserves unrelated hooks, and verifies synthetic start/end',()=>{
 const {home,codexHome,env}=fixture();
 try {
  const r=run('repair-hooks.cjs',env);assert.equal(r.status,0,r.stderr);
  const file=path.join(codexHome,'hooks.json');const settings=JSON.parse(fs.readFileSync(file));
  assert.equal(JSON.parse(r.stdout).previousOrchestratorHandlersRemoved,2);
  assert.equal(settings.description,'my other hooks must survive');
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command,'other-tool --before');
  assert.equal(settings.hooks.SessionStart.flatMap(g=>g.hooks).filter(h=>h.command.includes('other-tool')).length,1);
  assert.equal(settings.hooks.SessionStart.flatMap(g=>g.hooks).filter(h=>h.command.includes('HerdrHook-SessionStart.ps1')).length,1);
  assert.equal(settings.hooks.SessionEnd.flatMap(g=>g.hooks).filter(h=>h.command.includes('HerdrHook-SessionEnd.ps1')).length,1);
  assert.equal(settings.hooks.SessionStart.flatMap(g=>g.hooks).filter(h=>h.command.includes('node.exe" "C:')).length,0);
  assert.ok(fs.readdirSync(codexHome).some(x=>x.startsWith('hooks.json.backup-hso-')));
  const r2=run('repair-hooks.cjs',env);assert.equal(r2.status,0,r2.stderr);
  const twice=JSON.parse(fs.readFileSync(file));
  assert.equal(twice.hooks.SessionStart.flatMap(g=>g.hooks).filter(h=>h.command.includes('HerdrHook-SessionStart.ps1')).length,1);
  const d=run('diagnose-hooks.cjs',env);assert.equal(d.status,0,d.stderr);
  assert.match(d.stdout,/synthetic test only/);assert.doesNotMatch(d.stdout,/session_token is [a-f0-9]{64}/);
 } finally {fs.rmSync(home,{recursive:true,force:true});}
});
test('hook rejects invalid stdin with actionable error, while skipping child Herdr session',()=>{
 const {home,env}=fixture();
 try {
  let r=run('hook.cjs',env,'not json',['start']);assert.equal(r.status,1);assert.match(r.stderr,/Invalid or empty Codex hook stdin JSON/);
  r=run('hook.cjs',{...env,HERDR_ENV:'1'},'not json',['start']);assert.equal(r.status,0);assert.equal(r.stdout,'');
 } finally {fs.rmSync(home,{recursive:true,force:true});}
});

test('recognition is scoped to this installation or legacy hooks',()=>{
 const {isOurHook}=require('../src/repair-hooks.cjs');
 for(const action of ['start','end'])assert.equal(isOurHook({type:'command',command:'"'+process.execPath+'" "'+path.join(ROOT,'src','hook.cjs')+'" '+action}),true);
 assert.equal(isOurHook({type:'command',command:'node "C:/Tools/Another-Team/src/hook.cjs" start'}),false);
 assert.equal(isOurHook({type:'command',command:'powershell -File "C:/Users/test/.codex/herdr-agent-state.ps1" session'}),false);
});
test('diagnostic rejects obsolete direct hook alongside valid wrapper',()=>{
 const {home,codexHome,env}=fixture();
 try{
  const repair=run('repair-hooks.cjs',env);assert.equal(repair.status,0,repair.stderr);
  const file=path.join(codexHome,'hooks.json');const settings=JSON.parse(fs.readFileSync(file));
  settings.hooks.SessionStart.push({hooks:[{type:'command',command:'"'+process.execPath+'" "'+path.join(env.HSO_TEST_INSTALL_ROOT,'src','hook.cjs')+'" start'}]});
  fs.writeFileSync(file,JSON.stringify(settings));
  const result=run('diagnose-hooks.cjs',env);assert.equal(result.status,1);assert.match(result.stderr,/found 2/);
 }finally{fs.rmSync(home,{recursive:true,force:true});}
});
