'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,spawnSync}=require('node:child_process');

test('first owner dashboard launch keeps every configured project and never changes the checkout settings',{timeout:120000},async t=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv dashboard launch ')));
 const root=path.join(dir,'source'),data=path.join(dir,'private'),preload=path.join(dir,'tty.cjs');
 fs.mkdirSync(root);fs.mkdirSync(data);
 require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);
 const paths=[path.join(dir,'project one'),path.join(dir,'project two')];
 paths.forEach(p=>fs.mkdirSync(p));
 for(const name of ['src','dashboard','roles'])fs.cpSync(path.join(__dirname,'..',name),path.join(root,name),{recursive:true});
 const settings={projects:paths.map((p,i)=>({key:['first','second'][i],path:p})),
  agents:[{role:'ceo',harness:'codex',model:'fixture-model',effort:'low',ceoBrokerMcp:true}],
  useModelOverrides:true,maxActiveSpecialists:2,idleWorkerMinutes:10,autoStartHerdrServer:false};
 const source=path.join(root,'organization.json'),bytes=Buffer.from(JSON.stringify(settings,null,2)+'\n');
 fs.writeFileSync(source,bytes);
 // Neither a scoped task nor a running server is necessary to open the dashboard.
 fs.writeFileSync(path.join(data,'state.json'),JSON.stringify({version:4,sessions:{retained:{id:'retained-session',status:'ending',tasks:[]}}}));
  fs.writeFileSync(preload,'Object.defineProperty(process.stdin,"isTTY",{value:true});Object.defineProperty(process.stdout,"isTTY",{value:true});');
  // Pin the test-only Herdr executable seam; the old common export no longer
  // reaches taskEnvironment after runtime discovery was extracted.
  const mockHerdr=path.join(dir,'stopped-herdr.cjs');
  fs.writeFileSync(mockHerdr,'console.log(JSON.stringify({status:"stopped",running:false}));');
  const env={...process.env,HSO_DATA_DIR:data,HSO_TEST_MODE:'1',HSO_MOCK_HERDR:mockHerdr,HSO_CLIENT_CREDENTIAL_FILE:''};
 for(const k of ['HSO_CONFIG','HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID','HERDR_SESSION','HERDR_SOCKET_PATH'])delete env[k];
 const cli=path.join(root,'src','cli.cjs'),common=path.join(root,'src','common.cjs');
 const local=spawnSync(process.execPath,['-e','console.log(require('+JSON.stringify(common)+').LOCAL_CONFIG_PATH)'],{cwd:dir,env,encoding:'utf8'}).stdout.trim();
 const call=(args,{tty=true,extraEnv={}}={})=>spawnSync(process.execPath,[...(tty?['--require',preload]:[]),cli,...args],
  {cwd:dir,env:{...env,...extraEnv},encoding:'utf8',timeout:15000});
 function start(args){
  const child=spawn(process.execPath,['--require',preload,cli,'dashboard',...args],{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){const stopped=new Promise(r=>child.once('exit',r));child.kill();await stopped;}});
  return new Promise((resolve,reject)=>{
   let out='',err='';
   const timeout=setTimeout(()=>reject(Error('Dashboard did not start within 20s: '+(args.join(' ')||'all projects'))),20000);
   child.stderr.on('data',x=>err+=x);
   child.on('error',e=>{clearTimeout(timeout);reject(e);});
   child.on('exit',code=>{clearTimeout(timeout);reject(Error('Dashboard exited '+code+': '+err));});
   child.stdout.on('data',x=>{out+=x;const m=out.match(/Open privately: (http:\/\/127\.0\.0\.1:\d+)\/#k=([A-Za-z0-9_-]{22})/);
    if(m){clearTimeout(timeout);resolve({origin:m[1],key:m[2],out});}});
  });
 }
 try {
  for(const [args,opts,expected] of [
   [['dashboard','preview'],{},/Specify a project/],
   [['dashboard','unknown'],{},/Choose a configured project/],
   [['dashboard','second'],{tty:false},/interactive terminal/],
   [['dashboard','second'],{extraEnv:{HERDR_PANE_ID:'test-pane'}},/interactive terminal/],
   [['dashboard','second'],{extraEnv:{HSO_CONFIG:source}},/Normal dashboard needs private settings/]
  ]){
   const result=call(args,opts);assert.equal(result.status,1,result.stderr);assert.match(result.stderr,expected);assert.equal(fs.existsSync(local),false);
  }
  const preview=await start(['preview','second']);
  assert.match(preview.out,/Mode: Preview/);assert.equal(fs.existsSync(local),false);
  const overview=await start([]);
  assert.match(overview.out,/All projects/);
  const global={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':overview.key};
  const globalInfo=await (await fetch(overview.origin+'/api/config',{headers:global})).json();
  assert.equal(globalInfo.historyOnly,true);
  assert.equal(globalInfo.allProjectHistory,true);
  assert.equal(globalInfo.canSubmit,false);
  const registeredHistory=await (await fetch(overview.origin+'/api/tasks',{headers:global})).json();
  assert.deepEqual(registeredHistory.folders.map(f=>f.directory).sort(),[...paths].sort());
  const first=await start(['second']);
  assert.match(first.out,/Mode: Normal/);
  assert.deepEqual(fs.readFileSync(local),bytes);
  assert.deepEqual(fs.readFileSync(source),bytes);
  const headers={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':first.key};
  const res=await fetch(first.origin+'/api/config',{headers});
  assert.equal(res.status,200);assert.equal((await res.json()).config,local);
  const stateFile=path.join(data,'state.json'),before=fs.readFileSync(stateFile);
  const blocked=await fetch(first.origin+'/api/tasks',{method:'POST',
   headers:{...headers,Origin:first.origin,'Content-Type':'application/json'},
   body:JSON.stringify({goal:'Read the fixture and report what was found.'})});
  assert.equal(blocked.status,409);assert.match((await blocked.json()).error,/no task was submitted/);
  assert.deepEqual(fs.readFileSync(stateFile),before);
  const prior=Buffer.from(JSON.stringify({...settings,organizationName:'Saved private settings'})+'\n');
  fs.writeFileSync(local,prior);
  const second=await start(['first']);
  assert.match(second.out,/Mode: Normal/);
  assert.deepEqual(fs.readFileSync(local),prior);
 } finally {t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));}
});

test('dashboard reuses only a confirmed local Herdr endpoint for scoped tasks',async()=>{
 const {taskEnvironment}=require('../src/setup/dashboard-owner.cjs');
 const endpoint=path.join(os.tmpdir(),'herdr.sock'), calls=[];
 const info={status:'running',running:true,compatible:true,endpoint_compatible:true,socket:endpoint,protocol:22};
 const cfg={agents:[{role:'ceo',ceoBrokerMcp:true}]};
 const run=async (command,args,{env,timeoutMs})=>{calls.push({command,args,env,timeoutMs});return JSON.stringify(info);};
 assert.deepEqual(await taskEnvironment({agents:[]},{env:{},run}),{});
 assert.deepEqual(await taskEnvironment(cfg,{env:{HERDR_SESSION:'custom'},run}),{});
 assert.equal(calls.length,0);
 assert.deepEqual(await taskEnvironment(cfg,{env:{},run}),{HERDR_SOCKET_PATH:endpoint});
 assert.deepEqual(calls.map(x=>x.env.HERDR_SOCKET_PATH),[undefined,endpoint]);
 assert.deepEqual(await taskEnvironment({agents:[{role:'ceo',ceoBrokerRoutineApprovals:true}]},{env:{},run}),{HERDR_SOCKET_PATH:endpoint});
 assert.ok(calls.every(x=>x.args.join(' ')==='status server --json'&&x.timeoutMs<=3000));
 await assert.rejects(taskEnvironment(cfg,{env:{},run:async()=>JSON.stringify({...info,running:false})}),/reachable local Herdr/);
 await assert.rejects(taskEnvironment(cfg,{env:{},run:async()=>JSON.stringify({...info,socket:'https://bad.invalid'})}),/reachable local Herdr/);
 await assert.rejects(taskEnvironment(cfg,{env:{},run:async(_c,_a,{env})=>JSON.stringify({...info,socket:env.HERDR_SOCKET_PATH?endpoint+'.new':endpoint})}),/reachable local Herdr/);
});


test('fresh dashboard opens without a project, stays owner-only, and filters complete folder history',
 {timeout:25000},async t=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv fresh dashboard ')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const app=path.join(dir,'app'),state=path.join(dir,'Data');
 fs.mkdirSync(app);
 for(const entry of ['src','dashboard','roles','examples'])fs.cpSync(path.join(__dirname,'..',entry),path.join(app,entry),{recursive:true});
 const {version}=require('../package.json');
 const revision='a'.repeat(40);
 fs.writeFileSync(path.join(app,'package.json'),JSON.stringify({version}));
 fs.writeFileSync(path.join(app,'release-build.json'),JSON.stringify({version,revision}));
 const cli=path.join(app,'src','cli.cjs'),tty=path.join(dir,'tty.cjs');
 fs.writeFileSync(tty,'for(const x of [process.stdin,process.stdout,process.stderr]) x.isTTY=true;\n'+
  'const connections=require('+JSON.stringify(path.join(app,'dashboard/connections/ai-connections.cjs'))+');'+
  'const models=[{id:"gpt-fixture",efforts:["low"]}];connections.checkConnections=async opts=>({providers:[opts.runtime==="opencode"?{id:"opencode",readiness:"cli_missing"}:{id:"codex",readiness:"ready",models}],herdrReachable:false,models:opts.runtime==="opencode"?[]:models});'+
  'require('+JSON.stringify(path.join(app,'src/setup/herdr-lifecycle.cjs'))+').createHerdrLifecycle=()=>({available:true,'+
  'start:async()=>({action:"started"}),close:()=>{}});'+
  'require('+JSON.stringify(path.join(app,'dashboard/configuration.cjs'))+').cliHooks=async()=>[{id:"codex",detected:true,hooks:"absent",mcp:"owned",herdr:"Installed"},{id:"opencode",detected:false,hooks:"not_applicable",mcp:"not_applicable",herdr:"Unknown"}];');
 fs.appendFileSync(tty,'\nconst setup=require('+JSON.stringify(path.join(app,'dashboard/connections/setup-actions.cjs'))+');'+
  'setup.preview=async action=>({proof:{action},steps:[{name:"fixture connection",action:"install"}]});'+
  'setup.apply=async(proof,verify)=>{verify();return {changed:true,action:proof.action};};');
 const env={...process.env,HSO_DATA_DIR:state,CODEX_HOME:path.join(dir,'Codex'),NO_COLOR:'1'};
 for(const key of ['HSO_CONFIG','HSO_CLIENT_CREDENTIAL_FILE','HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'])delete env[key];
 const args=['-r',tty,cli,'dashboard'],opts={cwd:dir,env,encoding:'utf8',timeout:5000};
 const preview=spawnSync(process.execPath,[...args,'preview'],opts);
 assert.equal(preview.status,1,preview.stderr);
 assert.match(preview.stderr,/No project configured.*multivision (?:project )?init/);
 const nonOwner=spawnSync(process.execPath,[cli,'dashboard'],opts);
 assert.equal(nonOwner.status,1,nonOwner.stderr);
 assert.match(nonOwner.stderr,/interactive terminal outside Herdr/);
 const child=spawn(process.execPath,args,{cwd:dir,env,stdio:['ignore','pipe','pipe']});
 const stopped=new Promise(resolve=>child.once('close',resolve));
 try{
  const {base,token}=await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(new Error('Dashboard startup timed out')),10000);
   let err='',out='';
   child.once('error',error=>{clearTimeout(timer);reject(error);});
   child.once('exit',code=>{clearTimeout(timer);reject(new Error('Dashboard exited: '+code+' '+err));});
   child.stderr.on('data',data=>{err+=data;if(/Project folder for|First-time dashboard setup/.test(err)){clearTimeout(timer);reject(Error('Unexpected folder prompt'));}});
   child.stdout.on('data',data=>{
    out+=data;
    const link=/Open privately: (http:\/\/127\.0\.0\.1:\d+)\/#k=([A-Za-z0-9_-]{22})/.exec(out);
    if(link){clearTimeout(timer);resolve({base:link[1],token:link[2]});}
   });
  });
  const headers={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':token};
  const get=(route,options={})=>fetch(base+route,{headers,signal:AbortSignal.timeout(6000),...options});
  assert.equal((await get('/api/config',{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
  const config=await (await get('/api/config')).json();
  assert.equal(config.project,null);
  assert.equal(config.projectless,true);
  assert.equal(config.canSubmit,false);
  assert.equal(config.canRunDiagnostics,true);
  assert.equal(config.canStartHerdr,true);
  assert.equal(config.canCheckCliHooks,true);
  assert.equal(config.canUseSettings,false);
  assert.equal(config.canUseAppearance,true);
  assert.equal((await get('/api/dashboard-appearance',{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
  const appearance=await (await get('/api/dashboard-appearance')).json();
  assert.equal(appearance.palette,'indigo');
  const setAppearance=(body,origin=base)=>get('/api/dashboard-appearance',{method:'POST',headers:{...headers,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await setAppearance({revision:appearance.revision,palette:'green'},'http://127.0.0.1:1')).status,403);
  assert.equal((await setAppearance({revision:appearance.revision,palette:'green',projects:[]})).status,400);
  const updatedAppearance=await setAppearance({revision:appearance.revision,palette:'green',colorScheme:'dark'});
  assert.equal(updatedAppearance.status,200,await updatedAppearance.clone().text());
  const savedAppearance=await updatedAppearance.json();
  assert.equal(savedAppearance.palette,'green');assert.equal(savedAppearance.colorScheme,'dark');
  assert.deepEqual(await (await get('/api/dashboard-appearance')).json(),savedAppearance);
  assert.equal((await setAppearance({revision:appearance.revision,palette:'indigo'})).status,409);
  assert.equal((await get('/api/dashboard-preferences')).status,403);
  const localPath='/api/dashboard-local-preferences';
  assert.equal((await get(localPath,{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
  assert.equal((await get(localPath+'?project=test')).status,400);
  const localResponse=await get(localPath);
  assert.equal(localResponse.status,200);
  const local=await localResponse.json();
  assert.deepEqual(Object.keys(local).sort(),['colorScheme','notifications','revision','theme']);
  assert.equal(local.colorScheme,'dark');
  const noticePreferences={revision:local.revision,theme:'contrast',notifications:{attention:false,failed:false,completed:true}};
  const setLocal=(body,origin=base,ownerHeaders=headers)=>get(localPath,{method:'POST',headers:{...ownerHeaders,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await setLocal(noticePreferences,'http://127.0.0.1:1')).status,403);
  assert.equal((await setLocal(noticePreferences,base,{'X-Herdr-Dashboard':'1'})).status,403);
  assert.equal((await setLocal({...noticePreferences,projects:[]})).status,400);
  const localSavedResponse=await setLocal(noticePreferences);
  assert.equal(localSavedResponse.status,200,await localSavedResponse.clone().text());
  const localSaved=await localSavedResponse.json();
  assert.equal(localSaved.theme,'contrast');assert.deepEqual(localSaved.notifications,noticePreferences.notifications);
  assert.deepEqual(await (await get(localPath)).json(),localSaved);
  assert.equal((await setLocal(noticePreferences)).status,409);
  assert.deepEqual(await (await get('/api/dashboard-appearance')).json(),savedAppearance);
  assert.equal((await get('/api/dashboard-preferences')).status,403);
  assert.equal((await get('/api/agent-presets',{method:'POST',headers:{...headers,Origin:base,'Content-Type':'application/json'},body:'{}'})).status,403);
  const hookResult=await get('/api/cli-hooks');
  assert.equal(hookResult.status,200);
  const hookRows=await hookResult.json();
  assert.deepEqual(hookRows.map(row=>row.id),['codex','opencode']);
  assert.equal(hookRows[1].hooks,'not_applicable');
  assert.equal((await get('/api/cli-hooks',{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
  const connection=(op,body,ownerHeaders=headers,origin=base)=>get('/api/connection-'+op,
   {method:'POST',headers:{...ownerHeaders,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await connection('review',{action:'herdr-opencode'},{'X-Herdr-Dashboard':'1'})).status,403);
  assert.equal((await connection('review',{action:'herdr-opencode'},headers,'http://127.0.0.1:1')).status,403);
  if(process.platform==='win32'){
   assert.equal((await connection('review',{action:'herdr-opencode',command:'extra'})).status,400);
   assert.equal((await connection('apply',{review:'unverified'})).status,409);
   const first=await (await connection('review',{action:'multivision-codex'})).json();
   const next=await (await connection('review',{action:'herdr-opencode'})).json();
   assert.deepEqual(next.steps,[{name:'fixture connection',action:'install'}]);
   assert.equal((await connection('apply',{review:first.review})).status,409);
   assert.deepEqual(await (await connection('apply',{review:next.review})).json(),{changed:true,action:'herdr-opencode'});
   assert.equal((await connection('apply',{review:next.review})).status,409);
  }else assert.equal((await connection('review',{action:'herdr-opencode'})).status,403);
  const start=(body='{}',ownerHeaders=headers,origin=base)=>get('/api/start-herdr',
   {method:'POST',headers:{...ownerHeaders,Origin:origin,'Content-Type':'application/json'},body});
  assert.equal((await start('{}',{'X-Herdr-Dashboard':'1'})).status,403);
  assert.equal((await start('{}',headers,'http://127.0.0.1:1')).status,403);
  assert.equal((await start('{"command":"not accepted"}')).status,400);
  assert.deepEqual(await (await start()).json(),{action:'started'});
  const initial=await (await get('/api/tasks')).json();
  assert.deepEqual(initial.tasks,[]);
  assert.deepEqual(initial.folders,[]);
  for(const kind of ['doctor','preflight']){
   const checked=await get('/api/diagnostics?check='+kind);
   assert.equal(checked.status,200);
   const {rows}=await checked.json();
   assert.ok(rows.length>0);
   if(kind==='doctor'){
    assert.deepEqual(rows.find(([label])=>label==='MultiVision version'),['MultiVision version',version]);
    assert.deepEqual(rows.find(([label])=>label==='Source revision'),['Source revision',revision]);
   }else{
    const preflight=await get('/api/diagnostics?check=preflight');
    const {herdr}=await preflight.json();
    assert.equal(typeof herdr.installed,'boolean');
    assert.equal(typeof herdr.reachable,'boolean');
   }
  }
  const connections=await get('/api/ai-connections?runtime=opencode');
  assert.equal(connections.status,200);
  assert.deepEqual((await connections.json()).providers.map(p=>p.id),['opencode']);
  const blocked=await get('/api/tasks',{method:'POST',headers:{...headers,Origin:base,'Content-Type':'application/json'},body:'{}'});
  assert.equal(blocked.status,403);
  assert.equal((await get('/api/tasks?folder=invalid')).status,400);
  assert.equal(fs.existsSync(path.join(state,'clients')),false,'projectless settings must not enroll a client');
  const baseConfig=spawnSync(process.execPath,['-e','console.log(require('+JSON.stringify(path.join(app,'src/common.cjs'))+').CONFIG_PATH)'],opts).stdout.trim();
  assert.deepEqual(JSON.parse(fs.readFileSync(baseConfig,'utf8')).projects,[]);
  const team=await (await get('/api/roles')).json();
  assert.equal(team.canApply,true);
  assert.equal(team.canManage,true);
  assert.ok(team.agents.some(agent=>agent.role==='ceo'));
  const discovery=await (await get('/api/ai-connections?runtime=codex')).json();
  assert.equal(discovery.providers[0].assignment.canCreateAgent,true);
  const post=(route,body,origin=base,ownerHeaders=headers)=>get(route,{method:'POST',headers:{...ownerHeaders,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const prefs=(await (await get('/api/config')).json()).ceoBrokerApprovals;
  assert.equal(prefs.canChange,true);
  const route='/api/ceo-broker-approvals',enable={enabled:true,revision:prefs.revision};
  assert.equal((await post(route,enable,base,{'X-Herdr-Dashboard':'1'})).status,403);
  assert.equal((await post(route,enable,'http://127.0.0.1:1')).status,403);
  const enabled=await post(route,enable);
  assert.equal(enabled.status,200,await enabled.clone().text());
  assert.equal((await post(route,enable)).status,409);
  assert.equal((await post(route,{enabled:false,revision:(await enabled.json()).revision})).status,200);
  const body={role:'ceo',model:'gpt-fixture',effort:'low',revision:(await (await get('/api/roles')).json()).revision};
  assert.equal((await get('/api/team-recovery',{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
  const recovery=await get('/api/team-recovery');
  assert.equal(recovery.status,process.platform==='win32'?200:403);
  if(process.platform==='win32')assert.deepEqual(await recovery.json(),{teams:[]});
  assert.equal((await post('/api/team-recovery-review',{team:'bad'})).status,process.platform==='win32'?400:403);
  assert.equal((await post('/api/team-recovery-apply',{review:'never-issued'})).status,process.platform==='win32'?409:403);
  assert.equal((await post('/api/team-recovery-apply',{},'http://127.0.0.1:1')).status,403);
  const ownerConfig=await (await get('/api/config')).json();
  assert.equal(ownerConfig.canOpenHerdr,process.platform==='win32');
  assert.equal((await post('/api/open-herdr',{},base,{'X-Herdr-Dashboard':'1'})).status,403);
  assert.equal((await post('/api/open-herdr',{},'http://127.0.0.1:1')).status,403);
  assert.equal((await post('/api/open-herdr',{command:'other'})).status,process.platform==='win32'?400:403);
  assert.equal((await post('/api/role-settings',body,base,{'X-Herdr-Dashboard':'1'})).status,403);
  assert.equal((await post('/api/role-settings',body,'http://127.0.0.1:1')).status,403);
  assert.equal((await post('/api/role-settings',{...body,model:'unverified'})).status,422);
  const applied=await post('/api/role-settings',body);
  assert.equal(applied.status,200,await applied.clone().text());
  assert.equal((await applied.json()).changed,true);
  assert.equal((await post('/api/role-settings',body)).status,409);
  const saved=await (await get('/api/roles')).json();
  assert.equal(saved.agents.find(agent=>agent.role==='ceo').model,'gpt-fixture');
  assert.equal((await post('/api/agent-roster',{action:'remove',role:'ceo',revision:saved.revision})).status,403);
  const added=await post('/api/agent-roster',{action:'add',role:'reviewer',model:'gpt-fixture',revision:saved.revision,agentOptions:{name:'Reviewer',guidance:'Review approved material.',profile:'note-taker',capabilities:['read'],solo:false}});
  assert.equal(added.status,200,await added.clone().text());
  const list=await (await get('/api/roles')).json();
  const removed=await post('/api/agent-roster',{action:'remove',role:'reviewer',revision:list.revision});
  assert.equal(removed.status,200,await removed.clone().text());
  assert.deepEqual(JSON.parse(fs.readFileSync(baseConfig,'utf8')).projects,[]);
  assert.equal(fs.existsSync(path.join(app,'organization.json')),false);
  if(process.env.MV_READINESS_BROWSER){
   await require('./fixtures/agent-management-browser.cjs').exercise({
    executable:process.env.MV_READINESS_BROWSER,origin:base,key:token,dir,captureDir:process.env.MV_SETTINGS_CAPTURES,readinessOnly:true
   });
  }
  if(process.env.MV_WORKFLOW_BROWSER){
   await require('./fixtures/agent-management-browser.cjs').exercise({
    executable:process.env.MV_WORKFLOW_BROWSER,origin:base,key:token,dir,captureDir:process.env.MV_SETTINGS_CAPTURES,workflowOnly:true
   });
  }

  const owner=spawnSync(process.execPath,['-e','console.log(require('+JSON.stringify(path.join(app,'src/common.cjs'))+').localOwnerId())'],opts).stdout.trim();
  assert.ok(owner);
  const id=n=>n.toString(16).padStart(10,'0');
  const folderA=path.join(dir,'older','Same label'),folderB=path.join(dir,'newer','Same label');
  const task=(n,directory,extra={})=>({id:id(n),projectKey:'folder-'+id(n),createdAt:new Date(1700000000000+n*1000).toISOString(),
   ownerId:owner,state:'completed',goal:'read only fixture',oneTimeFolder:true,folderLabel:'Current folder: Same label',
   projectIdentity:{schema:1,path:directory,device:'1',inode:'2'},...extra});
  const old=[task(1,folderA),task(2,folderA,{dashboardArchivedAt:'2025-01-01'})];
  const tasks=[...old,...Array.from({length:102},(_,i)=>task(i+3,folderB)),
   task(106,path.join(dir,'not your folder'),{ownerId:'different-owner'})];
  fs.mkdirSync(state,{recursive:true});
  const stateFile=path.join(state,'state.json'),snapshot=JSON.stringify({version:4,sessions:{fixture:{status:'closed',tasks}}});
  fs.writeFileSync(stateFile,snapshot);
  const full=await (await get('/api/tasks')).json();
  assert.equal(full.tasks.length,100);
  assert.equal(full.total,103);
  assert.equal(full.folders.length,2);
  assert.equal(full.tasks.some(t=>t.task_id===id(1)),false);
  const a=full.folders.find(f=>f.directory===folderA);
  assert.ok(a);
  const filtered=await (await get('/api/tasks?folder='+a.id)).json();
  assert.deepEqual(filtered.tasks.map(x=>x.task_id),[id(1)]);
  assert.equal(filtered.tasks[0].one_off,true);
  const archived=await (await get('/api/tasks?archived=1&folder='+a.id)).json();
  assert.deepEqual(archived.tasks.map(x=>x.task_id),[id(2)]);
  assert.equal((await get('/api/tasks/'+id(106))).status,404);
  assert.equal((await get('/api/tasks/'+id(1))).status,200);
  assert.equal(fs.readFileSync(stateFile,'utf8'),snapshot);
  assert.equal(fs.existsSync(path.join(state,'clients')),false);
  if(process.platform==='win32'){
   const registered=spawnSync(process.execPath,[cli,'init','first',dir],opts);
   assert.equal(registered.status,0,registered.stderr);
   const updated=JSON.parse(fs.readFileSync(baseConfig,'utf8'));
   assert.equal(updated.projects[0].key,'first');
   assert.equal(updated.agents.find(agent=>agent.role==='ceo').model,'gpt-fixture');
  }
 }finally{
  child.kill();
  await stopped;
 }
});
