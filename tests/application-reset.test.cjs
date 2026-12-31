'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os');
const reset=require('../src/setup/application-reset.cjs'),{create}=require('../dashboard/application-reset.cjs');
function fixture(t){
 const root=fs.mkdtempSync(p.join(fs.realpathSync.native(os.tmpdir()),'mv-reset-fixture-'));
 const data=p.join(root,'data'),config=p.join(data,'setup','a'.repeat(64),'organization.json');
 fs.mkdirSync(p.dirname(config),{recursive:true});
 fs.writeFileSync(config,'settings');
 fs.writeFileSync(p.join(data,'state.json'),'history');
 for(const name of ['reports','clients','capability-test-workspace','worktrees','unrelated','managed-codex-compatibility']){
  fs.mkdirSync(p.join(data,name));fs.writeFileSync(p.join(data,name,'file'),'preserve-'+name);
 }
 const foreign=p.join(root,'project.txt');fs.writeFileSync(foreign,'real project fixture');
 t.after(()=>{if(fs.realpathSync.native(root)===root&&p.basename(root).startsWith('mv-reset-fixture-'))fs.rmSync(root,{recursive:true,force:true});});
 return {root,data,config,foreign};
}
const deps={ensureIdle:async()=>{},lock:async fn=>fn()};
test('application reset reviews and archives only known data, config and incomplete test workspace',async t=>{
 const f=fixture(t),review=await reset.review(f,deps);
 assert.equal(fs.readFileSync(f.config,'utf8'),'settings');
 assert.ok(review.items.includes('Compatibility test workspace (contents backed up)'));
 const result=await reset.apply(f,review,deps);
 assert.equal(result.reset,true);assert.equal(result.restartRequired,true);
 assert.equal(fs.existsSync(f.config),false);assert.equal(fs.existsSync(p.join(f.data,'state.json')),false);
 assert.equal(fs.readFileSync(p.join(result.backup,'organization.json'),'utf8'),'settings');
 assert.equal(fs.readFileSync(p.join(result.backup,'state.json'),'utf8'),'history');
 assert.equal(fs.readFileSync(p.join(result.backup,'capability-test-workspace','file'),'utf8'),'preserve-capability-test-workspace');
 for(const name of ['worktrees','unrelated','managed-codex-compatibility'])
  assert.equal(fs.readFileSync(p.join(f.data,name,'file'),'utf8'),'preserve-'+name);
 assert.equal(fs.readFileSync(f.foreign,'utf8'),'real project fixture');
 assert.equal(JSON.parse(fs.readFileSync(p.join(result.backup,'manifest.json'))).state,'complete');
 await assert.rejects(()=>reset.apply(f,review,deps),/changed or expired/);
});
test('changed review and newly active work fail closed before any move',async t=>{
 const f=fixture(t),review=await reset.review(f,deps);
 fs.appendFileSync(p.join(f.data,'state.json'),' changed');
 await assert.rejects(()=>reset.apply(f,review,deps),/changed or expired/);
 const fresh=await reset.review(f,deps);
 await assert.rejects(()=>reset.apply(f,fresh,{...deps,ensureIdle:async()=>{throw Error('active tasks');}}),/active tasks/);
 assert.equal(fs.readFileSync(f.config,'utf8'),'settings');
 assert.equal(fs.existsSync(p.join(f.data,'reset-backups')),false);
});
test('failed move restores previously moved settings and leaves data recoverable',async t=>{
 const f=fixture(t),review=await reset.review(f,deps);
 let attempted=false;
 await assert.rejects(()=>reset.apply(f,review,{...deps,move(src,dst){
  if(!attempted&&p.basename(src)==='state.json'){attempted=true;throw Error('sharing violation');}
  fs.renameSync(src,dst);
 }}),/Previous settings were restored/);
 assert.equal(attempted,true);assert.equal(fs.readFileSync(f.config,'utf8'),'settings');
 assert.equal(fs.readFileSync(p.join(f.data,'state.json'),'utf8'),'history');
 assert.equal(fs.readFileSync(p.join(f.data,'capability-test-workspace','file'),'utf8'),'preserve-capability-test-workspace');
});
test('foreign config and symbolic links cannot authorize a reset',async t=>{
 const f=fixture(t);
 await assert.rejects(()=>reset.review({...f,config:f.foreign},deps),/private MultiVision/);
 const alias=p.join(f.data,'connection-cache');
 fs.symlinkSync(p.dirname(f.foreign),alias,process.platform==='win32'?'junction':'dir');
 await assert.rejects(()=>reset.review(f,deps),/could not be verified/);
 assert.equal(fs.readFileSync(f.foreign,'utf8'),'real project fixture');
 // Remove only the fixture junction so recursive fixture deletion cannot follow it.
 fs.unlinkSync(alias);
});
test('native idle guard refuses active work, other MultiVision and Herdr processes; stale records alone not destructive',async()=>{
 const c={ROOT:'fixture',readState:()=>({sessions:{one:{tasks:[],runnerPid:null,workers:{old:{phase:'working'}}}}}),runnerActive:()=>false};
 await reset.ensureNativeIdle(c,{packageProcesses:async()=>0,herdrProcessCount:async()=>0});
 await assert.rejects(()=>reset.ensureNativeIdle(c,{packageProcesses:async()=>1,herdrProcessCount:async()=>0}),/Close other/);
 await assert.rejects(()=>reset.ensureNativeIdle(c,{packageProcesses:async()=>0,herdrProcessCount:async()=>1}),/Herdr is still running/);
 const active={...c,readState:()=>({sessions:{one:{tasks:[{state:'queued'}]}}})};
 await assert.rejects(()=>reset.ensureNativeIdle(active,{packageProcesses:async()=>assert.fail('process check after active work'),herdrProcessCount:async()=>0}),/active MultiVision tasks/);
});
test('reset API review is owner-bound, expiring, exact and single-use',async()=>{
 let now=1,applied=0;
 const ctl=create({context:()=>({data:'private',config:'private/config'}),ensureIdle:deps.ensureIdle,lock:deps.lock,now:()=>now,backend:{
  review:async()=>({count:1,items:['Settings'],revision:'hash'}),
  apply:async()=>{applied++;return {reset:true};}
 }});
 const verify=()=>{};
 await assert.rejects(()=>ctl.action('owner',{action:'review',path:'foreign'},verify),/current application reset review/);
 const one=await ctl.action('owner',{action:'review'},verify);
 await assert.rejects(()=>ctl.action('other',{action:'apply',review:one.review},verify),/Review the application reset again/);
 now+=120000;
 await assert.rejects(()=>ctl.action('owner',{action:'apply',review:one.review},verify),/Review the application reset again/);
 const two=await ctl.action('owner',{action:'review'},verify);
 assert.deepEqual(await ctl.action('owner',{action:'apply',review:two.review},verify),{reset:true});
 await assert.rejects(()=>ctl.action('owner',{action:'apply',review:two.review},verify),/Review the application reset again/);
 assert.equal(applied,1);
});

test('guided dependency stop occurs only after exact data review and before any reset moves',async t=>{
 const f=fixture(t);let stopped=false,stopCount=0;
 const plan=await reset.review(f,deps);
 await assert.rejects(()=>reset.apply(f,{...plan,revision:'stale'},{
  ...deps,ensureBefore:async()=>{},beforeReset:async()=>{stopCount++;}
 }),/changed or expired/);
 assert.equal(stopCount,0);
 const result=await reset.apply(f,plan,{
  ...deps,ensureBefore:async()=>{},
  beforeReset:async()=>{assert.equal(fs.readFileSync(f.config,'utf8'),'settings');stopCount++;stopped=true;},
  ensureIdle:async()=>assert.ok(stopped),
  move(src,dst){assert.ok(stopped);fs.renameSync(src,dst);}
 });
 assert.equal(stopCount,1);assert.equal(result.reset,true);
});

test('an unverified stop leaves original configuration and history in place',async t=>{
 const f=fixture(t),plan=await reset.review(f,deps);
 await assert.rejects(()=>reset.apply(f,plan,{...deps,
  beforeReset:async()=>{throw Object.assign(Error('Herdr shutdown was not verified. Settings were not reset.'),{status:409});},
  move:()=>assert.fail('no data moves after stop failure')
 }),/shutdown was not verified/);
 assert.equal(fs.readFileSync(f.config,'utf8'),'settings');
 assert.equal(fs.readFileSync(p.join(f.data,'state.json'),'utf8'),'history');
});

test('reset dependency plan displays only reviewed counts and refuses changed or extra sessions',async()=>{
 const {createDependencies}=require('../dashboard/application-reset.cjs');
 let count=1,stops=0;
 const proof={name:'default',default:true,idlePanes:[['w1','w1:p1',null,'term','C:\\fixture',42,'hash']],workspaceCount:1};
 const actual={secret:'private identity',proof};
 const svc=createDependencies({processCount:async()=>count,readState:()=>({sessions:{}}),sleep:async()=>{},lifecycle:{
  reviewOwnedReset:async()=>actual,
  applyOwnedReset:async value=>{assert.equal(value,actual);stops++;count=0;}
 }});
 const pending=await svc.review();
 assert.equal(pending,actual);assert.deepEqual(svc.display(pending),[{name:'Default Herdr session',workspaceCount:1,shellCount:1,existing:false}]);
 count=2;await assert.rejects(()=>svc.apply(pending,()=>{}),/sessions changed/);assert.equal(stops,0);
 await assert.rejects(()=>svc.review(),/Other Herdr sessions/);
 count=1;await svc.apply(pending,()=>{});assert.equal(stops,1);
 assert.equal(await svc.review(),null);
 count=1;await assert.rejects(()=>svc.apply(null,()=>{}),/started after/);
});

test('reset controller exposes only safe dependency summary and applies the reviewed proof once',async()=>{
 let stops=0;const dependency={privateProof:'exact native proof'};
 const ctl=create({context:()=>({data:'private',config:'private/config'}),ensureIdle:deps.ensureIdle,lock:deps.lock,
  dependencies:{review:async()=>dependency,display:()=>[{name:'Default Herdr session',workspaceCount:1,shellCount:1}],
   apply:async reviewed=>{assert.equal(reviewed,dependency);stops++;}},
  backend:{review:async()=>({count:1,items:['Settings'],revision:'hash'}),apply:async(_ctx,_plan,options)=>{await options.beforeReset();return {reset:true};}}});
 const review=await ctl.action('owner',{action:'review'},()=>{});
 assert.deepEqual(review.dependencies,[{name:'Default Herdr session',workspaceCount:1,shellCount:1}]);
 assert.doesNotMatch(JSON.stringify(review),/privateProof/);
 await assert.rejects(()=>ctl.action('owner',{action:'apply',review:review.review,session:'anything'},()=>{}),/Choose a current/);
 assert.equal(stops,0);
 await ctl.action('owner',{action:'apply',review:review.review},()=>{});
 assert.equal(stops,1);
 await assert.rejects(()=>ctl.action('owner',{action:'apply',review:review.review},()=>{}),/Review the application reset again/);
});

test('a retained default session is separately reviewed and labeled, and only approved proof may stop it',async()=>{
 const {createDependencies}=require('../dashboard/application-reset.cjs');
 let count=1,stops=0,reviewed=0;
 const proof={name:'default',default:true,workspaceCount:1,idlePanes:[['w1','w1:p1',null,'terminal','fixture',42,'hash']],socket:'C:\\fixture\\herdr.sock',stamp:'123:1234567890123'};
 const svc=createDependencies({processCount:async()=>count,readState:()=>({sessions:{}}),sleep:async()=>{},
  lifecycle:{reviewOwnedReset:async()=>{throw Error('This dashboard did not start the verified running Herdr session. Stop it separately in Workspaces & sessions.');},
   applyOwnedReset:async()=>assert.fail('retained session cannot use launcher ownership')},
  createFinder:()=>({review:async name=>{assert.equal(name,'default');reviewed++;return proof;},apply:async actual=>{assert.equal(actual,proof);stops++;count=0;return {state:'stopped'};}})});
 const plan=await svc.review();
 assert.equal(reviewed,1);assert.equal(stops,0);
 assert.deepEqual(svc.display(plan),[{name:'Default Herdr session',workspaceCount:1,shellCount:1,existing:true}]);
 count=2;await assert.rejects(()=>svc.apply(plan,()=>{}),/changed after/);assert.equal(stops,0);
 count=1;await svc.apply(plan,()=>{});assert.equal(stops,1);
});

test('an owned but active or changed session never falls back to native stop review',async()=>{
 const {createDependencies}=require('../dashboard/application-reset.cjs');
 for(const error of ['Session has open workspaces or agents: 1 registered agent(s).','The launcher-owned Herdr session could not be verified.']){
  const svc=createDependencies({processCount:async()=>1,readState:()=>({sessions:{}}),
   lifecycle:{reviewOwnedReset:async()=>{throw Error(error);}},
   createFinder:()=>assert.fail('no fallback for active or changed session')});
  await assert.rejects(()=>svc.review(),/registered agent|could not be verified/);
 }
});

test('selective reset backs up only reviewed categories and leaves linked application data intact',async t=>{
 const f=fixture(t),plan=await reset.review(f,deps);
 assert.ok(plan.groups.some(g=>g.id==='application'));assert.ok(plan.groups.some(g=>g.id==='workspace'));
 for(const selection of [[],['foreign'],['workspace','workspace']])await assert.rejects(()=>reset.apply(f,plan,{...deps,selection}),/Select at least one/);
 const result=await reset.apply(f,plan,{...deps,selection:['workspace']});
 assert.equal(fs.existsSync(f.config),true);
 for(const name of ['state.json','reports','clients'])assert.ok(fs.existsSync(p.join(f.data,name)),name);
 assert.equal(fs.existsSync(p.join(f.data,'capability-test-workspace')),false);
 assert.equal(fs.readFileSync(p.join(result.backup,'capability-test-workspace','file'),'utf8'),'preserve-capability-test-workspace');
 assert.equal(fs.existsSync(p.join(result.backup,'state.json')),false);
 assert.equal(JSON.parse(fs.readFileSync(p.join(result.backup,'manifest.json'))).items.length,1);
});
test('owner reset controller rejects unreviewed selection and passes only selected IDs',async()=>{
 const plan={count:2,items:['App','Cache'],groups:[{id:'application',label:'Application',items:['App']},{id:'connections',label:'Connections',items:['Cache']}]};
 let applied=0;
 const ctl=create({context:()=>({data:'private',config:'private/config'}),ensureIdle:deps.ensureIdle,lock:deps.lock,backend:{review:async()=>plan,apply:async(_ctx,_plan,options)=>{applied++;assert.deepEqual(options.selection,['connections']);return {reset:true};}}});
 const r=await ctl.action('owner',{action:'review'},()=>{});
 for(const groups of [[],['unknown'],['connections','connections']])await assert.rejects(()=>ctl.action('owner',{action:'apply',review:r.review,groups},()=>{}),/Select at least one/);
 await assert.rejects(()=>ctl.action('owner',{action:'apply',review:r.review},()=>{}),/Select at least one/);
 assert.equal(applied,0);await ctl.action('owner',{action:'apply',review:r.review,groups:['connections']},()=>{});assert.equal(applied,1);
});

function backupManifest(f){
 const root=p.join(f.data,'reset-backups'),dirs=fs.readdirSync(root);
 assert.equal(dirs.length,1);return JSON.parse(fs.readFileSync(p.join(root,dirs[0],'manifest.json'),'utf8'));
}
test('reset journal records a cancelled dependency stop without moving any reviewed data',async t=>{
 const f=fixture(t),plan=await reset.review(f,deps);
 await assert.rejects(reset.apply(f,plan,{...deps,beforeReset:async()=>{throw Object.assign(Error('stop not verified'),{status:409});}}),/stop not verified/);
 assert.equal(backupManifest(f).state,'aborted');assert.equal(fs.readFileSync(f.config,'utf8'),'settings');
 assert.equal(fs.readFileSync(p.join(f.data,'state.json'),'utf8'),'history');
});
test('reset journal records a successful rollback separately from a crash or partial rollback',async t=>{
 const f=fixture(t),plan=await reset.review(f,deps);let attempted=false;
 await assert.rejects(reset.apply(f,plan,{...deps,move(src,dst){
  if(!attempted&&p.basename(src)==='state.json'){attempted=true;throw Error('sharing violation');}
  fs.renameSync(src,dst);
 }}),/Previous settings were restored/);
 assert.equal(backupManifest(f).state,'rolled_back');assert.equal(fs.readFileSync(f.config,'utf8'),'settings');
});
test('reset journal keeps interrupted status and backup when a rollback cannot complete',async t=>{
 const f=fixture(t),plan=await reset.review(f,deps);let attempted=false;
 await assert.rejects(reset.apply(f,plan,{...deps,move(src,dst){
  if(p.basename(src)==='state.json'){attempted=true;throw Error('sharing violation');}
  if(attempted&&p.basename(src)==='organization.json')throw Error('rollback failure');
  fs.renameSync(src,dst);
 }}),/could not fully roll back/);
 assert.equal(backupManifest(f).state,'interrupted');assert.equal(fs.existsSync(f.config),false);
 const parent=p.join(f.data,'reset-backups'),dir=fs.readdirSync(parent)[0];
 assert.equal(fs.readFileSync(p.join(parent,dir,'organization.json'),'utf8'),'settings');
});
test('a changed backup journal stops reset before any reviewed data is moved',async t=>{
 const f=fixture(t),plan=await reset.review(f,deps);let moves=0;
 const root=p.join(f.data,'reset-backups');
 await assert.rejects(reset.apply(f,plan,{...deps,beforeReset:async()=>{
  const journal=p.join(root,fs.readdirSync(root)[0],'manifest.json');fs.writeFileSync(journal,'changed by another process');
 },move(){moves++;throw Error('move was not authorized');}}),/Backup status could not be recorded|journal changed/);
 assert.equal(moves,0);assert.equal(fs.readFileSync(f.config,'utf8'),'settings');
});
test('rollback does not restore a changed backed-up file into the active settings path',async t=>{
 const f=fixture(t),plan=await reset.review(f,deps);
 await assert.rejects(reset.apply(f,plan,{...deps,move(src,dst){
  if(p.basename(src)==='state.json'){
   fs.appendFileSync(p.join(p.dirname(dst),'organization.json'),' changed during reset');throw Error('sharing violation');
  }
  fs.renameSync(src,dst);
 }}),/could not fully roll back/);
 assert.equal(backupManifest(f).state,'interrupted');assert.equal(fs.existsSync(f.config),false);
 const root=p.join(f.data,'reset-backups'),dir=fs.readdirSync(root)[0];
 assert.equal(fs.readFileSync(p.join(root,dir,'organization.json'),'utf8'),'settings changed during reset');
});
test('reset refuses unresolved runner fences and rechecks work after asynchronous process observations',async()=>{
 const fence={id:'aa'.repeat(16),ownerPid:71,createdAt:'2026-12-31T10:00:00.000Z'};
 const session={tasks:[],runnerPid:72,runnerLaunch:fence,workers:{}},state={sessions:{one:session}};
 const c={ROOT:'fixture',readState:()=>state,runnerActive:()=>false};
 await assert.rejects(reset.ensureNativeWorkIdle(c,{packageProcesses:async()=>assert.fail('Unresolved fence must block before process inspection')}),/active MultiVision tasks/);
 delete session.runnerLaunch;session.runnerPid=null;
 await assert.rejects(reset.ensureNativeWorkIdle(c,{packageProcesses:async()=>{session.runnerPid=72;session.runnerLaunch=fence;return 0;}}),/active MultiVision tasks/);
 delete session.runnerLaunch;session.runnerPid=null;
 await assert.rejects(reset.ensureNativeIdle(c,{packageProcesses:async()=>0,herdrProcessCount:async()=>{session.runnerPid=72;session.runnerLaunch=fence;return 0;}}),/active MultiVision tasks/);
});
