'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {guidedRemove,herdrPlan,removeHerdr,ensurePackageIdle}=require('../src/setup/npm-remove.cjs');
function fixture(t,replies){
 const base=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-remove-fixture-')));
 const root=path.join(base,'node_modules','multivision-agent-orchestrator'), executable=path.join(root,'src','cli.cjs');
 fs.mkdirSync(path.dirname(executable),{recursive:true});fs.writeFileSync(executable,'');
 fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'multivision-agent-orchestrator'}));
 const npm=path.join(base,'npm-cli.js'),saved=path.join(base,'project-data');fs.writeFileSync(npm,'');fs.writeFileSync(saved,'retain');
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const calls=[];
 const opts={platform:'win32',input:{isTTY:true},output:{isTTY:true},env:{},root,prefix:()=>base,npm,write:x=>calls.push(x),
  plan:()=>({root:'fixture',revision:'only-reviewed'}),reviewHerdrIdle:async()=>{},ask:async prompt=>{calls.push(prompt);return replies.shift();},
  lock:fn=>fn(),idle:async()=>calls.push('idle'),verifyCodex:async()=>true,
  setup:async(...args)=>{calls.push(args);return {changed:false};},
  removeManaged:async review=>{calls.push(review);},
  run:async(bin,args)=>{calls.push(args.slice(1));fs.unlinkSync(executable);fs.unlinkSync(path.join(root,'package.json'));}
 };
 return {opts,calls,root,saved,base};
}
test('no optional cleanup or package changes without explicit approval',async t=>{
 const {opts,calls,root}=fixture(t,['','','']);
 assert.deepEqual(await guidedRemove([],opts),{cancelled:true});
 assert.equal(calls.length,4);
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
});
test('unconnected Codex and default keep Herdr; npm uninstalls only the approved package',async t=>{
 const {opts,calls,saved}=fixture(t,['','','y']);
 assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:false});
 const argv=calls.find(Array.isArray);
 assert.deepEqual(argv.slice(0,6),['uninstall','--global','--prefix',opts.prefix(),'multivision-agent-orchestrator','--offline']);
 assert.ok(argv.includes('--ignore-scripts'));
 assert.equal(fs.readFileSync(saved,'utf8'),'retain');
});
test('keeping a connected Codex cancels before touching Herdr or npm',async t=>{
 const {opts,calls,root}=fixture(t,['n']);
 opts.verifyCodex=async()=>false;
 assert.deepEqual(await guidedRemove([],opts),{cancelled:true});
 assert.ok(calls.some(x=>typeof x==='string'&&x.includes('keeping this installation')));
 assert.ok(!calls.some(Array.isArray));
 assert.ok(!calls.some(x=>typeof x==='string'&&x.includes('Herdr package')));
 assert.ok(fs.existsSync(path.join(root,'src','cli.cjs')));
});
test('a connection or conflict discovered just before removal prevents npm and Herdr changes',async t=>{
 const {opts,calls,root}=fixture(t,['','y','y']);
 let checks=0;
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
 opts.verifyCodex=async()=>!connected;
 opts.setup=async(...args)=>{calls.push(args);connected=false;return {changed:true,backup:'fixture'};};
 assert.deepEqual(await guidedRemove([],opts),{removed:true,herdrRemoved:true});
 assert.deepEqual(calls.find(Array.isArray),['setup',['disconnect','--apply']]);
 assert.ok(calls.some(x=>x?.revision==='only-reviewed'));
});
test('active work, noninteractive calls, and rejected Codex consent do not invoke npm',async t=>{
 const {opts,calls}=fixture(t,['y','','y']);
 await assert.rejects(guidedRemove([],{...opts,input:{isTTY:false}}),/interactive/);
 await assert.rejects(guidedRemove([],{...opts,idle:()=>{throw Error('busy');}}),/busy/);
 assert.deepEqual(await guidedRemove([],{...opts,setup:()=>({cancelled:true})}),{cancelled:true});
 assert.ok(!calls.some(Array.isArray));
});
test('npm success without removal is reported as a failure',async t=>{
 const {opts}=fixture(t,['n','n','y']);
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
  const {opts,calls,saved}=fixture(t,['n','y']);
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
