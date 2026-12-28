'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
for(const coordinatorRuntime of ['codex','opencode'])test('private owner route reviews '+coordinatorRuntime+' named team and queues exactly once with matching managed evidence but no real agents',
 {timeout:24000,skip:process.platform!=='win32'},async t=>{
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-reviewed-team-')));
 const data=path.join(root,'data'),project=path.join(root,'project'),preload=path.join(root,'mock.cjs');
 require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);fs.mkdirSync(project);
 const cli=require.resolve('../src/cli.cjs'),modulePath=p=>JSON.stringify(require.resolve(p));
 const model='gpt-fixture',localModel='localtrial/qwen3-instruct-4b',coordinatorModel=coordinatorRuntime==='opencode'?localModel:model,fingerprint='d'.repeat(64),ownership='TEXT-ONLY SYNTHETIC OWNER BRIEF';
 const env={...process.env,HSO_TEST_MODE:'1',HSO_DATA_DIR:data,CODEX_HOME:path.join(root,'codex')};
 for(const k of ['HSO_CONFIG','HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID','HSO_CLIENT_CREDENTIAL_FILE'])delete env[k];
 const exec=args=>spawnSync(process.execPath,args,{env,cwd:root,encoding:'utf8',timeout:8000});
 let child;
 t.after(async()=>{if(child&&child.exitCode===null&&child.signalCode===null){
  await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
 }fs.rmSync(root,{recursive:true,force:true});});
 const init=exec([cli,'init','demo',project]);
 assert.equal(init.status,0,init.stderr);
 const {config}=JSON.parse(init.stdout),cfg=JSON.parse(fs.readFileSync(config,'utf8'));
 cfg.useModelOverrides=true;
 for(const role of cfg.agents.filter(a=>['ceo','notetaker'].includes(a.role))){
  Object.assign(role,{model,appsEnabled:false,mcpServers:{},mcpSelectionOnly:true});
  if(role.role==='ceo'){role.ceoBrokerMcp=true;if(coordinatorRuntime==='opencode'){Object.assign(role,{harness:'opencode',model:localModel,opencodeReviewed:true});delete role.mcpSelectionOnly;delete role.ceoBrokerRoutineApprovals;delete role.permissionProfile;}}
 }
 fs.writeFileSync(config,JSON.stringify(cfg));
 fs.writeFileSync(preload,
  'Object.defineProperty(process.stdin,"isTTY",{value:true});'+
  'Object.defineProperty(process.stdout,"isTTY",{value:true});'+
  'require('+modulePath('../src/setup/dashboard-owner.cjs')+').taskEnvironment=async()=>({});'+
  'require('+modulePath('../dashboard/connections/runtime-binding.cjs')+').fingerprintCurrent=()=>'+JSON.stringify(fingerprint)+';'+
  'require('+modulePath('../dashboard/connections/ai-connections.cjs')+').checkConnections=async()=>({models:[],providers:[{id:"codex",name:"Codex",codexAccount:"connected",readiness:"ready",models:[{id:"gpt-fixture"}],capabilityBindings:{"gpt-fixture":'+JSON.stringify(fingerprint)+'}},{id:"opencode",name:"OpenCode",readiness:"managed_v2_role_needed",pilotModels:[{id:"localtrial/qwen3-instruct-4b"}],capabilityBindings:{"localtrial/qwen3-instruct-4b":'+JSON.stringify(fingerprint)+'}}]});');
 child=spawn(process.execPath,['--require',preload,cli,'dashboard','demo'],{cwd:root,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
 const launch=await new Promise((resolve,reject)=>{
  let out='';const timer=setTimeout(()=>reject(Error('private dashboard did not start')),7000);
  child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);reject(Error('dashboard exited '+code));});
  child.stdout.on('data',value=>{out+=value;const m=/Open privately: (http:\/\/127\.0\.0\.1:\d+)\/#k=([a-zA-Z0-9_-]{22})/.exec(out);
   if(m){clearTimeout(timer);resolve({origin:m[1],key:m[2]});}});
 });
 const headers={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':launch.key},origin=launch.origin;
 const get=route=>fetch(origin+route,{headers});
 const post=(route,body,override={})=>fetch(origin+route,{method:'POST',headers:{...headers,Origin:origin,'Content-Type':'application/json',...override},body:JSON.stringify(body)});
 const approvalRoute='/api/capability-approvals',approvalBefore=await (await get(approvalRoute)).json();
 assert.equal(approvalBefore.canChange,true);assert.equal(approvalBefore.profiles.delegate,false);
 assert.ok(approvalBefore.checks.every(c=>!c.enabled));
 const approvalInput={revision:approvalBefore.revision,profiles:{read:false,edit:false,test:true,delegate:true},enabledChecks:['npm-test']};
 assert.equal((await post(approvalRoute,approvalInput,{Origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await post(approvalRoute,{...approvalInput,enabledChecks:['unregistered']})).status,422);
 const approvalSet=await post(approvalRoute,approvalInput);assert.equal(approvalSet.status,200,await approvalSet.clone().text());
 const savedApproval=await approvalSet.json();assert.equal(savedApproval.profiles.delegate,true);assert.equal((await post(approvalRoute,approvalInput)).status,409);
 const capacityRoute='/api/specialist-capacity',capacityBefore=await (await get(capacityRoute)).json();
 assert.equal(capacityBefore.limit,2);assert.equal(capacityBefore.canChange,true);
 const capacityInput={limit:4,revision:capacityBefore.revision};
 assert.equal((await fetch(origin+capacityRoute,{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
 assert.equal((await post(capacityRoute,capacityInput,{Origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await post(capacityRoute,{...capacityInput,limit:'4'})).status,422);
 assert.equal((await post(capacityRoute,{...capacityInput,limit:9})).status,422);
 const capacitySaved=await post(capacityRoute,capacityInput);
 assert.equal(capacitySaved.status,200,await capacitySaved.clone().text());
 const savedLimit=await capacitySaved.json();assert.equal(savedLimit.limit,4);assert.equal(savedLimit.changed,true);
 assert.equal((await post(capacityRoute,capacityInput)).status,409);
 assert.equal((await post(capacityRoute,{revision:savedLimit.revision,limit:2})).status,200);
 const idleRoute='/api/idle-cleanup',idleBefore=await (await get(idleRoute)).json();
 assert.equal(idleBefore.idleMinutes,30);assert.equal(idleBefore.intervalSeconds,60);assert.equal(idleBefore.canChange,true);assert.equal(idleBefore.enabled,false);
 const idleInput={revision:idleBefore.revision,idleMinutes:10};
 assert.equal((await fetch(origin+idleRoute,{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
 assert.equal((await post(idleRoute,idleInput,{Origin:'https://untrusted.invalid'})).status,403);
 for(const idleMinutes of [0,1441,1.5,'10',null])assert.equal((await post(idleRoute,{...idleInput,idleMinutes})).status,422);
 assert.equal((await post(idleRoute,{...idleInput,force:true})).status,400);
 const idleSaved=await post(idleRoute,idleInput);assert.equal(idleSaved.status,200,await idleSaved.clone().text());
 const savedIdle=await idleSaved.json();assert.equal(savedIdle.idleMinutes,10);assert.equal(savedIdle.changed,true);assert.equal(savedIdle.intervalSeconds,60);
 assert.equal(JSON.parse(fs.readFileSync(config)).idleWorkerMinutes,10);
 assert.equal((await post(idleRoute,idleInput)).status,409);
 const unchangedIdle=await (await post(idleRoute,{revision:savedIdle.revision,idleMinutes:10})).json();assert.equal(unchangedIdle.changed,false);
 assert.equal((await post(idleRoute,{revision:unchangedIdle.revision,idleMinutes:30})).status,200);
 const unchangedApproval=await (await get(approvalRoute)).json();
 assert.deepEqual(unchangedApproval.profiles,savedApproval.profiles);
 assert.deepEqual(unchangedApproval.checks,savedApproval.checks);
 const workspaceRoute='/api/capability-test-workspace';
 const firstWorkspace=await (await get(workspaceRoute)).json();
 assert.equal(firstWorkspace.workspace.status,'missing');
 assert.equal((await post(workspaceRoute,{action:'review-create'},{Origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await post(workspaceRoute,{action:'review-create',path:project})).status,400);
 const workspaceReview=await post(workspaceRoute,{action:'review-create'});
 assert.equal(workspaceReview.status,200,await workspaceReview.clone().text());
 const {review:fixtureReview}=await workspaceReview.json();
 assert.equal(fs.existsSync(fixtureReview.path),false);
 assert.ok(path.relative(data,fixtureReview.path).startsWith('capability-test-workspace'));
 const createdWorkspace=await post(workspaceRoute,{action:'apply',reviewId:fixtureReview.id});
 assert.equal(createdWorkspace.status,200,await createdWorkspace.clone().text());
 const approvedWorkspace=await createdWorkspace.json();
 assert.equal(approvedWorkspace.workspace.status,'approved');
 assert.equal(approvedWorkspace.workspace.canOpenTerminal,false);
 assert.deepEqual(fs.readdirSync(fixtureReview.path).sort(),['check-fixture.cjs','probe.txt']);
 assert.equal((await post(workspaceRoute,{action:'apply',reviewId:fixtureReview.id})).status,409);
 assert.equal((await post(workspaceRoute,{action:'open-terminal'})).status,409);
 assert.equal(fs.readdirSync(project).length,0);
 await get('/api/ai-connections?runtime=codex');if(coordinatorRuntime==='opencode')await get('/api/ai-connections?runtime=opencode');
 let plans=await (await get('/api/agent-teams')).json();
 assert.equal(plans.canReviewTeam,true);
 for(const [name,role,cap] of [['Coordinator','ceo','delegate'],['Reviewer','notetaker','read']]){
  const saved=await post('/api/agent-teams',{action:'save-agent',id:null,revision:plans.revision,name,
   instructions:ownership,runtime:role==='ceo'?coordinatorRuntime:'codex',model:role==='ceo'?coordinatorModel:model,requiredCapabilities:[cap],legacyRole:role});
  assert.equal(saved.status,200,await saved.clone().text());plans=await saved.json();
 }
 const savedTeam=await post('/api/agent-teams',{action:'save-team',id:null,revision:plans.revision,name:'Read team',mode:'delegating',
  agents:plans.agents.map(x=>x.id),coordinator:plans.agents[0].id});
 assert.equal(savedTeam.status,200,await savedTeam.clone().text());plans=await savedTeam.json();
 const brief={teamId:plans.teams[0].id,revision:plans.revision,goal:ownership};
 assert.equal((await post('/api/team-review',brief,{Origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await post('/api/team-review',brief)).status,409);
 assert.equal((await post('/api/tasks',{goal:ownership,approvedTeam:{}})).status,400);
 assert.equal((await post('/api/tasks',{team_review:'invented'})).status,409);
 const plant=exec(['-e','const c=require('+modulePath('../src/common.cjs')+'),checks=require('+modulePath('../dashboard/connections/capability-compatibility.cjs')+');'+
  'c.withState(st=>{let i=0;for(const [capability,executionPath,runtime,model] of '+JSON.stringify([['read','managed-worker','codex',model],['delegate','managed-coordinator',coordinatorRuntime,coordinatorModel]])+'){'+
  'const target=checks.targetCapability({runtime,model,capability,executionPath,runtimeFingerprint:'+JSON.stringify(fingerprint)+'});'+
  'const id=String(++i).repeat(10);if(!checks.begin(st,c.localOwnerId(),target,id))throw Error("probe busy");checks.finish(st,c.localOwnerId(),target,id,{result:"passed"});}}).catch(e=>{console.error(e);process.exitCode=1});']);
 assert.equal(plant.status,0,plant.stderr);
 assert.equal((await post('/api/team-review',{...brief,revision:'0'.repeat(64)})).status,409);
 const before=JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8'));
 const preview=await post('/api/team-review',brief);
 assert.equal(preview.status,200,await preview.clone().text());
 const result=await preview.json();
 assert.deepEqual(result.members.map(x=>x.role),['ceo','notetaker']);assert.equal(result.approvalProfile,'Routine');
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8')),before);
 assert.equal((await post('/api/tasks',{team_review:result.review,goal:'spliced goal'})).status,409);
 const launchTask=await post('/api/tasks',{team_review:result.review});
 assert.equal(launchTask.status,202,await launchTask.clone().text());
 const {task_id}=await launchTask.json(),stored=JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8'));
 const tasks=Object.values(stored.sessions).flatMap(s=>s.tasks),task=tasks.find(item=>item.id===task_id);
 assert.equal(tasks.length,1);assert.equal(task.state,'queued');assert.equal(task.goal,ownership);
 assert.equal(task.allowFileEdits,false);assert.equal(task.taskScope.testing,false);
 assert.deepEqual(task.taskScope.required_roles,['notetaker']);
 assert.equal(task.approvedTeam.teamId,brief.teamId);assert.equal(task.approvedTeam.teamName,'Read team');
 assert.equal(task.approvedTeam.members.find(x=>x.role==='ceo').runtime,coordinatorRuntime);if(coordinatorRuntime==='opencode')assert.equal(task.opencodeCeoModel,coordinatorModel);
 assert.equal(task.approvedTeam.revision,brief.revision);
 assert.ok(task.approvedTeam.members.every(x=>x.profileIdentity!==x.diagnosticProfileIdentity));
 assert.equal((await post('/api/tasks',{team_review:result.review})).status,409);
 assert.equal(fs.readdirSync(project).length,0);
 const reused=await post('/api/agent-teams',{action:'save-team',id:null,revision:plans.revision,name:'Second team',mode:'delegating',agents:plans.agents.map(x=>x.id),coordinator:plans.agents[0].id});
 assert.equal(reused.status,200,await reused.clone().text());const sharedPlans=await reused.json();
 const removed=await post('/api/agent-teams',{action:'delete-team',id:sharedPlans.teams.find(x=>x.name==='Second team').id,revision:sharedPlans.revision});
 assert.equal(removed.status,200,await removed.clone().text());
 const unchanged=JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8'));const retained=Object.values(unchanged.sessions).flatMap(x=>x.tasks).find(x=>x.id===task.id);
 assert.deepEqual(retained.approvedTeam,task.approvedTeam);
 assert.deepEqual(task.routineApprovalPlan,{schema:1,profiles:approvalInput.profiles,enabledChecks:approvalInput.enabledChecks});
 const recent=await (await get(approvalRoute)).json();const turnedOff=await post(approvalRoute,{revision:recent.revision,profiles:{...recent.profiles,delegate:false,test:false},enabledChecks:[]});assert.equal(turnedOff.status,200,await turnedOff.clone().text());
 const storedAfter=JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8'));const pinnedTask=Object.values(storedAfter.sessions).flatMap(x=>x.tasks).find(x=>x.id===task.id);assert.deepEqual(pinnedTask.routineApprovalPlan,task.routineApprovalPlan);
 if(coordinatorRuntime==='opencode')assert.equal(pinnedTask.opencodeCeoApprovalProfile,'routine');
});
