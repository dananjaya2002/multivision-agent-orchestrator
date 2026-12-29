'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {assessNodeVersion:assess,reviewNodeVersion:review,NODE_DOWNLOAD}=require('../src/setup/node-version-policy.cjs');
const {guidedSetup}=require('../src/setup/guided-wizard.cjs');

test('runtime policy distinguishes required, recommended, supported, and unverified versions',()=>{
 const cases=[
  ['v18.20.8','required',false,true],['v21.7.3','required',false,true],
  ['v22.14.0','recommended',true,true],['v22.24.0','recommended',true,true],
  ['v24.16.0','supported',true,false],['v24.24.0','supported',true,false],
  ['v24.25.0','supported',true,false],['v24.24.0-rc.1','unverified',true,false],
  ['v23.0.0','recommended',true,true],['v25.1.0','supported',true,false],
  ['v26.15.1','supported',true,false],['not a version','required',false,true]
 ];
 for(const [v,status,can_continue,offer_update] of cases){
  const policy=assess(v); assert.deepEqual([policy.status,policy.can_continue,policy.offer_update],[status,can_continue,offer_update],v);
 }
 assert.match(assess('22.14.0').message,/older than v22\.24\.0/);
 assert.match(assess('24.16.0').message,/24 or later/);
 assert.doesNotMatch(assess('24.16.0').message,/update|newer/i);
});

test('setup offers a one-time explicit upgrade review, decline continues only when supported',async()=>{
 for(const [version,answer,continuing,opens] of [['v22.14.0','n',true,0],['v22.14.0','',true,0],['v23.0.0','y',false,1],['v22.14.0',null,false,0],['v20.20.2','n',false,0],['v20.20.2','y',false,1]]){
  let prompts=0,browsers=0;const lines=[];
  const result=await review({version,ask:async text=>{assert.equal(text,'Update Node.js? [y/N] ');prompts++;return answer;},openDownload:async()=>browsers++,write:line=>lines.push(line)});
  assert.equal(result,continuing);assert.equal(prompts,1);assert.equal(browsers,opens);
  if(opens){assert.ok(lines.some(line=>line.includes(NODE_DOWNLOAD)));assert.match(lines.join('\n'),/fresh terminal.*node --version.*multivision init/);}
 }
});

test('Node 24 or newer stable setup accepts the current version without prompting',async()=>{
 for(const version of ['v24.16.0','v24.24.0','v25.1.0','v26.15.1']){
  const lines=[];
  assert.equal(await review({version,ask:()=>assert.fail('must not ask to update'),openDownload:()=>assert.fail('must not open installer'),write:line=>lines.push(line)}),true);
  assert.ok(lines[0].startsWith('[OK] Node.js '+version));
 }
});

test('noninteractive diagnostics and newer versions never launch an update',async()=>{
 for(const [version,canContinue] of [['v26.15.1',true],['v24.24.0',true],['v20.20.2',false]]){
  assert.equal(await review({version,write:()=>{},openDownload:()=>assert.fail('must not open installer')}),canContinue);
 }
});

test('guided setup gates agent terminal/integration inspection before old Node upgrade or cancel',async()=>{
 for(const [version,answer,completed,calls] of [['v22.14.0','n',true,1],['v22.14.0','y',false,0],['v20.20.2','n',false,0],['v20.20.2','y',false,0]]){
  let inspections=0,browsers=0,prompts=0;
  const result=await guidedSetup([],{nodeVersion:version,ask:async()=>{prompts++;return answer;},write:()=>{},
   inspectRuntime:async()=>{inspections++;return {herdr:'fixture',agents:0,providers:[]};},
   openNodeDownload:async()=>browsers++,run:()=>assert.fail('must not execute')});
  assert.equal(result.completed,completed);assert.equal(inspections,calls);assert.equal(prompts,1);assert.equal(browsers,answer==='y'?1:0);
 }
});

test('the actual CLI blocks old Node before init or dashboard, allows read-only operations, and never prompts in a pipe',t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mv-node-policy-'));
 t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const repo=path.resolve(__dirname,'..'),preload=path.join(temp,'preload.cjs');
 fs.writeFileSync(preload,'Object.defineProperty(process,"version",{value:process.env.MV_INJECTED_NODE});\n'+
  'const base='+JSON.stringify(repo)+'; const path=require("node:path");\n'+
  'require(path.join(base,"src/setup/first-run.cjs")).runGuidedInit=async()=>{console.log("INIT STARTED");return true;};\n'+
  'const owner=require(path.join(base,"src/setup/dashboard-owner.cjs"));owner.isOwnerTerminal=()=>false;owner.prepareOwnerDashboard=async()=>{console.log("DASHBOARD STARTED");return {ownerMode:"unbound"};};\n');
 const run=(...args)=>spawnSync(process.execPath,['--require',preload,path.join(repo,'src','cli.cjs'),...args],{
  cwd:temp,encoding:'utf8',env:{...process.env,MV_INJECTED_NODE:'v20.20.2',HSO_DATA_DIR:path.join(temp,'data')},timeout:8000
 });
 for(const args of [[],['init'],['project','init','sample'],['dashboard'],['connections'],['role-tests']]){
  const r=run(...args);assert.equal(r.status,1,r.stderr||r.stdout);
  assert.match(r.stdout,/requires Node\.js 22/);assert.match(r.stdout,/Official download: https:\/\/nodejs\.org\//);
  assert.doesNotMatch(r.stdout,/INIT STARTED|DASHBOARD STARTED|Update Node\.js\?/);
 }
 const v=run('--version');assert.equal(v.status,0,v.stderr);assert.match(v.stdout,/MultiVision/);
 const check=run('init','--check');assert.equal(check.status,0,check.stderr);assert.match(check.stdout,/INIT STARTED/);
 assert.equal(fs.existsSync(path.join(temp,'data')),false);
});
