'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');

test('background dashboard CLI survives launcher exit, reuses exact scope and stops cooperatively', {skip:process.platform!=='win32',timeout:240000},async t=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-background-')));
 const local=path.join(dir,'local'),data=path.join(local,'HerdrSessionOrchestrator');
 require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);
 const preload=path.join(dir,'owner.cjs');
 fs.writeFileSync(preload,'Object.defineProperty(process.stdin,"isTTY",{value:true});Object.defineProperty(process.stdout,"isTTY",{value:true});');
 const env={...process.env,LOCALAPPDATA:local,CODEX_HOME:path.join(dir,'codex'),HSO_MOCK_HERDR:'1'};
 for(const key of ['HSO_DATA_DIR','HSO_CONFIG','HSO_TEST_MODE','HSO_CLIENT_CREDENTIAL_FILE','HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'])delete env[key];
 const command=(args,owner)=>[...(owner?['--require',preload]:[]),require.resolve('../src/cli.cjs'),...args];
 const run=(args,{owner=false,input=''}={})=>spawnSync(process.execPath,command(args,owner),{env,cwd:dir,encoding:'utf8',input,timeout:120000,windowsHide:true});
 const concurrent=args=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,command(args,true),{env,cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.setEncoding('utf8').on('data',x=>stdout+=x);child.stderr.setEncoding('utf8').on('data',x=>stderr+=x);
  child.once('error',reject);child.once('close',status=>resolve({status,stdout,stderr}));
 });
 let instance;
 t.after(()=>{
  if(instance)run(['stop',instance],{owner:true,input:'n\n'});
  try{for(const row of JSON.parse(run(['status','--json']).stdout).instances)if(row.state==='running')run(['stop',row.id],{owner:true,input:'n\n'});}catch{}
  // Do not delete a fixture whose daemon could still be running, even when
  // startup failed before the test could parse its instance ID.
  const result=run(['status','--json']);try{if(JSON.parse(result.stdout).instances.length)return;}catch{return;}
  const safe=fs.realpathSync.native(dir);
  if(path.dirname(safe)===fs.realpathSync.native(os.tmpdir()))fs.rmSync(safe,{recursive:true,force:true});
 });
 const absent=run(['status','--json']);assert.equal(absent.status,0,absent.stderr);assert.deepEqual(JSON.parse(absent.stdout).instances,[]);
 const unauthorized=run(['start']);assert.equal(unauthorized.status,1);assert.match(unauthorized.stderr,/interactive owner terminal/i);
 const standalone=spawnSync(process.execPath,[require.resolve('../src/setup/dashboard-background-child.cjs'),'a'.repeat(64)],{env,cwd:dir,encoding:'utf8',timeout:5000,windowsHide:true});
 assert.equal(standalone.status,1);assert.deepEqual(JSON.parse(run(['status','--json']).stdout).instances,[]);
 const attempts=await Promise.all([concurrent(['start']),concurrent(['start'])]);
 for(const attempt of attempts)assert.equal(attempt.status,0,attempt.stderr);
 const started=attempts.find(x=>/started in the background/i.test(x.stdout));
 assert.ok(started);assert.equal(attempts.filter(x=>/already running/i.test(x.stdout)).length,1);
 instance=started.stdout.match(/Instance: ([a-f0-9-]{36})/)?.[1];assert.ok(instance);
 const uri=started.stdout.match(/Open privately: (http:\/\/127\.0\.0\.1:\d+\/[^\s]*)/)?.[1];
 assert.ok(uri,started.stdout);
 const status=run(['status','--json']);assert.equal(status.status,0,status.stderr);
 const items=JSON.parse(status.stdout).instances;assert.equal(items.length,1);instance=items[0].id;
 assert.equal(items[0].state,'running');assert.ok(!status.stdout.includes('#k='));
 const link=new URL(uri);assert.ok(!status.stdout.includes(link.hash.slice(3)));assert.equal((await fetch(link.origin+'/api/config',{headers:{'x-herdr-dashboard':'1','x-multivision-owner':link.hash.slice(3)}})).status,200);
 const duplicate=run(['start'],{owner:true});assert.equal(duplicate.status,0,duplicate.stderr);assert.match(duplicate.stdout,/already running/i);
 const shortcut=run(['connections'],{owner:true});assert.equal(shortcut.status,0,shortcut.stderr);assert.ok(shortcut.stdout.includes(link.origin+'/?view=connections'));
 const stateFile=path.join(data,'state.json'),prior=fs.existsSync(stateFile)?fs.readFileSync(stateFile):null;
 try{
  fs.writeFileSync(stateFile,JSON.stringify({version:4,sessions:{'fixture-active':{tasks:[{state:'queued'}]}}}));
  const refused=run(['stop',instance],{owner:true,input:'n\n'});assert.equal(refused.status,1,refused.stderr);assert.match(refused.stderr,/refused shutdown/i);
  assert.equal((await fetch(link.origin)).status,200);
 }finally{if(prior===null)fs.unlinkSync(stateFile);else fs.writeFileSync(stateFile,prior);}
 const stopped=run(['stop',instance],{owner:true,input:'n\n'});assert.equal(stopped.status,0,stopped.stderr);assert.match(stopped.stdout,/dashboard stopped\. Herdr kept\./i);
 instance=null;
 await assert.rejects(fetch(link.origin,{signal:AbortSignal.timeout(2000)}));
 const final=run(['status','--json']);assert.equal(final.status,0,final.stderr);assert.deepEqual(JSON.parse(final.stdout).instances,[]);
 // Two authorized scopes remain independently open and stop requires exact choice.
 const project=path.join(dir,'project');fs.mkdirSync(project);
 const init=run(['init','demo',project]);assert.equal(init.status,0,init.stderr);
 const edit=run(['start','demo'],{owner:true});assert.equal(edit.status,0,edit.stderr);
 const preview=run(['start','preview','demo'],{owner:true});assert.equal(preview.status,0,preview.stderr);
 const scoped=JSON.parse(run(['status','--json']).stdout).instances;
 assert.deepEqual(scoped.map(x=>[x.mode,x.project,x.state]).sort(),[['edit','demo','running'],['preview','demo','running']]);
 const editId=scoped.find(x=>x.mode==='edit').id,previewId=scoped.find(x=>x.mode==='preview').id;
 const ambiguous=run(['stop'],{owner:true,input:'y\n'});assert.equal(ambiguous.status,1);assert.match(ambiguous.stderr,/exact running instance/);
 const previewStop=run(['stop',previewId],{owner:true,input:'y\n'});assert.equal(previewStop.status,0,previewStop.stderr);assert.match(previewStop.stdout,/Dashboard stopped\. Herdr kept\./);
 const editStill=JSON.parse(run(['status','--json']).stdout).instances;assert.deepEqual(editStill.map(x=>x.id),[editId]);
 const editStop=run(['stop',editId],{owner:true,input:'n\n'});assert.equal(editStop.status,0,editStop.stderr);
 assert.deepEqual(JSON.parse(run(['status','--json']).stdout).instances,[]);
});
