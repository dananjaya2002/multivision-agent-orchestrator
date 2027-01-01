'use strict';
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {test}=require('node:test'), assert=require('node:assert/strict');
const {apply,revision}=require('../dashboard/role-settings.cjs');
function fixture(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'herdr-role-settings-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'organization.json');
 const original={useModelOverrides:true,maxActiveSpecialists:2,projects:[{key:'demo'}],agents:[
  {role:'ceo',model:'previous',effort:'low',instructions:'ceo.md',mcpServers:{example:false}},
  {role:'qa',model:'untouched',effort:'high'}]};
 const before=JSON.stringify(original,null,2)+'\n';
 fs.writeFileSync(file,before);
 const body={role:'ceo',model:'example-model',effort:'high',revision:revision(file)};
 const options={models:[{id:'example-model',efforts:['medium','high']}],state:()=>({sessions:{}})};
 return {dir,file,original,before,body,options};
}
test('only updates the reviewed Codex role model and effort and writes an exact backup',t=>{
 const {dir,file,original,before,body,options}=fixture(t);
 const result=apply(file,body,options);
 assert.equal(result.changed,true);
 assert.equal(result.revision,revision(file));
 const actual=JSON.parse(fs.readFileSync(file));
 original.agents[0].model=body.model; original.agents[0].effort=body.effort;
 assert.deepEqual(actual,original);
 const backup=fs.readdirSync(dir).find(x=>x.startsWith('organization.json.backup-'));
 assert.equal(fs.readFileSync(path.join(dir,backup),'utf8'),before);
});
test('saves a reported model for a reviewed OpenCode reader without changing its permissions',t=>{
 const {file,original,body,options}=fixture(t);
 const reader={role:'notetaker',harness:'opencode',opencodeReviewed:true,appsEnabled:false,model:'local/qwen',effort:'low',mcpServers:{example:false}};
 original.agents.push(reader);
 fs.writeFileSync(file,JSON.stringify(original));
 const request={...body,role:'notetaker',model:'local/coder',effort:'low',revision:revision(file)};
 const context={...options,openCodeModels:[{id:'local/coder'}]};
 assert.throws(()=>apply(file,request,{...context,openCodeModels:[]}),{status:422});
 assert.throws(()=>apply(file,{...request,mcpOverrides:{example:true}},context),{status:400});
 assert.throws(()=>apply(file,{...request,effort:'high'},context),{status:400});
 assert.throws(()=>apply(file,request,{...context,state:()=>({sessions:{one:{tasks:[{state:'running'}]}}})}),{status:409});
 apply(file,request,context);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents,[...original.agents.slice(0,2),{...reader,model:request.model}]);
});

test('leaves the file intact on stale revisions, invalid pairs, extra fields and active work',t=>{
 const {file,before,body,options}=fixture(t);
 assert.throws(()=>apply(file,{...body,revision:'0'.repeat(64)},options),{status:409});
 assert.throws(()=>apply(file,{...body,effort:'low'},options),{status:422});
 assert.throws(()=>apply(file,{...body,mcpServers:{}},options),{status:400});
 assert.throws(()=>apply(file,body,{...options,state:()=>({sessions:{x:{tasks:[{state:'running'}]}}})}),{status:409});
 assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('applies only selected registered MCP servers to the reviewed role',t=>{
 const {dir,file,original,before,body,options}=fixture(t);
 original.agents[0].mcpServers={stitch:false,playwright:false,'microsoft-learn':true,'herdr-session':false};
 original.agents[1].mcpServers={stitch:false};
 const originalBytes=JSON.stringify(original); fs.writeFileSync(file,originalBytes);
 const review={...body,revision:revision(file),selectedMcpServers:['microsoft-learn']};
 const context={...options,inventory:[{name:'playwright',enabled:true},{name:'microsoft-learn',enabled:true}]};
 const result=apply(file,review,context);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents,[{...original.agents[0],model:body.model,effort:body.effort,mcpServers:{'herdr-session':false,'microsoft-learn':true},mcpSelectionOnly:true},original.agents[1]]);
 const backup=fs.readdirSync(dir).find(x=>x.startsWith('organization.json.backup-'));
 assert.equal(fs.readFileSync(path.join(dir,backup),'utf8'),originalBytes);
 assert.equal(apply(file,{...review,revision:result.revision},context).changed,false);
 assert.equal(apply(file,{...review,revision:result.revision,selectedMcpServers:[]},context).changed,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[0].mcpServers,{'herdr-session':false});
});
test('rejects absent, unverified, duplicate and protected selections without editing the role file',t=>{
 const {file,before,body,options}=fixture(t);
 assert.throws(()=>apply(file,{...body,selectedMcpServers:['stitch']},{...options,inventory:[]}),{status:409});
 assert.throws(()=>apply(file,{...body,selectedMcpServers:[]},options),{status:503});
 assert.throws(()=>apply(file,{...body,selectedMcpServers:['example','example']},options),{status:400});
 assert.throws(()=>apply(file,{...body,selectedMcpServers:['herdr-session']},options),{status:400});
 assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('custom instructions are editable independently of runtime and model catalogs; clearing restores core only',t=>{
 const {file,original,options}=fixture(t),{applyRoster}=require('../dashboard/role-settings.cjs');
 original.agents.push({role:'docs',harness:'opencode',instructions:'notetaker.md',model:'local/qwen',effort:'low',opencodeReviewed:true});
 fs.writeFileSync(file,JSON.stringify(original));
 const context={...options,models:[],openCodeModels:[]};
 const write=(role,guidance)=>applyRoster(file,{action:'set-guidance',role,revision:revision(file),guidance},context);
 assert.equal(write('ceo','  Prefer short tasks.\r\nUse documentation specialists.  ').changed,true);
 original.agents[0].guidance='Prefer short tasks.\nUse documentation specialists.';
 assert.equal(write('ceo',original.agents[0].guidance).changed,false);
 assert.equal(write('docs','Explain using examples.').changed,true);
 original.agents[2].guidance='Explain using examples.';
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),original);
 assert.equal(write('ceo','   ').changed,true);
 delete original.agents[0].guidance;
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),original);
 assert.equal(write('ceo','').changed,false);
});

test('custom instructions cannot change core files, permissions, other agents or active task context',t=>{
 const {file,before,options}=fixture(t),{applyRoster}=require('../dashboard/role-settings.cjs');
 const request={action:'set-guidance',role:'ceo',revision:revision(file),guidance:'Use concise reports.'};
 for(const changes of [{instructions:'other.md'},{capabilities:['edit']},{model:'example-model'},{role:'constructor'}])
  assert.throws(()=>applyRoster(file,{...request,...changes},options),{status:400});
 for(const guidance of ['x'.repeat(1601),'a\u0000b','a\rb',null])
  assert.throws(()=>applyRoster(file,{...request,guidance},options),{status:422});
 assert.throws(()=>applyRoster(file,{...request,revision:'0'.repeat(64)},options),{status:409});
 assert.throws(()=>applyRoster(file,{...request,role:'missing'},options),{status:404});
 for(const session of [{tasks:[{state:'queued'}]},{tasks:[],ceo:{phase:'ready'}},{tasks:[],ceo:{phase:'exiting'}}])
  assert.throws(()=>applyRoster(file,request,{...options,state:()=>({sessions:{test:session}})}),{status:409});
 assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('direct role apply requires both the owner opt-in and edit enrollment',()=>{
 const {canApply}=require('../dashboard/role-settings.cjs');
 for(const access of ['read','submit','edit']){
  const profile={clientProfile:{access}};
  assert.equal(canApply(false,profile),false);
  assert.equal(canApply(true,profile),access==='edit');
 }
 assert.equal(canApply(true,null),false);
});

test('reviewed explicit MCP changes preserve inheritance and protected overrides',t=>{
 const {file,original,body,options}=fixture(t);
 original.agents[0].mcpServers={'herdr-session':false,example:false};
 fs.writeFileSync(file,JSON.stringify(original));
 const review={...body,revision:revision(file)};
 const context={...options,inventory:[{name:'example',enabled:true},{name:'other',enabled:true}]};
 assert.throws(()=>apply(file,{...review,mcpOverrides:{multivision_ceo:true}},context),{status:400});
 assert.throws(()=>apply(file,{...review,mcpOverrides:{'herdr-session':true}},context),{status:400});
 assert.throws(()=>apply(file,{...review,mcpOverrides:{unknown:false}},context),{status:409});
 const result=apply(file,{...review,mcpOverrides:{other:false}},context);
 assert(result.changed);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[0].mcpServers,{'herdr-session':false,other:false});
});

test('explicit overrides cannot silently migrate a legacy MCP selection',t=>{
 const {file,original,body,options}=fixture(t);
 original.agents[0].mcpServers={example:true};
 original.agents[0].mcpSelectionOnly=true;
 fs.writeFileSync(file,JSON.stringify(original));
 assert.throws(()=>apply(file,{...body,revision:revision(file),mcpOverrides:{}},{...options,inventory:[]}),{status:409});
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),original);
});

test('profile changes respect the stable role contract and retain the AI assignment',t=>{
 const {file,original,body,options}=fixture(t);
 assert.throws(()=>apply(file,{...body,permissionProfile:'engineer'},options),{status:422});
 original.agents[0]={role:'engineer',harness:'codex',model:body.model,effort:body.effort};
 fs.writeFileSync(file,JSON.stringify(original));
 apply(file,{...body,role:'engineer',permissionProfile:'backend-engineer',revision:revision(file)},options);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[0],{...original.agents[0],permissionProfile:'backend-engineer'});
});

test('current verified batch exposes exact OpenCode model to supported readers but not CEO or QA',t=>{
 const {file,original,options}=fixture(t);
 const settings=require('../dashboard/role-settings.cjs');
 const reader={role:'notetaker',harness:'codex',model:'old',effort:'low',instructions:'notetaker.md',appsEnabled:true,mcpServers:{example:true}};
 original.agents.push(reader,{role:'engineer',harness:'codex',model:'old',effort:'low'});
 fs.writeFileSync(file,JSON.stringify(original));
 const model='localtrial/qwen3-instruct-4b',other='local/coder',fingerprint='a'.repeat(64);
 const connection={id:'opencode',readiness:'managed_v2_role_needed',pilotModels:[{id:model},{id:other}],capabilityBindings:{[model]:fingerprint,[other]:'b'.repeat(64)}};
 const record={contract:require('../dashboard/connections/compatibility-batch.cjs').VERSION,batchId:'0123456789',ownerId:'owner',selection:{runtime:'opencode',model,fingerprint},status:'finished',cleanup:'verified',stages:{read:{status:'passed',code:'verified_native_read',proofSha256:'c'.repeat(64)}}};
 const state={sessions:{},dashboardCompatibilityBatches:[record]};
 const avail=()=>settings.modelAvailability(original,connection,{state,owner:'owner'});
 assert.deepEqual(avail().modelsByRole.notetaker,[{id:model}]);
 assert.deepEqual(avail().modelsByRole.engineer,connection.pilotModels);
 assert.equal(avail().modelsByRole.qa,undefined);
 assert.equal(avail().modelsByRole.ceo,undefined);
 assert.equal(settings.modelAvailability(original,connection,{state,owner:'another'}).modelsByRole.notetaker,undefined);
 assert.equal(settings.modelAvailability(original,{...connection,capabilityBindings:{[model]:'e'.repeat(64)}},{state,owner:'owner'}).modelsByRole.notetaker,undefined);
 state.dashboardCompatibilityBatches.push({...record,batchId:'012345678a',stages:{read:{status:'failed',code:'native_proof_missing'}}});
 assert.equal(avail().modelsByRole.notetaker,undefined);
 state.dashboardCompatibilityBatches.pop();
 const request={action:'use-local',role:'notetaker',model,revision:settings.revision(file)};
 assert.throws(()=>settings.applyRoster(file,{...request,model:other},{...options,openCodeModels:avail().modelsByRole.notetaker}),{status:422});
 assert.throws(()=>settings.applyRoster(file,{...request,role:'qa'},{...options,openCodeModels:avail().modelsByRole.notetaker}),{status:409});
 settings.applyRoster(file,request,{...options,openCodeModels:avail().modelsByRole.notetaker});
 const assigned=JSON.parse(fs.readFileSync(file)).agents.find(a=>a.role==='notetaker');
 assert.equal(assigned.harness,'opencode');assert.equal(assigned.opencodeReviewed,true);assert.equal(assigned.appsEnabled,false);assert.deepEqual(assigned.mcpServers,{});
 assert.equal(settings.canRestoreCodex(assigned),true);
 settings.applyRoster(file,{action:'use-codex',role:'notetaker',model:'example-model',revision:settings.revision(file)},options);
 const restored=JSON.parse(fs.readFileSync(file)).agents.find(a=>a.role==='notetaker');
 assert.deepEqual(restored,{...reader,model:'example-model',effort:'medium'});
});

test('scoped coordinator options require the current exact real managed delegation receipt; restore previous Codex approval settings',t=>{
 if(process.platform!=='win32')return t.skip('Windows coordinator lane');
 const {file,original,options}=fixture(t),settings=require('../dashboard/role-settings.cjs'),checks=require('../dashboard/connections/capability-compatibility.cjs');
 const coordinator={role:'ceo',harness:'codex',model:'old',effort:'low',ceoBrokerRoutineApprovals:true,mcpServers:{example:true},appsEnabled:true};
 original.agents[0]=coordinator;original.agents.push({role:'notetaker',harness:'codex',model:'old',effort:'low'});
 fs.writeFileSync(file,JSON.stringify(original));
 const model='localtrial/qwen3-instruct-4b',fingerprint='a'.repeat(64),connection={id:'opencode',readiness:'managed_v2_role_needed',pilotModels:[{id:model}],capabilityBindings:{[model]:fingerprint}};
 const state={sessions:{}},target=checks.targetCapability({runtime:'opencode',model,capability:'delegate',executionPath:'managed-coordinator',runtimeFingerprint:fingerprint});
 const avail=()=>settings.modelAvailability(original,connection,{state,owner:'owner'});
 assert.equal(avail().modelsByRole.ceo,undefined);assert.ok(target);
 const now=Date.now();checks.begin(state,'owner',target,'1234567890',now-1000);checks.finish(state,'owner',target,'1234567890',{result:'passed'},now);
 assert.deepEqual(avail().modelsByRole.ceo,[{id:model}]);assert.equal(avail().modelsByRole.qa,undefined);
 assert.equal(settings.modelAvailability(original,connection,{state,owner:'other'}).modelsByRole.ceo,undefined);
 const request={action:'use-local',role:'ceo',model,revision:settings.revision(file)};
 assert.throws(()=>settings.applyRoster(file,request,{...options,openCodeModels:avail().modelsByRole.ceo,state:()=>({sessions:{a:{ceo:{phase:'ready'}}}})}),{status:409});
 settings.applyRoster(file,request,{...options,openCodeModels:avail().modelsByRole.ceo});
 const local=JSON.parse(fs.readFileSync(file)).agents[0];
 assert.equal(require('../src/runtimes/opencode-v2-ceo-lane.cjs').configured(local),true);
 assert.equal(settings.canRestoreCodex(local),true);
 assert.equal(local.ceoBrokerRoutineApprovals,undefined);
 settings.applyRoster(file,{action:'use-codex',role:'ceo',model:'example-model',revision:settings.revision(file)},options);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[0],{...coordinator,model:'example-model',effort:'medium'});
});
test('verified OpenCode read-only models can create reusable roster readers with safe defaults',t=>{
 const {file,original,options}=fixture(t),settings=require('../dashboard/role-settings.cjs');
 const model='localtrial/qwen3-instruct-4b',fingerprint='a'.repeat(64);
 const connection={id:'opencode',readiness:'managed_v2_role_needed',pilotModels:[{id:model},{id:'local/other'}],capabilityBindings:{[model]:fingerprint}};
 const record={contract:require('../dashboard/connections/compatibility-batch.cjs').VERSION,batchId:'0123456789',ownerId:'owner',selection:{runtime:'opencode',model,fingerprint},status:'finished',cleanup:'verified',stages:{read:{status:'passed',code:'verified_native_read',proofSha256:'c'.repeat(64)}}};
 const state={sessions:{},dashboardCompatibilityBatches:[record]};
 const available=settings.modelAvailability(original,connection,{state,owner:'owner'});
 assert.equal(available.canCreateAgent,true);assert.deepEqual(available.creationModels,[{id:model}]);
 const request={action:'add-local',role:'website-reviewer',model,revision:settings.revision(file)};
 assert.throws(()=>settings.applyRoster(file,{...request,model:'local/other'},{...options,openCodeModels:available.creationModels}),{status:422});
 settings.applyRoster(file,request,{...options,openCodeModels:available.creationModels});
 const reader=JSON.parse(fs.readFileSync(file)).agents.at(-1);
 assert.deepEqual(reader.capability,'read');assert.equal(reader.harness,'opencode');assert.equal(reader.opencodeReviewed,true);assert.equal(reader.appsEnabled,false);assert.deepEqual(reader.mcpServers,{});
});
test('Agent edit saves a reviewed Read + Edit combination for a Codex Note-taker only',t=>{
 const {file,original,options,body}=fixture(t);
 original.agents.push({role:'notetaker',harness:'codex',model:'example-model',effort:'high'});
 fs.writeFileSync(file,JSON.stringify(original));
 const request={...body,role:'notetaker',revision:revision(file),capabilities:['read','edit']};
 assert.throws(()=>apply(file,{...request,capabilities:['read','delegate']},options),{status:422});
 assert.throws(()=>apply(file,request,{...options,state:()=>({sessions:{x:{tasks:[{state:'running'}]}}})}),{status:409});
 const result=apply(file,request,options);
 assert.equal(result.changed,true);
 const after=JSON.parse(fs.readFileSync(file));
 assert.deepEqual(after.agents.slice(0,2),original.agents.slice(0,2));
 assert.deepEqual(after.agents[2].capabilities,['read','edit']);
 assert.equal(apply(file,{...request,revision:result.revision,capabilities:['read']},options).changed,true);
 assert.equal(JSON.parse(fs.readFileSync(file)).agents[2].capabilities,undefined);
});

test('Codex specialist can replace the default Edit or Test ability independently without granting delegation',t=>{
 const {file,original,options,body}=fixture(t);
 original.agents.push({role:'engineer',harness:'codex',model:'example-model',effort:'high'});
 fs.writeFileSync(file,JSON.stringify(original));
 const make=(role,capabilities)=>({...body,role,revision:revision(file),capabilities});
 assert.equal(apply(file,make('engineer',['read','test']),options).changed,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[2].capabilities,['read','test']);
 assert.equal(apply(file,make('engineer',['test']),options).changed,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[2].capabilities,['test']);
 assert.equal(apply(file,make('qa',['read','edit']),options).changed,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[1].capabilities,['read','edit']);
 assert.throws(()=>apply(file,make('engineer',['delegate']),options),{status:422});
 assert.throws(()=>apply(file,make('ceo',['read']),options),{status:422});
 const prior=fs.readFileSync(file,'utf8');
 assert.throws(()=>apply(file,make('qa',[]),options),{status:422});
 assert.equal(fs.readFileSync(file,'utf8'),prior);
});
test('verified OpenCode Edit capability can assign a renamed documentation editor and restore Codex',t=>{
 const {file,original,options}=fixture(t),settings=require('../dashboard/role-settings.cjs'),batch=require('../dashboard/connections/compatibility-batch.cjs');
 const writer={role:'documentation',harness:'codex',model:'old',effort:'low',capabilities:['read','edit'],appsEnabled:false,mcpServers:{}};
 original.agents.push(writer);fs.writeFileSync(file,JSON.stringify(original));
 const model='localtrial/qwen3-instruct-4b',fingerprint='a'.repeat(64),conn={id:'opencode',readiness:'managed_v2_role_needed',pilotModels:[{id:model}],capabilityBindings:{[model]:fingerprint}};
 const state={sessions:{},dashboardCompatibilityBatches:[{contract:batch.VERSION,batchId:'0123456789',ownerId:'owner',selection:{runtime:'opencode',model,fingerprint},status:'finished',cleanup:'verified',stages:{read:{status:'passed',code:'verified_native_read',proofSha256:'c'.repeat(64)},edit:{status:'passed',code:'verified_native_edit',proofSha256:'d'.repeat(64)}}}]};
 const avail=settings.modelAvailability(original,conn,{state,owner:'owner'});
 assert.deepEqual(avail.modelsByRole.documentation,[{id:model}]);
 assert.equal(settings.modelAvailability(original,conn,{state,owner:'other'}).modelsByRole.documentation,undefined);
 settings.applyRoster(file,{action:'use-local',role:'documentation',revision:settings.revision(file),model},{...options,openCodeModels:avail.modelsByRole.documentation});
 const assigned=JSON.parse(fs.readFileSync(file)).agents.find(a=>a.role==='documentation');assert.equal(assigned.capability,'edit');assert.equal(assigned.harness,'opencode');
 assert.equal(require('../src/runtimes/opencode-v2-managed.cjs').eligibleDirectoryEditor(JSON.parse(fs.readFileSync(file)),'documentation'),true);
 settings.applyRoster(file,{action:'use-codex',role:'documentation',revision:settings.revision(file),model:'example-model'},options);
 const restored=JSON.parse(fs.readFileSync(file)).agents.find(a=>a.role==='documentation');assert.equal(restored.capability,undefined);assert.deepEqual(restored.capabilities,['read','edit']);
});
test('new agent saves scoped guidance and an explicit solo profile without altering other agents',t=>{
 const {file,options,original}=fixture(t);
 const body={action:'add',role:'writer',model:'example-model',revision:revision(file),agentOptions:{name:'Writer',guidance:'Write documentation.',profile:'engineer',capabilities:['read','edit'],solo:true}};
 const {applyRoster}=require('../dashboard/role-settings.cjs');
 for(const change of [{profile:'qa'},{capabilities:['delegate']},{profile:'note-taker',capabilities:['read']}]){
  assert.throws(()=>applyRoster(file,{...body,agentOptions:{...body.agentOptions,...change}},options));
  assert.equal(revision(file),body.revision);
 }
 applyRoster(file,body,options);
 const saved=JSON.parse(fs.readFileSync(file)),worker=saved.agents.pop();
 assert.deepEqual(saved,original);
 assert.equal(worker.guidance,'Write documentation.');
 assert.equal(worker.soloEnabled,true);
 assert.equal(worker.directoryOnly,true);
 const toggle=(role,enabled)=>applyRoster(file,{action:'set-solo',role,enabled,revision:revision(file)},options);
 toggle('writer',false);
 assert.equal(JSON.parse(fs.readFileSync(file)).agents.at(-1).soloEnabled,false);
 toggle('writer',true);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents.at(-1),worker);
 assert.throws(()=>toggle('ceo',true));
 assert.equal(worker.model,body.model);
 assert.equal(worker.appsEnabled,false);
});

test('default team members stay protected even when disabled, custom directory-only agents can be removed',t=>{
 const {file,original,options}=fixture(t),{applyRoster}=require('../dashboard/role-settings.cjs');
 const plans=require('../dashboard/agent-teams.cjs'),cfg=JSON.parse(fs.readFileSync(file));
 const state={sessions:{}},owner='fixture';
 const set=enabled=>plans.save(state,owner,{action:'set-default-team-enabled',id:plans.DEFAULT_TEAM_ID,enabled,revision:plans.view(state,owner,cfg).revision},cfg);
 const remove=role=>applyRoster(file,{action:'remove',role,revision:revision(file)},{...options,state:()=>state});
 for(const enabled of [true,false]){
  set(enabled);
  const prior=fs.readFileSync(file,'utf8');
  assert.throws(()=>remove('qa'),{status:403});
  assert.throws(()=>remove('ceo'),{status:403});
  assert.equal(fs.readFileSync(file,'utf8'),prior);
 }
 applyRoster(file,{action:'add',role:'custom-reader',model:'example-model',revision:revision(file),agentOptions:{name:'Custom Reader',guidance:'Read and report.',profile:'note-taker',capabilities:['read'],solo:false}},options);
 assert.equal(JSON.parse(fs.readFileSync(file)).agents.at(-1).directoryOnly,true);
 assert.equal(remove('custom-reader').changed,true);
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),original);
});

test('every protected MCP name is rejected for selection or enabling; legacy false survives unrelated edits',t=>{
 const {file,original,body,options}=fixture(t);
 const reserved=require('../src/config/owner-mcp.cjs').PROTECTED_MCP_NAMES;
 for(const name of reserved){
  const context={...options,inventory:[{name,enabled:true},{name:'playwright',enabled:true}]};
  const reviewed={...body,revision:revision(file)};
  assert.throws(()=>apply(file,{...reviewed,selectedMcpServers:[name]},context),{status:400});
  assert.throws(()=>apply(file,{...reviewed,mcpOverrides:{[name]:true}},context),{status:400});
 }
 original.agents[0].mcpServers=Object.fromEntries(reserved.map(name=>[name,false]));
 const before=original.agents[0].mcpServers;fs.writeFileSync(file,JSON.stringify(original));
 const selected={...body,revision:revision(file),selectedMcpServers:['playwright']};
 const saved=apply(file,selected,{...options,inventory:[{name:'playwright',enabled:true}]});
 assert.deepEqual(JSON.parse(fs.readFileSync(file)).agents[0].mcpServers,{...before,playwright:true});
 assert.equal(saved.changed,true);
});
