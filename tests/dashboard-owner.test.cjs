'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {spawn,spawnSync}=require('node:child_process');

test('owner dashboard starts without prompts, reuses access and protects browser requests', {timeout:35000,skip:process.platform!=='win32'}, async t=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv owner dashboard ')));
 const project=path.join(dir,'project checkout'), data=path.join(dir,'private data');
 require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);
 const children=new Set();
 function close(child){
  if(child.exitCode!==null||child.signalCode!==null)return Promise.resolve();
  return new Promise(resolve=>{child.once('exit',resolve);child.kill();});
 }
 t.after(async()=>{await Promise.all([...children].map(close));fs.rmSync(dir,{recursive:true,force:true});});
 fs.mkdirSync(project);
 const cli=require.resolve('../src/cli.cjs');
 const preload=path.join(dir,'owner terminal.cjs');
 fs.writeFileSync(preload,'Object.defineProperty(process.stdin,"isTTY",{value:true});Object.defineProperty(process.stdout,"isTTY",{value:true});'+
  'const c=require('+JSON.stringify(require.resolve('../dashboard/connections/ai-connections.cjs'))+');'+
  'const terminal=require('+JSON.stringify(require.resolve('../dashboard/open-herdr.cjs'))+');'+
  'const resources=require('+JSON.stringify(require.resolve('../dashboard/resource-inventory.cjs'))+');'+
  'const createResources=resources.createResourceInventoryReader;let resourceScans=0;resources.createResourceInventoryReader=(options={})=>createResources({...options,find:async()=>{const scan=++resourceScans;await new Promise(r=>setTimeout(r,150));return {invalid:0,sessions:[{name:"fixture-"+scan,default:false,running:false,workspaceInspection:"skipped",agentInspection:"skipped"}]};}});'+
  'const onboarding=require('+JSON.stringify(require.resolve('../dashboard/connections/setup-actions.cjs'))+');'+
  'const preview=onboarding.preview;onboarding.preview=async(action,input)=>action==="disconnect-multivision-codex"?{proof:{action,revision:"test-disconnect"},steps:[{name:"hooks.json",action:"update"}]}:preview(action,input);'+
  'const apply=onboarding.apply;onboarding.apply=async(proof,verify)=>{if(proof.action!=="disconnect-multivision-codex")return apply(proof,verify);verify();if(proof.revision!=="test-disconnect")throw Error("Unexpected proof");return {changed:true};};'+
  'const direct=require('+JSON.stringify(require.resolve('../src/runtimes/opencode-v2-managed.cjs'))+');direct.runDirectReadProbe=async({marker})=>{if(!marker.startsWith("MV-OPENCODE-"))throw Error("Expected synthetic fixture");return {result:"passed",receiptHash:"a".repeat(64)};};'+
  'direct.runDirectEditProbe=async({cwd,file,afterMarker})=>{require("node:fs").writeFileSync(require("node:path").join(cwd,file),afterMarker+"\\n");return {result:"passed",receiptHash:"b".repeat(64)};};'+
  'direct.runDirectQaProbe=async({expectedHash,fileHash})=>{if(expectedHash!==fileHash)throw Error("Unexpected fixture");return {result:"failed"};};'+
  'require('+JSON.stringify(require.resolve('../src/runtimes/opencode-discovery.cjs'))+').listManagedOpenCodeModels=async()=>[{id:"localtrial/qwen3-instruct-4b"}];'+
  'require('+JSON.stringify(require.resolve('../src/runtimes/codex-direct-text.cjs'))+').runDirectCodexText=async()=>({result:"passed",receiptHash:"c".repeat(64)});'+
  'require('+JSON.stringify(require.resolve('../src/runtimes/codex-direct-work.cjs'))+').runDirectCodexRead=async()=>({result:"passed",receiptHash:"c".repeat(64)});'+
  'require('+JSON.stringify(require.resolve('../src/setup/managed-codex-profile.cjs'))+').readProfile=data=>require("node:fs").existsSync(require("node:path").join(data,"managed-test-ready"))?{fake:true}:null;'+
  'require('+JSON.stringify(require.resolve('../src/setup/managed-codex-rehearsal.cjs'))+').runDashboardProbe=async({model,data})=>{if(model!=="gpt-fixture"||!require("node:fs").existsSync(require("node:path").join(data,"managed-test-ready")))throw Error("unexpected reviewed profile");return {result:"passed",reason:"Verified synthetic handoff"};};'+

  'require('+JSON.stringify(require.resolve('../dashboard/connections/model-catalog.cjs'))+').listCodexModels=async()=>({account:"connected",models:[{id:"gpt-fixture"}]});'+
  'require('+JSON.stringify(require.resolve('../src/setup/ceo-rehearsal.cjs'))+').runDashboardProbe=async()=>({result:"passed",reason:"Fixed synthetic CEO fixture was verified."});'+
  'terminal.prepare=async()=>({fixture:true});terminal.open=async plan=>{if(!plan.fixture)throw Error("unexpected plan");return "opening";};'+
  'require('+JSON.stringify(require.resolve('../dashboard/connections/runtime-binding.cjs'))+').fingerprintCurrent=()=>"d".repeat(64);'+
  'const nativeCommon=require('+JSON.stringify(require.resolve('../src/common.cjs'))+');const previousHerdr=nativeCommon.herdr;nativeCommon.herdr=(args,opts)=>args.join(" ")==="agent list"?Promise.resolve({result:{agents:[]}}):previousHerdr(args,opts);'+
  'const batchDriver=require('+JSON.stringify(require.resolve('../src/setup/compatibility-codex-batch.cjs'))+');'+
  "batchDriver.run=async({batchId,selection})=>{if(selection.model!==\"gpt-fixture\")throw Error(\"Unexpected batch model\");await new Promise(r=>setTimeout(r,400));return {stages:{read:{status:\"passed\",code:\"verified_native_read\",proofSha256:\"e\".repeat(64)},delegate:{status:\"passed\",code:\"verified_native_delegation\",proofSha256:\"f\".repeat(64)},edit:{status:\"unavailable\",code:\"scoped_lane_unavailable\"},test:{status:\"unavailable\",code:\"scoped_lane_unavailable\"}},cleanup:\"verified\",removeOwnedScratch:()=>{const s=nativeCommon.readState().dashboardCompatibilityBatches.find(x=>x.batchId===batchId);return s?.stages?.read?.status===\"passed\"&&s.cleanup===\"pending\";}};};"+
  'const editDriver=require('+JSON.stringify(require.resolve('../src/setup/managed-opencode-edit.cjs'))+');'+
  'editDriver.runDashboardProbe=async({data,reservation,candidate})=>{const grant=require('+JSON.stringify(require.resolve('../src/tasks/capability-edit-grant.cjs'))+');if(!grant.held(data,reservation)||candidate.model!=="localtrial/qwen3-instruct-4b")throw Error("Expected exact reserved test");await new Promise(r=>setTimeout(r,700));grant.release(data,reservation);return {result:"failed",reason:"No native edit receipt in the HTTP test"};};'+
  'c.checkConnections=async({runtime}={})=>({providers:[{id:"codex",name:"Codex CLI",detected:true,readiness:"ready",codexAccount:"connected",capabilityBindings:{"gpt-fixture":"d".repeat(64)},models:[{id:"gpt-fixture",name:"Fixture model",efforts:["low"]}]},{id:"opencode",name:"OpenCode CLI",readiness:"managed_v2_role_needed",capabilityBindings:{"localtrial/qwen3-instruct-4b":"d".repeat(64)},pilotModels:[{id:"localtrial/qwen3-instruct-4b"},{id:"local/coder"}]}].filter(p=>!runtime||p.id===runtime),models:[]});');
 const env={...process.env,HSO_TEST_MODE:'1',HSO_DATA_DIR:data,CODEX_HOME:path.join(dir,'codex'),HSO_CLIENT_CREDENTIAL_FILE:path.join(dir,'not-the-credential.json')};
 for(const key of ['HSO_CONFIG','HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'])delete env[key];
 const run=(args,opts={})=>spawnSync(process.execPath,[
  ...(opts.tty===false?[]:['--require',preload]),cli,...args
 ],{env:{...env,...opts.env},cwd:dir,encoding:'utf8',input:opts.input,timeout:5000});
 const init=run(['init','demo',project],{tty:false});
 assert.equal(init.status,0,init.stderr);
 const {config}=JSON.parse(init.stdout), fixture=JSON.parse(fs.readFileSync(config,'utf8'));
 const note=fixture.agents.find(x=>x.role==='notetaker');
 if(note){
  Object.assign(note,{harness:'opencode',model:'localtrial/qwen3-instruct-4b',appsEnabled:false,opencodeReviewed:true,mcpServers:{}});
  delete note.permissionProfile;
  delete note.capabilities; // Explicitly exercise the legacy read-only OpenCode fixture, not fresh Codex writer defaults.
 }
 else fixture.agents.push({role:'notetaker',instructions:'notetaker.md',effort:'medium',harness:'opencode',model:'localtrial/qwen3-instruct-4b',appsEnabled:false,opencodeReviewed:true});
 fs.writeFileSync(config,JSON.stringify(fixture));
 fs.writeFileSync(path.join(project,'probe.txt'),'read-only dashboard fixture');
 let before=fs.readFileSync(config,'utf8');
 const profiles=()=>JSON.parse(run(['client-list']).stdout);
 assert.deepEqual(profiles(),[]);
 const noninteractive=run(['dashboard','demo'],{tty:false});
 assert.equal(noninteractive.status,1);assert.match(noninteractive.stderr,/interactive terminal outside Herdr/);
 const managed=run(['dashboard','demo'],{env:{HERDR_PANE_ID:'test-pane'}});
 assert.equal(managed.status,1);assert.match(managed.stderr,/interactive terminal outside Herdr/);
 const otherProject=path.join(dir,'second checkout');
 fs.mkdirSync(otherProject);
 fs.writeFileSync(config,JSON.stringify({...fixture,projects:[...fixture.projects,{key:'other',path:otherProject}]}));
 for(const args of [['dashboard','preview']]){
  const ambiguous=run(args);
  assert.equal(ambiguous.status,1);assert.match(ambiguous.stderr,/Specify a project.*demo.*other/);
 }
 fs.writeFileSync(config,before);
 assert.deepEqual(profiles(),[]);
 assert.equal(fs.existsSync(path.join(data,'clients')),false);

 function start(args){
  return new Promise((resolve,reject)=>{
   const child=spawn(process.execPath,['--require',preload,cli,'dashboard',...args],{cwd:dir,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
   children.add(child);
   let output='';
   const timer=setTimeout(()=>{child.kill();reject(new Error('Owner dashboard did not print a private link'));},7000);
   child.once('error',err=>{clearTimeout(timer);reject(err);});
   child.once('exit',code=>{clearTimeout(timer);reject(new Error('Owner dashboard exited before startup: '+code));});
   child.stdout.setEncoding('utf8');
   child.stdout.on('data',chunk=>{
    output+=chunk;
    if(/Type OPEN|\[y\/N\]|Project \(/.test(output)){
     clearTimeout(timer);child.kill();reject(new Error('Dashboard asked for terminal input'));return;
    }
    const m=output.match(/Open privately: (http:\/\/127\.0\.0\.1:\d+)\/#k=([A-Za-z0-9_-]{22})/);
    if(m){clearTimeout(timer);resolve({child,origin:m[1],key:m[2],output});}
   });
  });
 }
 const blocked=run(['dashboard','demo'],{env:{HSO_CONFIG:config}});
 assert.equal(blocked.status,1);assert.match(blocked.stderr,/Normal dashboard needs private settings/);
 assert.deepEqual(profiles(),[]);
 const implicit=await start([]);
 assert.match(implicit.output,/All projects/);
 const implicitHeaders={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':implicit.key};
 const implicitConfig=await (await fetch(implicit.origin+'/api/config',{headers:implicitHeaders})).json();
 assert.equal(implicitConfig.historyOnly,true);assert.equal(implicitConfig.canSubmit,false);assert.equal(implicitConfig.canArchiveTasks,true);
 const implicitPost=await fetch(implicit.origin+'/api/tasks',{method:'POST',headers:{...implicitHeaders,Origin:implicit.origin,'Content-Type':'application/json'},body:JSON.stringify({goal:'Must not submit implicitly'})});
 assert.equal(implicitPost.status,403);
 await close(implicit.child);
 const first=await start(['demo']);
 assert.match(first.output,/Mode: Normal/);
 assert.doesNotMatch(first.output,/hso_client_[a-f0-9]+|credential_file|not-the-credential/);
 const bad=await fetch(first.origin+'/api/config',{headers:{'X-Herdr-Dashboard':'1','X-MultiVision-Owner':'0'.repeat(22)}});
 assert.equal(bad.status,403);
 const absent=await fetch(first.origin+'/api/config',{headers:{'X-Herdr-Dashboard':'1'}});
 assert.equal(absent.status,403);
 const headers={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':first.key};
 const onboarding=(kind,body,extra={})=>fetch(first.origin+'/api/connection-'+kind,{method:'POST',
  headers:{...headers,Origin:first.origin,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
 assert.equal((await onboarding('review',{action:'disconnect-multivision-codex'},{Origin:'https://untrusted.invalid'})).status,403);
 assert.equal((await onboarding('review',{action:'disconnect-multivision-codex'},{'X-MultiVision-Owner':'0'.repeat(22)})).status,403);
 assert.equal((await onboarding('apply',{review:'invented'})).status,409);
 assert.equal((await onboarding('review',{action:'register-local-project',key:'new',folder:'relative',command:'not permitted'})).status,400);
 assert.equal((await onboarding('review',{action:'register-local-project',key:'new',folder:'relative'})).status,409);
 const removal=await (await onboarding('review',{action:'disconnect-multivision-codex'})).json();
 assert.deepEqual(removal.steps,[{name:'hooks.json',action:'update'}]);
 assert.match(removal.review,/^[0-9a-f]{40}$/);
 assert.deepEqual(await (await onboarding('apply',{review:removal.review})).json(),{changed:true});
 assert.equal((await onboarding('apply',{review:removal.review})).status,409);
 const savedConnections=(origin,h)=>fetch(origin+'/api/ai-connections?cached=1',{headers:h}).then(r=>r.json());
 assert.deepEqual((await savedConnections(first.origin,headers)).providers,[]);
 const live=await (await fetch(first.origin+'/api/ai-connections?runtime=codex',{headers})).json();
 const modelCheck=live.providers[0].roleCompatibility.models.find(model=>model.id==='gpt-fixture');
 assert.ok(modelCheck.roles.some(role=>role.role==='ceo'&&role.status==='unsupported'));
 assert.ok(modelCheck.roles.every(role=>role.status!=='verified'));
 assert.equal(live.providers[0].assignment.models[0].id,'gpt-fixture');
 const settings=await fetch(first.origin+'/api/config',{headers});
 assert.equal(settings.status,200);
 const info=await settings.json();
 assert.equal(info.project,'demo');assert.equal(info.canSubmit,true);
 assert.deepEqual(info.opencodeReadRoles,['notetaker']);
 assert.ok(!JSON.stringify(info).includes(first.key));
 const getSettings=route=>fetch(first.origin+route,{headers});
 const setSettings=(route,body,withOrigin=true)=>fetch(first.origin+route,{method:'POST',
  headers:{...headers,...(withOrigin?{Origin:first.origin}:{}),'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal(info.canUseSettings,true);
 assert.ok(info.sampleRoles.includes('ceo'));
 const initialPrefs=await (await getSettings('/api/dashboard-preferences')).json();
 assert.equal(initialPrefs.theme,'default');
 assert.equal(initialPrefs.colorScheme,'system');
 assert.equal((await setSettings('/api/dashboard-preferences',{revision:initialPrefs.revision,colorScheme:'unknown'})).status,400);
 assert.equal(initialPrefs.ceo.label,'CEO');
 assert.equal(initialPrefs.ceo.builtIn,true);
 assert.match(initialPrefs.revision,/^[a-f0-9]{64}$/);
 const prefs={revision:initialPrefs.revision,theme:'contrast',notifications:{attention:true,failed:false,completed:true}};
 assert.equal((await setSettings('/api/dashboard-preferences',prefs,false)).status,403);
 assert.equal((await setSettings('/api/dashboard-preferences',{...prefs,theme:'custom-danger'})).status,400);
 const savedPrefsResponse=await setSettings('/api/dashboard-preferences',prefs);
 assert.equal(savedPrefsResponse.status,200,await savedPrefsResponse.clone().text());
 const savedPrefs=await savedPrefsResponse.json();
 assert.equal(savedPrefs.theme,'contrast');
 assert.equal((await setSettings('/api/dashboard-preferences',prefs)).status,409);
 assert.equal((await setSettings('/api/agent-presets',{action:'create',revision:savedPrefs.revision,label:'CEO',source:'engineer'})).status,400);
 const made=await setSettings('/api/agent-presets',{action:'create',revision:savedPrefs.revision,label:'Local preset',source:'engineer'});
 assert.equal(made.status,200,await made.clone().text());
 const createdPrefs=await made.json(),custom=createdPrefs.presets[0];
 assert.equal(custom.model,fixture.agents.find(a=>a.role==='engineer').model);
 const choice={revision:createdPrefs.revision,colorScheme:'dark'};
 const colorResponse=await setSettings('/api/dashboard-preferences',choice);
 assert.equal(colorResponse.status,200);
 const darkPrefs=await colorResponse.json();
 assert.equal(darkPrefs.colorScheme,'dark');
 assert.equal(darkPrefs.theme,'contrast');
 assert.deepEqual(darkPrefs.notifications,prefs.notifications);
 assert.deepEqual(darkPrefs.presets,createdPrefs.presets);
 assert.equal((await setSettings('/api/dashboard-preferences',choice)).status,409);
 const legacy=await (await setSettings('/api/dashboard-preferences',{...prefs,revision:darkPrefs.revision})).json();
 assert.equal(legacy.colorScheme,'dark');
 const changed=await setSettings('/api/agent-presets',{action:'edit',revision:legacy.revision,id:custom.id,label:'Renamed preset',source:''});
 assert.equal(changed.status,200,await changed.clone().text());
 const changedPrefs=await changed.json();
 assert.equal(changedPrefs.presets[0].label,'Renamed preset');
 const removed=await setSettings('/api/agent-presets',{action:'delete',revision:changedPrefs.revision,id:custom.id});
 assert.equal(removed.status,200,await removed.clone().text());
 assert.deepEqual((await removed.json()).presets,[]);
 assert.equal(fs.readFileSync(config,'utf8'),before);
 for(const name of ['doctor','preflight']){
  const response=await getSettings('/api/diagnostics?check='+name);
  assert.equal(response.status,200,await response.clone().text());
  const output=await response.json();
  assert.ok(output.rows.length>2);
  assert.ok(!JSON.stringify(output).includes(data));
 }
 assert.equal((await getSettings('/api/diagnostics?check=arbitrary')).status,400);
 assert.deepEqual(await (await getSettings('/api/workspaces')).json(),{workspaces:[]});
 const resourcePath='/api/resource-inventory';
 assert.equal((await fetch(first.origin+resourcePath,{headers:{'X-Herdr-Dashboard':'1'}})).status,403);
 assert.equal((await getSettings(resourcePath+'?scope=foreign')).status,400);
 const overlapping=await Promise.all([getSettings(resourcePath),getSettings(resourcePath)]);
 assert.ok(overlapping.every(r=>r.status===200));
 const [resourcesA,resourcesB]=await Promise.all(overlapping.map(r=>r.json()));
 assert.deepEqual(resourcesA,resourcesB);
 assert.equal(resourcesA.sessions[0].name,'fixture-1');
 assert.equal(resourcesA.sessions[0].inspection,'saved');
 assert.equal(resourcesA.partial,false);
 const nextResources=await (await getSettings(resourcePath)).json();
 assert.equal(nextResources.sessions[0].name,'fixture-2');
 assert.equal((await setSettings('/api/workspace-close',{review:'invented'})).status,409);
 assert.equal((await setSettings('/api/workspace-review',{id:'outside'})).status,409);
 assert.equal((await setSettings('/api/sample-task',{role:'engineer'})).status,400);
 const ceoToggle=(origin,h,data,{withOrigin=true}={})=>fetch(origin+'/api/ceo-broker-approvals',{method:'POST',
  headers:{...h,...(withOrigin?{Origin:origin}:{}),'Content-Type':'application/json'},body:JSON.stringify(data)});
 const getCeo=async()=> (await (await fetch(first.origin+'/api/config',{headers})).json()).ceoBrokerApprovals;
 assert.equal(info.ceoBrokerApprovals.enabled,false);
 assert.equal(info.ceoBrokerApprovals.canChange,true);
 assert.match(info.ceoBrokerApprovals.revision,/^[a-f0-9]{64}$/);
 const enable={enabled:true,revision:info.ceoBrokerApprovals.revision};
 assert.equal((await ceoToggle(first.origin,headers,enable,{withOrigin:false})).status,403);
 assert.equal((await ceoToggle(first.origin,{'X-Herdr-Dashboard':'1'},enable)).status,403);
 assert.equal((await ceoToggle(first.origin,headers,{...enable,tools:['retry_worker']})).status,400);
 const on=await ceoToggle(first.origin,headers,enable);
 assert.equal(on.status,200,await on.clone().text());
 assert.equal((await getCeo()).enabled,true);
 const snapshot=JSON.parse(fs.readFileSync(config,'utf8'));
 assert.deepEqual(snapshot,{...fixture,agents:fixture.agents.map(a=>a.role==='ceo'?{...a,ceoBrokerRoutineApprovals:true}:a)});
 assert.equal((await ceoToggle(first.origin,headers,{...enable,enabled:false})).status,409);
 const off=await ceoToggle(first.origin,headers,{enabled:false,revision:(await getCeo()).revision});
 assert.equal(off.status,200,await off.clone().text());
 assert.equal((await getCeo()).enabled,false);
 assert.deepEqual(JSON.parse(fs.readFileSync(config,'utf8')),fixture);
 const roles=await fetch(first.origin+'/api/roles',{headers});
 assert.equal(roles.status,200);
 const roleInfo=await roles.json();
 assert.equal(typeof roleInfo.canApply,'boolean');
 if(JSON.parse(before).useModelOverrides===true)assert.equal(roleInfo.canApply,true);
 assert.deepEqual(roleInfo.opencodeModelRoles,['notetaker']);
 const applyModel=(model,revision)=>fetch(first.origin+'/api/role-settings',{method:'POST',
  headers:{...headers,Origin:first.origin,'Content-Type':'application/json'},
  body:JSON.stringify({role:'notetaker',model,effort:fixture.agents.find(a=>a.role==='notetaker').effort,revision})});
 assert.equal((await applyModel('local/offline',roleInfo.revision)).status,422);
 const modelChange=await applyModel('local/coder',roleInfo.revision);
 assert.equal(modelChange.status,200,await modelChange.clone().text());
 assert.equal(JSON.parse(fs.readFileSync(config,'utf8')).agents.find(a=>a.role==='notetaker').model,'local/coder');
 assert.equal((await applyModel('localtrial/qwen3-instruct-4b',roleInfo.revision)).status,409);
 assert.equal((await applyModel('localtrial/qwen3-instruct-4b',(await modelChange.json()).revision)).status,200);
 assert.deepEqual(JSON.parse(fs.readFileSync(config,'utf8')),fixture);
 const roster=(body,includeOrigin=true)=>fetch(first.origin+'/api/agent-roster',{method:'POST',
  headers:{...headers,...(includeOrigin?{Origin:first.origin}:{}),'Content-Type':'application/json'},body:JSON.stringify(body)});
 const rev=async()=> (await (await fetch(first.origin+'/api/roles',{headers})).json()).revision;
 const roleBefore=(await (await fetch(first.origin+'/api/roles',{headers})).json()).agents.find(a=>a.role==='ceo');
 const guidance='Prefer concise reports.\nDelegate documentation to the best eligible specialist.';
 const customGuidance={action:'set-guidance',role:'ceo',revision:await rev(),guidance};
 assert.equal((await roster(customGuidance,false)).status,403);
 const savedInstructions=await roster(customGuidance);
 assert.equal(savedInstructions.status,200,await savedInstructions.clone().text());
 const roleAfter=(await (await fetch(first.origin+'/api/roles',{headers})).json()).agents.find(a=>a.role==='ceo');
 assert.equal(roleAfter.coreInstructions,roleBefore.coreInstructions);
 assert.equal(roleAfter.guidance,guidance);
 assert.equal(roleAfter.instructions,roleBefore.coreInstructions+'\n\nOwner instructions within the approved role and task scope:\n'+guidance);
 assert.equal((await roster(customGuidance)).status,409);
 assert.equal((await roster({...customGuidance,guidance:'',revision:await rev()})).status,200);
 assert.deepEqual(JSON.parse(fs.readFileSync(config,'utf8')),fixture);
 assert.equal((await roster({action:'remove',role:'ceo',revision:await rev()})).status,403);
 assert.equal((await roster({action:'add',role:'researcher',model:'gpt-fixture',revision:await rev()},false)).status,403);
 assert.equal((await roster({action:'add',role:'constructor',model:'gpt-fixture',revision:await rev()})).status,400);
 assert.equal((await roster({action:'add',role:'researcher',model:'gpt-unknown',revision:await rev()})).status,422);
 const addAgent=await roster({action:'add',role:'researcher',model:'gpt-fixture',revision:await rev(),agentOptions:{name:'Researcher',guidance:'Read approved material.',profile:'note-taker',capabilities:['read'],solo:false}});
 assert.equal(addAgent.status,200,await addAgent.clone().text());
 const added=JSON.parse(fs.readFileSync(config,'utf8')).agents.find(a=>a.role==='researcher');
 assert.deepEqual(added,{role:'researcher',harness:'codex',model:'gpt-fixture',effort:'low',instructions:'notetaker.md',appsEnabled:false,mcpServers:{},mcpSelectionOnly:true,displayName:'Researcher',guidance:'Read approved material.',directoryOnly:true,soloEnabled:false,permissionProfile:'note-taker',capability:'read',capabilities:['read']});
 assert.equal((await roster({action:'remove',role:'researcher',revision:'0'.repeat(64)})).status,409);
 assert.equal((await roster({action:'remove',role:'researcher',revision:await rev()})).status,200);
 assert.deepEqual(JSON.parse(fs.readFileSync(config,'utf8')),fixture);
 before=fs.readFileSync(config,'utf8');
 const reads=await fetch(first.origin+'/api/tasks',{headers});
 assert.equal(reads.status,200);
 assert.deepEqual((await reads.json()).summary,{started:0,in_progress:0,queued:0,needs_attention:0,completed:0,failed:0});
 const noOrigin=await fetch(first.origin+'/api/tasks',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'});
 assert.equal(noOrigin.status,403);
 const empty=await fetch(first.origin+'/api/tasks',{method:'POST',headers:{...headers,Origin:first.origin,'Content-Type':'application/json'},body:'{}'});
 assert.equal(empty.status,400);
 const post=body=>fetch(first.origin+'/api/tasks',{method:'POST',headers:{...headers,Origin:first.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
 const goal='Read the approved sample file and report then release the reader.';
 for(const opencode_read of [{role:'notetaker',path:'../probe.txt'},{role:'ceo',path:'probe.txt'},{role:'notetaker',path:'missing.txt'}])
  assert.equal((await post({goal,opencode_read})).status,400);
 assert.equal((await post({goal,opencode_read:{role:'notetaker',path:'probe.txt'},allow_file_edits:true})).status,400);
 const testPath='/api/role-tests',model='localtrial/qwen3-instruct-4b';
 assert.equal((await setSettings(testPath,{role:'notetaker',model},false)).status,403);
 assert.equal((await setSettings(testPath,{role:'notetaker',model:'local/coder'})).status,409);
 assert.equal((await setSettings(testPath,{role:'notetaker',model,path:'probe.txt'})).status,400);
 assert.equal((await setSettings(testPath,{role:'ceo',model:'local/coder'})).status,409);
 assert.deepEqual(await (await getSettings(testPath)).json(),{tests:[]});
 const liveProbe=await setSettings(testPath,{role:'notetaker',model});
 assert.equal(liveProbe.status,202,await liveProbe.clone().text());
 const {taskId:probeId}=await liveProbe.json();
 let probes;
 for(let i=0;i<20;i++){
  probes=(await (await getSettings(testPath)).json()).tests;
  if(probes[0]?.result)break;
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.equal(probes[0].taskId,probeId);
 assert.equal(probes[0].scope,'direct');
 assert.equal(probes[0].running,false);
 assert.equal(probes[0].result,'passed');
 for(const [role,workflow,result] of [['engineer','edit','passed'],['qa','test','failed']]){
  const submitted=await setSettings(testPath,{role,model});
  assert.equal(submitted.status,202,await submitted.clone().text());
  const {taskId}=await submitted.json();let savedTest;
  for(let i=0;i<20;i++){
   savedTest=(await (await getSettings(testPath)).json()).tests.find(row=>row.taskId===taskId);
   if(savedTest?.result)break;
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.deepEqual([savedTest.role,savedTest.model,savedTest.workflow,savedTest.result],[role,model,workflow,result]);
 }
 assert.equal((await (await getSettings(testPath)).json()).tests.length,3);
 assert.ok(modelCheck.roles.some(role=>role.role==='notetaker'&&role.direct===true));
 assert.equal((await setSettings(testPath,{runtime:'codex',role:'ceo',model:'gpt-fixture'})).status,409);
 const codexSubmitted=await setSettings(testPath,{runtime:'codex',role:'notetaker',model:'gpt-fixture'});
 assert.equal(codexSubmitted.status,202,await codexSubmitted.clone().text());
 const {taskId:codexId}=await codexSubmitted.json();
 let codexResult;
 for(let i=0;i<20;i++){
  codexResult=(await (await getSettings(testPath)).json()).tests.find(row=>row.taskId===codexId);
  if(codexResult?.result)break;
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 assert.deepEqual([codexResult.runtime,codexResult.role,codexResult.workflow,codexResult.result],['codex','notetaker','read','passed']);
 assert.ok((await (await getSettings(testPath)).json()).tests.some(row=>row.runtime==='opencode'&&row.taskId===probeId));
 assert.equal(fs.readFileSync(path.join(project,'probe.txt'),'utf8'),'read-only dashboard fixture');

 // A custom multi-capability roster member uses the same isolated probes;
 // selecting one check must never overwrite its other capability receipt.
 const originalRoleBytes=fs.readFileSync(config);
 try{
  const custom=JSON.parse(originalRoleBytes.toString('utf8'));
  custom.agents.push({role:'fixture-custom',harness:'codex',model:'gpt-fixture',effort:'low',instructions:'notetaker.md',capability:'read',capabilities:['read','test']});
  fs.writeFileSync(config,JSON.stringify(custom));
  const selection={runtime:'opencode',model,role:'fixture-custom'};
  assert.equal((await setSettings(testPath,selection)).status,409);
  assert.equal((await setSettings(testPath,{...selection,capability:'delegate'})).status,409);
  assert.equal((await setSettings(testPath,{...selection,capability:'unknown'})).status,400);
  for(const [capability,result] of [['read','passed'],['test','failed']]){
   const accepted=await setSettings(testPath,{...selection,capability});
   assert.equal(accepted.status,202,await accepted.clone().text());
   const {taskId}=await accepted.json();let saved;
   for(let i=0;i<20;i++){
    saved=(await (await getSettings(testPath)).json()).tests.find(row=>row.taskId===taskId);
    if(saved?.result)break;
    await new Promise(resolve=>setTimeout(resolve,50));
   }
   assert.deepEqual([saved.workflow,saved.result],[capability,result]);
  }
  const records=(await (await getSettings(testPath)).json()).tests.filter(row=>row.role==='fixture-custom');
  assert.deepEqual(records.map(row=>row.workflow).sort(),['read','test']);
 }finally{fs.writeFileSync(config,originalRoleBytes);}
 const capabilityPath='/api/capability-tests',checkBody={runtime:'codex',model:'gpt-fixture',capability:'read',executionPath:'direct',runtimeFingerprint:'d'.repeat(64)};
 assert.deepEqual(await (await getSettings(capabilityPath)).json(),{tests:[]});
 assert.equal((await setSettings(capabilityPath,checkBody,false)).status,403);
 assert.equal((await setSettings(capabilityPath,{...checkBody,executionPath:'managed-worker'})).status,409);
 assert.equal((await setSettings(capabilityPath,{...checkBody,model:'gpt-missing'})).status,409);
 assert.equal((await setSettings(capabilityPath,{...checkBody,runtimeFingerprint:'c'.repeat(64)})).status,409);
 const capabilitySubmit=await setSettings(capabilityPath,checkBody);
 assert.equal(capabilitySubmit.status,202,await capabilitySubmit.clone().text());
 const {taskId:capabilityId}=await capabilitySubmit.json();let capabilityResult;
 for(let i=0;i<30;i++){
  capabilityResult=(await (await getSettings(capabilityPath)).json()).tests.find(row=>row.latest.taskId===capabilityId);
  if(capabilityResult?.latest.result)break;
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 assert.equal(capabilityResult.latest.result,'passed');assert.equal(capabilityResult.lastPass.taskId,capabilityId);
 assert.equal(capabilityResult.executionPath,'direct');
 fs.writeFileSync(path.join(data,'managed-test-ready'),'fixture only');
 for(const [capability,executionPath] of [['read','managed-worker'],['delegate','managed-coordinator']]){
  const response=await setSettings(capabilityPath,{...checkBody,capability,executionPath});
  assert.equal(response.status,202,await response.clone().text());
  const {taskId}=await response.json();
  let result;
  for(let i=0;i<30;i++){result=(await (await getSettings(capabilityPath)).json()).tests.find(r=>r.latest.taskId===taskId);if(result?.latest.result)break;await new Promise(r=>setTimeout(r,50));}
  assert.equal(result.latest.result,'passed');assert.equal(result.capability,capability);assert.equal(result.executionPath,executionPath);
 }

 const ownedPath='/api/capability-test-workspace';
 const editBody={runtime:'opencode',model:'localtrial/qwen3-instruct-4b',capability:'edit',executionPath:'managed-worker',runtimeFingerprint:'d'.repeat(64)};
 const inventory=await (await getSettings('/api/ai-connections?runtime=opencode')).json();
 const editRow=inventory.providers[0].capabilityCompatibility.models.find(m=>m.id===editBody.model).checks.find(x=>x.capability==='edit'&&x.executionPath==='managed-worker');
 assert.equal(editRow.runnable,true);
 assert.equal((await setSettings(capabilityPath,editBody,false)).status,403);
 assert.equal((await setSettings(capabilityPath,editBody)).status,409); // no approved workspace
 const workspaceReview=await (await setSettings(ownedPath,{action:'review-create'})).json();
 const appliedFixture=await setSettings(ownedPath,{action:'apply',reviewId:workspaceReview.review.id});
 assert.equal(appliedFixture.status,200,await appliedFixture.clone().text());
 const fixtureRevision=(await appliedFixture.json()).managedEditReview.revision;
 const managedInput={...editBody,workspaceRevision:fixtureRevision};
 assert.equal((await setSettings(capabilityPath,{...managedInput,workspaceRevision:'0'.repeat(64)})).status,409);
 assert.equal((await setSettings(capabilityPath,{...editBody,runtimeFingerprint:'b'.repeat(64)})).status,409);
 assert.equal((await setSettings(capabilityPath,{...editBody,path:project})).status,400);
 const managedEditResponse=await setSettings(capabilityPath,managedInput);
 assert.equal(managedEditResponse.status,202,await managedEditResponse.clone().text());
 const managedEditId=(await managedEditResponse.json()).taskId;
 assert.equal((await setSettings(capabilityPath,managedInput)).status,409);
 assert.equal((await setSettings(ownedPath,{action:'open-managed-test-terminal',runId:managedEditId},false)).status,403);
 assert.equal((await setSettings(ownedPath,{action:'open-managed-test-terminal',runId:managedEditId,path:project})).status,400);
 assert.equal((await setSettings(ownedPath,{action:'open-managed-test-terminal',runId:'9876543210'})).status,409);
 let managedResult;
 for(let i=0;i<40;i++){
  managedResult=(await (await getSettings(capabilityPath)).json()).tests.find(r=>r.latest.taskId===managedEditId);
  if(managedResult?.latest.result)break;await new Promise(r=>setTimeout(r,50));
 }
 assert.equal(managedResult.latest.result,'failed');
 assert.equal(managedResult.lastPass,null);
 assert.equal(fs.readFileSync(path.join(workspaceReview.review.path,'probe.txt'),'utf8'),'Feature status: draft\n');
 const batchPath='/api/capability-batches',batchBody={action:'review',runtime:'codex',model:'gpt-fixture',fingerprint:'d'.repeat(64),workspaceRevision:fixtureRevision};
 assert.equal((await setSettings(batchPath,batchBody,false)).status,403);
 assert.equal((await setSettings(batchPath,{...batchBody,path:project})).status,400);
 assert.equal((await setSettings(batchPath,{...batchBody,workspaceRevision:'a'.repeat(64)})).status,409);
 assert.equal((await setSettings(batchPath,{...batchBody,fingerprint:'a'.repeat(64)})).status,409);
 const batchPreviewResponse=await setSettings(batchPath,batchBody);
 assert.equal(batchPreviewResponse.status,200,await batchPreviewResponse.clone().text());
 const batchPreview=(await batchPreviewResponse.json()).review;
 assert.deepEqual(batchPreview.team.map(x=>x.model),Array(4).fill('gpt-fixture'));
 assert.equal(batchPreview.approval,'Routine (temporary team only)');
 assert.deepEqual((await (await getSettings(batchPath)).json()).batches,[]);
 const batchResponse=await setSettings(batchPath,{action:'run',reviewId:batchPreview.id});
 assert.equal(batchResponse.status,202,await batchResponse.clone().text());
 const {batchId}=await batchResponse.json();
 assert.equal((await setSettings(batchPath,{action:'run',reviewId:batchPreview.id})).status,409);
 let batchResult;
 for(let i=0;i<45;i++){
  batchResult=(await (await getSettings(batchPath)).json()).batches.find(x=>x.batchId===batchId);
  if(batchResult?.cleanup==='verified')break;
  await new Promise(r=>setTimeout(r,50));
 }
 assert.equal(batchResult.cleanup,'verified');
 assert.deepEqual(Object.fromEntries(Object.entries(batchResult.stages).map(([k,v])=>[k,v.status])),
  {read:'passed',edit:'unavailable',test:'unavailable',delegate:'passed'});
 assert.doesNotMatch(JSON.stringify(batchResult),/ownerId|workspacePath|fixtureRevision/);
 assert.equal(fs.readFileSync(config,'utf8'),before);
 const plansPath='/api/agent-teams',plans=await (await getSettings(plansPath)).json();
 assert.equal(plans.routing,'planning-only');
 const notePlan={action:'save-agent',revision:plans.revision,id:null,name:'Fixture note',instructions:'Read synthetic text.',
  runtime:'codex',model:'gpt-fixture',requiredCapabilities:['read'],legacyRole:null};
 assert.equal((await setSettings(plansPath,notePlan,false)).status,403);
 const savedPlans=await setSettings(plansPath,notePlan);
 assert.equal(savedPlans.status,200,await savedPlans.clone().text());
 const plan=(await savedPlans.json()).agents[0];
 assert.equal(plan.name,'Fixture note');
 assert.deepEqual(plan.checks[0].runtimeDiagnostics,{direct:{lastPass:true,latest:'passed'},managed:{lastPass:true,latest:'passed'}});
 assert.deepEqual(plan.checks[0].direct,{lastPass:false,latest:null});
 assert.deepEqual(plan.checks[0].managed,{lastPass:false,latest:null});
 assert.equal(plan.eligible,false,'runtime fixture receipts never certify the actual agent profile');
 assert.equal(fs.readFileSync(config,'utf8'),before);
 const pilot=await post({goal,opencode_read:{role:'notetaker',path:'probe.txt'}});
 assert.equal(pilot.status,202,await pilot.clone().text());
 const {task_id}=await pilot.json(), saved=JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8'));
 const tsk=Object.values(saved.sessions).flatMap(s=>s.tasks).find(x=>x.id===task_id);
 assert.deepEqual(tsk.taskScope.opencode_read,{role:'notetaker',path:'probe.txt',version:'2.5.0'});
 assert.equal(tsk.allowFileEdits,false);
 assert.equal(fs.readFileSync(config,'utf8'),before);
 assert.equal((await ceoToggle(first.origin,headers,{enabled:true,revision:(await getCeo()).revision})).status,409);
 const archivePath=id=>'/api/tasks/'+id+'/archive';
 const workflowPost=(route,body)=>fetch(first.origin+route,{method:'POST',headers:{...headers,Origin:first.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await workflowPost(archivePath(task_id),{archived:true})).status,409);
 assert.equal((await workflowPost(archivePath(task_id),{archived:true,path:'elsewhere'})).status,400);
 assert.equal((await workflowPost(archivePath('0000000000'),{archived:true})).status,404);
 assert.equal((await workflowPost('/api/open-herdr',{command:'other'})).status,400);
 assert.equal((await workflowPost('/api/open-herdr',{})).status,202);
 assert.equal((await fetch(first.origin+'/api/open-herdr',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'})).status,403);
 const stateFile=path.join(data,'state.json'), session=Object.values(saved.sessions).find(s=>s.tasks?.some(task=>task.id===task_id));
 const failedId='bac010005e', failed={...tsk,id:failedId,state:'failed',goal:'Fixture goal survives dashboard reload',error:'Fixture failure'};
 tsk.state='awaiting_report';tsk.startedAt=tsk.createdAt;tsk.ceoStatus='blocked';tsk.delegations={engineer:'blocked',qa:'working'};
 failed.startedAt=failed.createdAt;
 failed.ceoStatus='blocked';failed.delegations={qa:'blocked'};
 const oneOffId='a0ff001234',foreignId='f0e19a1234';
 const oneOff={...failed,id:oneOffId,projectKey:'folder-'+oneOffId,oneTimeFolder:true,folderLabel:'Current folder: sample test (one-off)',goal:'Build a simple website.'};
 session.tasks.push(failed,{...failed,id:'badf0a0100',projectKey:'other'},oneOff,{...oneOff,id:foreignId,ownerId:'different-local-owner'});
 fs.writeFileSync(stateFile,JSON.stringify(saved));
 assert.equal((await workflowPost(archivePath('badf0a0100'),{archived:true})).status,404);
 const beforeArchive=JSON.parse(fs.readFileSync(stateFile,'utf8')).sessions[session.id].tasks.find(task=>task.id===failedId);
 assert.equal((await workflowPost(archivePath(failedId),{archived:true})).status,200);
 assert.equal((await workflowPost(archivePath(failedId),{archived:true})).status,200);
 const recent=await (await fetch(first.origin+'/api/tasks',{headers})).json();
 assert.deepEqual(recent.summary,{started:3,in_progress:0,queued:0,needs_attention:1,completed:0,failed:2});
 assert.deepEqual(new Set(recent.tasks.map(task=>task.task_id)),new Set([task_id,'badf0a0100',oneOffId]));
 const listed=recent.tasks.find(task=>task.task_id===oneOffId);
 assert.equal(listed.project_label,'sample test');
 assert.equal(listed.one_off,true);
 assert.equal(listed.goal_preview,'Build a simple website.');
 const readOnly=await (await fetch(first.origin+'/api/tasks/'+oneOffId+'?live=1',{headers})).json();
 assert.equal(readOnly.dashboard.goal,oneOff.goal);
 assert.equal(readOnly.dashboard.working_directory,oneOff.checkoutIdentity?.path||oneOff.worktreePath||oneOff.projectIdentity.path);
 assert.equal(Object.hasOwn(listed,'working_directory'),false);
 assert.equal(readOnly.dashboard.in_project,false);
 assert.equal(readOnly.dashboard.can_archive,true);
 assert.equal(readOnly.monitoring.live,undefined);
 const savedOneOff=await fetch(first.origin+'/api/tasks/'+oneOffId+'/report',{headers});
 assert.equal(savedOneOff.status,200);
 assert.equal((await savedOneOff.json()).task_id,oneOffId);
 assert.equal((await fetch(first.origin+'/api/tasks/'+foreignId,{headers})).status,404);
 assert.equal((await workflowPost(archivePath(oneOffId),{archived:true})).status,404);
 // Only the owner-reviewed route (not the project-scoped archive API) can
 // remove records from all-project history.
 const mgmtReview='/api/owner-management-review',mgmtApply='/api/owner-management-apply';
 assert.equal((await workflowPost(mgmtApply,{review:'unverified'})).status,409);
 assert.equal((await workflowPost(mgmtReview,{kind:'tasks',ids:[foreignId]})).status,409);
 const beforeReviewed=fs.readFileSync(stateFile,'utf8');
 const reviewResult=await workflowPost(mgmtReview,{kind:'tasks',ids:[oneOffId]});
 assert.equal(reviewResult.status,200,await reviewResult.clone().text());
 const reviewed=await reviewResult.json();
 assert.deepEqual(reviewed.eligible.map(t=>t.id),[oneOffId]);
 assert.equal(fs.readFileSync(stateFile,'utf8'),beforeReviewed);
 assert.deepEqual(await (await workflowPost(mgmtApply,{review:reviewed.review})).json(),{archived:1});
 assert.equal((await workflowPost(mgmtApply,{review:reviewed.review})).status,409);
 const restoreReview=await (await workflowPost(mgmtReview,{kind:'restore',id:oneOffId})).json();
 assert.deepEqual(await (await workflowPost(mgmtApply,{review:restoreReview.review})).json(),{task_id:oneOffId,archived:false});
 const html=await (await fetch(first.origin)).text();
 for(const file of ['inventory.js','product.css','favicon.svg']){
  assert.ok(html.includes('/'+file));
  const asset=await fetch(first.origin+'/'+file);
  assert.equal(asset.status,200);
  assert.equal(await asset.text(),fs.readFileSync(path.join(__dirname,'../dashboard',file),'utf8'));
 }
 assert.doesNotMatch(html,/<h[1-6]\b[^>]*>\s*Current project\s*<\/h[1-6]>/i);
 assert.match(html,/<button id="dashboard-open-herdr"[^>]* disabled aria-describedby="dashboard-herdr-feedback">/);
 assert.match(html,/<h2 id="task-overview-title">Task status<\/h2>/);
 const attention={kind:'terminal_input',roles:['ceo','engineer']};
 assert.deepEqual(recent.tasks.find(t=>t.task_id===task_id).attention,attention);
 const waitingTask=await (await fetch(first.origin+'/api/tasks/'+task_id,{headers})).json();
 assert.deepEqual(waitingTask.dashboard.attention,attention);
 const archived=await (await fetch(first.origin+'/api/tasks?archived=1',{headers})).json();
 assert.equal(archived.tasks[0].task_id,failedId);
 assert.equal(archived.tasks[0].archived,true);
 assert.equal(archived.tasks[0].attention,null);
 assert.deepEqual(archived.summary,recent.summary);
 const taskView=await (await fetch(first.origin+'/api/tasks/'+failedId,{headers})).json();
 assert.equal(taskView.dashboard.goal,failed.goal);assert.equal(taskView.dashboard.archived,true);
 const storedFailure=JSON.parse(fs.readFileSync(stateFile,'utf8')).sessions[session.id].tasks.find(task=>task.id===failedId);
 const {dashboardArchivedAt,...storedOriginal}=storedFailure;
 assert.ok(dashboardArchivedAt);assert.deepEqual(storedOriginal,beforeArchive);
 const enrolled=profiles();
 assert.equal(enrolled.length,1);assert.equal(enrolled[0].project_key,'demo');assert.equal(enrolled[0].access,'edit');
 await close(first.child);
 const second=await start(['demo']);
 assert.notEqual(second.key,first.key);assert.deepEqual(profiles(),enrolled);
 const persisted=await fetch(second.origin+'/api/dashboard-preferences',{headers:{'X-Herdr-Dashboard':'1','X-MultiVision-Owner':second.key}});
 assert.equal((await persisted.json()).colorScheme,'dark');
 const restarted=await savedConnections(second.origin,{'X-Herdr-Dashboard':'1','X-MultiVision-Owner':second.key});
 assert.equal(restarted.source,'cache');assert.equal(restarted.providers.length,2);
 const stored=restarted.providers.find(p=>p.id==='codex');
 assert.equal(stored.id,'codex');assert.equal(stored.cached,true);assert.equal(stored.models[0].id,'gpt-fixture');
 assert.deepEqual(stored.assignment,{roles:[],models:[],canCreateAgent:false});
 const reopenedHeaders={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':second.key};
 const stillArchived=await (await fetch(second.origin+'/api/tasks?archived=1',{headers:reopenedHeaders})).json();
 assert.deepEqual(stillArchived.tasks.map(task=>task.task_id),[failedId]);
 const restored=await fetch(second.origin+archivePath(failedId),{method:'POST',
  headers:{...reopenedHeaders,Origin:second.origin,'Content-Type':'application/json'},body:'{"archived":false}'});
 assert.equal(restored.status,200);
 const sampleBaseline=fs.readFileSync(stateFile,'utf8');
 const sampleState=JSON.parse(sampleBaseline);
 const sampleSession=sampleState.sessions[session.id];
 sampleSession.tasks.find(t=>t.id===task_id).state='reported';
 fs.writeFileSync(stateFile,JSON.stringify(sampleState));
 const acceptedSample=await fetch(second.origin+'/api/sample-task',{method:'POST',
  headers:{...reopenedHeaders,Origin:second.origin,'Content-Type':'application/json'},body:'{"role":"ceo"}'});
 assert.equal(acceptedSample.status,202,await acceptedSample.clone().text());
 const sampleId=(await acceptedSample.json()).task_id;
 const sampleTask=Object.values(JSON.parse(fs.readFileSync(stateFile,'utf8')).sessions).flatMap(s=>s.tasks||[]).find(t=>t.id===sampleId);
 assert.equal(sampleTask.allowFileEdits,false);
 assert.equal(sampleTask.taskScope.implementation,false);
 assert.equal(sampleTask.taskScope.testing,false);
 assert.ok(sampleTask.taskScope.excluded_roles.includes('engineer'));
 assert.equal(fs.readFileSync(path.join(project,'probe.txt'),'utf8'),'read-only dashboard fixture');
 fs.writeFileSync(stateFile,sampleBaseline); // Restore only this isolated test fixture.
 const old=await fetch(second.origin+'/api/config',{headers});
 assert.equal(old.status,403);
 await close(second.child);
 const preview=await start(['preview']);
 assert.match(preview.output,/Mode: Preview/);
 const ph={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':preview.key};
 const previewConfig=await (await fetch(preview.origin+'/api/config',{headers:ph})).json();
 assert.equal(previewConfig.canSubmit,false);
 assert.equal(previewConfig.canRunRoleTests,false);
 assert.equal((await fetch(preview.origin+'/api/role-tests',{headers:ph})).status,403);
 assert.equal((await fetch(preview.origin+'/api/capability-tests',{headers:ph})).status,403);
 assert.equal((await fetch(preview.origin+'/api/capability-batches',{headers:ph})).status,403);
 assert.equal((await fetch(preview.origin+'/api/agent-teams',{headers:ph})).status,403);
 assert.equal(previewConfig.canOpenHerdr,false);
 assert.equal((await fetch(preview.origin+'/api/resource-inventory',{headers:ph})).status,403);
 assert.equal(previewConfig.canUseSettings,false);
 assert.equal((await fetch(preview.origin+'/api/dashboard-preferences',{headers:ph})).status,403);
 assert.equal((await fetch(preview.origin+'/api/dashboard-local-preferences',{headers:ph})).status,403);
 assert.equal((await fetch(preview.origin+'/api/dashboard-local-preferences',{method:'POST',headers:{...ph,Origin:preview.origin,'Content-Type':'application/json'},body:'{}'})).status,403);
 assert.equal(previewConfig.herdrTabUnavailable,'owner_dashboard_required');
 const previewHistory=await (await fetch(preview.origin+'/api/tasks',{headers:ph})).json();
 assert.ok(!previewHistory.tasks.some(t=>t.task_id===oneOffId));
 assert.deepEqual(previewHistory.summary,{started:2,in_progress:0,queued:0,needs_attention:1,completed:0,failed:1});
 assert.deepEqual(previewConfig.opencodeReadRoles,[]);
 assert.equal((await (await fetch(preview.origin+'/api/roles',{headers:ph})).json()).canApply,false);
 for(const endpoint of ['/api/tasks','/api/role-settings','/api/ceo-broker-approvals',archivePath(failedId),'/api/open-herdr']){
  const response=await fetch(preview.origin+endpoint,{method:'POST',headers:{...ph,Origin:preview.origin,'Content-Type':'application/json'},body:'{}'});
  assert.equal(response.status,403,endpoint);
 }
 assert.deepEqual(profiles().map(p=>p.access).sort(),['edit','read']);
 await close(preview.child);
 const readProfiles=profiles();
 const reopened=await start(['preview','demo']);
 assert.notEqual(reopened.key,preview.key);
 assert.deepEqual(profiles(),readProfiles);
 await close(reopened.child);
 fs.writeFileSync(config,JSON.stringify({...fixture,projects:[...fixture.projects,{key:'other',path:otherProject}]}));
 const overview=await start([]);
 assert.match(overview.output,/All projects/);
 const gh={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':overview.key};
 const globalInfo=await (await fetch(overview.origin+'/api/config',{headers:gh})).json();
 assert.equal(globalInfo.historyOnly,true);
 assert.equal(globalInfo.canSubmit,false);
 assert.equal(globalInfo.canRunRoleTests,true);
 assert.equal((await (await fetch(overview.origin+'/api/roles',{headers:gh})).json()).canApply,true);
 const gPost=(route,body)=>fetch(overview.origin+route,{method:'POST',headers:{...gh,Origin:overview.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal(globalInfo.canOpenHerdr,process.platform==='win32');
 assert.equal((await gPost('/api/open-herdr',{command:'other'})).status,400);
 const opened=await gPost('/api/open-herdr',{});
 assert.equal(opened.status,202); assert.equal((await opened.json()).action,'opening');
 assert.equal((await gPost('/api/tasks',{goal})).status,403);
 const overviewConnections=await (await fetch(overview.origin+'/api/ai-connections?runtime=opencode',{headers:gh})).json();
 const ceoRow=overviewConnections.providers[0].roleCompatibility.models.find(m=>m.id===model).roles.find(r=>r.role==='ceo');
 assert.equal(ceoRow.direct,true);assert.equal(ceoRow.workflow,'delegate');
 const ceoSubmitted=await gPost('/api/role-tests',{runtime:'opencode',role:'ceo',model});
 assert.equal(ceoSubmitted.status,202,await ceoSubmitted.clone().text());
 const {taskId:ceoId}=await ceoSubmitted.json();let verified;
 for(let i=0;i<20;i++){
  verified=(await (await fetch(overview.origin+'/api/role-tests',{headers:gh})).json()).tests.find(x=>x.taskId===ceoId);
  if(verified?.result)break;
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 assert.deepEqual([verified.scope,verified.workflow,verified.result],['direct','delegate','passed']);
 assert.equal((await gPost('/api/role-tests',{runtime:'opencode',role:'ceo',model,project:'other'})).status,400);
 assert.equal((await gPost(archivePath(task_id),{archived:true})).status,403);
 const view=await (await fetch(overview.origin+'/api/tasks',{headers:gh})).json();
 assert.ok(view.tasks.some(t=>t.task_id===oneOffId));
 assert.ok(view.tasks.some(t=>t.task_id===task_id));
 assert.deepEqual(view.summary,{...recent.summary,started:recent.summary.started+1,failed:recent.summary.failed+1});
 const expanded=JSON.parse(fs.readFileSync(stateFile,'utf8'));
 const tasks=expanded.sessions[session.id].tasks;
 const runtimeFixture={...tsk,createdAt:'2020-01-01T00:00:00.000Z',ceoStatus:null,delegations:{}};
 for(let i=0;i<103;i++)tasks.push({...runtimeFixture,id:(i+0x111000).toString(16).padStart(10,'0'),state:'queued',startedAt:null});
 tasks.push({...runtimeFixture,id:'a1ff101000',state:'running'},{...runtimeFixture,id:'a1ff101001',state:'awaiting_owner_approval',startedAt:null},{...runtimeFixture,id:'a1ff101002',state:'reported',dashboardArchivedAt:runtimeFixture.createdAt});
 fs.writeFileSync(stateFile,JSON.stringify(expanded));
 const more=await (await fetch(overview.origin+'/api/tasks',{headers:gh})).json();
 assert.equal(more.tasks.length,100);
 assert.deepEqual(more.summary,{started:5,in_progress:1,queued:103,needs_attention:2,completed:0,failed:3});
 await close(overview.child);
});

// Git worktree and Windows credential fixtures share runner resources in the full suite.
test('normal dashboard checks an existing worktree and provisions a new one only after current owner approval', {timeout:process.env.MV_AGENT_BROWSER?60000:45000,skip:process.platform!=='win32'}, async t=>{
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv engineer dashboard ')));
 const project=path.join(dir,'project'), worktree=path.join(dir,'engineer checkout'), data=path.join(dir,'state');
 require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);
 let child;
 t.after(async()=>{
  if(child&&child.exitCode===null&&child.signalCode===null)await new Promise(resolve=>{child.once('exit',resolve);child.kill();});
  fs.rmSync(dir,{recursive:true,force:true});
 });
 fs.mkdirSync(project);
 function git(...args){
  const r=spawnSync('git',['-C',project,...args],{encoding:'utf8',cwd:dir,windowsHide:true,timeout:6000,
   env:Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))});
  assert.equal(r.status,0,r.stderr);
  return r.stdout.trim();
 }
 const sample='export const value = 1;\n';
 fs.writeFileSync(path.join(project,'.gitignore'),'/.multivision-artifacts/\n');
 fs.writeFileSync(path.join(project,'example.js'),sample);
 fs.writeFileSync(path.join(project,'helper.js'),sample);
 git('init','-qb','baseline');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
  '-c','commit.gpgSign=false','-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),'commit','-qm','temporary test baseline');
 const baseline=git('rev-parse','HEAD');
 git('worktree','add','-qb','engineer','--',worktree,baseline);
 const cli=require.resolve('../src/cli.cjs');
 const env={...process.env,HSO_TEST_MODE:'1',HSO_DATA_DIR:data,CODEX_HOME:path.join(dir,'codex'),HERDR_SOCKET_PATH:path.join(dir,'fixture.sock')};
 for(const key of ['HSO_CONFIG','HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'])delete env[key];
 const openCodeConfig=path.join(dir,'opencode.jsonc');
 fs.writeFileSync(openCodeConfig,'{"mcp":{"servers":{"fixture-open":{"type":"remote","headers":{"key":"fixture-secret"}}, "fixture-off":{"type":"local","disabled":true}}}}');
 env.OPENCODE_CONFIG=openCodeConfig;
 const init=spawnSync(process.execPath,[cli,'init','demo',project],{env,cwd:dir,encoding:'utf8',timeout:5000});
 assert.equal(init.status,0,init.stderr);
 const {config}=JSON.parse(init.stdout), cfg=JSON.parse(fs.readFileSync(config,'utf8'));
 assert.equal(cfg.agents.find(a=>a.role==='engineer').harness||'codex','codex');
 const preload=path.join(dir,'synthetic terminal.cjs');
 fs.writeFileSync(preload,'Object.defineProperty(process.stdin,"isTTY",{value:true});Object.defineProperty(process.stdout,"isTTY",{value:true});'+
  'const c=require('+JSON.stringify(require.resolve('../dashboard/connections/ai-connections.cjs'))+');'+
  'require('+JSON.stringify(require.resolve('../src/runtimes/codex-cli.cjs'))+').listMcpServers=async()=>[{name:"fixture-codex",enabled:true}];'+
  'c.checkConnections=async({runtime}={})=>({providers:[{id:"codex",name:"Codex CLI",detected:true,readiness:"ready",models:[{id:"gpt-fixture",name:"Fixture model",efforts:["low"]}]},{id:"opencode",name:"OpenCode CLI",detected:true,readiness:"managed_v2_edit_ready",models:[{id:"local/coder",name:"Local coder"},{id:"local/standalone",name:"Standalone only"}],pilotModels:[{id:"local/coder",name:"Local coder"}]}].filter(p=>!runtime||p.id===runtime),models:[]});');
 child=spawn(process.execPath,['--require',preload,cli,'dashboard','demo'],{cwd:dir,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
 const [origin,key]=await new Promise((resolve,reject)=>{
  let out='';const timer=setTimeout(()=>reject(new Error('Dashboard did not start')),5000);
  child.once('exit',code=>{clearTimeout(timer);reject(new Error('Dashboard exited '+code));});
  child.stdout.on('data',chunk=>{
   out+=chunk;const m=out.match(/Open privately: (http:\/\/127\.0\.0\.1:\d+)\/#k=([A-Za-z0-9_-]{22})/);
   if(m){clearTimeout(timer);resolve(m.slice(1));}
  });
 });
 const headers={'X-Herdr-Dashboard':'1','X-MultiVision-Owner':key,Origin:origin,'Content-Type':'application/json'};
 const post=(route,body)=>fetch(origin+route,{method:'POST',headers,body:JSON.stringify(body)});
 const body={goal:'Change the value in example.js from one to two.',file:'example.js',baseline,worktree};
 let status=await (await fetch(origin+'/api/config',{headers})).json();
 assert.equal(status.canReviewOpenCodeEdit,false);
 const getRoles=async()=>await (await fetch(origin+'/api/roles',{headers})).json();
 const inventory=async runtime=>await (await fetch(origin+'/api/mcp-servers?runtime='+runtime,{headers})).json();
 assert.deepEqual(await inventory('codex'),{runtime:'codex',servers:[{name:'fixture-codex',enabled:true}],readOnly:false});
 assert.deepEqual(await inventory('opencode'),{runtime:'opencode',servers:[{name:'fixture-off',enabled:false},{name:'fixture-open',enabled:true}],readOnly:true});
 assert.equal((await fetch(origin+'/api/mcp-servers?runtime=unknown',{headers})).status,400);
 const initial=(await getRoles()).revision;
 for(const [role,model,expected] of [['qa','local/coder',409],['engineer','local/offline',422]]){
  assert.equal((await post('/api/agent-roster',{action:'use-local',role,model,revision:initial})).status,expected);
 }
 const choose=await post('/api/agent-roster',{action:'use-local',role:'engineer',model:'local/coder',revision:initial});
 assert.equal(choose.status,200,await choose.clone().text());
 let now=JSON.parse(fs.readFileSync(config,'utf8'));
 assert.deepEqual(now.agents.filter(a=>a.role!=='engineer'),cfg.agents.filter(a=>a.role!=='engineer'));
 assert.equal(now.agents.find(a=>a.role==='engineer').model,'local/coder');
 assert.equal((await getRoles()).canRestoreCodexEngineer,true);
 const restore=await post('/api/agent-roster',{action:'use-codex',role:'engineer',model:'gpt-fixture',revision:(await getRoles()).revision});
 assert.equal(restore.status,200,await restore.clone().text());
 assert.deepEqual(JSON.parse(fs.readFileSync(config,'utf8')).agents.find(a=>a.role==='engineer').mcpServers,cfg.agents.find(a=>a.role==='engineer').mcpServers);
 if(process.env.MV_AGENT_BROWSER){
  const accepted=await post('/api/tasks',{goal:'Fixture message for the Task Workflow layout.'});
  assert.equal(accepted.status,202,await accepted.clone().text());
  const {task_id}=await accepted.json(), stateFile=path.join(data,'state.json'), state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  const record=Object.values(state.sessions).flatMap(session=>session.tasks||[]).find(task=>task.id===task_id);
  record.state='failed';record.error='Fixture illustrates a task failure.';record.settledAt=new Date().toISOString();
  fs.writeFileSync(stateFile,JSON.stringify(state));
  await require('./fixtures/agent-management-browser.cjs').exercise({executable:process.env.MV_AGENT_BROWSER,origin,key,dir,
   captureDir:process.env.MV_AGENT_CAPTURE_DIR,taskId:task_id,editFixture:{worktree,baseline},setFixtureWaiting:waiting=>{
    const snapshot=JSON.parse(fs.readFileSync(stateFile,'utf8'));
    const current=Object.values(snapshot.sessions).flatMap(session=>session.tasks||[]).find(task=>task.id===task_id);
    current.state=waiting?'awaiting_report':'failed';current.ceoStatus=waiting?'blocked':null;
    fs.writeFileSync(stateFile,JSON.stringify(snapshot));
   }});
 }else{
  const chooseAgain=await post('/api/agent-roster',{action:'use-local',role:'engineer',model:'local/coder',revision:(await getRoles()).revision});
  assert.equal(chooseAgain.status,200,await chooseAgain.clone().text());
 }
 status=await (await fetch(origin+'/api/config',{headers})).json();
 assert.equal(status.canReviewOpenCodeEdit,true);
 assert.deepEqual(status.roles.find(a=>a.role==='engineer'),{role:'engineer',harness:'opencode',model:'local/coder'});
 const review=()=>post('/api/engineer-edit-review',body);
 assert.equal((await post('/api/tasks',{goal:body.goal,allow_file_edits:true})).status,400);
 assert.equal((await post('/api/engineer-edit-review',{...body,worktree:project})).status,409);
 const first=await review();assert.equal(first.status,200,await first.clone().text());
 const token=(await first.json()).review;
 const fixture=path.join(worktree,'example.js'),original=fs.readFileSync(fixture);
 fs.writeFileSync(fixture,'dirty after owner review');
 assert.equal((await post('/api/tasks',{edit_review:token})).status,409);
 fs.writeFileSync(fixture,original);
 assert.equal((await post('/api/tasks',{edit_review:token})).status,409);
 const {file,...many}=body;
 assert.equal((await post('/api/engineer-edit-review',{...many,files:[file,'EXAMPLE.JS']})).status,400);
 assert.equal((await post('/api/engineer-edit-review',{...many,files:[file,'missing.js']})).status,409);
 const getOptions=()=>fetch(origin+'/api/engineer-edit-options',{headers});
 assert.equal((await fetch(origin+'/api/engineer-edit-options',{headers:{...headers,'X-MultiVision-Owner':'invalid'}})).status,403);
 const pre=await getOptions();assert.equal(pre.status,200,await pre.clone().text());
 const prepared=await pre.json();
 assert.deepEqual(prepared.files,['example.js','helper.js']);
 let plan={goal:'Change example.js and helper.js.',plan:prepared.plan,files:['helper.js',file]};
 assert.equal((await post('/api/engineer-edit-review',{...plan,files:[file,'untracked.js']})).status,409);
 assert.equal((await post('/api/engineer-edit-review',{...plan,plan:'unknown'})).status,409);
 const oldReview=await post('/api/engineer-edit-review',plan);
 assert.equal(oldReview.status,200,await oldReview.clone().text());
 const stale=await oldReview.json();
 assert.equal(fs.existsSync(stale.worktree),false);
 assert.equal(git('branch','--list',stale.newBranch),'');
 fs.writeFileSync(path.join(project,'.gitignore'),'# No MultiVision artifact ignore needed for this automatic checkout.\n');
 git('add','--','.gitignore');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
  '-c','commit.gpgSign=false','-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),'commit','-qm','new project baseline');
 const latest=git('rev-parse','HEAD');
 assert.notEqual(latest,baseline);
 assert.equal((await post('/api/tasks',{edit_review:stale.review})).status,409,'stale approval cannot create a new checkout');
 assert.equal(fs.existsSync(stale.worktree),false);
 assert.equal((await post('/api/engineer-edit-review',plan)).status,409,'stale baseline cannot authorize a new checkout');
 const updated=await getOptions();assert.equal(updated.status,200,await updated.clone().text());
 plan={...plan,plan:(await updated.json()).plan};
 const second=await post('/api/engineer-edit-review',plan);
 assert.equal(second.status,200,await second.clone().text());
 const multi=await second.json();
 assert.deepEqual(multi.files,['example.js','helper.js']);
 assert.equal(multi.baseline,latest);
 assert.match(multi.newBranch,/^multivision\/edit-[a-f0-9]{12}$/);
 assert.equal(fs.existsSync(multi.worktree),false,'review must not create the worktree');
 assert.equal(git('branch','--list',multi.newBranch),'');
 const accepted=await post('/api/tasks',{edit_review:multi.review});
 assert.equal(fs.realpathSync.native(multi.worktree),multi.worktree);
 assert.equal(accepted.status,202,await accepted.clone().text());
 assert.equal((await post('/api/tasks',{edit_review:multi.review})).status,409,'approval is single-use');
 const {task_id}=await accepted.json(), saved=JSON.parse(fs.readFileSync(path.join(data,'state.json'),'utf8'));
 const task=Object.values(saved.sessions).flatMap(s=>s.tasks).find(x=>x.id===task_id);
 assert.equal(task.state,'queued');assert.equal(task.allowFileEdits,true);
 assert.equal(task.opencodeEditModel,'local/coder');assert.equal(task.gitCheckpoint.head,latest);
 assert.equal(task.worktreePath,multi.worktree);
 assert.equal(task.branch,multi.newBranch);
 assert.equal(task.artifactStorage,'private_opencode');
 assert.equal(fs.realpathSync.native(task.artifactPath),
  path.join(fs.realpathSync.native(data),'opencode-edit-artifacts',task_id));
 assert.equal(fs.existsSync(path.join(multi.worktree,'.multivision-artifacts')),false);
 assert.equal(git('rev-parse','HEAD'),latest);
 assert.equal(git('status','--porcelain=v1'),'');
 assert.deepEqual(task.taskScope.opencode_edit,{role:'engineer',paths:['example.js','helper.js'],version:'2.5.0',model:'local/coder'});
 assert.equal(task.taskScope.testing,false);
 assert.deepEqual(fs.readFileSync(fixture),original);
});

test('private launch defaults to Overview and preserves an explicit Tasks route',async()=>{
 for(const initialRoute of ['', '#workflow']){
 const source=fs.readFileSync(require.resolve('../dashboard/app.js'),'utf8');
 const markup=fs.readFileSync(require.resolve('../dashboard/index.html'),'utf8');
 const node=()=>({children:[],contains(){return false},addEventListener(){},replaceChildren(...items){this.children=items;},append(...items){this.children.push(...items);},setAttribute(){},removeAttribute(){},querySelectorAll(){return []},querySelector(){return node()},classList:{toggle(){}},dataset:{},hidden:true});
 const nodes=new Map([...markup.matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,{
  ...node()
 }]));
 const primaryNav=markup.match(/<nav\b[^>]*>[\s\S]*?<\/nav>/)?.[0] || '';
 const nav=[...primaryNav.matchAll(/<a href="#([^"]+)">/g)].map(([,id])=>({
  hash:'#'+id,setAttribute(key,value){this[key]=value;},removeAttribute(key){delete this[key];}
 }));
 const token='a'.repeat(22),location={hash:initialRoute||('#k='+token),pathname:'/',search:''};
 const endpoints=[],events=new Map(),storage=new Map(initialRoute?[['multivision-owner',token]]:[]);
 const context=vm.createContext({
  location,history:{replaceState(_data,_title,url){location.hash=new URL(url,'http://fixture.invalid').hash;}},
  addEventListener:(type,callback)=>events.set(type,callback),
  sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
  document:{getElementById:id=>nodes.get(id),querySelectorAll:selector=>selector==='nav a'?nav:[],querySelector:node,createElement:node,createElementNS:node},
  setInterval(){},setTimeout(){},clearTimeout(){},Option:function(){},URLSearchParams,ResizeObserver:class{observe(){}},
  fetch:async(url,{headers})=>{
   assert.equal(headers['X-MultiVision-Owner'],'a'.repeat(22));
   endpoints.push(url);
   return {ok:true,json:async()=>url==='/api/config'?{project:null,projectless:true,historyOnly:true,roles:[]}:
    url==='/api/tasks'?{tasks:[]}:{agents:[]}};
  }
 });
 vm.runInContext('window = globalThis',context);
 vm.runInContext(source,context);
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 await tick();
 assert.equal(location.hash,initialRoute);
 assert.equal(storage.get('multivision-owner'),token);
 assert.deepEqual(endpoints,['/api/config','/api/capability-approvals','/api/ai-connections?cached=1','/api/tasks']);
 assert.equal(nodes.get('dashboard').hidden,!!initialRoute);
 assert.equal(nodes.get('workflow').hidden,!initialRoute);
 assert.equal(nodes.get('projectless-next').hidden,false,'Projectless setup help remains available on Tasks');
 assert.deepEqual(nav.filter(link=>link['aria-current']==='page').map(link=>link.hash),[initialRoute||'#dashboard']);
 for(const id of ['ai-connections','agents','configuration','workflow','dashboard']){
  location.hash='#'+id;
  events.get('hashchange')();
  assert.deepEqual(nav.filter(link=>link['aria-current']==='page').map(link=>link.hash),['#'+id]);
  assert.deepEqual(nav.filter(link=>!nodes.get(link.hash.slice(1)).hidden).map(link=>link.hash),['#'+id]);
 }
 await tick();
 assert.ok(endpoints.includes('/api/roles'));
 assert.equal(nodes.get('message').textContent,'');
 }
});

test('dashboard takes the browser key from the private fragment and removes it from the address bar',async()=>{
 const source=fs.readFileSync(require.resolve('../dashboard/app.js'),'utf8').split('\nlet rolesLoadPending')[0];
 const key='a'.repeat(22),storage=new Map(),calls=[];
 const context=vm.createContext({
  location:{hash:'#k='+key,pathname:'/',search:''},
  sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
  window:{history:{replaceState:(_data,_title,url)=>calls.push(['address',url])}},
  fetch:async(url,options)=>{calls.push(['request',url,options.headers]);return {ok:true,json:async()=>({})};}
 });
 vm.runInContext(source,context);
 await vm.runInContext("read('/api/config')",context);
 assert.deepEqual(calls[0],['address','/']);
 assert.equal(calls[1][2]['X-MultiVision-Owner'],key);
 assert.equal(storage.get('multivision-owner'),key);
});
