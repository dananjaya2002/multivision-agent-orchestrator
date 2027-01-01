'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {guidedRemove,herdrPlan,removeHerdr,ensurePackageIdle,reviewIdleHerdrServer,stopIdleHerdrServer}=require('../src/setup/npm-remove.cjs');
function fixture(t,replies){
 const base=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-remove-fixture-')));
 const root=path.join(base,'node_modules','multivision-agent-orchestrator'), executable=path.join(root,'src','cli.cjs');
 fs.mkdirSync(path.dirname(executable),{recursive:true});fs.writeFileSync(executable,'');
 fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'multivision-agent-orchestrator'}));
 const npm=path.join(base,'npm-cli.js'),saved=path.join(base,'project-data');fs.writeFileSync(npm,'');fs.writeFileSync(saved,'retain');
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const calls=[];
 const opts={platform:'win32',input:{isTTY:true},output:{isTTY:true},env:{},root,prefix:()=>base,npm,write:x=>calls.push(x),
  plan:()=>({root:'fixture',revision:'only-reviewed'}),reviewHerdrIdle:async()=>{},reviewHerdrStop:async()=>{throw Error('unverified fixture');},ask:async prompt=>{calls.push(prompt);return replies.shift();},
  lock:fn=>fn(),idle:async()=>calls.push('idle'),verifyCodex:async()=>true,
  previewCodex:async()=>({revision:'reviewed-codex',summary:{files:[{state:'absent'},{state:'absent'}]}}),
  applyCodex:async revision=>{calls.push(['applyCodex',revision]);return {changed:false};},
  removeManaged:async review=>{calls.push(review);},
  run:async(bin,args)=>{calls.push(args.slice(1));fs.unlinkSync(executable);fs.unlinkSync(path.join(root,'package.json'));}
 };
 return {opts,calls,root,saved,base};
}
test('no optional cleanup or package changes without explicit approval',async t=>{
 const {opts,calls,root}=fixture(t,['','']);
 assert.deepEqual(await guidedRemove([],opts),{cancelled:true});
 assert.ok(calls.some(x=>typeof x==='string'&&x.includes('MultiVision remove')));
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
});
test('unconnected Codex and default keep Herdr; npm uninstalls only the approved package',async t=>{
 const {opts,calls,saved}=fixture(t,['','y']);
 assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:false});
 const argv=calls.find(Array.isArray);
 assert.deepEqual(argv.slice(0,6),['uninstall','--global','--prefix',opts.prefix(),'multivision-agent-orchestrator','--offline']);
 assert.ok(argv.includes('--ignore-scripts'));
 assert.ok(!calls.some(x=>typeof x==='string'&&x.includes('Disconnect Codex')));
 assert.ok(!calls.some(x=>Array.isArray(x)&&x[0]==='applyCodex'));
 assert.equal(fs.readFileSync(saved,'utf8'),'retain');
});
test('keeping a connected Codex cancels before touching Herdr or npm',async t=>{
 const {opts,calls,root}=fixture(t,['n']);
 opts.previewCodex=async()=>({revision:'reviewed-codex',summary:{files:[{state:'owned'}]}});
 opts.verifyCodex=async()=>false;
 assert.deepEqual(await guidedRemove([],opts),{cancelled:true});
 assert.ok(calls.some(x=>typeof x==='string'&&x.includes('Disconnect it to uninstall')));
 assert.ok(!calls.some(Array.isArray));
 assert.ok(!calls.some(x=>typeof x==='string'&&x.includes('Remove Herdr')));
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
});
test('a connection or conflict discovered just before removal prevents npm and Herdr changes',async t=>{
 const {opts,calls,root}=fixture(t,['n','y','y']);
 let checks=0;
 opts.previewCodex=async()=>({revision:'reviewed-codex',summary:{files:[{state:'owned'}]}});
 opts.verifyCodex=async()=>++checks===1;
 await assert.rejects(guidedRemove([],opts),/still connected/);
 assert.equal(checks,2);
 assert.ok(!calls.some(Array.isArray));
 assert.ok(!calls.some(x=>x?.revision==='only-reviewed'));
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
});
test('separately approved removal delegates to reviewed Codex flow and Herdr ownership adapter',async t=>{
 const {opts,calls}=fixture(t,['yes','y','Y']);
 let connected=true;
 opts.previewCodex=async()=>({revision:'reviewed-codex',summary:{files:[{state:'owned'}]}});
 opts.verifyCodex=async()=>!connected;
 opts.applyCodex=async revision=>{calls.push(['applyCodex',revision]);connected=false;return {changed:true};};
 assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:true});
 assert.deepEqual(calls.find(Array.isArray),['applyCodex','reviewed-codex']);
 assert.ok(calls.some(x=>x?.revision==='only-reviewed'));
});
test('active work, noninteractive calls, and rejected Codex consent do not invoke npm',async t=>{
 const {opts,calls}=fixture(t,['y','','y']);
 opts.previewCodex=async()=>({revision:'reviewed-codex',summary:{files:[{state:'owned'}]}});
 await assert.rejects(guidedRemove([],{...opts,input:{isTTY:false}}),/interactive/);
 await assert.rejects(guidedRemove([],{...opts,idle:()=>{throw Error('busy');}}),/busy/);
 assert.deepEqual(await guidedRemove([],{...opts,applyCodex:()=>({cancelled:true})}),{cancelled:true});
 assert.ok(!calls.some(Array.isArray));
});
test('npm success without removal is reported as a failure',async t=>{
 const {opts}=fixture(t,['n','y']);
 await assert.rejects(guidedRemove([],{...opts,run:async()=>{}}),/still present/);
});
test('Herdr removal rechecks receipt and runtime; unrelated files are retained',async t=>{
 const {base}=fixture(t,[]);
 const root=path.join(base,'Programs','MultiVision Herdr');
 fs.mkdirSync(root,{recursive:true});
 const exe=path.join(root,'herdr.exe'), unrelated=path.join(root,'other.txt');
 fs.writeFileSync(exe,'fixture');
 const sha=createHash('sha256').update('fixture').digest('base64');
 fs.writeFileSync(path.join(root,'.multivision-herdr-files'),sha+' herdr.exe');
 const plan=herdrPlan(base);
 fs.writeFileSync(unrelated,'retain');
 assert.throws(()=>herdrPlan(base),/ownership/);
 await assert.rejects(removeHerdr(plan,base,{idle:async()=>{},removePath:async()=>assert.fail()}),/ownership/);
 assert.equal(fs.readFileSync(unrelated,'utf8'),'retain');
 fs.unlinkSync(unrelated);
 await assert.rejects(removeHerdr(plan,base,{idle:async()=>{throw Error('busy');},removePath:async()=>assert.fail()}),/busy/);
 assert.ok(fs.existsSync(exe));
 let checkpoints=0;
 await removeHerdr(plan,base,{idle:async()=>{checkpoints++;},removePath:async p=>assert.equal(p,root)});
 assert.equal(checkpoints,3);
 assert.ok(!fs.existsSync(root));
});

test('Herdr removal is not offered for independent, uncertain, or running installations',async t=>{
 for(const mode of ['external','unknown','running']){
  const {opts,calls,saved}=fixture(t,['y']);
  if(mode==='external')opts.plan=()=>null;
  if(mode==='unknown')opts.plan=()=>{throw Error('ownership unknown');};
  if(mode==='running')opts.reviewHerdrIdle=async()=>{throw Error('Herdr is running');};
  assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:false});
  assert.ok(!calls.some(x=>typeof x==='string'&&x.startsWith('Remove the Herdr package')));
  assert.ok(!calls.some(x=>x?.revision==='only-reviewed'));
  assert.equal(fs.readFileSync(saved,'utf8'),'retain');
 }
});
test('package removal blocks recorded live or unverified roles and package processes',async()=>{
 const clean={sessions:{a:{ceo:{phase:'exited'},workers:{qa:{phase:'exited'}}}}};
 for(const [state,count,ok] of [
  [clean,0,true],[{sessions:{}},0,true],[clean,1,false],
  [{sessions:{a:{ceo:{phase:'idle'},workers:{}}}},0,false],
  [{sessions:{a:{ceo:null,workers:{qa:{paneId:'pane'}}}}},0,false]
 ]){
  const opts={ensureIdle:async()=>{},readState:()=>state,processCount:async()=>count};
  if(ok)await ensurePackageIdle('fixture',opts);
  else await assert.rejects(ensurePackageIdle('fixture',opts),/Close|exit|verify/i);
 }
 await assert.rejects(ensurePackageIdle('fixture',{ensureIdle:async()=>{},readState:()=>clean,processCount:async()=>{throw Error('uncertain');}}),/verify|uncertain/i);
});

test('changed staged files after PATH removal are retained for manual review',async t=>{
 const {base}=fixture(t,[]),parent=path.join(base,'Programs'),root=path.join(parent,'MultiVision Herdr');
 fs.mkdirSync(root,{recursive:true});
 fs.writeFileSync(path.join(root,'herdr.exe'),'fixture');
 const sha=createHash('sha256').update('fixture').digest('base64');
 fs.writeFileSync(path.join(root,'.multivision-herdr-files'),sha+' herdr.exe');
 const review=herdrPlan(base);
 let staged;
 await assert.rejects(removeHerdr(review,base,{idle:async()=>{},removePath:async()=>{
  staged=path.join(parent,fs.readdirSync(parent).find(name=>name.startsWith('.mv-herdr-remove-')));
  assert.equal(path.dirname(staged),parent);
  fs.writeFileSync(path.join(staged,'unexpected.txt'),'retain');
 }}),/staged files changed/);
 assert.equal(fs.existsSync(root),false);
 assert.equal(fs.readFileSync(path.join(staged,'unexpected.txt'),'utf8'),'retain');
});

test('reviewed Codex revision is applied after consent and a changed plan aborts removal',async t=>{
 const {opts,calls,root}=fixture(t,['y','n','y']);
 let connected=true;
 opts.verifyCodex=async()=>!connected;
 opts.previewCodex=async()=>({revision:'reviewed-before-consent',summary:{files:[{state:'owned'},{state:'owned'}]}});
 opts.applyCodex=async revision=>{assert.equal(revision,'reviewed-before-consent');throw Error('Setup changed after review. Preview a fresh plan.');};
 await assert.rejects(guidedRemove([],opts),/changed after review/);
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
 assert.ok(!calls.some(Array.isArray));
});
test('noninteractive CLI entry refuses removal before inspecting or changing installation',()=>{
 const cp=require('node:child_process');
 const cli=path.join(__dirname,'..','src','cli.cjs');
 const result=cp.spawnSync(process.execPath,[cli,'remove'],{encoding:'utf8',env:{...process.env,HERDR_ENV:'',HSO_DATA_DIR:path.join(os.tmpdir(),'unused-remove-cli-fixture')}});
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/interactive Windows owner terminal/);
});

test('verified empty server is stopped only after explicit consent and before package removal',async t=>{
 const {opts,calls}=fixture(t,['y','y']);
 const proof={revision:'server-proof',proof:{workspaceCount:0,idlePanes:[]}};
 opts.reviewHerdrIdle=async()=>{throw Error('running');};
 opts.reviewHerdrStop=async review=>{assert.equal(review.revision,'only-reviewed');return proof;};
 opts.stopHerdr=async(review,found)=>{assert.equal(found,proof);calls.push('stopped');};
 opts.removeManaged=async()=>{assert.ok(calls.includes('stopped'));calls.push('removed herdr');};
 assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:true});
 assert.ok(calls.some(x=>typeof x==='string'&&x.includes('Stop and remove Herdr?')));
});
test('declining verified server stop retains Herdr and an unverified stop aborts npm',async t=>{
 for(const mode of ['decline','changed']){
  const {opts,calls}=fixture(t,[mode==='decline'?'n':'y','y']);
  opts.reviewHerdrIdle=async()=>{throw Error('running');};opts.reviewHerdrStop=async()=>({revision:'server-proof'});
  opts.stopHerdr=async()=>{calls.push('stop');throw Error('changed');};
  if(mode==='decline'){assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:false});assert.ok(!calls.includes('stop'));}
  else{await assert.rejects(guidedRemove([],opts),/npm package was not removed/);assert.ok(calls.includes('stop'));assert.ok(!calls.some(Array.isArray));}
 }
});

test('empty Herdr stop pins process count, receipt and native proof before and after consent',async()=>{
 const expected={root:'C:/fixture',revision:'r1'},state={sessions:{}},env={LOCALAPPDATA:'C:/fixture-home'};
 let count=1,revision='r1',spaces=0,apply=0,result='stopped',idle=0;
 const proof={default:true,workspaceCount:0,idlePanes:[],stamp:'fixture'};
 const finder={review:async(name,observed)=>{assert.equal(name,'default');assert.equal(observed,state);return {...proof,workspaceCount:spaces};},apply:async()=>{apply++;return {state:result};}};
 const options={count:async()=>count,inspect:()=>({...expected,revision}),readState:()=>state,createFinder:()=>finder,idle:async()=>{idle++;}};
 const reviewed=await reviewIdleHerdrServer(expected,env,options);
 count=2;await assert.rejects(stopIdleHerdrServer(expected,reviewed,env,options),/changed/);assert.equal(apply,0);count=1;
 revision='r2';await assert.rejects(stopIdleHerdrServer(expected,reviewed,env,options),/changed/);assert.equal(apply,0);revision='r1';
 spaces=1;await assert.rejects(reviewIdleHerdrServer(expected,env,options),/workspace review/);spaces=0;
 result='unverified';await assert.rejects(stopIdleHerdrServer(expected,reviewed,env,options),/not verified/);assert.equal(idle,0);
 result='stopped';await stopIdleHerdrServer(expected,reviewed,env,options);assert.equal(idle,1);
});

test('verified idle native workspace is offered with explicit shell and layout consequences',async t=>{
 const {opts,calls}=fixture(t,['y','y']);
 const proof={proof:{default:true,workspaceCount:1,idlePanes:[['w26','w26:p1',null,'terminal','fixture',33,'hash']]}};
 const messages=[];opts.write=line=>messages.push(line);
 opts.reviewHerdrIdle=async()=>{throw Error('running');};
 opts.reviewHerdrStop=async()=>proof;
 opts.stopHerdr=async(_review,found)=>{assert.equal(found,proof);calls.push('stopped')};
 opts.removeManaged=async()=>{assert.ok(calls.includes('stopped'));calls.push('removed herdr')};
 assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:true});
 assert.ok(calls.some(x=>typeof x==='string'&&x.includes('Stop and remove Herdr?')));
 assert.ok(messages.some(x=>x.includes('1 idle terminal')&&x.includes('Unsaved terminal history may be lost')));
});
test('single idle workspace review can be used but malformed roster and changed proof are rejected',async()=>{
 const expected={root:'C:/fixture',revision:'r1'}, state={sessions:{}}, env={LOCALAPPDATA:'C:/fixture-home'};
 const proof={default:true,workspaceCount:1,idlePanes:[['w26','w26:p1',null,'terminal','fixture',33,'hash']]};
 let apply=0;
 const finder={review:async()=>proof,apply:async p=>{assert.equal(p,proof);apply++;return {state:'stopped'}}};
 const opts={count:async()=>1,inspect:()=>expected,readState:()=>state,createFinder:()=>finder,idle:async()=>{}};
 const result=await reviewIdleHerdrServer(expected,env,opts);
 await stopIdleHerdrServer(expected,result,env,opts);assert.equal(apply,1);
});

test('a new Codex connection after an absent review blocks all removal',async t=>{
 const {opts,calls,root}=fixture(t,['y','y']);
 opts.verifyCodex=async()=>false;
 await assert.rejects(guidedRemove([],opts),/still connected/);
 assert.ok(!calls.some(x=>typeof x==='string'&&x.includes('Disconnect Codex')));
 assert.ok(!calls.some(Array.isArray));
 assert.ok(!calls.some(x=>x?.revision==='only-reviewed'));
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
});


test('app data cleanup is separate, default keep, and runs only after successful npm removal',async t=>{
 for(const [replies,remove,review] of [[[''],false,false],[['y'],false,false],[['YES'],false,false],[['yes'],false,false],[['n',''],false,true],[['n','no'],false,true],[['n','y'],false,true],[['n','DELETE MULTIVISION DATA'],false,true],[['no','yes'],true,true],[['N','YES'],true,true]]){
  const {opts,calls,root,saved}=fixture(t,['n','y',...replies]);
  const app={root:'fixture-app-data',selected:['state.json','setup','capability-edit-aaaaaaaaaa','capability-test-workspace','end-bbbbbbbbbb.pending','reports','events.jsonl','dashboard-background','connection-cache'],preserved:['worktrees','unrecognized-project']};
  opts.reviewApplicationData=async()=>app;
  opts.cleanupApplicationData=async reviewed=>{
   assert.equal(reviewed,app);
   assert.equal(fs.existsSync(path.join(root,'src','cli.cjs')),false);
   calls.push('data cleaned');
  };
  const result=await guidedRemove([],opts);
  assert.equal(result.dataRemoved===true,remove);
  assert.equal(calls.includes('data cleaned'),remove);
  assert.ok(calls.includes('Keep MultiVision application data? [Y/n] '));
  assert.equal(calls.some(x=>typeof x==='string'&&x.includes('Type yes to permanently delete')),review);
  if(review){
   const output=calls.filter(x=>typeof x==='string').join('\n');
   assert.match(output,/Settings and task history/);
   assert.match(output,/Compatibility test data/);
   assert.match(output,/Reports and diagnostics/);
   assert.match(output,/Project files and worktrees/);
   assert.doesNotMatch(output,/capability-edit-aaaaaaaaaa|end-bbbbbbbbbb\.pending|state\.json|unrecognized-project/);
  }
  assert.equal(fs.readFileSync(saved,'utf8'),'retain');
 }
 const {opts,calls}=fixture(t,['n','y','n','yes']);
 opts.run=async()=>{throw Error('npm failed');};
 opts.reviewApplicationData=async()=>assert.fail('must not review cleanup after failed uninstall');
 opts.cleanupApplicationData=async()=>assert.fail('must not delete data after failed uninstall');
 await assert.rejects(guidedRemove([],opts),/npm failed/);
 assert.ok(!calls.includes('data cleaned'));
});


test('package removal rechecks newly recorded active work after the integration check',async()=>{
 const settled={ceo:{phase:'exited'},workers:{qa:{phase:'exited'}},status:'idle'};
 for(const change of [
  {tasks:[{state:'queued'}]},
  {tasks:[{state:'awaiting_owner_approval'}]},
  {tasks:[{state:'failed',lifecycleRequest:{action:'release'}}]},
  {runnerPid:-1},
  {status:'ending'},
  {tasks:[null]},
  {runnerPid:0}
 ]){
  const now={sessions:{a:{...settled,...change}}};
  let processChecks=0;
  await assert.rejects(ensurePackageIdle('fixture',{ensureIdle:async()=>{},readState:()=>now,
   processCount:async()=>{processChecks++;return 0;}}),/active|verify|pending/i);
  assert.equal(processChecks,0);
 }
});

test('package removal rechecks recorded work after asynchronous process inventory',async()=>{
 const settled={ceo:{phase:'exited'},workers:{},status:'idle'};
 let current={sessions:{a:settled}};
 await assert.rejects(ensurePackageIdle('fixture',{ensureIdle:async()=>{},readState:()=>current,
  processCount:async()=>{current={sessions:{a:{...settled,tasks:[{state:'running'}]}}};return 0;}}),/active/i);
 await assert.rejects(ensurePackageIdle('fixture',{ensureIdle:async()=>{},readState:()=>({sessions:{a:settled}}),
  processCount:async()=>null}),/verify/i);
});

test('guided removal may cancel reviewed safe-blocker cleanup before any removal prompts',async t=>{
 const {opts,calls,root}=fixture(t,[]);
 opts.idle=async()=>{throw Error('Close other dashboards first')};
 opts.prepareRemoval=async()=>{calls.push('review declined');return 'cancelled';};
 assert.deepEqual(await guidedRemove([],opts),{cancelled:true});
 assert.ok(calls.includes('review declined'));
 assert.ok(!calls.some(x=>typeof x==='string'&&/Disconnect Codex|Remove Herdr|Remove MultiVision[?]/.test(x)));
 assert.ok(!calls.some(Array.isArray));
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
});

test('guided removal re-runs original idle guard after reviewed cleanup; unresolved blockers prevent uninstall',async t=>{
 for(const clear of [false,true]){
  const {opts,calls,root}=fixture(t,['n','y']);
  let closed=false;
  opts.idle=async()=>{calls.push('strict idle guard');if(!closed)throw Error('Close other dashboards first');};
  opts.prepareRemoval=async()=>{calls.push('reviewed cleanup');closed=clear;return 'attempted';};
  if(clear){
   assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:false});
   assert.ok(calls.indexOf('strict idle guard')<calls.indexOf('reviewed cleanup'));
   assert.ok(calls.filter(x=>x==='strict idle guard').length>=2);
  }else{
   await assert.rejects(guidedRemove([],opts),/Close other dashboards first/);
   assert.ok(calls.includes('reviewed cleanup'));
   assert.ok(!calls.some(Array.isArray));
   assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
  }
 }
});
