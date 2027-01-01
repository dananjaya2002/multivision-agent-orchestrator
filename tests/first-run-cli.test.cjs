'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const cli=require.resolve('../src/cli.cjs');
const root=path.dirname(path.dirname(cli));

function launch(t,scenario,args=[],sharedDir){
 const dir=sharedDir||fs.mkdtempSync(path.join(os.tmpdir(),'mv-cli-first-'));
 if(!sharedDir)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const preload=path.join(dir,'fixture.cjs');
 const source=[
  'const path=require("node:path");const EventEmitter=require("node:events");',
  'const root='+JSON.stringify(root)+';const scenario='+JSON.stringify(scenario)+';',
  'const c=require(path.join(root,"src/common.cjs"));let initialized=scenario==="existing";',
  'if(scenario!=="real")c.config=()=>{if(initialized)return {projects:[],useModelOverrides:true};if(scenario==="corrupt")throw Error("Malformed organization");const error=new Error("Missing organization");error.code="ENOENT";error.path=c.CONFIG_PATH;throw error};',
  'const owner=require(path.join(root,"src/setup/dashboard-owner.cjs"));owner.isOwnerTerminal=()=>scenario!=="noninteractive";owner.prepareOwnerDashboard=async()=>{console.log("DASHBOARD OPTIONS");return {ownerMode:"unbound"}};',
  'const wizard=require(path.join(root,"src/setup/guided-wizard.cjs"));wizard.guidedSetup=async(args,options)=>{console.log("WIZARD "+(options.openingDashboard?"auto":"explicit"));if(args.length)return;if(scenario==="failed")throw Error("Setup failed");return {completed:scenario!=="cancelled",...(scenario==="real"?{routineCoordination:true}:{})}};',
  'const lifecycle=require(path.join(root,"src/setup/setup-lifecycle.cjs"));if(scenario==="real"){Object.defineProperty(process.stdin,"isTTY",{value:true});Object.defineProperty(process.stdout,"isTTY",{value:true});}else lifecycle.prepareProjectlessDashboardConfig=async()=>{console.log("SAVE CONFIG");initialized=true;return scenario!=="save-failed"};',
  'require(path.join(root,"src/setup/herdr-lifecycle.cjs")).createHerdrLifecycle=()=>{console.log("HERDR LIFECYCLE");return {available:false,close(){}}};',
  'require(path.join(root,"dashboard/server.cjs")).startDashboard=()=>{console.log("DASHBOARD START");return new EventEmitter()};'
 ].join("\n");
 fs.writeFileSync(preload,source);
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(HSO_|HERDR_|CODEX_HOME$|NODE_OPTIONS$)/i.test(key)));
 Object.assign(env,{HSO_DATA_DIR:path.join(dir,'data'),HSO_TEST_MODE:'1'});
 if(scenario==="override")env.HSO_CONFIG=path.join(dir,'missing.json');
 if(scenario==="existing")env.HSO_CONFIG=path.join(dir,'existing.json');
 return spawnSync(process.execPath,['--require',preload,cli,...args],{cwd:dir,env,encoding:'utf8',timeout:10000});
}
test('fresh launcher runs init, saves config and only then starts dashboard',t=>{
 const r=launch(t,'fresh');assert.equal(r.status,0,r.stderr);
 assert.match(r.stdout,/WIZARD auto\r?\nSAVE CONFIG\r?\nSetup complete.*\r?\nDASHBOARD OPTIONS\r?\nHERDR LIFECYCLE\r?\nDASHBOARD START/);
});
test('initialized launcher does not repeat init',t=>{
 const r=launch(t,'existing');assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/DASHBOARD START/);assert.doesNotMatch(r.stdout,/WIZARD|SAVE CONFIG/);
});
for(const scenario of ['cancelled','failed','save-failed','noninteractive','corrupt','override']){
 test(scenario+' never starts the dashboard or Herdr',t=>{
  const r=launch(t,scenario);assert.doesNotMatch(r.stdout,/DASHBOARD (OPTIONS|START)|HERDR LIFECYCLE/);
  if(scenario==='cancelled'){assert.equal(r.status,0);assert.match(r.stdout,/Dashboard not started/);assert.doesNotMatch(r.stdout,/SAVE CONFIG/);}
  else assert.equal(r.status,1,r.stdout);
  assert.doesNotMatch(r.stdout,/\[Ready\]/);
  if(['noninteractive','corrupt','override'].includes(scenario))assert.doesNotMatch(r.stdout,/WIZARD/);
 });
}
test('explicit init marks a fresh configuration as initialized without launching',t=>{
 const r=launch(t,'fresh',['init']);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/WIZARD explicit\r?\nSAVE CONFIG\r?\n\[Ready\] Run multivision/);assert.doesNotMatch(r.stdout,/DASHBOARD START|HERDR LIFECYCLE/);
});
test('explicit check and version do not initialize',t=>{
 for(const args of [['init','--check'],['--version']]){
  const r=launch(t,'fresh',args);assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout,/SAVE CONFIG|DASHBOARD START|HERDR LIFECYCLE/);
 }
});

test('real private config creation persists across separate CLI launches', {skip:process.platform!=='win32'},t=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-first-run-persist-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 require('./helpers/private-data-dir.cjs').securePrivateDataDir(path.join(dir,'data'));
 const first=launch(t,'real',['init'],dir);
 assert.equal(first.status,0,first.stderr);
 assert.match(first.stdout,/WIZARD explicit/);
 assert.doesNotMatch(first.stdout,/DASHBOARD START/);
 const setup=path.join(dir,'data','setup');
 const configs=fs.readdirSync(setup).map(name=>path.join(setup,name,'organization.json')).filter(p=>fs.existsSync(p));
 assert.equal(configs.length,1);
 const before=fs.readFileSync(configs[0]);
 const config=JSON.parse(before);assert.deepEqual(config.projects,[]);assert.equal(config.useModelOverrides,true);assert.deepEqual(config.capabilityApprovals,{schema:2,profiles:{read:false,edit:false,test:false,delegate:true},enabledChecks:[]});
 const second=launch(t,'real',[],dir);assert.equal(second.status,0,second.stderr);assert.match(second.stdout,/DASHBOARD START/);assert.doesNotMatch(second.stdout,/WIZARD/);assert.deepEqual(fs.readFileSync(configs[0]),before);
});
